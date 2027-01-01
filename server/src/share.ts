// 分享会话、助手和应用：助手挑内容、写清哪些要隐去，程序从原文取字、替换、查密钥，用户在卡上点了才有链接。
// 内容单独存一份（shares.json），以后原对话再变，分享出去的不变；收回就删掉。
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { parseReply } from "simple-intelligent-ui";
import { Type } from "typebox";
import { itemsToExportMessages, type ExportItemContext } from "../../shared/export-markdown.ts";
import { t } from "../../shared/i18n.ts";
import { redactWebhookSecrets } from "../../shared/redact.ts";
import type { Approval, ApprovalOption, GroupItem, Item, Place, SharedConversation, SharedItem, SharedMessage } from "../../shared/types.ts";
import { deliverApprovalAnswer, resumeApprovalDelegation } from "./approval-answer.ts";
import { needsLogin } from "./card-page.ts";
import { collectStoredDesktopProxySecrets, redactDesktopProxySecrets } from "./desktop-proxy.ts";
import { lookupFile } from "./files.ts";
import { newId } from "./ids.ts";
import { getPasswordSecret, listPasswords } from "./passwords.ts";
import { placeOf } from "./place.ts";
import type { HobRuntime } from "./runtime.ts";
import { EMAIL_RE, PRIVATE_IP_RE, SECRET_PATTERNS } from "./secret-scan.ts";
import { packApp } from "./app-zip.ts";
import { appItem, appListing, appTexts, coverApp, dropSharedApp, isOwnText, readSharedApp, receiveApp, saveSharedApp } from "./share-app.ts";
import { buildPack, isAssistantZip, packFull, packItem, packListing, packParts, packZip, receiveAssistant, type AssistantPack } from "./share-assistant.ts";
import { readZip } from "./zip.ts";

/** 不看登录的接口都在这个前缀下。 */
export const SHARE_PATH = "/api/shares/";

/** 存下来的一份。图片存的是文件路径，给出去时换成编号。收到别人分享的助手、还没创建时，也存在这里（id 是草稿的）。 */
export interface ShareSnapshot extends Omit<SharedConversation, "item"> {
  id: string;
  /** 分享的是助手时才有 */
  pack?: AssistantPack;
  /** 分享的是应用时才有：介绍页上的内容，zip 另存成文件 */
  app?: SharedItem;
  /** 分享以后才有：地址里的那段随机字，和到什么时候为止 */
  secret?: string;
  until?: string;
}

const MAX_BYTES = 20 * 1024 * 1024;
const DAYS = 30, LISTED = 40, LISTED_CHARS = 300;
/** 隐去的地方画成一条黑块，哪种语言都看得懂。 */
const BAR = "███";

/** 程序要认的字段，换了字就用不了。 */
const FIXED = new Set(["tag", "sprite", "face", "slug", "path", "schedules", "then"]);
/** 把里面的每段字都过一遍；卡片的标签名这些不动。 */
function mapText<T>(value: T, change: (text: string) => string, key = ""): T {
  if (FIXED.has(key)) return value;
  if (typeof value === "string") return change(value) as T;
  if (Array.isArray(value)) return value.map((item) => mapText(item, change)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, mapText(item, change, name)])) as T;
  return value;
}
const mapMessage = (message: SharedMessage, change: (text: string) => string): SharedMessage =>
  ({ ...message, ...(message.text ? { text: change(message.text) } : {}), ...(message.card ? { card: mapText(message.card, change) } : {}) });
const wordList = (value: unknown): string[] => {
  const words: string[] = [];
  mapText(value, (text) => (words.push(text), text));
  return words;
};
const wordsOf = (message: SharedMessage): string => [message.text ?? "", ...wordList(message.card)].join("\n");

/** 对话里的一条能分享成什么；提示、进度、文件这些不分享。 */
function messagesOf(runtime: HobRuntime, item: Item | GroupItem): SharedMessage[] {
  const { store } = runtime;
  const speaker = "speaker" in item ? item.speaker : undefined;
  const from = item.kind === "user" ? "user" as const : "assistant" as const;
  const who = { from, ...(speaker && speaker !== "user" ? { name: store.assistant(speaker)?.name ?? speaker } : {}) };
  if (item.kind === "user") return item.text.trim() ? [{ ...who, text: item.text }] : [];
  if (item.kind === "assistant") return parseReply(item.text).segments.flatMap((part): SharedMessage[] =>
    part.type === "card" ? (needsLogin({ card: part.card }) ? [] : [{ ...who, card: part.card }]) : part.text.trim() ? [{ ...who, text: part.text.trim() }] : []);
  if (item.kind === "card") {
    const record = store.card(item.cardId);
    return record && !needsLogin({ record }) ? [{ ...who, card: record.card }] : [];
  }
  if (item.kind === "image") return item.status === "done" && item.path ? [{ ...who, image: item.path }] : [];
  if (item.kind !== "job" && item.kind !== "question" && item.kind !== "delegation") return [];
  if (item.kind === "question" && store.approval(item.approvalId)?.share) return [];
  const context: ExportItemContext = {
    defaultAssistantName: "Hob", assistantName: (id) => store.assistant(id)?.name, formatTime: (at) => at,
    job: (id) => store.job(id), approval: (id) => store.approval(id), card: (id) => store.card(id),
    delegation: (id) => store.delegation(id), draft: (id) => store.draft(id), topic: () => undefined,
  };
  return itemsToExportMessages([item], context).filter(({ text }) => text.trim()).map(({ text }) => ({ ...who, text }));
}

/** 「12-18, 20」→ 每一个编号；写得不对的返回 undefined。 */
function parseRange(range: string): number[] | undefined {
  const picked = new Set<number>();
  for (const part of range.split(/[,，\s]+/).filter(Boolean)) {
    const [, from, to = from] = /^#?(\d+)(?:-#?(\d+))?$/.exec(part) ?? [];
    if (!from || Number(to) < Number(from) || Number(to) - Number(from) > 500) return undefined;
    for (let n = Number(from); n <= Number(to!); n++) picked.add(n);
  }
  return picked.size ? [...picked].sort((a, b) => a - b) : undefined;
}

/** 还留在里面的个人信息：哪一种写在卡上，由用户决定要不要这样分享；原文告诉助手，它漏了可以补。 */
function personalInfo(text: string): { kind: string; text: string }[] {
  const kinds: [RegExp, string][] = [
    [EMAIL_RE, t("邮箱")],
    [/(?<![\d.])(?:1[3-9]\d{9}|\+\d{1,3}[\s-]?\d(?:[\s-]?\d){6,11})(?![\d.])/, t("手机号")],
    [/(?<![\d.])\d{15,19}[\dXx]?(?![\d.])/, t("证件号或卡号")],
    [PRIVATE_IP_RE, t("内网地址")],
  ];
  return [...kinds.flatMap(([pattern, kind]) => { const found = pattern.exec(text)?.[0]; return found ? [{ kind, text: found }] : []; }), ...(text.includes(homedir()) ? [{ kind: t("本机路径"), text: homedir() }] : [])];
}

/** 里面有没有密钥或存过的密码：有就不能分享。 */
async function findSecret(home: string, text: string): Promise<string | undefined> {
  const known = text.split("\n").map((line) => SECRET_PATTERNS.find(({ re }) => re.test(line))?.name).find(Boolean);
  if (known) return known;
  for (const login of (await listPasswords(home)).logins) {
    const { password } = await getPasswordSecret(home, login.id);
    if (password.length >= 6 && text.includes(password)) return `密码库里「${login.name}」的密码`;
  }
  return undefined;
}

const quoted = (texts: string[]) => texts.map((text) => `「${text.length > 60 ? `${text.slice(0, 60)}…` : text}」`).join("、");

const hideParam = Type.Optional(Type.Array(Type.Object({
  text: Type.String({ description: "要隐去的原文，一字不差。一项只填一个名字、一个号码或一处地址，这样它在每条消息里换了前后文也对得上；同一样东西有几种写法就分几项" }),
  with: Type.Optional(Type.String({ description: "换成什么，让句子还读得通，如把公司名换成「某公司」。不填就盖成黑块" })),
  what: Type.String({ description: "这是什么，用用户的语言写给他看，如「家庭住址」" }),
}), { description: "拿到链接的人都能看，所以能认出用户和其他人是谁、在哪里、怎么联系的内容要隐去，公开的店名、地名和结论这些留着。其余文字保持原样，不能改写。" }));
const daysParam = Type.Optional(Type.Integer({ minimum: 1, maximum: 365, description: `链接几天后失效，默认 ${DAYS}` }));
type Hide = { text: string; with?: string; what: string };
const ok = (text: string) => ({ content: [{ type: "text" as const, text }], details: undefined });
const fail = (text: string) => ({ ...ok(text), isError: true });

/** 把要隐去的都换掉；有一条对不上就说是哪条，不换。长的先换：短的是长的一部分时，不会把长的拆断。 */
function hider(params: { hide?: Hide[] }, everything: string): { hidden: string[]; cover: (text: string) => string } | { error: string } {
  const hide = (params.hide ?? []).filter(({ text }) => text.trim()).sort((a, b) => b.text.length - a.text.length);
  const missing = hide.filter(({ text }) => !everything.includes(text));
  if (missing.length) return { error: `选中的内容里没有这些原文，卡没有发出：${quoted(missing.map(({ text }) => text))}。照原来的写法填，分在两处的分开填。` };
  return { hidden: [...new Set((params.hide ?? []).map(({ what }) => what.trim()).filter(Boolean))], cover: (text) => hide.reduce((result, item) => result.replaceAll(item.text, () => item.with ?? BAR), text) };
}

/** 全名隐去了，其中一个词还单独留着（公司的简称、人的姓）：告诉助手，是不是同一个由它看。 */
function leftWords(hide: Hide[] | undefined, shown: string): string[] {
  const split = (text: string) => text.split(/[^\p{L}\d]+/u), single = new Set(split(shown));
  const found = [...new Set((hide ?? []).flatMap(({ text }) => (/@|:\/\//.test(text) || split(text).length < 2 ? [] : split(text))))].filter((word) => word.length > 2 && /^\p{Lu}/u.test(word) && single.has(word));
  return found.length ? [`隐去的内容里，${quoted(found)}还单独出现。指的是同一个人或同一处的话，也加进 hide 再调一次。`] : [];
}

/** 隐去、查密钥，都过了给用户发确认卡。 */
async function offer(runtime: HobRuntime, assistantId: string, place: Place, original: Omit<ShareSnapshot, "id">, params: { hide?: Hide[]; days?: number }) {
  const proxies = collectStoredDesktopProxySecrets(runtime.home);
  const change = <T extends Omit<ShareSnapshot, "id">>(content: T, by: (text: string) => string): T =>
    ({ ...content, title: by(content.title), messages: content.messages.map((message) => mapMessage(message, by)), ...(content.pack ? { pack: mapText(content.pack, by) } : {}) });
  const allWords = ({ title, messages, pack }: Omit<ShareSnapshot, "id">) => [title, ...messages.map(wordsOf), ...wordList(pack)].join("\n");
  const cleaned = change(original, (text) => redactDesktopProxySecrets(redactWebhookSecrets(text), proxies));
  const hiding = hider(params, allWords(cleaned));
  if ("error" in hiding) return fail(hiding.error);
  const { hidden, cover } = hiding, content = change(cleaned, cover);
  const { pack } = content, shown = allWords(content);
  const stuck = pack?.skills.find(({ slug, files }) => cover(slug) !== slug || files.some(({ path }) => cover(path) !== path));
  if (stuck) return fail(`技能「${stuck.title}」的名字或附件名里有要隐去的字，名字改不了，卡没有发出。把这份技能写进 leave_out。`);
  const secret = await findSecret(runtime.home, shown);
  if (secret) return fail(`内容里有密钥或密码（${secret}），卡没有发出。把它写进 hide，或者不选那一部分。`);
  const left = personalInfo(shown);
  await present(runtime, assistantId, place, { ...content, id: newId("q-") }, { hidden, left, days: params.days });
  return ok([
    `确认卡已发给用户${pack ? "" : `，${content.messages.length} 条消息`}${hidden.length ? `，已隐去${hidden.join("、")}` : ""}。用户选完会告诉你结果。`,
    ...(left.length ? [`内容里还有${left.map(({ kind, text }) => `${kind}（${text}）`).join("、")}，卡上写明了。漏了的话加进 hide 再调一次，新卡会换掉这张。`] : []),
    ...leftWords(params.hide, shown),
  ].join("\n"));
}

/** 存下这一份，给用户发确认卡。 */
async function present(runtime: HobRuntime, assistantId: string, place: Place, snapshot: ShareSnapshot, { hidden, left, days = DAYS }: { hidden: string[]; left: { kind: string }[]; days?: number | undefined }) {
  const { messages } = snapshot, item = Boolean(snapshot.pack || snapshot.app), kept = [...new Set(left.map(({ kind }) => kind))];
  const link = runtime.channels.shareUrl("x"), reach = link ? link.local ? "local" as const : undefined : "none" as const;
  runtime.store.saveShare(assistantId, snapshot);
  await runtime.router.presentApproval({
    id: snapshot.id,
    assistantId,
    title: t("分享「{title}」", { title: snapshot.title }),
    // 聊天软件和旧版应用按普通选择卡显示，靠这几句说明
    detail: [
      ...(item ? [] : [t("共 {n} 条消息。", { n: messages.length })]),
      ...(hidden.length ? [t("已隐去：{list}", { list: hidden.join(t("、")) })] : []),
      ...(kept.length ? [t("仍包含：{list}", { list: kept.join(t("、")) })] : []),
      reach !== "none" ? item ? t("获得链接的人都可以添加，{n} 天后失效。", { n: days }) : t("获得链接的人都可以查看，{n} 天后失效。", { n: days })
        : item ? t("未开启远程访问，没有链接。请在 Hob 网页中保存文件后发送。") : t("未开启远程访问，没有链接。请在 Hob 网页中保存图片后发送。"),
      ...(reach === "local" ? [t("该链接仅限同一网络内打开。")] : []),
    ].join("\n"),
    options: [{ key: "A", label: reach !== "none" ? t("分享") : item ? t("保存为文件") : t("保存为图片") }, { key: "B", label: t("不分享") }],
    source: "router",
    status: "pending",
    createdAt: new Date().toISOString(),
    share: { ...publicShare({ ...snapshot, messages: previewOf(messages) }, `api/approvals/${snapshot.id}/share`), count: messages.length, hidden, days, ...(kept.length ? { kept } : {}), ...(reach ? { reach } : {}) },
    ...place,
  });
}

export function shareTool(runtime: HobRuntime, assistantId: string, place: Place = {}): ToolDefinition<any, any> {
  return {
    name: "share_conversation",
    label: "准备分享",
    description: "把这里对话中的一段做成网页，给没有 Hob 的人看。先不填 messages 调一次，返回最近的消息和编号；再填 title 和 messages 调一次，给用户发确认卡，卡上能看到完整内容，用户点了分享才有链接。",
    parameters: Type.Object({
      messages: Type.Optional(Type.String({ description: "要分享的消息编号，如「12-18,20」。一个网页讲一件事：把讲这件事的消息选全，别人不看前后文也能看懂；中途聊到的别的事不选，看网页的人用不上，也往往是用户自己的私事。" })),
      title: Type.Optional(Type.String({ description: "网页的标题，说这段对话做成了什么。" })),
      hide: hideParam,
      days: daysParam,
      before: Type.Optional(Type.Integer({ description: "看更早的消息时填：只列这个编号之前的" })),
    }),
    execute: async (_id, params: { messages?: string; title?: string; hide?: Hide[]; days?: number; before?: number }) => {
      const items: readonly (Item | GroupItem)[] = place.groupId ? runtime.groups.timeline(place.groupId) : runtime.router.allItems(assistantId, place.topicId ? place : undefined);
      if (!params.messages?.trim()) {
        const lines: string[] = [];
        for (let n = Math.min(items.length, params.before || items.length) - 1; n >= 0 && lines.length < LISTED; n--) {
          const parts = messagesOf(runtime, items[n]!);
          if (!parts.length) continue;
          const text = parts.map((part) => (part.image ? "[图片]" : part.card ? `[卡片] ${wordsOf(part).trim().replace(/\s+/g, " ")}` : part.text)).join("\n");
          lines.unshift(`#${n} ${parts[0]!.from === "user" ? "用户" : parts[0]!.name ?? "你"}：${text.length > LISTED_CHARS ? `${text.slice(0, LISTED_CHARS)}…` : text}`);
        }
        return lines.length ? ok(`${lines.join("\n")}\n\n编号只用来选消息，用户那边看不到。文件、提示和要填密码的卡片不能分享，没有列出来。`) : fail("这里没有能分享的消息。");
      }
      const title = params.title?.trim(), picked = parseRange(params.messages);
      if (!title) return fail("缺 title：给这个网页起个标题。");
      if (!picked) return fail("messages 写成「12-18,20」这样的编号。");
      const chosen = picked.flatMap((n) => items[n] ?? []);
      const messages = chosen.flatMap((item) => messagesOf(runtime, item));
      if (!messages.length) return fail("这些编号里没有能分享的消息。不填 messages 再调一次看编号。");
      return offer(runtime, assistantId, place, { title, at: chosen.at(-1)!.at, messages }, params);
    },
  };
}

export function shareAssistantTool(runtime: HobRuntime, assistantId: string, place: Place = {}): ToolDefinition<any, any> {
  const primary = runtime.store.assistant(assistantId)?.primary === true;
  return {
    name: "share_assistant",
    label: "准备分享助手",
    description: `把${primary ? "一个助手" : "你自己"}的职责、提示词、规则、技能和定时任务做成一份，别人用链接或 zip 文件添加到他自己的 Hob。先不填 summary 调一次，返回会带上的全部内容和编号；看完再填 summary 调一次，给用户发确认卡，用户点了才分享出去。`,
    parameters: Type.Object({
      ...(primary ? { assistantId: Type.String({ description: "分享哪个助手，填助手 id" }) } : {}),
      summary: Type.Optional(Type.String({ maxLength: 200, description: "介绍页上的一句话：它能帮人做什么，写给没用过它的人看。和这个助手的职责用同一种语言。" })),
      asks: Type.Optional(Type.Array(Type.String({ maxLength: 120 }), { maxItems: 4, description: "两三句可以直接对它说的话，让人一看就知道怎么用。换成通用的例子，不用主人自己的事。" })),
      hide: hideParam,
      leave_out: Type.Optional(Type.Array(Type.String(), { description: "不带的编号，如「rule:2」。只对主人自己有用、别人装上用不着的不带，比如写着他家设备、账号和日程的那几条。" })),
      include: Type.Optional(Type.Array(Type.String(), { description: "另外带上的编号，如「general:名字」「plugin:名字」：这个助手做事离不开的通用技能和插件。" })),
      days: daysParam,
    }),
    execute: async (_id, params: { assistantId?: string; summary?: string; asks?: string[]; hide?: Hide[]; leave_out?: string[]; include?: string[]; days?: number }) => {
      const target = runtime.store.assistant(primary ? String(params.assistantId ?? "").trim() : assistantId);
      if (!target) return fail("没有这个助手，用 show_assistant 看有哪些。");
      if (target.primary) return fail("主助手每个 Hob 都有，不能分享。能分享的是专属助手；想把这里聊的内容给别人看，用 share_conversation。");
      const parts = packParts(runtime, target), summary = params.summary?.trim();
      if (!summary) return ok(packListing(target, parts));
      const leaveOut = params.leave_out ?? [], include = params.include ?? [];
      const own = [...parts.rules, ...parts.routines, ...parts.skills].map(([id]) => id as string), more = [...parts.general, ...parts.plugins].map(([id]) => id as string);
      const wrong = [...leaveOut.filter((id) => !own.includes(id)), ...include.filter((id) => !more.includes(id))];
      if (wrong.length) return fail(`没有这些编号，卡没有发出：${wrong.join("、")}。leave_out 能填 ${own.join("、") || "（没有）"}；include 能填 ${more.join("、") || "（没有）"}。`);
      const pack = buildPack(target, parts, { summary, ...(params.asks ? { asks: params.asks.map((ask) => ask.trim()).filter(Boolean) } : {}), leaveOut, include });
      return offer(runtime, assistantId, place, { title: target.name, at: new Date().toISOString(), messages: [], pack }, params);
    },
  };
}

export function shareAppTool(runtime: HobRuntime, assistantId: string, place: Place = {}): ToolDefinition<any, any> {
  return {
    name: "share_app",
    label: "准备分享应用",
    description: "把一个应用的代码打成一份，别人用链接或 zip 文件装到他自己的 Hob。先不填 summary 调一次，返回会带上的全部文件和内容；看完再填 summary 调一次，给用户发确认卡，用户点了才分享出去。要去掉的写进 hide，只在给出去的那一份里换，用户自己的应用不变。",
    parameters: Type.Object({
      app: Type.String({ description: "应用 id，用 show_app 看" }),
      summary: Type.Optional(Type.String({ maxLength: 200, description: "介绍页上的一句话：它能做什么，写给没用过它的人看。和应用界面用同一种语言。" })),
      asks: Type.Optional(Type.Array(Type.String({ maxLength: 120 }), { maxItems: 4, description: "两三个用得上它的场合，每个一句话，让人一看就知道怎么用。" })),
      hide: Type.Optional(Type.Array(Type.Object({
        text: Type.String({ description: "代码里的原文，一字不差。一项只填一个名字、一个号码或一处地址" }),
        with: Type.Optional(Type.String({ description: "换成什么：填一个换上以后程序照样能跑、别人看了知道该改成自己的值，如「我的店」。不填就盖成黑块" })),
        what: Type.String({ description: "这是什么，用用户的语言写给他看，如「店铺地址」" }),
      }), { description: "拿到链接的人能看到全部代码，所以写在里面的用户和其他人的姓名、单位、地址、联系方式要换掉，注释和界面文字里的也算。" })),
      days: daysParam,
    }),
    execute: async (_id, params: { app: string; summary?: string; asks?: string[]; hide?: Hide[]; days?: number }) => {
      const rec = runtime.apps.manageable(assistantId).find((one) => one.id === params.app.trim());
      if (!rec) return fail("没有这个应用，或者它不归你管。用 show_app 看有哪些。");
      try {
        const summary = params.summary?.trim(), packed = (await packApp(runtime, rec, summary)).zip;
        if (!summary) return ok(appListing(packed));
        const hiding = hider(params, appTexts(packed).map(({ title, text }) => `${title}\n${text}`).join("\n"));
        if ("error" in hiding) return fail(hiding.error);
        const { hidden, cover } = hiding, zip = params.hide?.length ? coverApp(packed, cover) : packed;
        const asks = params.asks?.map((ask) => ask.trim()).filter(Boolean) ?? [], item = appItem(zip, asks), texts = appTexts(zip);
        const secret = await findSecret(runtime.home, [...asks, ...texts.map(({ text }) => text)].join("\n"));
        if (secret) return fail(`代码里有密钥或密码（${secret}），卡没有发出。改成 app.json 的 config 里声明的配置项、给用户自己的应用填好值，再分享。`);
        const left = [...texts.filter(({ title }) => isOwnText(title)), { title: "asks", text: asks.join("\n") }].flatMap(({ title, text }) => personalInfo(text).map((found) => ({ ...found, file: title })));
        const snapshot: ShareSnapshot = { id: newId("q-"), title: item.name, at: new Date().toISOString(), messages: [], app: item };
        saveSharedApp(runtime, snapshot.id, zip);
        await present(runtime, assistantId, place, snapshot, { hidden, left, days: params.days });
        return ok([`确认卡已发给用户${hidden.length ? `，已隐去${hidden.join("、")}` : ""}。用户选完会告诉你结果。`,
          ...(left.length ? [`代码里还有${left.slice(0, 10).map(({ kind, text, file }) => `${kind}（${file}：${text}）`).join("、")}，卡上写明了。是用户自己的就加进 hide 再调一次，新卡会换掉这张。`] : []),
          ...leftWords(params.hide, [...asks, ...texts.map(({ text }) => text)].join("\n"))].join("\n"));
      } catch (error) { return fail(error instanceof Error ? error.message : String(error)); }
    },
  };
}

/** 分享链接 → 取那一份的地址。只从链接里拿域名和两段编号，别的路径不认。 */
function packUrl(link: string): string | undefined {
  const url = URL.parse(link.trim());
  if (!url || !/^https?:$/.test(url.protocol) || !url.pathname.endsWith("/share.html")) return undefined;
  const id = url.searchParams.get("id") ?? "", user = url.searchParams.get("u");
  if (!/^q-[a-z0-9]+\.[\w-]+$/i.test(id) || (user && !/^[\w-]+$/.test(user))) return undefined;
  return `${url.origin}${url.pathname.slice(0, -"share.html".length)}${user ? `u/${user}/` : ""}api/shares/${id}/pack`;
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => { throw new Error(t("无法打开该链接，对方的 Hob 可能离线或仅限同一网络内访问。可请对方发送 zip 文件。")); });
  if (response.status === 404) throw new Error(t("该链接已失效，或分享的是对话。"));
  if (!response.ok || !response.body) throw new Error(t("无法获取分享的内容（HTTP {status}）。", { status: response.status }));
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error(t("分享的内容超过 20 MB，无法添加。"));
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** 收到一个链接或 zip：助手出草稿卡，应用出安装卡，用户点了才装。 */
export async function receiveShared(runtime: HobRuntime, assistantId: string, from: string | Buffer, place: Place = {}): Promise<{ name: string; item: SharedItem }> {
  const url = typeof from === "string" ? packUrl(from) : undefined;
  if (typeof from === "string" && !url) throw new Error(t("这不是 Hob 的分享链接，请提供完整链接。"));
  const zip = typeof from === "string" ? await download(url!) : from, entries = readZip(zip, { maxFileBytes: MAX_BYTES, maxTotalBytes: MAX_BYTES });
  if (!isAssistantZip(entries)) return receiveApp(runtime, assistantId, zip, place).then(({ appName, shared }) => ({ name: appName, item: shared! }));
  const draft = await receiveAssistant(runtime, assistantId, entries, place.topicId);
  return { name: draft.name, item: draft.shared!.item };
}

export function addSharedTool(runtime: HobRuntime, assistantId: string, place: Place = {}): ToolDefinition<any, any> {
  return {
    name: "add_shared",
    label: "添加分享的助手或应用",
    description: "用户发来别人分享的助手或应用时用，链接或 zip 文件都行：在对话里出一张卡，用户点了才装上。",
    parameters: Type.Object({ from: Type.String({ description: "整条分享链接，或者 zip 文件的路径" }) }),
    execute: async (_id, params: { from: string }) => {
      const from = params.from.trim();
      try {
        const file = /^https?:/i.test(from) ? undefined : lookupFile(runtime.home, from);
        if (file && !file.ok) return fail("读不到这个文件：填用户发来的 zip 的完整路径。");
        const { name, item } = await receiveShared(runtime, assistantId, file?.ok ? readFileSync(file.info.path) : from, place);
        if (item.kind === "app") return ok(`安装卡已经发出：「${name}」，${item.summary}用户点「安装」就装好，结果会告诉你。`);
        const names = (kind: string) => item.parts.filter((part) => part.kind === kind).flatMap((part) => part.names), plugins = names("plugin");
        return ok([`助手卡已经发出：「${name}」，${names("rules").length} 条规则、${names("skill").length} 个技能、${names("routine").length} 个定时任务。用户点「添加」就装好。`,
          ...(plugins.length ? [`它要用到插件：${plugins.join("、")}。装好以后看看有没有这些插件，没有就帮用户找。`] : [])].join("\n"));
      } catch (error) { return fail(error instanceof Error ? error.message : String(error)); }
    },
  };
}

/** 缩略图只画得下开头几条。 */
function previewOf(messages: SharedMessage[]): SharedMessage[] {
  let size = 0;
  return messages.slice(0, 6).filter((message, index) => { const before = size; size += wordsOf(message).length; return index === 0 || before < 800; });
}

/** 给出去的样子：图片换成地址，别的字段不带。 */
function publicShare({ title, at, messages, pack, app }: Omit<ShareSnapshot, "id">, base: string): SharedConversation {
  let n = 0;
  return { title, at, ...(pack ? { item: packItem(pack) } : app ? { item: app } : {}), messages: messages.map((message) => (message.image ? { ...message, image: `${base}/images/${n++}` } : message)) };
}

/** 卡片的主人看完整内容，没分享之前也能看。 */
export function ownShare(runtime: HobRuntime, id: string): SharedConversation | undefined {
  const snapshot = runtime.store.approval(id)?.share && runtime.store.share(id);
  return snapshot ? { ...publicShare(snapshot, `api/approvals/${id}/share`), ...(snapshot.pack ? { full: packFull(snapshot.pack) } : snapshot.app ? { full: appTexts(readSharedApp(runtime, id)) } : {}) } : undefined;
}

/** 链接对应的那一份；地址不对、过期、收回、对话已经删掉的都没有。 */
function openSnapshot(runtime: HobRuntime, token: string, now: number): ShareSnapshot | undefined {
  const [id = "", secret = ""] = token.split(".");
  const snapshot = runtime.store.share(id), approval = runtime.store.approval(id);
  if (!snapshot?.secret || !approval) return undefined;
  const expected = Buffer.from(snapshot.secret), given = Buffer.from(secret);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
  if (now > Date.parse(snapshot.until!)) return undefined;
  const { groupId, topicId } = placeOf(approval), { store } = runtime;
  return store.assistant(approval.assistantId) && (!groupId || store.group(groupId)) && (!topicId || store.assistantTopicById(topicId)) ? snapshot : undefined;
}

export function openShare(runtime: HobRuntime, token: string, now = Date.now()): SharedConversation | undefined {
  const snapshot = openSnapshot(runtime, token, now);
  return snapshot && publicShare(snapshot, `api/shares/${token}`);
}

/** 助手、应用的 zip；by 是链接里的那段，或者卡片主人用的 id。 */
export function sharePack(runtime: HobRuntime, by: { token: string } | { id: string }): { name: string; zip: Buffer } | undefined {
  const snapshot = "token" in by ? openSnapshot(runtime, by.token, Date.now()) : runtime.store.approval(by.id)?.share ? runtime.store.share(by.id) : undefined;
  if (snapshot?.app) return { name: snapshot.title, zip: readSharedApp(runtime, snapshot.id) };
  return snapshot?.pack && { name: snapshot.pack.name, zip: packZip(snapshot.pack) };
}

/** 第几张图在哪个文件；by 是链接里的那段，或者卡片主人用的 id。 */
export function shareImage(runtime: HobRuntime, by: { token: string } | { id: string }, n: number): { path: string; mime: string } | undefined {
  const snapshot = "token" in by ? openSnapshot(runtime, by.token, Date.now()) : runtime.store.share(by.id);
  const path = snapshot?.messages.flatMap((message) => message.image ?? [])[n];
  // ponytail: 图片用原文件，原图删了这一处就空着；要保证一直能看再改成复制一份
  const found = path ? lookupFile(runtime.home, path) : undefined;
  return found?.ok && found.info.kind === "image" && found.info.mime !== "image/svg+xml" ? { path: found.info.path, mime: found.info.mime } : undefined;
}

export async function answerShare(runtime: HobRuntime, approval: Approval, key: ApprovalOption["key"] | undefined): Promise<{ status: number; body: Record<string, unknown> }> {
  if (key !== "A" && key !== "B" && key !== "C") return { status: 400, body: { error: "没有这个选项" } };
  const { store } = runtime, snapshot = store.share(approval.id), share = approval.share!;
  if (key !== "B" && !snapshot) return { status: 410, body: { error: t("分享的内容已不存在，请重新准备。") } };
  const secret = randomBytes(16).toString("base64url");
  const item = Boolean(snapshot?.pack || snapshot?.app);
  // C 是网页上「保存图片」「保存文件」：内容网页已经存下了，这里只记下来
  const link = key === "A" ? runtime.channels.shareUrl(`${approval.id}.${secret}`) : undefined, url = link?.url;
  const answeredAt = new Date().toISOString();
  if (url) store.saveShare(approval.assistantId, { ...snapshot!, secret, until: new Date(Date.parse(answeredAt) + share.days * 86400000).toISOString() });
  else if (key === "B") { store.deleteShare(approval.id); dropSharedApp(runtime, approval.id); }
  const answered: Approval = { ...approval, status: "answered", chosen: key, answeredAt, share: { ...share, ...(url ? { url } : key !== "B" ? { file: true as const } : {}) } };
  store.saveApproval(answered);
  if (answered.groupId) runtime.groups.publish(answered.groupId);
  const delegationId = resumeApprovalDelegation(runtime, approval);
  runtime.bus.emit({ type: "approval", approval: answered });
  const reply = key === "B" ? `用户没有分享「${share.title}」，没有生成链接。`
    : url ? `用户分享了「${share.title}」。链接：${url}（${share.days} 天后失效；网页的卡片上可以复制和收回${link!.local ? "；这是内网地址，只有同一个网络里的人能打开，开启远程访问以后再分享就能在外面打开" : ""}）`
    : `用户把「${share.title}」存成了${item ? " zip 文件，发给别人就能添加" : "图片"}，没有链接。${share.reach ? "这台 Hob 没有开启远程访问，开启以后再分享，外面的人就能用链接打开。" : ""}`;
  await deliverApprovalAnswer(runtime, approval, answered, reply, delegationId ? { delegationId } : {});
  return { status: 200, body: { approval: answered } };
}

/** 收回：内容删掉，链接马上打不开。 */
export function revokeShare(runtime: HobRuntime, id: string): Approval | undefined {
  const approval = runtime.store.approval(id);
  if (!approval?.share?.url) return undefined;
  const { url: _gone, ...share } = approval.share;
  const revoked: Approval = { ...approval, share: { ...share, revoked: true } };
  runtime.store.deleteShare(id);
  dropSharedApp(runtime, id);
  runtime.store.saveApproval(revoked);
  if (revoked.groupId) runtime.groups.publish(revoked.groupId);
  runtime.bus.emit({ type: "approval", approval: revoked });
  return revoked;
}
