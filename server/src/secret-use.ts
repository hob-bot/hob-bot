// 助手运行命令、写配置文件时要用的密钥。做法和 macOS 钥匙串一样：按名字存在密码库里，哪个助手能用由用户定，
// 给过「以后都允许」的直接用。助手拿到的是一个临时文件的路径，在命令里读，值不进对话。
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { SECRET_USE } from "../../shared/cards.ts";
import { HOB_SIDE, type ComputerPlace } from "../../shared/computers.ts";
import { sendName, t } from "../../shared/i18n.ts";
import { registerWebhookSecretProvider } from "../../shared/redact.ts";
import type { Card, CardActionRequest, CardRecord, Place, PluginLoginView } from "../../shared/types.ts";
import { expireAppCard, finishCardAndDeliver, nextCardVersion } from "./app-cards.ts";
import { publicCardRecord } from "./cards.ts";
import type { ComputerLink } from "./computers/hub.ts";
import { computerParameter } from "./computers/session-tools.ts";
import { userDb } from "./db.ts";
import { newId } from "./ids.ts";
import { hideSecrets } from "./login.ts";
import { readLoginAuto, saveLoginAuto } from "./login-auto.ts";
import { placeFields, placeOf, samePlace } from "./place.ts";
import type { HobRuntime } from "./runtime.ts";
import { sandboxFor, type SandboxChild } from "./sandbox/index.ts";
import { givenSecrets, rememberGivenSecret } from "./secret-mask.ts";
import { button, openCards, save } from "./setup-cards.ts";

const FILES = "system/secret-files.json";
/** 「这次允许」管一天；文件只留一小时，没了再取一次，不用再问 */
const DAY = 24 * 60 * 60_000, FILE_MS = 60 * 60_000, SWEEP_MS = 10 * 60_000;

interface Item { provider: string; id: string; username: string }
/** 放在 confirm.args 里，跟着卡片记录走，Hob 重启后卡还能答。没有密钥的值 */
interface Ask { name: string; account?: true; once?: true; multiline?: true; computer?: string; jobId?: string; item?: Item; /** 有值就是在问能不能用存着的，没有就是请用户填 */ use?: true }
interface GivenFile { assistantId: string; key: string; path: string; computer?: string; at: number; /** 文件已经删了 */ gone?: true }

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const keyOf = ({ provider, id }: Pick<Item, "provider" | "id">) => `${provider}:${id}`;
const askOf = (card: CardRecord) => card.confirm!.args as unknown as Ask;

const exited = (child: SandboxChild) => new Promise<void>((done, fail) => {
  child.stdout?.resume(); child.stderr?.resume();
  child.on("error", fail);
  child.on("close", (code) => code === 0 ? done() : fail(new Error(`退出码 ${code}`)));
});

/** 卡片：请用户填，或者问能不能用 */
function drawCard(ask: Ask, reason: string, assistant: string, options: { url?: string; saved: boolean; error?: string; username?: string }): Card {
  const { name } = ask;
  if (ask.use) return {
    schema: "2.0",
    header: { title: t("允许「{assistant}」使用「{name}」？", { assistant, name }), subtitle: reason },
    body: { elements: [
      ...(options.error ? [{ tag: "callout" as const, tone: "danger" as const, content: options.error }] : []),
      button(t("这次允许"), "confirm", "primary_filled"),
      button(t("以后都允许"), "confirm", "default", { always: "1" }),
      button(t("不允许"), "cancel"),
    ] },
  };
  return {
    schema: "2.0",
    header: { title: name, subtitle: reason },
    body: { elements: [
      ...(options.error ? [{ tag: "callout" as const, tone: "danger" as const, content: options.error }] : []),
      { tag: "form" as const, name: "secret_form", elements: [
        ...(ask.account ? [{ tag: "input" as const, name: "account", label: t("账号"), required: true, ...(options.username ? { default_value: options.username } : {}) }] : []),
        { tag: "input" as const, name: "secret", label: ask.once ? t("内容") : t("密钥"), input_type: ask.multiline ? "multiline_text" as const : "password" as const, required: true },
        { tag: "markdown" as const, content: [
          options.url ? `[${t("打开获取页面")}](${options.url}) · ${new URL(options.url).host}` : "",
          options.saved ? t("保存到密码库，「{assistant}」以后可直接使用。", { assistant }) : t("只用这一次，不保存。"),
          t("内容不会出现在对话中，「{assistant}」运行的命令可以读取。", { assistant }),
        ].filter(Boolean).join("\n\n") },
        button(t("取消"), "cancel"),
        { ...button(options.saved ? t("保存") : t("提交"), "confirm", "primary_filled"), form_action_type: "submit" as const },
      ] },
    ] },
  };
}

export class SecretUse {
  private readonly busy = new Set<string>();
  private readonly home: string;
  private timer?: NodeJS.Timeout;
  private unregister?: () => void;
  constructor(private readonly runtime: HobRuntime) {
    this.home = runtime.home;
  }

  start(): void {
    // 界面上的过程和记录也抹掉
    this.unregister = registerWebhookSecretProvider(() => givenSecrets(this.home).keys());
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.unregister?.();
    givenSecrets(this.home).clear();
  }

  /** 密码库里没有网址的那些：有网址的是网站登录，归 login 管 */
  private async saved(assistantId: string): Promise<(Item & { name: string })[]> {
    const { plugins } = this.runtime, found: (Item & { name: string })[] = [];
    for (const provider of plugins.credentialProviders(assistantId, "list")) {
      const { logins } = await plugins.callCredential(provider, {}) as { logins?: PluginLoginView[] };
      for (const item of logins ?? []) if (!item.uris?.length && item.hasPassword !== false) found.push({ provider: provider.pluginId, id: item.id, name: item.name, username: item.username ?? "" });
    }
    return found;
  }

  private files(): GivenFile[] {
    const value = userDb(this.home).read<unknown>(FILES, []);
    return Array.isArray(value) ? value as GivenFile[] : [];
  }

  private allowed(assistantId: string, item: Item): boolean {
    return readLoginAuto(this.home).some((entry) => entry.assistantId === assistantId && entry.provider === item.provider && entry.itemId === item.id)
      || this.files().some((file) => file.assistantId === assistantId && file.key === keyOf(item) && file.at > Date.now() - DAY);
  }

  private allowAlways(assistantId: string, name: string, item: Item): void {
    saveLoginAuto(this.home, { provider: item.provider, itemId: item.id, host: name, username: this.nameOf(assistantId), assistantId });
  }

  private nameOf(assistantId: string): string {
    return this.runtime.store.assistant(assistantId)?.name ?? assistantId;
  }

  private canSave(assistantId: string): boolean {
    return this.runtime.plugins.credentialProviders(assistantId, "save").length > 0;
  }

  /** 工具调用。waiting 是卡片 id：这时在等用户 */
  async request(assistantId: string, place: Place | undefined, input: { name: string; reason: string; url?: string; fresh?: boolean; account?: boolean; once?: boolean; multiline?: boolean; computer?: string }, job?: { id: string }): Promise<{ text: string } | { waiting: string }> {
    const { name, reason, computer } = input;
    const { store, plugins } = this.runtime;
    const record = job && store.job(job.id);
    // 外部内容触发的这一轮不自动给，每次都由用户点
    const outside = job ? Boolean(record?.externalDriven || record?.webhookId) : this.runtime.router.turnOrigin(assistantId, place).externalDriven;
    if (computer) this.runtime.computers.use(assistantId, computer);
    if (openCards(this.runtime).some((card) => card.confirm?.action === SECRET_USE && same(askOf(card).name, name) && askOf(card).jobId === job?.id && card.owner.assistantId === assistantId && samePlace(placeOf(card), place))) {
      throw new Error(`「${name}」已经有一张等用户处理的卡片，等他处理。`);
    }
    if (!plugins.credentialProviders(assistantId, "list").length && plugins.vaultName(assistantId) && !input.once) throw new Error(`${plugins.vaultName(assistantId)}暂时连不上，没法查存过的密钥。告诉用户先把它连好；只用这一次的可以填 once。`);
    const saved = input.once ? [] : await this.saved(assistantId), matches = saved.filter((item) => same(item.name, name));
    if (matches.length > 1) throw new Error(`密码库里有 ${matches.length} 条都叫「${name}」，分不清是哪一条。请用户到「设置 → 密码」给它们换不同的名字。`);
    const item = matches[0] && { provider: matches[0].provider, id: matches[0].id, username: matches[0].username };
    if (!item && !input.fresh && saved.length) {
      const names = saved.slice(0, 50).map((entry) => `「${entry.name}」`).join("、");
      throw new Error(`没有存过「${name}」。存着的有：${names}。要的就是其中一个，用它的名字再调一次；都不是，加上 fresh: true 请用户填。`);
    }
    if (item && !input.fresh && !outside && this.allowed(assistantId, item)) return { text: await this.give(assistantId, name, item, { computer }) };
    const ask: Ask = {
      name,
      ...(input.account ? { account: true as const } : {}), ...(input.multiline ? { multiline: true as const } : {}),
      ...(input.once || !this.canSave(assistantId) ? { once: true as const } : {}),
      ...(computer ? { computer } : {}), ...(job ? { jobId: job.id } : {}), ...(item ? { item } : {}),
      ...(item && !input.fresh ? { use: true as const } : {}),
    };
    const card: CardRecord = {
      id: newId("c-"), owner: { type: "assistant", assistantId }, ...placeFields(place),
      confirm: { action: SECRET_USE, args: ask as unknown as Record<string, unknown> },
      card: drawCard(ask, reason, this.nameOf(assistantId), { ...(input.url ? { url: input.url } : {}), saved: !ask.once, ...(item?.username ? { username: item.username } : {}) }),
      status: "open", createdAt: new Date().toISOString(),
    };
    await this.runtime.router.addCard(assistantId, card, place);
    return { waiting: card.id };
  }

  async answer(record: CardRecord, input: CardActionRequest): Promise<{ status: number; body: unknown }> {
    const ask = askOf(record), { name, jobId } = ask, { assistantId } = record.owner as { assistantId: string };
    const action = input.action as { kind?: unknown; always?: unknown };
    const end = async (reply: string, buttonText: string) => ({ status: 200, body: { card: await finishCardAndDeliver(this.runtime, {
      ...record, values: undefined, feedback: undefined, version: nextCardVersion(record), status: "done", result: { action: input.action, buttonText },
      card: { ...record.card, body: { elements: [] } },
    }, jobId, reply) } });
    if (action.kind !== "confirm" && action.kind !== "cancel") return { status: 400, body: { error: t("卡片操作无效") } };
    if (this.busy.has(record.id)) return { status: 409, body: { error: t("正在处理中，请稍候") } };
    if (jobId && this.runtime.jobs.isStoppingOrEnded(jobId)) return { status: 200, body: { card: expireAppCard(this.runtime, record.id, t("关联任务已结束，本次确认已失效")) ?? publicCardRecord(record) } };
    if (action.kind === "cancel") return end(`用户没有${ask.use ? `允许使用「${name}」` : `填写「${name}」`}。别再请他填，用户自己提起再说；没有它做不下去的部分，告诉用户。`, input.button_text || (ask.use ? t("不允许") : t("取消")));
    const again = (error: string) => {
      const [first, ...rest] = record.card.body.elements;
      const elements = first?.tag === "callout" ? rest : record.card.body.elements;
      return { status: 200, body: { card: publicCardRecord(save(this.runtime, record, { card: { ...record.card, body: { elements: [{ tag: "callout", tone: "danger", content: error }, ...elements] } } })) } };
    };
    this.busy.add(record.id);
    try {
      if (ask.use) {
        const text = await this.give(assistantId, name, ask.item!, { computer: ask.computer }).catch((error) => error as Error);
        if (text instanceof Error) return again(text.message);
        if (action.always) this.allowAlways(assistantId, name, ask.item!);
        return end(`用户${action.always ? "同意以后都可以" : "这次同意"}使用「${name}」。${text}`, input.button_text || t("这次允许"));
      }
      const raw = String(input.form_value?.secret ?? "").replaceAll("\r\n", "\n"), value = raw.trim(), account = ask.account ? String(input.form_value?.account ?? "").trim() : "";
      if (!value || (ask.account && !account)) return again(t("请填写完整。"));
      const username = account || ask.item?.username || "";
      let item: Item | undefined;
      if (!ask.once) {
        try { item = await this.store(assistantId, name, username, value, ask.item); }
        catch (error) { return again(hideSecrets(error, [value])); }
        this.allowAlways(assistantId, name, item);
      }
      const done = item ? "用户填好了" : "用户填好了（只用这一次，没有保存）";
      const text = await this.give(assistantId, name, item, { computer: ask.computer, value, account: username })
        .catch((error) => `但是没有放到要用的地方：${hideSecrets(error, [value])}${item ? "处理好以后再调一次 use_secret，不用请用户重填。" : ""}`);
      return end(`${done}「${name}」。${text}`, item ? t("已保存") : t("已提交"));
    } finally { this.busy.delete(record.id); }
  }

  /** 存进在用的密码库；item 是要换掉的那条 */
  private async store(assistantId: string, name: string, username: string, password: string, item?: Item): Promise<Item> {
    const { plugins } = this.runtime, providers = plugins.credentialProviders(assistantId, "save");
    const provider = providers.find((entry) => entry.pluginId === item?.provider) ?? (item ? undefined : providers[0]);
    if (!provider) throw new Error(t("密码库没有启用，请到「设置 → 密码」启用后再保存。"));
    const saved = await plugins.callCredential(provider, { ...(item ? { id: item.id } : {}), name, uris: [], username, password }).catch((error) => {
      console.error(`${provider.providerName} 没有保存：${hideSecrets(error, [password])}`);
      throw new Error(t("{provider}没有保存成功，请稍后再试。", { provider: sendName(provider.providerName).trimStart() }));
    });
    const id = item?.id ?? saved?.id;
    if (typeof id !== "string") throw new Error(t("密码库没有返回保存结果。"));
    return { provider: provider.pluginId, id, username };
  }

  /** 写成一个只有自己能读的临时文件，返回给助手看的一段 */
  private async give(assistantId: string, name: string, item: Item | undefined, options: { computer?: string; value?: string; account?: string }): Promise<string> {
    let value = options.value, account = options.account ?? item?.username ?? "";
    if (value === undefined) {
      const { plugins } = this.runtime, provider = plugins.credentialProviders(assistantId, "secret").find((entry) => entry.pluginId === item!.provider);
      if (!provider) throw new Error(t("密码库没有启用，请到「设置 → 密码」启用后再试。"));
      const found = await plugins.callCredential(provider, { id: item!.id }).catch((error) => {
        console.error(`${provider.providerName} 没有取到：${hideSecrets(error, [])}`);
        throw new Error(t("{provider}暂时连不上，请稍后再试。", { provider: sendName(provider.providerName).trimStart() }));
      });
      value = String(found?.password ?? "").trim();
      account = String(found?.username ?? account);
      if (!value) throw new Error(t("密码库里的「{name}」没有内容。", { name }));
    }
    // 私钥这类几行的，结尾少一个换行有的程序不认
    const multiline = value.includes("\n"), data = multiline ? `${value}\n` : value;
    rememberGivenSecret(this.home, value, name);
    const path = await this.write(assistantId, data, options.computer);
    const files = this.files();
    files.push({ assistantId, key: item ? keyOf(item) : "", path, ...(options.computer ? { computer: options.computer } : {}), at: Date.now() });
    userDb(this.home).write(FILES, files);
    const windows = options.computer && this.runtime.computers.use(assistantId, options.computer).info.shell === "powershell";
    return [
      `值在${options.computer ? `电脑 ${options.computer} 的` : ""}文件 ${path} 里，文件里只有这个值${multiline ? "" : "，末尾没有换行"}。`,
      account ? `账号是 ${account}。` : "",
      `在命令里读它，比如 ${windows ? `$token = Get-Content -Raw -LiteralPath '${path}'` : `TOKEN="$(cat '${path}')"`}；写进配置文件也用命令写。命令输出和读文件的结果里，这个值会显示成 [密钥「${name}」，值已隐去]，改带着它的文件时别把这串字写回去。`,
      `文件一小时后删除，还要用就再调一次 use_secret，不会再问用户。`,
    ].filter(Boolean).join("");
  }

  private async write(assistantId: string, data: string, computer?: string): Promise<string> {
    if (computer) {
      const link = this.runtime.computers.use(assistantId, computer), dir = posix.join(link.info.home, ".hob-secrets"), path = posix.join(dir, randomUUID());
      // Windows 上用户目录本来就只有本人能读
      if (link.info.platform !== "win32") await exited(link.spawn("sh", ["-c", 'mkdir -p "$1" && chmod 700 "$1"', "sh", dir], { cwd: link.info.home, env: {} }));
      await link.writeFile(path, Buffer.from(data));
      return path;
    }
    const sandbox = sandboxFor(this.home);
    if (sandbox.kind === "container") {
      const path = `/tmp/hob-secrets/${randomUUID()}`;
      await sandbox.writeFile(path, data);
      return path;
    }
    const dir = join(tmpdir(), `hob-secrets-${createHash("sha256").update(resolve(this.home)).digest("hex").slice(0, 12)}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // 别人先建好的同名目录或链接不能用
    const now = lstatSync(dir);
    if (!now.isDirectory() || (process.getuid && now.uid !== process.getuid())) throw new Error(`临时目录 ${dir} 不属于 Hob，没有写入。`);
    chmodSync(dir, 0o700);
    const path = join(dir, randomUUID());
    writeFileSync(path, data, { mode: 0o600, flag: "wx" });
    return path;
  }

  /** 到时间的删掉。那台电脑不在线就下次再删，一直不来的 30 天后不再管 */
  async sweep(now = Date.now()): Promise<void> {
    const gone = new Set<string>();
    for (const file of this.files()) {
      if (file.gone || file.at > now - FILE_MS) continue;
      try { if (await this.remove(file) || file.at < now - 30 * DAY) gone.add(file.path); }
      catch (error) { console.error(`临时的密钥文件没有删掉：${error instanceof Error ? error.message : String(error)}`); }
    }
    const before = this.files(), next = before.map((file) => gone.has(file.path) ? { ...file, gone: true as const } : file).filter((file) => !file.gone || file.at > now - DAY);
    if (gone.size || next.length < before.length) userDb(this.home).write(FILES, next);
  }

  private async remove({ path, computer }: GivenFile): Promise<boolean> {
    if (computer) {
      const link: ComputerLink | undefined = this.runtime.computers.hub.link(computer);
      if (!link) return false;
      // ponytail: Windows 上只清空，留一个空文件；要删干净得另写一条 PowerShell 命令
      if (link.info.platform === "win32") { if ((await link.stat(path)).kind === "file") await link.writeFile(path, Buffer.alloc(0)); }
      else await exited(link.spawn("rm", ["-f", path], { cwd: link.info.home, env: {} }));
      return true;
    }
    const sandbox = sandboxFor(this.home);
    // 沙箱停了，里面的 /tmp 也就没了
    if (sandbox.kind === "container") { if (sandbox.running) await sandbox.remove(path); }
    else rmSync(path, { force: true });
    return true;
  }
}

const text = (value: string, more: object = {}) => ({ content: [{ type: "text" as const, text: value }], details: undefined, ...more });

export function useSecretTool(runtime: HobRuntime, assistantId: string, place: Place | undefined, options: { jobId?: string; bound?: ComputerPlace } = {}): ToolDefinition<any, any> {
  const { jobId, bound } = options, list = runtime.computers.usable(assistantId);
  return {
    name: "use_secret",
    label: "取用密钥",
    description: "取一个密钥、令牌、密码或私钥，给命令和配置文件用。用户存过、也允许你用的，直接给你；没存过的，请用户在卡片上填。你拿到的是临时文件的路径，值不经过对话。网站登录用 login，应用的环境变量用 request_app_secrets，Hob 自己的设置用 request_secret。",
    parameters: Type.Object({
      name: Type.String({ description: "密钥的名字，用户看得懂、以后也按它找，比如「GitHub 令牌」" }),
      reason: Type.String({ description: "一句话告诉用户用来做什么" }),
      url: Type.Optional(Type.String({ description: "用户去哪里拿到它的网页，知道才填" })),
      account: Type.Optional(Type.Boolean({ description: "还要一个配对的账号，比如用户名、Access Key ID" })),
      multiline: Type.Optional(Type.Boolean({ description: "有好几行，比如私钥、JSON 凭据" })),
      once: Type.Optional(Type.Boolean({ description: "只用这一次、不用保存，比如一次性验证码、sudo 密码" })),
      fresh: Type.Optional(Type.Boolean({ description: "存着的都不是要的，或者存着的已经失效，请用户重新填" })),
      ...(list.length || bound ? { computer: computerParameter({ list, ...(bound ? { bound } : {}) }) } : {}),
    }),
    execute: async (_id: string, params: any, signal?: AbortSignal) => {
      try {
        const name = String(params?.name ?? "").trim(), reason = String(params?.reason ?? "").trim();
        if (!name || !reason) throw new Error("name 和 reason 都要填写清楚。");
        if (name.length > 80) throw new Error("name 太长，用一个短的名字，说明写在 reason 里。");
        let url: string | undefined;
        if (params.url) {
          const parsed = URL.canParse(String(params.url)) ? new URL(String(params.url)) : undefined;
          if (!parsed || !/^https?:$/.test(parsed.protocol)) throw new Error("url 要是完整的 http 或 https 网址，不确定就不填。");
          url = parsed.href.replaceAll("(", "%28").replaceAll(")", "%29");
        }
        const at = params.computer ?? bound?.computer, computer = at && at !== HOB_SIDE ? String(at) : undefined;
        const result = await runtime.secretUse.request(assistantId, place, { name, reason, ...(url ? { url } : {}), fresh: params.fresh === true, account: params.account === true, once: params.once === true, multiline: params.multiline === true, ...(computer ? { computer } : {}) }, jobId ? { id: jobId } : undefined);
        if ("text" in result) return text(result.text);
        if (jobId) return text(await runtime.jobs.waitForCard(jobId, result.waiting, signal));
        return text(`已请用户处理「${name}」，这一轮先到这里；他填好或选好以后会告诉你。`, { terminate: true });
      } catch (error) {
        return text(error instanceof Error ? error.message : String(error), { isError: true });
      }
    },
  } as unknown as ToolDefinition<any, any>;
}
