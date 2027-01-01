// 分享助手：把一个助手的说明、规则、技能和定时任务打成一份（assistant.json，放在 zip 里），
// 链接和 zip 给出去的是同一份。收到的人看到一张助手草稿卡，点「创建」才装。
// 记忆、对话、文件、账号、电脑和聊天线路都不带。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { cronToChinese } from "../../shared/cron-text.ts";
import { faceById } from "../../shared/faces.ts";
import { currentLocale, t } from "../../shared/i18n.ts";
import { parseSprite, validateCustomProp } from "../../shared/sprites.ts";
import type { AssistantSkill } from "../../shared/skills.ts";
import type { Assistant, Draft, SharedItem } from "../../shared/types.ts";
import { validateAssistantDraft } from "./actions.ts";
import { assistantSkillsDir, saveSkill, usableAssistantSkills } from "./assistant-skills.ts";
import { clampDuty } from "./text.ts";
import { newId } from "./ids.ts";
import type { HobRuntime } from "./runtime.ts";
import { generalSkills } from "./skills.ts";
import { buildZip, readZip } from "./zip.ts";

const FILE = "assistant.json";
const LIMITS = { maxFileBytes: 20 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024 };
const words = (maxLength: number) => Type.String({ maxLength });

/** zip 里的那一份。别人给的文件也按它核对，不合的整份不收。 */
const Pack = Type.Object({
  format: Type.Literal(1),
  name: Type.String({ minLength: 1, maxLength: 60 }),
  summary: words(1000),
  duty: words(100),
  dutyLong: words(10_000),
  instructions: Type.Optional(words(100_000)),
  topics: Type.Optional(Type.Boolean()),
  sprite: words(60),
  /** 自己画的头像 */
  face: Type.Optional(Type.Object({ name: words(100), emblem: Type.Optional(words(500)), flame: Type.Optional(Type.Any()) })),
  asks: Type.Array(words(500), { maxItems: 10 }),
  rules: Type.Array(words(5000), { maxItems: 200 }),
  routines: Type.Array(Type.Object({
    name: words(200),
    instruction: words(50_000),
    schedules: Type.Array(words(100), { minItems: 1, maxItems: 20 }),
    check: Type.Optional(Type.Object({ script: words(100_000), then: Type.Union([Type.Literal("notify"), Type.Literal("job")]) })),
  }), { maxItems: 50 }),
  skills: Type.Array(Type.Object({
    slug: words(100), title: words(200), description: words(2000), content: words(50_000),
    files: Type.Array(Type.Object({ path: words(300), content: words(300_000) }), { maxItems: 20 }),
  }), { maxItems: 100 }),
  plugins: Type.Array(Type.Object({ id: words(100), name: words(200) }), { maxItems: 50 }),
});
export type AssistantPack = Static<typeof Pack>;

/** 技能目录里的一份；带不走的文件（图片、字体这些不是文字的）写在 skipped 里。 */
function packSkill(skill: AssistantSkill): { skill: AssistantPack["skills"][number]; skipped: string[] } {
  const dir = dirname(skill.path), skipped: string[] = [], files: { path: string; content: string }[] = [];
  const walk = (path: string) => {
    for (const entry of readdirSync(join(dir, path), { withFileTypes: true })) {
      const at = path ? `${path}/${entry.name}` : entry.name;
      if (entry.name.startsWith(".") || at === "SKILL.md") continue;
      if (entry.isDirectory()) { walk(at); continue; }
      const data = entry.isFile() && /^(scripts|references)\//.test(at) ? readFileSync(join(dir, at)) : undefined;
      if (!data || data.includes(0) || data.length > 200 * 1024 || files.length >= 20) skipped.push(`${skill.name}/${at}`);
      else files.push({ path: at, content: data.toString("utf8") });
    }
  };
  walk("");
  const slug = skill.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return {
    skill: {
      slug: slug.length > 1 ? slug : newId("skill-"),
      title: skill.title, description: [...skill.description].slice(0, 120).join(""),
      content: parseFrontmatter(readFileSync(skill.path, "utf8")).body.trim(), files,
    },
    skipped,
  };
}

/** 一个助手能分享出去的全部内容；每样带一个编号，助手用它说哪些不带、哪些另外带上。 */
export function packParts(runtime: HobRuntime, assistant: Assistant) {
  const { store } = runtime, skipped: string[] = [];
  const skills = (list: AssistantSkill[], prefix: string) => list.map((skill) => {
    const packed = packSkill(skill);
    skipped.push(...packed.skipped);
    return [`${prefix}:${skill.name}`, packed.skill] as const;
  });
  // 只在某一天跑的、停掉的、要在某台电脑上检查的不带：别人装上时已经过期或用不着
  const routines = store.routines().filter((one) => one.assistantId === assistant.id && !one.groupId && !one.topicId && one.active && !one.once && !one.check?.computer && one.schedules.every((at) => !/^\d{4}-/.test(at)));
  const plugins = runtime.plugins.store.list().filter((plugin) => plugin.enabled && (!plugin.assistants || plugin.assistants.includes(assistant.id)));
  return {
    rules: store.rules(assistant.id).map((rule, i) => [`rule:${i + 1}`, rule.text] as const),
    routines: routines.map((one, i) => [`routine:${i + 1}`, {
      name: one.name, instruction: one.instruction, schedules: one.schedules,
      ...(one.check ? { check: { script: one.check.script, then: one.check.then } } : {}),
    }] as const),
    skills: skills(usableAssistantSkills(runtime.home, assistant.id), "skill"),
    /** 大家共用的技能和插件：这个助手用到的才带，由它自己说 */
    general: skills(generalSkills(runtime.home, runtime.settings.settings.skills?.disabled).filter((skill) => skill.enabled), "general"),
    plugins: plugins.map(({ id }) => {
      let name: unknown;
      try { name = runtime.plugins.store.files(id).manifest.displayName; } catch { /* 读不出来就用 id */ }
      return [`plugin:${id}`, { id, name: typeof name === "string" && name ? name : id }] as const;
    }),
    skipped,
  };
}

/** 先给助手看一遍会分享出去的全部内容：不看就不知道哪里写着主人的私事。 */
export function packListing(assistant: Assistant, parts: ReturnType<typeof packParts>): string {
  const section = (title: string, lines: string[]) => (lines.length ? [`## ${title}`, ...lines] : []);
  let room = 60_000;
  const skillText = ([id, skill]: (typeof parts.skills)[number]) => {
    const text = [skill.content, ...skill.files.map((file) => `--- ${file.path}\n${file.content}`)].join("\n");
    room -= text.length;
    return `### ${id}「${skill.title}」\n${skill.description}\n${room >= 0 ? text : `（内容较长没有列出，共 ${text.length} 字。分享前用 read 看一遍 skills/${id.split(":")[1]} 目录）`}`;
  };
  return [
    `# ${assistant.name}`,
    `职责：${assistant.duty}\n${assistant.dutyLong ?? ""}`,
    ...section("补充提示词", assistant.instructions ? [assistant.instructions] : []),
    ...section("规则", parts.rules.map(([id, text]) => `- ${id} ${text}`)),
    ...section("定时任务", parts.routines.map(([id, one]) => `- ${id}「${one.name}」${one.schedules.join("、")}：${one.instruction}${one.check ? `\n  检查脚本：\n${one.check.script}` : ""}`)),
    ...section("自己的技能", parts.skills.map(skillText)),
    ...section("默认不带，用得到的写进 include", [
      ...parts.general.map(([id, skill]) => `- ${id}「${skill.title}」${skill.description}`),
      ...parts.plugins.map(([id, plugin]) => `- ${id}「${plugin.name}」只写明需要它，对方自己安装和登录`),
    ]),
    ...(parts.skipped.length ? [`带不走的技能附件：${parts.skipped.join("、")}`] : []),
    "记忆、对话、文件、账号、连接的电脑和聊天线路都不会带上。",
  ].join("\n\n");
}

export function buildPack(assistant: Assistant, parts: ReturnType<typeof packParts>, input: { summary: string; asks?: string[]; leaveOut: string[]; include: string[] }): AssistantPack {
  const keep = <T,>(list: readonly (readonly [string, T])[]) => list.filter(([id]) => !input.leaveOut.includes(id)).map(([, value]) => value);
  const add = <T,>(list: readonly (readonly [string, T])[]) => list.filter(([id]) => input.include.includes(id)).map(([, value]) => value);
  const face = faceById(parseSprite(assistant.sprite)?.face);
  return {
    format: 1,
    name: assistant.name, summary: input.summary, duty: assistant.duty, dutyLong: assistant.dutyLong ?? "",
    ...(assistant.instructions ? { instructions: assistant.instructions } : {}),
    ...(assistant.topics ? { topics: true } : {}),
    sprite: assistant.sprite,
    ...(face && !face.preset ? { face: { name: face.name, ...(face.emblem ? { emblem: face.emblem } : {}), ...(face.flame ? { flame: face.flame } : {}) } } : {}),
    asks: input.asks ?? [],
    rules: keep(parts.rules), routines: keep(parts.routines),
    skills: [...keep(parts.skills), ...add(parts.general)],
    plugins: add(parts.plugins),
  };
}

/** 介绍页上写的那些：只写有什么，技能和提示词的全文不在网页上列。 */
export function packItem(pack: AssistantPack): SharedItem {
  const face = parseSprite(pack.sprite);
  return {
    kind: "assistant", name: pack.name, summary: pack.summary, sprite: pack.sprite, asks: pack.asks,
    ...(pack.face && face ? { face: { id: face.face, preset: false, name: pack.face.name, ...(pack.face.flame ? { flame: pack.face.flame } : {}) } } : {}),
    parts: [
      ...(pack.rules.length ? [{ kind: "rules" as const, names: pack.rules }] : []),
      ...(pack.skills.length ? [{ kind: "skill" as const, names: pack.skills.map((skill) => skill.title) }] : []),
      ...pack.routines.map((one) => ({ kind: "routine" as const, names: [one.name], schedules: one.schedules })),
      ...(pack.plugins.length ? [{ kind: "plugin" as const, names: pack.plugins.map((plugin) => plugin.name) }] : []),
    ],
  };
}

/** 分享的人确认前能看到的全文。 */
export function packFull(pack: AssistantPack): { title: string; text: string }[] {
  return [
    { title: t("职责"), text: pack.dutyLong || pack.duty },
    ...(pack.instructions ? [{ title: t("补充提示词"), text: pack.instructions }] : []),
    ...(pack.rules.length ? [{ title: t("规则"), text: pack.rules.join("\n") }] : []),
    ...pack.routines.map((one) => ({ title: one.name, text: [one.instruction, ...(one.check ? [one.check.script] : [])].join("\n\n") })),
    ...pack.skills.flatMap((skill) => [{ title: skill.title, text: `${skill.description}\n\n${skill.content}` }, ...skill.files.map((file) => ({ title: file.path, text: file.content }))]),
  ];
}

export const packZip = (pack: AssistantPack): Buffer => buildZip([{ name: FILE, data: Buffer.from(`${JSON.stringify(pack, null, 2)}\n`) }]);

function readPack(zip: Buffer): AssistantPack {
  // 有的电脑解开看过再压回去，外面会多一层文件夹
  const file = readZip(zip, LIMITS).find(({ name }) => name === FILE || (name.endsWith(`/${FILE}`) && name.split("/").length === 2 && !name.startsWith("__MACOSX")));
  if (!file) throw new Error(t("该文件不是 Hob 分享的助手。"));
  let value: unknown;
  try { value = JSON.parse(file.data.toString("utf8")); } catch { throw new Error(t("分享的内容已损坏，请对方重新分享。")); }
  if ((value as { format?: unknown } | null)?.format !== 1) throw new Error(t("该助手来自更新版本的 Hob，请更新后再添加。"));
  if (!Check(Pack, value)) throw new Error(t("分享的内容已损坏，请对方重新分享。"));
  return value;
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
  if (response.status === 404) throw new Error(t("该链接已失效，或分享的不是助手。"));
  if (!response.ok || !response.body) throw new Error(t("无法获取分享的内容（HTTP {status}）。", { status: response.status }));
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > LIMITS.maxTotalBytes) throw new Error(t("分享的内容超过 20 MB，无法添加。"));
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** 收到一个链接或 zip：在这段对话里出一张助手草稿卡，用户点「创建」才装。 */
export async function receiveAssistant(runtime: HobRuntime, assistantId: string, from: string | Buffer, topicId?: string): Promise<Draft> {
  const url = typeof from === "string" ? packUrl(from) : undefined;
  if (typeof from === "string" && !url) throw new Error(t("这不是 Hob 的分享链接，请提供完整链接。"));
  const pack = readPack(typeof from === "string" ? await download(url!) : from);
  const taken = (name: string) => [...runtime.store.assistants(), ...runtime.store.archivedAssistants()].some((one) => one.name.trim().toLowerCase() === name.toLowerCase());
  let name = pack.name.trim();
  for (let n = 2; taken(name); n++) name = `${pack.name.trim()} ${n}`;
  const routines = pack.routines.map((one) => ({ name: one.name, instruction: one.instruction, schedule: one.schedules[0]!, schedules: one.schedules, ...(one.check ? { check: one.check } : {}) }));
  const checked = validateAssistantDraft(runtime, { name, routines });
  if (!checked.ok) throw new Error(checked.error);
  const given = parseSprite(pack.sprite), flame = typeof pack.face?.flame === "string" ? pack.face.flame as never : pack.face?.flame ? validateCustomProp(pack.face.flame) : undefined;
  const face = pack.face ? runtime.faces.create({ name: pack.face.name || name, ...(pack.face.emblem ? { emblem: pack.face.emblem } : {}), ...(typeof flame === "string" ? { flame } : flame?.ok ? { flame: flame.prop } : {}), createdBy: assistantId }) : undefined;
  if (face) runtime.bus.emit({ type: "faces", faces: [...runtime.faces.list()] });
  const color = given?.color ?? "orange", now = new Date().toISOString();
  const draft: Draft = {
    id: newId("d-"), assistantId, status: "pending", name,
    sprite: face ? `${face.id}:${color}` : given && given.face !== "hob" && faceById(given.face) ? pack.sprite : "page",
    duty: clampDuty(pack.duty), dutyLong: pack.dutyLong || pack.summary,
    ...(pack.instructions ? { instructions: pack.instructions } : {}),
    ...(pack.topics ? { topics: true } : {}),
    routines, routinesText: routines.map((one) => `${one.name} · ${one.schedules.map((at) => cronToChinese(at, currentLocale())).join("、")}`).join("、"),
    askFirst: [],
    shared: { rules: pack.rules, skills: pack.skills.map((skill) => skill.title), plugins: pack.plugins.map((plugin) => plugin.name), ...(pack.routines.some((one) => one.check) || pack.skills.some((skill) => skill.files.some((file) => file.path.startsWith("scripts/"))) ? { scripts: true } : {}) },
    createdAt: now,
  };
  // 技能的全文另存一份，卡片上只带名字；建好或不要了就删
  runtime.store.saveShare(assistantId, { id: draft.id, title: name, at: now, messages: [], pack });
  runtime.store.saveDraft(draft);
  await runtime.router.addItem(assistantId, { kind: "draft", draftId: draft.id }, topicId ? { topicId } : undefined);
  runtime.bus.emit({ type: "draft", draft });
  return draft;
}

/** 草稿建成助手时把规则和技能也放进去；装不上的写清是哪一份。 */
export function installPack(runtime: HobRuntime, draft: Draft, assistantId: string): string[] {
  const pack = runtime.store.share(draft.id)?.pack, failed: string[] = [], dir = assistantSkillsDir(runtime.home, assistantId), changedAt = new Date().toISOString();
  if (!pack) return [t("规则和技能未添加：分享的内容已不存在，请重新添加。")];
  runtime.store.saveRules(assistantId, pack.rules.map((text) => ({ id: newId("r-"), text, changedAt })));
  for (const { slug, ...skill } of pack.skills) {
    try { if (existsSync(join(dir, slug))) throw new Error(t("名称重复")); saveSkill(dir, { name: slug, ...skill }); }
    catch (error) { failed.push(t("技能「{name}」未添加：{error}", { name: skill.title, error: error instanceof Error ? error.message : String(error) })); }
  }
  runtime.store.deleteShare(draft.id);
  return failed;
}
