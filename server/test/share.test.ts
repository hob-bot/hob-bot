// 分享会话：助手挑几条、写清隐去哪些，程序从原文取字；用户点了才有链接，收回和过期以后打不开。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Approval, SharedConversation } from "../../shared/types.ts";
import { publicRoute } from "../src/gateway.ts";
import { createApp } from "../src/http.ts";
import { savePassword } from "../src/passwords.ts";
import { openShare, shareTool } from "../src/share.ts";
import { makeHob, text } from "./helpers.ts";

const REPLY = '排好了，寄到杏花里 12 号，电话 13800138000。\n<card title="行程"><text>周六到杏花里 12 号集合</text></card>';
type Params = Record<string, unknown>;

async function setup(publicUrl?: string) {
  const hob = makeHob({}, { memory: "off" });
  if (publicUrl) hob.runtime.channels.setPublicUrl(publicUrl);
  hob.faux.setResponses([text(REPLY), text("不客气。"), text("收到。")]);
  for (const line of ["帮我排周末的行程", "谢谢"]) {
    await hob.runtime.router.send("hob", { text: line });
    await hob.runtime.router.waitIdle("hob");
  }
  const tool = shareTool(hob.runtime, "hob");
  const call = async (params: Params) => {
    const result = await tool.execute("call", params, undefined, undefined, undefined as never) as { content: { text: string }[]; isError?: boolean };
    return { text: result.content[0]!.text, failed: Boolean(result.isError) };
  };
  const pending = () => hob.runtime.store.pendingApprovals().find((approval) => approval.share) as Approval;
  const list = (await call({})).text;
  const numbers = [...list.matchAll(/^#(\d+) /gm)].map((match) => match[1]!);
  return { hob, call, pending, list, all: numbers.join(","), app: createApp(hob.runtime, { home: hob.home }), close: () => hob.close() };
}

it("隐去的原文在文字和卡片里都换掉，确认前没有链接，链接只给看这一段", async () => {
  const { hob, call, pending, list, all, app, close } = await setup("https://hob.example.com");
  try {
    expect(list).toContain("用户：帮我排周末的行程");
    expect(list).toContain("[卡片]");
    // 有的模型会把不用的参数都填上空值
    expect((await call({ messages: "", title: "", hide: [], days: 30, before: 0 })).text).toBe(list);

    expect((await call({ messages: all, title: "周末行程", hide: [{ text: "桃花里 9 号", what: "家庭住址" }] })).text).toContain("「桃花里 9 号」");
    expect(pending()).toBeUndefined();

    await call({ messages: all, title: "周末行程", hide: [{ text: "杏花里 12 号", what: "家庭住址" }] });
    const { id, share } = pending();
    expect(share).toMatchObject({ title: "周末行程", hidden: ["家庭住址"], kept: ["手机号"], days: 30 });
    expect(share!.url).toBeUndefined();
    expect(JSON.stringify(hob.runtime.store.share(id))).not.toContain("杏花里");
    // 没点分享之前，不登录看不到；猜地址也不行
    expect((await app.request(`/api/approvals/${id}/share`)).status).toBe(401);
    expect((await app.request(`/api/shares/${id}.`)).status).toBe(404);
    expect((await app.request(`/api/shares/${id}.undefined`)).status).toBe(404);

    const { answerApproval } = await import("../src/actions.ts");
    expect((await answerApproval(hob.runtime, id, { key: "A" })).status).toBe(200);
    const url = new URL(hob.runtime.store.approval(id)!.share!.url!), token = url.searchParams.get("id")!;
    expect(url.origin + url.pathname).toBe("https://hob.example.com/share.html");
    expect(url.href).not.toContain(encodeURIComponent("周末"));
    const response = await app.request(`/api/shares/${token}`);
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    const shared = await response.json() as SharedConversation;
    expect(Object.keys(shared).sort()).toEqual(["at", "messages", "title"]);
    expect(shared.messages.map((message) => message.from)).toEqual(["user", "assistant", "assistant", "user", "assistant"]);
    expect(JSON.stringify(shared.messages[2]!.card)).toContain("周六到███集合");
    expect((await app.request(`/api/shares/${token.slice(0, -1)}`)).status).toBe(404);
    expect((await app.request(`/api/shares/${token}`, { method: "DELETE" })).status).toBe(401);

    // 到期和收回都打不开，内容也删掉
    expect(openShare(hob.runtime, token, Date.now() + 31 * 86400000)).toBeUndefined();
    const { revokeShare } = await import("../src/share.ts");
    expect(revokeShare(hob.runtime, id)!.share).toMatchObject({ revoked: true });
    expect((await app.request(`/api/shares/${token}`)).status).toBe(404);
    expect(hob.runtime.store.share(id)).toBeUndefined();
    await hob.runtime.router.waitIdle("hob");
  } finally { close(); }
});

it("有密钥或存过的密码就不出卡；外面打不开的 Hob 不给链接", async () => {
  const { hob, call, pending, all, close } = await setup();
  try {
    await savePassword(hob.home, { name: "邮箱", uris: ["https://mail.example.com"], username: "a", password: "杏花里 12 号" } as never);
    const refused = await call({ messages: all, title: "周末行程" });
    expect(refused).toMatchObject({ failed: true });
    expect(refused.text).not.toContain("杏花里");
    expect((await call({ messages: all, title: `周末 ${"ghp_"}${"a1".repeat(12)}` })).failed).toBe(true);
    expect(pending()).toBeUndefined();

    await call({ messages: all, title: "周末行程", hide: [{ text: "杏花里 12 号", with: "某小区", what: "家庭住址" }] });
    const { id, share } = pending();
    expect(share!.reach).toBe("none");
    const { answerApproval } = await import("../src/actions.ts");
    await answerApproval(hob.runtime, id, { key: "A" });
    expect(hob.runtime.store.approval(id)!.share).toMatchObject({ file: true });
    expect(hob.runtime.store.approval(id)!.share!.url).toBeUndefined();
    expect(JSON.stringify(hob.runtime.store.share(id))).toContain("寄到某小区");
    await hob.runtime.router.waitIdle("hob");
  } finally { close(); }
});

it("图片按编号取，只给这次分享里的那几张", async () => {
  const { hob, call, pending, all, app, close } = await setup("https://hob.example.com");
  try {
    const dir = join(hob.home, "assistants/hob/images"), png = join(dir, "a.png");
    mkdirSync(dir, { recursive: true });
    writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    await hob.runtime.router.addItem("hob", { kind: "image", prompt: "海边", startedAt: new Date().toISOString(), status: "done", path: png });
    const list = (await call({})).text, image = /^#(\d+) .*\[图片\]/m.exec(list)![1]!;
    await call({ messages: `${all},${image}`, title: "海边" });
    const { id } = pending();
    const { answerApproval } = await import("../src/actions.ts");
    await answerApproval(hob.runtime, id, { key: "A" });
    const token = new URL(hob.runtime.store.approval(id)!.share!.url!).searchParams.get("id")!;
    const shared = await (await app.request(`/api/shares/${token}`)).json() as SharedConversation;
    const address = shared.messages.find((message) => message.image)!.image!;
    expect(JSON.stringify(shared)).not.toContain(hob.home);
    expect((await app.request(`/${address}`)).headers.get("content-type")).toBe("image/png");
    expect((await app.request(`/api/shares/${token}/images/1`)).status).toBe(404);
    await hob.runtime.router.waitIdle("hob");
  } finally { close(); }
});

it("内网地址照样给链接，写明只有同一个网络里能打开；也可以只存成文件", async () => {
  const { hob, call, pending, all, close } = await setup("http://192.168.1.20:30148");
  try {
    const { answerApproval } = await import("../src/actions.ts");
    for (const [key, expected] of [["A", { url: expect.stringContaining("http://192.168.1.20:30148/share.html?id=") }], ["C", { file: true }]] as const) {
      await call({ messages: all, title: "周末行程" });
      const { id, share } = pending();
      expect(share!.reach).toBe("local");
      await answerApproval(hob.runtime, id, { key });
      expect(hob.runtime.store.approval(id)!.share).toMatchObject(expected);
      await hob.runtime.router.waitIdle("hob");
    }
  } finally { close(); }
});

it("多用户的服务器上，分享的地址只放行读取", () => {
  expect(publicRoute("GET", "/u/abc/api/shares/q-1.xyz")).toEqual({ userId: "abc", path: "/api/shares/q-1.xyz" });
  expect(publicRoute("GET", "/u/abc/api/shares/q-1.xyz/images/0")?.userId).toBe("abc");
  expect(publicRoute("DELETE", "/u/abc/api/shares/q-1.xyz")).toBeUndefined();
  expect(publicRoute("GET", "/u/abc/api/approvals/q-1/share")).toBeUndefined();
});
