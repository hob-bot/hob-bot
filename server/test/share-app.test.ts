// 分享应用：链接和 zip 是同一份，另一台 Hob 收到后先出安装卡，点了才装；代码里有密钥不出卡；收回就删掉。
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { Approval, SharedConversation } from "../../shared/types.ts";
import { answerApproval } from "../src/actions.ts";
import { answerAppInstallCard } from "../src/app-cards.ts";
import { createApp } from "../src/http.ts";
import { addSharedTool, ownShare, receiveShared, revokeShare, shareAppTool } from "../src/share.ts";
import { makeHob } from "./helpers.ts";

type Result = { content: { text: string }[]; isError?: boolean };
const run = async (tool: { execute: (...args: never[]) => unknown }, params: unknown) => {
  const result = await tool.execute(...["call", params] as never[]) as Result;
  return { text: result.content[0]!.text, failed: Boolean(result.isError) };
};

function sharer() {
  const hob = makeHob({}, { memory: "off" }), { runtime } = hob, dir = join(hob.home, "assistants/hob/apps/tide"), now = new Date().toISOString();
  runtime.channels.setPublicUrl("https://hob.example.com");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), "<title>潮汐</title><p>问题反馈 keeper@harbor.test</p>");
  writeFileSync(join(dir, "app.json"), JSON.stringify({ id: "tide", version: "1.0.0", name: "潮汐", description: "看潮汐", web: true, autostart: false, license: "MIT", config: { PORT_NAME: { type: "string", title: "港口", required: true } } }));
  runtime.apps.save({ id: "tide", name: "潮汐", summary: "看潮汐", assistantId: "hob", dir, web: true, access: "private", running: false, status: "stopped", since: now, autostart: false, icon: { kind: "preset", name: "chart", color: "blue", by: "user" }, config: { PORT_NAME: "北湾" }, createdAt: now } as never);
  return { hob, runtime, dir, tool: shareAppTool(runtime, "hob"), app: createApp(runtime, { home: hob.home }), pending: () => runtime.store.pendingApprovals().find((one) => one.share) as Approval };
}

it("分享出去，另一台 Hob 收到安装卡，填好配置就装上", async () => {
  const { hob, runtime, tool, app, pending } = sharer(), other = makeHob({}, { memory: "off" });
  try {
    const listing = (await run(tool, { app: "tide" })).text;
    for (const part of ["## index.html", "港口（PORT_NAME，必填）"]) expect(listing).toContain(part);
    expect(listing).not.toContain("北湾");
    expect(pending()).toBeUndefined();

    expect((await run(tool, { app: "tide", summary: "查看港口一周的潮汐。", asks: ["周末几点退潮"] })).text).toContain("keeper@harbor.test");
    expect(await run(tool, { app: "tide", summary: "看潮汐", hide: [{ text: "没写过的", what: "地址" }] })).toMatchObject({ failed: true });
    const { id, share } = pending();
    expect(share).toMatchObject({ kept: ["邮箱"], item: { kind: "app", name: "潮汐", summary: "查看港口一周的潮汐。", parts: [{ kind: "config", names: ["港口"] }, { kind: "data" }] } });
    await answerApproval(runtime, id, { key: "A" });
    const link = runtime.store.approval(id)!.share!.url!, token = new URL(link).searchParams.get("id")!;
    const shown = await (await app.request(`/api/shares/${token}`)).json() as SharedConversation;
    expect(shown.item).toMatchObject({ asks: ["周末几点退潮"] });
    expect(JSON.stringify(shown)).not.toContain("keeper@");
    const zip = Buffer.from(await (await app.request(`/api/shares/${token}/pack`)).arrayBuffer());

    const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(zip as never));
    await receiveShared(other.runtime, "hob", link);
    fetched.mockRestore();
    const card = other.runtime.store.cards().find((one) => one.appInstall)!;
    expect(card.appInstall).toMatchObject({ shared: { summary: "查看港口一周的潮汐。" }, fields: [{ key: "PORT_NAME" }] });
    expect(other.runtime.apps.list("hob").some((one) => one.id === "tide")).toBe(false);

    const install = (config: Record<string, unknown>) => answerAppInstallCard(other.runtime, other.runtime.store.card(card.id)!, { action: { kind: "install" }, form_value: { config } } as never);
    await install({});
    expect(other.runtime.store.card(card.id)!.status).toBe("open");
    await install({ PORT_NAME: "南湾" });
    expect(other.runtime.store.card(card.id)!.appInstall).toMatchObject({ outcome: "installed", installedAppId: "tide" });
    expect(other.runtime.apps.get("tide")).toMatchObject({ name: "潮汐", summary: "查看港口一周的潮汐。", config: { PORT_NAME: "南湾" } });
    expect(readdirSync(join(other.home, "shares"))).toEqual([]);
    // 同一个再来一次就不收
    const file = join(other.home, "assistants/hob/files/潮汐.zip");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, zip);
    expect(await run(addSharedTool(other.runtime, "hob"), { from: file })).toMatchObject({ failed: true, text: expect.stringContaining("已安装") });

    expect(existsSync(join(hob.home, "shares", `${id}.zip`))).toBe(true);
    revokeShare(runtime, id);
    expect(existsSync(join(hob.home, "shares", `${id}.zip`))).toBe(false);
    expect((await app.request(`/api/shares/${token}/pack`)).status).toBe(404);
    await runtime.router.waitIdle("hob");
    await other.runtime.router.waitIdle("hob");
  } finally { hob.close(); other.close(); }
});

it("没有清单的应用把名字和图标一起带走；代码里有密钥不出卡", async () => {
  const { hob, runtime, dir, tool, pending } = sharer();
  try {
    rmSync(join(dir, "app.json"));
    await run(tool, { app: "tide", summary: "查看潮汐。" });
    expect(pending().share!.item).toMatchObject({ name: "潮汐", icon: { kind: "image", url: expect.stringContaining("data:image/svg+xml") } });
    writeFileSync(join(dir, "about.js"), "// Northgate Sailing Club\n// Northgate tide table, sailing times\n");
    expect((await run(tool, { app: "tide", summary: "查看潮汐。", hide: [{ text: "Northgate Sailing Club", with: "My club", what: "俱乐部" }] })).text).toContain("「Northgate」还单独出现");
    // 隐去只换给出去的那一份，自己的应用不变
    await run(tool, { app: "tide", summary: "查看潮汐。", hide: [{ text: "keeper@harbor.test", with: "me@example.com", what: "联系邮箱" }] });
    const sent = pending(), full = JSON.stringify(ownShare(runtime, sent.id)!.full);
    expect(sent.share!.hidden).toEqual(["联系邮箱"]);
    expect(full).toContain("me@example.com");
    expect(full).not.toContain("keeper@");
    expect(readFileSync(join(dir, "index.html"), "utf8")).toContain("keeper@harbor.test");
    writeFileSync(join(dir, "key.js"), `const k = "${"ghp_"}${"a1".repeat(12)}"`);
    expect(await run(tool, { app: "tide", summary: "查看潮汐。" })).toMatchObject({ failed: true });
    expect(await run(tool, { app: "nope" })).toMatchObject({ failed: true });
  } finally { hob.close(); }
});
