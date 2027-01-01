// 分享会话：用户勾选几条就分享几条，原样给出去；分享了才有链接，收回和过期以后打不开。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { SharedConversation } from "../../shared/types.ts";
import { createApp } from "../src/http.ts";
import { openShare, previewConversation, revokeShare, shareConversation } from "../src/share.ts";
import { makeHob, text } from "./helpers.ts";

const REPLY = '排好了，寄到**杏花里** 12 号，电话 13800138000。\n<card title="行程"><text>周六到杏花里 12 号集合</text></card>';

async function setup(publicUrl?: string) {
  const hob = makeHob({}, { memory: "off" }), { runtime } = hob;
  if (publicUrl) runtime.channels.setPublicUrl(publicUrl);
  hob.faux.setResponses([text(REPLY), text("不客气。"), text("收到。")]);
  for (const line of ["帮我排周末的行程", "谢谢"]) {
    await runtime.router.send("hob", { text: line });
    await runtime.router.waitIdle("hob");
  }
  const items = () => runtime.router.allItems("hob"), ids = items().slice(0, 2).map((item) => item.id);
  return { hob, runtime, items, ids, app: createApp(runtime, { home: hob.home }), close: () => hob.close() };
}

it("只带勾选的几条，原样给出去；分享了才有链接，收回和到期打不开", async () => {
  const { runtime, ids, items, app, close } = await setup("https://hob.example.com");
  try {
    const before = items().length, seen = previewConversation(runtime, { assistantId: "hob", ids });
    expect(seen).toMatchObject({ share: { title: "与 Hob 的对话" } });
    expect(seen.share.messages.map((message) => message.text ?? "卡片")).toEqual(["帮我排周末的行程", "排好了，寄到**杏花里** 12 号，电话 13800138000。", "卡片"]);
    const { id, share } = await shareConversation(runtime, { assistantId: "hob", ids, title: "周末行程" });
    // 对话里多一张卡，没有叫醒助手
    expect(items().slice(before)).toMatchObject([{ kind: "question", approvalId: id }]);
    expect((await app.request("/api/share-conversation", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await app.request(`/api/approvals/${id}/share`)).status).toBe(401);
    expect((await app.request(`/api/shares/${id}.undefined`)).status).toBe(404);

    const url = new URL(share!.url!), token = url.searchParams.get("id")!;
    expect(url.origin + url.pathname).toBe("https://hob.example.com/share.html");
    expect(url.href).not.toContain(encodeURIComponent("周末"));
    const response = await app.request(`/api/shares/${token}`);
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    const shared = await response.json() as SharedConversation;
    expect(Object.keys(shared).sort()).toEqual(["at", "messages", "title"]);
    expect(JSON.stringify(shared.messages[2]!.card)).toContain("周六到杏花里 12 号集合");
    expect((await app.request(`/api/shares/${token.slice(0, -1)}`)).status).toBe(404);
    expect((await app.request(`/api/shares/${token}`, { method: "DELETE" })).status).toBe(401);

    expect(openShare(runtime, token, Date.now() + 31 * 86400000)).toBeUndefined();
    expect(revokeShare(runtime, id)!.share).toMatchObject({ revoked: true });
    expect((await app.request(`/api/shares/${token}`)).status).toBe(404);
    expect(runtime.store.share(id)).toBeUndefined();
  } finally { close(); }
});

it("没有远程访问时只能看样子，给不了链接；内网地址写明", async () => {
  const { runtime, ids, close } = await setup();
  try {
    expect(previewConversation(runtime, { assistantId: "hob", ids })).toMatchObject({ reach: "none" });
    await expect(shareConversation(runtime, { assistantId: "hob", ids })).rejects.toThrow("远程访问");
    expect(() => previewConversation(runtime, { assistantId: "hob", ids: ["nope"] })).toThrow("没有可以分享");
    runtime.channels.setPublicUrl("http://192.168.1.20:30148");
    expect((await shareConversation(runtime, { assistantId: "hob", ids })).share).toMatchObject({ reach: "local", url: expect.stringContaining("http://192.168.1.20:30148/share.html?id=") });
  } finally { close(); }
});

it("群里的也能分享，卡留在原来那段对话里", async () => {
  const { runtime, close } = await setup("https://hob.example.com");
  try {
    const now = new Date().toISOString();
    for (const id of ["a-one", "a-two"]) runtime.store.saveAssistant({ id, name: id, duty: "", dutyLong: "", sprite: "page", primary: false, pinned: false, hidden: false, notify: true, createdAt: now } as never);
    const group = runtime.groups.create({ name: "读书会", purpose: "一起读书", ownerId: "a-one", members: ["a-one", "a-two"] } as never);
    const said = runtime.groups.appendItem(group.id, "a-two", { kind: "assistant", text: "这周读第三章。" });
    const approval = await shareConversation(runtime, { assistantId: "", groupId: group.id, ids: [said.id] });
    expect(approval).toMatchObject({ groupId: group.id, share: { title: "读书会", messages: [{ from: "assistant", name: "a-two", text: "这周读第三章。" }] } });
    expect(runtime.groups.timeline(group.id).at(-1)).toMatchObject({ kind: "question", approvalId: approval.id });
    expect(openShare(runtime, new URL(approval.share!.url!).searchParams.get("id")!)).toBeTruthy();
  } finally { close(); }
});

it("图片按编号取，只给这次分享里的那几张", async () => {
  const { hob, runtime, ids, app, close } = await setup("https://hob.example.com");
  try {
    const dir = join(hob.home, "assistants/hob/images"), png = join(dir, "a.png");
    mkdirSync(dir, { recursive: true });
    writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    const image = await runtime.router.addItem("hob", { kind: "image", prompt: "海边", startedAt: new Date().toISOString(), status: "done", path: png });
    const { share } = await shareConversation(runtime, { assistantId: "hob", ids: [...ids, image.id] }), token = new URL(share!.url!).searchParams.get("id")!;
    const shared = await (await app.request(`/api/shares/${token}`)).json() as SharedConversation;
    expect(JSON.stringify(shared)).not.toContain(hob.home);
    expect((await app.request(`/${shared.messages.find((message) => message.image)!.image!}`)).headers.get("content-type")).toBe("image/png");
    expect((await app.request(`/api/shares/${token}/images/1`)).status).toBe(404);
  } finally { close(); }
});
