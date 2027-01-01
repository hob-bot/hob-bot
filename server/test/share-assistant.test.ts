// 分享助手：给出去的那一份不带私人内容和密钥；另一台 Hob 用链接或 zip 收到后先出草稿卡，创建了才有规则、技能和定时。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { Approval, SharedConversation } from "../../shared/types.ts";
import { answerApproval, createFromDraft } from "../src/actions.ts";
import { assistantSkillsDir, listAssistantSkills, saveSkill } from "../src/assistant-skills.ts";
import { publicRoute } from "../src/gateway.ts";
import { createApp } from "../src/http.ts";
import { addSharedTool, shareAssistantTool } from "../src/share.ts";
import { receiveAssistant } from "../src/share-assistant.ts";
import { buildZip } from "../src/zip.ts";
import { makeHob } from "./helpers.ts";

type Result = { content: { text: string }[]; isError?: boolean };
const run = async (tool: { execute: (...args: never[]) => unknown }, params: unknown) => {
  const result = await tool.execute(...["call", params] as never[]) as Result;
  return { text: result.content[0]!.text, failed: Boolean(result.isError) };
};

function sharer() {
  const hob = makeHob({}, { memory: "off" }), { runtime } = hob, { store } = runtime, now = new Date().toISOString();
  runtime.channels.setPublicUrl("https://hob.example.com");
  const face = runtime.faces.create({ name: "花盆", flame: "book" });
  store.saveAssistant({ id: "a-garden", name: "园丁", duty: "阳台种菜", dutyLong: "照看阳台的菜，提醒浇水。", instructions: "主人住在杏花里 12 号，朝南。说话简短。", sprite: `${face.id}:green`, primary: false, pinned: false, hidden: false, notify: true, createdAt: now } as never);
  store.saveRules("a-garden", [{ id: "r-1", text: "下雨天不提醒浇水。", changedAt: now }, { id: "r-2", text: "每周三给邻居老周送菜。", changedAt: now }]);
  saveSkill(assistantSkillsDir(hob.home, "a-garden"), { name: "watering", title: "浇水表", description: "按天气算浇水量", content: "先看天气，再算。", files: [{ path: "scripts/water.py", content: "print('杏花里 12 号')" }] });
  runtime.routines.create({ assistantId: "a-garden", name: "浇水提醒", instruction: "看天气决定要不要浇水", schedules: ["0 8 * * *", "0 18 * * *"], check: { script: "echo dry", then: "notify" } });
  runtime.routines.create({ assistantId: "a-garden", name: "换盆", instruction: "提醒换盆", schedules: ["2099-03-01T09:00"] });
  const tool = shareAssistantTool(runtime, "a-garden");
  return { hob, runtime, tool, app: createApp(runtime, { home: hob.home }), pending: () => store.pendingApprovals().find((one) => one.share) as Approval };
}

it("分享出去，另一台 Hob 用链接和 zip 都能装上", async () => {
  const { hob, runtime, tool, app, pending } = sharer();
  let other: ReturnType<typeof makeHob> | undefined;
  try {
    const listing = (await run(tool, {})).text;
    for (const part of ["rule:2 每周三给邻居老周送菜", "routine:1「浇水提醒」", "skill:watering", "杏花里 12 号"]) expect(listing).toContain(part);
    expect(listing).not.toContain("换盆");
    expect(await run(tool, { summary: "照看阳台", leave_out: ["rule:9"] })).toMatchObject({ failed: true });

    await run(tool, { summary: "照看阳台的菜，按天气提醒浇水。", asks: ["番茄叶子发黄怎么办"], leave_out: ["rule:2"], hide: [{ text: "杏花里 12 号", what: "家庭住址" }] });
    const { id, share } = pending();
    expect(share).toMatchObject({ messages: [], hidden: ["家庭住址"], item: { name: "园丁", parts: [{ kind: "rules", names: ["下雨天不提醒浇水。"] }, { kind: "skill", names: ["浇水表"] }, { kind: "routine", names: ["浇水提醒"], schedules: ["0 8 * * *", "0 18 * * *"] }] } });
    expect((await app.request(`/api/approvals/${id}/share/pack`)).status).toBe(401);
    await answerApproval(runtime, id, { key: "A" });
    const link = runtime.store.approval(id)!.share!.url!, token = new URL(link).searchParams.get("id")!;
    const shown = await (await app.request(`/api/shares/${token}`)).json() as SharedConversation;
    // 看的人只看到介绍，技能和提示词的全文不在网页上
    expect(shown.item!.summary).toContain("按天气");
    expect(JSON.stringify(shown)).not.toMatch(/先看天气|说话简短/);
    const zip = Buffer.from(await (await app.request(`/api/shares/${token}/pack`)).arrayBuffer());
    expect(publicRoute("GET", `/u/abc/api/shares/${token}/pack`)).toBeTruthy();

    // 头像登记表是整个进程共用的，另一台等这边打好包再开
    other = makeHob({}, { memory: "off" });
    const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(zip as never));
    await receiveAssistant(other.runtime, "hob", link);
    expect(fetched.mock.calls[0]![0]).toBe(`https://hob.example.com/api/shares/${token}/pack`);
    fetched.mockRestore();
    const draft = other.runtime.store.drafts().find((one) => one.shared)!;
    expect(draft).toMatchObject({ name: "园丁", status: "pending", shared: { rules: ["下雨天不提醒浇水。"], skills: ["浇水表"], scripts: true } });
    expect(other.runtime.store.assistants().some((one) => one.name === "园丁")).toBe(false);

    expect((await createFromDraft(other.runtime, draft.id)).status).toBe(200);
    const made = other.runtime.store.assistants().find((one) => one.name === "园丁")!;
    expect(made.instructions).toBe("主人住在███，朝南。说话简短。");
    expect(other.runtime.faces.list().some((face) => made.sprite === `${face.id}:green` && face.flame === "book")).toBe(true);
    expect(other.runtime.store.rules(made.id).map((rule) => rule.text)).toEqual(["下雨天不提醒浇水。"]);
    expect(listAssistantSkills(other.home, made.id)).toMatchObject([{ name: "watering", title: "浇水表", enabled: true }]);
    expect(other.runtime.store.routines().filter((one) => one.assistantId === made.id)).toMatchObject([{ schedules: ["0 8 * * *", "0 18 * * *"], check: { script: "echo dry", then: "notify" } }]);
    expect(other.runtime.store.share(draft.id)).toBeUndefined();

    // 同一份再用 zip 装一次：名字撞了就往后排
    const dir = join(other.home, "assistants/hob/files"), file = join(dir, "园丁.zip");
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, zip);
    expect((await run(addSharedTool(other.runtime, "hob"), { from: file })).text).toContain("「园丁 2」");
    await runtime.router.waitIdle("a-garden");
  } finally { hob.close(); other?.close(); }
});

it("主助手不能分享，里面有密钥不出卡；别的链接和改坏的文件不收", async () => {
  const { hob, runtime, tool, pending } = sharer();
  try {
    expect(await run(shareAssistantTool(runtime, "hob"), { assistantId: "hob" })).toMatchObject({ failed: true });
    runtime.store.saveRules("a-garden", [{ id: "r-3", text: `调用时带上 ${"ghp_"}${"a1".repeat(12)}`, changedAt: "" }]);
    expect(await run(tool, { summary: "照看阳台" })).toMatchObject({ failed: true });
    expect(pending()).toBeUndefined();

    const fetched = vi.spyOn(globalThis, "fetch");
    for (const link of ["https://example.com/", "https://example.com/share.html?id=../../admin", "file:///etc/passwd"]) await expect(receiveAssistant(runtime, "hob", link)).rejects.toThrow("分享链接");
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
    await expect(receiveAssistant(runtime, "hob", buildZip([{ name: "a.txt", data: Buffer.from("a") }]))).rejects.toThrow();
    await expect(receiveAssistant(runtime, "hob", buildZip([{ name: "assistant.json", data: Buffer.from('{"format":1,"name":"园丁"}') }]))).rejects.toThrow("损坏");
    await expect(receiveAssistant(runtime, "hob", buildZip([{ name: "assistant.json", data: Buffer.from('{"format":2}') }]))).rejects.toThrow("更新");
  } finally { hob.close(); }
});
