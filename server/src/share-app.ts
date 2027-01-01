// 分享应用：打成「导出成 zip」的那一份，链接和 zip 给出去的是同一个文件（<HOB_HOME>/shares/<卡片 id>.zip）。
// 收到的人看到一张安装卡，点「安装」才解开。应用里的数据和填过的配置不带。
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getMimeType } from "hono/utils/mime";
import { appIconTint, DEFAULT_APP_ICON } from "../../shared/app-icons.ts";
import { t } from "../../shared/i18n.ts";
import type { AppInstallCardSpec, AppSummary, CardRecord, Place, SharedItem } from "../../shared/types.ts";
import { buildInstallSummaryCard } from "./app-cards.ts";
import { publicFieldView } from "./app-env.ts";
import { parseAppManifest, type AppManifest } from "./app-manifest.ts";
import { checkMinHobVersion } from "./app-market.ts";
import { detectUploadZipKind, installLocalApp, removeStagedAppUpload, stageAppUpload } from "./app-zip.ts";

import { newId } from "./ids.ts";
import { placeFields } from "./place.ts";
import type { HobRuntime } from "./runtime.ts";
import { buildZip, readZip, type ZipEntry } from "./zip.ts";

const LIMITS = { maxFileBytes: 20 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024 };
const appFile = (home: string, id: string) => join(home, "shares", `${id}.zip`);

export const readSharedApp = (runtime: HobRuntime, id: string): Buffer => readFileSync(appFile(runtime.home, id));
export const dropSharedApp = (runtime: HobRuntime, id: string): void => rmSync(appFile(runtime.home, id), { force: true });

/** 存一份；顺手清掉已经用不着的：过期的、没分享成的、收到了没装的。 */
export function saveSharedApp(runtime: HobRuntime, id: string, zip: Buffer): void {
  const { store } = runtime, dir = join(runtime.home, "shares");
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    const old = name.slice(0, -4), share = store.share(old);
    const used = share ? store.approval(old)?.status !== "expired" && !(share.until && Date.parse(share.until) < Date.now()) : store.card(old)?.status === "open";
    if (!used) dropSharedApp(runtime, old);
  }
  writeFileSync(appFile(runtime.home, id), zip, { mode: 0o600 });
}

function manifestOf(entries: ZipEntry[]): { manifest: AppManifest; root: string } {
  const found = detectUploadZipKind(entries);
  if (found.kind !== "app") throw new Error(t("该文件不是 Hob 分享的助手或应用。"));
  return { root: found.root, manifest: parseAppManifest(JSON.parse(entries.find(({ name }) => name === `${found.root}app.json`)!.data.toString("utf8"))) };
}

/** 介绍页上写的那些。 */
export function appItem(zip: Buffer, asks: string[] = []): SharedItem {
  const entries = readZip(zip, LIMITS), { manifest, root } = manifestOf(entries);
  const icon = manifest.icon && entries.find(({ name }) => name === root + manifest.icon)?.data;
  const needed = Object.entries(manifest.config ?? {}).filter(([, field]) => field.required && field.default === undefined).map(([key, field]) => field.title?.trim() || key);
  return {
    kind: "app", name: manifest.name, summary: manifest.description, ...(asks.length ? { asks } : {}),
    // ponytail: 图标写进卡片里随它一起送；大图会拖慢对话，超过 200 KB 的先用通用图标
    icon: icon && icon.length <= 200 * 1024 ? { kind: "image", url: `data:${getMimeType(manifest.icon!) ?? "image/png"};base64,${icon.toString("base64")}` } : { kind: "preset", name: DEFAULT_APP_ICON, color: appIconTint(manifest.id) },
    parts: [...(needed.length ? [{ kind: "config" as const, names: needed }] : []), { kind: "data", names: [] }],
  };
}

/** 里面每一份文字的全文：给分享的人确认前看，也拿它查个人信息。图片这些不是文字的不列。 */
export const appTexts = (zip: Buffer): { title: string; text: string }[] =>
  readZip(zip, LIMITS).filter(({ data }) => !data.includes(0)).map(({ name, data }) => ({ title: name, text: data.toString("utf8") }));

/** 把要隐去的换掉，文件名和引用它的地方一起换，对得上。 */
export const coverApp = (zip: Buffer, cover: (text: string) => string): Buffer =>
  buildZip(readZip(zip, LIMITS).map(({ name, data }) => ({ name: cover(name), data: data.includes(0) ? data : Buffer.from(cover(data.toString("utf8"))) })));

/** 别人写的库和许可证里的邮箱、长数字不是用户的。 */
export const isOwnText = (name: string): boolean => !/(^|\/)(licen[cs]e|copying|notice|authors)(\.\w+)?$|\.min\.\w+$|lock(\.json|\.yaml|b)?$|\.svg$/i.test(name);

/** 先给助手看一遍会分享出去的全部内容。 */
export function appListing(zip: Buffer): string {
  const { manifest } = manifestOf(readZip(zip, LIMITS)), texts = new Map(appTexts(zip).map(({ title, text }) => [title, text]));
  let room = 60_000;
  const config = Object.entries(manifest.config ?? {}).map(([key, field]) => `${field.title?.trim() || key}（${key}${field.required ? "，必填" : ""}）`);
  return [
    `# ${manifest.name}（${manifest.id}）\n${manifest.description}`,
    `启动命令：${manifest.run ?? "没有，是静态网页"}${manifest.setup ? `\n准备命令：${manifest.setup}` : ""}\n安装时让对方填的配置：${config.join("、") || "没有"}`,
    ...readZip(zip, LIMITS).map(({ name, data }) => {
      const text = texts.get(name);
      if (text === undefined || !isOwnText(name) || text.split("\n").some((line) => line.length > 2000)) return `## ${name}（${Math.ceil(data.length / 1024)} KB，没有列出）`;
      room -= text.length;
      return `## ${name}\n${room >= 0 ? text : `（内容较长没有列出，共 ${text.length} 字，分享前到应用目录里看一遍）`}`;
    }),
    "应用存下的数据、填过的配置和密钥都不会带上。",
  ].join("\n\n");
}

/** 收到一个应用：存下来，在这段对话里出一张安装卡。 */
export async function receiveApp(runtime: HobRuntime, assistantId: string, zip: Buffer, place?: Place): Promise<AppInstallCardSpec> {
  const entries = readZip(zip, LIMITS), { manifest } = manifestOf(entries), assistant = runtime.store.assistant(assistantId)!;
  checkMinHobVersion(manifest);
  // 解开核对一遍再删掉：装不上的现在就说，不等用户点了安装才报错
  removeStagedAppUpload(runtime, stageAppUpload(runtime, entries, "").id);
  if (runtime.apps.list(assistantId).some((rec) => rec.id === manifest.id || rec.source?.appId === manifest.id)) throw new Error(t("「{name}」已安装，无需重复添加。", { name: manifest.name }));
  const spec: AppInstallCardSpec = {
    shared: appItem(zip),
    appId: manifest.id, appName: manifest.name, description: manifest.description, version: manifest.version, license: manifest.license,
    sourceId: "local", sourceName: t("他人分享"), sourceUrl: "", official: false,
    assistantId, assistantName: assistant.name, web: manifest.web, autostart: manifest.autostart,
    ...(manifest.run ? { run: manifest.run } : {}), ...(manifest.setup ? { setup: manifest.setup } : {}),
    fields: Object.entries(manifest.config ?? {}).map(([key, field]) => ({ key, field: publicFieldView(field) })).sort((a, b) => Number(b.field.required ?? false) - Number(a.field.required ?? false)),
    defaultStart: true,
  };
  const record: CardRecord = { id: newId("c-"), owner: { type: "assistant", assistantId }, appInstall: spec, ...placeFields(place), card: buildInstallSummaryCard(spec), status: "open", createdAt: new Date().toISOString() };
  saveSharedApp(runtime, record.id, zip);
  await runtime.router.addCard(assistantId, record, place);
  return spec;
}

/** 卡片上的应用现在还在不在。 */
export const sharedAppManifest = (runtime: HobRuntime, cardId: string): AppManifest => manifestOf(readZip(readSharedApp(runtime, cardId), LIMITS)).manifest;

export async function installSharedApp(runtime: HobRuntime, cardId: string, options: { assistantId: string; values: Record<string, unknown>; start: boolean; place?: Place }): Promise<{ app: AppSummary; error?: string }> {
  const staged = stageAppUpload(runtime, readZip(readSharedApp(runtime, cardId), LIMITS), "");
  try { return await installLocalApp(runtime, { id: staged.id, ...options }); }
  finally { removeStagedAppUpload(runtime, staged.id); }
}
