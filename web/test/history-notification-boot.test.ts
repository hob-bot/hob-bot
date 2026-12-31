import { beforeEach, describe, expect, it, vi } from "vitest";

// 从通知点进来：对话本身在最底下、不压历史；直接打开到任务这类上面的层时，第一条不带地址，目标层就绪并画完两帧后才压
const { app, listeners } = vi.hoisted(() => ({
  app: {
    phase: undefined as string | undefined,
    bootSettled: undefined as boolean | undefined,
    page: "main",
    section: null,
    sub: null,
    gsel: null as string | null,
    sel: "hob" as string | null,
    mobile: "chat",
    sheet: false,
    panelStack: [] as { kind: string; id?: string }[],
    viewer: null,
  },
  listeners: [] as (() => void)[],
}));
const change = (patch: Partial<typeof app>) => {
  Object.assign(app, patch);
  for (const listener of listeners) listener();
};
vi.mock("../src/store.ts", () => ({
  getState: () => app,
  subscribe: (listener: () => void) => { listeners.push(listener); return () => { const i = listeners.indexOf(listener); if (i >= 0) listeners.splice(i, 1); }; },
  showPhoneChat: () => change({ mobile: "chat" }),
  backPanel: () => undefined, closeApp: () => undefined, closeFeedWatch: () => undefined, goHome: () => undefined,
  closeImageViewer: () => undefined, closeTextReader: () => undefined, closeKnowledge: () => undefined, closePlugins: () => undefined, openPlugins: () => undefined, closeSettings: () => undefined, closeSheet: () => undefined, closeSub: () => undefined, setSection: () => undefined,
}));

const entries: { state: { hobDepth: number }; url: string }[] = [];
let index = 0;
const frames: (() => void)[] = [];
let onPop: (event: { state: unknown }) => void = () => undefined;
let stop: (() => void) | undefined;

beforeEach(() => {
  stop?.();
  stop = undefined;
  entries.length = 0;
  index = 0;
  frames.length = 0;
  listeners.length = 0;
  vi.resetModules();
  vi.stubGlobal("window", { innerWidth: 390, addEventListener: (_: string, fn: typeof onPop) => { onPop = fn; }, removeEventListener: () => undefined });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => { frames.push(fn); return 0; });
  vi.stubGlobal("history", {
    get state() { return entries[index]?.state; },
    replaceState: (state: { hobDepth: number }, _: string, url: string) => {
      entries[index] = { state, url };
      const parsed = new URL(url, "http://hob.test");
      vi.stubGlobal("location", { pathname: parsed.pathname, search: parsed.search, hash: parsed.hash });
    },
    pushState: (state: { hobDepth: number }, _: string, url: string) => {
      entries.length = ++index;
      entries.push({ state, url });
      const parsed = new URL(url, "http://hob.test");
      vi.stubGlobal("location", { pathname: parsed.pathname, search: parsed.search, hash: parsed.hash });
    },
    go: (delta: number) => {
      index = Math.max(0, Math.min(entries.length - 1, index + delta));
      const cur = entries[index]!;
      const parsed = new URL(cur.url, "http://hob.test");
      vi.stubGlobal("location", { pathname: parsed.pathname, search: parsed.search, hash: parsed.hash });
      queueMicrotask(() => onPop({ state: cur.state }));
    },
  });
});

describe("从通知打开", () => {
  it("打开到对话：只有一条历史，地址是那个对话，不留 ?a=", async () => {
    Object.assign(app, { phase: undefined, bootSettled: undefined, page: "main", gsel: null, sel: "hob", mobile: "chat", sheet: false, panelStack: [], viewer: null });
    vi.stubGlobal("location", { pathname: "/", search: "?a=hob", hash: "" });
    const { startHistory } = await import("../src/history.ts");
    stop = startHistory();
    expect(entries).toEqual([{ state: { hobDepth: 0 }, url: "/#/chat/hob" }]);
    expect(frames).toHaveLength(0);
  });

  it("冷启动打开群话题里的任务（phase=loading）：entry 0 先不带地址，等落地两帧后再压任务那一层", async () => {
    Object.assign(app, { phase: "loading", bootSettled: false, page: "main", gsel: "topic-1", sel: null, mobile: "chat", sheet: false, panelStack: [], viewer: null });
    vi.stubGlobal("location", { pathname: "/", search: "", hash: "#/group/topic-1/job/j" });
    const { startHistory } = await import("../src/history.ts");
    stop = startHistory();
    expect(entries).toEqual([{ state: { hobDepth: 0 }, url: "/" }]);
    expect(frames).toHaveLength(0);

    // bootstrap 先置 ready，群列表还在加载：不动
    change({ phase: "ready" });
    await Promise.resolve();
    expect(entries).toEqual([{ state: { hobDepth: 0 }, url: "/" }]);

    change({ panelStack: [{ kind: "job", id: "j" }], bootSettled: true });
    await Promise.resolve();
    expect(entries).toHaveLength(1);
    frames.shift()!();
    expect(entries).toHaveLength(1);
    frames.shift()!();
    expect(entries.map((e) => e.state.hobDepth)).toEqual([0, 1]);
    expect(entries[1]!.url).toBe("/#/group/topic-1/job/j");

    // 关掉任务：回到 entry 0，地址换成这个对话
    change({ panelStack: [] });
    await Promise.resolve();
    await Promise.resolve();
    expect(index).toBe(0);
    expect(entries[0]).toEqual({ state: { hobDepth: 0 }, url: "/#/group/topic-1" });
  });

  it("冷启动目标群已不存在：退出 booting，不卡死后续导航", async () => {
    Object.assign(app, { phase: "loading", bootSettled: false, page: "main", gsel: "deleted-topic", sel: null, mobile: "chat", sheet: false, panelStack: [], viewer: null });
    vi.stubGlobal("location", { pathname: "/", search: "", hash: "#/group/deleted-topic" });
    const { startHistory } = await import("../src/history.ts");
    stop = startHistory();
    expect(entries).toEqual([{ state: { hobDepth: 0 }, url: "/" }]);
    change({ phase: "ready", gsel: null, sel: "hob", bootSettled: true });
    await Promise.resolve();
    expect(entries).toEqual([{ state: { hobDepth: 0 }, url: "/#/chat/hob" }]);

    change({ sheet: true });
    await Promise.resolve();
    expect(entries.map((e) => e.state.hobDepth)).toEqual([0, 1]);
  });
});
