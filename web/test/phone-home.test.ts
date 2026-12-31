// 手机：打开就是对话，左边是侧边栏（助手、群和话题），底部标签栏切到发现、应用、我，侧边栏顶上的件数进「今天」。
// 演示模式下点真页面、用真的触摸拖动。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";
import type { Browser, Page } from "playwright-core";
import { launchTestBrowser, freezeClock } from "./chrome.ts";

const PHONE = { width: 390, height: 844 };
const TIMEOUT = 90_000;

let server: ViteDevServer;
let cacheDir: string;
let browser: Browser;
let page: Page;
let base: string;

beforeAll(async () => {
  cacheDir = mkdtempSync(join(tmpdir(), "hob-phone-home-vite-"));
  server = await createServer({ cacheDir, server: { port: 0, host: "127.0.0.1" } });
  await server.listen();
  await server.transformRequest("/src/main.tsx");
  const address = server.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("测试服务器没有端口");
  base = `http://127.0.0.1:${address.port}`;
  browser = await launchTestBrowser();
  page = await browser.newPage({ viewport: PHONE, locale: "zh-CN", hasTouch: true });
  page.setDefaultTimeout(60_000);
  // 演示模式下会弹「打开通知」那条提示；它盖在顶栏上，先当作已经关掉
  await page.addInitScript(() => localStorage.setItem("hob.push-prompt-dismissed", "1"));
  // 首页按真实时间算「今天」，钉住时钟，免得午夜前后跑结果不一样
  await freezeClock(page);
});

afterAll(async () => {
  await page?.close();
  await browser?.close();
  await server?.close();
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
});

const state = <T,>(pick: string) => page.evaluate(`import("/src/store.ts").then((m) => { const s = m.getState(); return ${pick}; })`) as Promise<T>;
const depth = () => page.evaluate(() => (history.state as { hobDepth?: number } | null)?.hobDepth ?? 0);
const settled = () => page.waitForTimeout(350);

async function open(scene = "s1", extra = ""): Promise<void> {
  await page.goto(`${base}/?mock=1&lang=zh-CN&scene=${scene}${extra}`);
  await page.waitForSelector(".mpane.chat .chead");
}

async function openTab(label: string): Promise<void> {
  await page.locator(".mtab", { hasText: label }).click();
}

async function openDrawer(): Promise<void> {
  await page.locator(".mpane.chat .dr-open").click();
  await page.waitForSelector(".mstage.open");
  await settled();
}

/** 一根手指从 x1 拖到 x2；用真的触摸事件，和手机上走同一条路。 */
async function drag(x1: number, x2: number, y1 = 420, y2 = y1): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", x?: number, y?: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y: y! }] });
  await send("touchStart", x1, y1);
  for (let i = 1; i <= 8; i++) await send("touchMove", x1 + ((x2 - x1) * i) / 8, y1 + ((y2 - y1) * i) / 8);
  await send("touchEnd");
  await cdp.detach();
  await settled();
}

describe("手机底部标签栏", () => {
  it("四个标签：对话、发现、应用、我，每个都切得过去；打开停在主助手的对话", async () => {
    await open();
    expect(await page.locator(".mtab-label").allInnerTexts()).toEqual(["对话", "发现", "应用", "我"]);
    expect(await page.locator(".mtab.on .mtab-label").innerText()).toBe("对话");
    expect(await state("s.assistants.find((a) => a.id === s.sel)?.primary")).toBe(true);
    for (const [label, ready] of [["发现", ".mfeed:not([hidden]) .feedpage"], ["应用", ".mapps:not([hidden]) .setpage.apps-page"], ["我", ".mme .setitem"], ["对话", ".mpane.chat:not([data-off]) .mmsgs"]] as const) {
      await openTab(label);
      await page.waitForSelector(ready);
      expect(await page.locator(".mtab.on .mtab-label").innerText()).toBe(label);
    }
  }, TIMEOUT);

  it("切走再回来，对话还停在原来的位置", async () => {
    await open("long-message", "#/chat/hob");
    const top = () => page.locator(".mpane.chat .mmsgs").evaluate((el) => el.scrollTop);
    await settled();
    await page.locator(".mpane.chat .mmsgs").evaluate((el) => el.scrollTo(0, 40));
    await settled();
    const before = await top();
    await openTab("应用");
    await page.waitForSelector(".mapps:not([hidden])");
    await openTab("对话");
    await settled();
    expect(await top()).toBe(before);
  }, TIMEOUT);

  it("打字时收起，写完再出来", async () => {
    await open();
    expect(await page.locator(".mtabs").isVisible()).toBe(true);
    await page.locator(".mpane.chat textarea.ta").focus();
    await page.waitForFunction(() => { const bar = document.querySelector(".mtabs")!, s = getComputedStyle(bar); return s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0; });
    await page.locator(".mpane.chat textarea.ta").blur();
    await page.waitForFunction(() => { const s = getComputedStyle(document.querySelector(".mtabs")!); return s.visibility === "visible" && s.display !== "none" && Number(s.opacity) === 1; });
  }, TIMEOUT);

  it("「我」页列着收藏、知识库、插件、设置", async () => {
    await open();
    await openTab("我");
    await page.waitForSelector(".mme .setitem");
    expect(await page.locator(".mme .setitem-label").allInnerTexts()).toEqual(["收藏", "知识库", "插件", "设置"]);
  }, TIMEOUT);
});

describe("手机侧边栏", () => {
  it("点左上角打开，点露出来的对话、按返回键都收回", async () => {
    await open();
    expect(await page.locator(".mside").getAttribute("inert")).not.toBeNull();
    await openDrawer();
    expect(await depth()).toBe(1);
    expect(await page.locator(".mdrawer .home-row").count()).toBeGreaterThan(2);
    await page.locator(".mscrim").click();
    await page.waitForSelector(".mstage:not(.open)");
    await openDrawer();
    await page.goBack();
    await page.waitForSelector(".mstage:not(.open)");
    expect(await depth()).toBe(0);
    expect(await page.locator(".mpane.chat").getAttribute("inert")).toBeNull();
  }, TIMEOUT);

  it("在对话上往右拖拉出来，往左拖收回；上下滑和拖得不够远不算", async () => {
    await open();
    await drag(80, 130);
    await drag(200, 240, 300, 600);
    expect(await state("s.mobile")).toBe("chat");
    await drag(60, 300);
    expect(await state("s.mobile")).toBe("drawer");
    await drag(370, 120);
    expect(await state("s.mobile")).toBe("chat");
    // 松手以后位置交还给样式，不留在半路
    expect(await page.locator(".mstage").evaluate((el) => (el as HTMLElement).style.transform)).toBe("");
  }, TIMEOUT);

  it("点没有话题的助手直接进它的对话", async () => {
    await open();
    await openDrawer();
    const row = page.locator(".mdrawer .home-row:not(.sel)").first();
    const name = (await row.locator("strong, .home-name, .nm").first().innerText()).trim();
    await row.click();
    await page.waitForSelector(".mstage:not(.open)");
    await page.waitForSelector(".mpane.chat .mmsgs, .mpane.chat .hello");
    expect(await page.locator(".mpane.chat .chead").innerText()).toContain(name);
  }, TIMEOUT);

  it("选中有话题的助手，下面列出它的话题，点一个进去；左上角还能再打开", async () => {
    await open("assistant-topics");
    await openDrawer();
    const topics = page.locator(".mdrawer .dr-topics .topic-row");
    expect(await topics.count()).toBeGreaterThan(1);
    const row = page.locator(".mdrawer .dr-topics .topic-row:not(.general-row):not(.sel)").first();
    await row.click();
    await page.waitForSelector(".mstage:not(.open)");
    expect(await state("Boolean(s.tsel)")).toBe(true);
    expect(await page.locator(".jd").count()).toBe(0);
    await openDrawer();
    expect(await page.locator(".mdrawer .dr-topics .topic-row.sel").count()).toBe(1);
  }, TIMEOUT);
});

describe("手机的「今天」", () => {
  const openToday = async (scene = "s1") => {
    await open(scene);
    await openDrawer();
    await page.locator(".dr-chip").first().click();
    await page.waitForSelector(".mtabpage.mhome main.ph");
  };

  it("从侧边栏顶上的件数进来，返回回到对话", async () => {
    await openToday();
    expect(await page.locator("main.ph > section").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.part))).toEqual(["asks", "live", "today"]);
    await page.locator(".ph-back").click();
    await page.waitForSelector(".mpane.chat:not([data-off]) .mmsgs");
    expect(await state("s.mobile")).toBe("chat");
    expect(await depth()).toBe(0);
  }, TIMEOUT);

  it("三格数字点了滚到对应的区段", async () => {
    await openToday();
    for (const [label, part] of [["今日已完成", "today"], ["进行中", "live"], ["等你处理", "asks"]] as const) {
      await page.locator("main.ph").evaluate((el) => el.scrollTo(0, 0));
      await page.locator(".hs-tile", { hasText: label }).click();
      await page.waitForFunction((name) => {
        const scroller = document.querySelector(".mtabpage.mhome main.ph");
        const section = document.querySelector(`main.ph [data-part="${name}"]`);
        if (!scroller || !section) return false;
        const gap = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        // 最后一段比剩下的可滚距离高，滚到底时它顶在屏幕上半部，不要求正对滚动区上沿
        return gap >= -2 && gap <= scroller.clientHeight - 40;
      }, part);
    }
  }, TIMEOUT);

  it("等你处理的卡能直接答，答完这张就不在了", async () => {
    await openToday();
    const before = await page.locator(".hs-ask").count();
    expect(before).toBeGreaterThan(0);
    const pending = () => state<string[]>('Object.values(s.approvals).filter((a) => a.status === "pending").map((a) => a.id)');
    const ids = await pending();
    const card = page.locator(".hs-ask").first();
    await card.scrollIntoViewIfNeeded();
    await card.locator(".hs-opt").first().click();
    await page.waitForFunction((n) => document.querySelectorAll(".hs-ask").length === n - 1, before);
    const left = await pending();
    expect(ids.some((id) => !left.includes(id))).toBe(true);
  }, TIMEOUT);
});

describe("第一次打开", () => {
  it("还没说过话时直接打开主对话，一张卡三句话，点一句就发出；关掉以后不再出现", async () => {
    await page.goto(`${base}/?mock=1&scene=home-empty`);
    await page.waitForSelector(".mpane.chat .welcome-start");
    expect(await page.locator(".mpane.chat .welcome-start").count()).toBe(3);
    await page.getByRole("button", { name: "关闭引导" }).click();
    expect(await page.locator(".welcome").count()).toBe(0);
    await page.reload();
    await page.waitForSelector(".mpane.chat .hello");
    expect(await page.locator(".welcome").count()).toBe(0);

    await page.evaluate(() => localStorage.removeItem("hob.welcome-closed"));
    await page.reload();
    const line = page.locator(".mpane.chat .welcome-start").nth(1), prompt = (await line.innerText()).trim();
    await line.click();
    await page.waitForSelector(".mpane.chat .hov.right");
    expect(await page.locator(".mpane.chat .hov.right").first().innerText()).toContain(prompt);
    expect(await page.locator(".welcome").count()).toBe(0);
  }, TIMEOUT);
});
