import { describe, expect, it, vi } from "vitest";
import type { State } from "../src/store.ts";

vi.mock("../src/store.ts", () => ({
  backPanel: vi.fn(), closeApp: vi.fn(), closeFeedWatch: vi.fn(), closeImageViewer: vi.fn(), closeTextReader: vi.fn(), closeKnowledge: vi.fn(), closePlugins: vi.fn(), openPlugins: vi.fn(),
  closeSettings: vi.fn(), closeSheet: vi.fn(), closeSub: vi.fn(), getState: vi.fn(), goHome: vi.fn(),
  showPhoneChat: vi.fn(), setSection: vi.fn(), subscribe: vi.fn(),
}));

import { layers } from "../src/history.ts";
import { popPage } from "../src/panel-stack.ts";

describe("知识库手机历史层级", () => {
  it("知识库独占一层，预览叠在其上", () => {
    const state = { page: "knowledge", mobile: "chat", sel: "hob", panelStack: [] } as State;
    expect(layers(state, true)).toEqual(["knowledge"]);
    expect(layers({ ...state, panelStack: [{ kind: "file", path: "/a", full: false }] }, true)).toEqual(["knowledge", "panelPage"]);
    expect(layers(state, false)).toEqual([]);
  });

  it("对话在最底下不占层；信息和两层右栏页面各占一层", () => {
    const state = { page: "main", mobile: "chat", sel: "hob", sheet: true, panelStack: [{ kind: "jobs" }, { kind: "job", id: "t" }] } as State;
    expect(layers(state, true)).toEqual(["sheet", "panelPage", "panelPage"]);
    const afterBack = { ...state, panelStack: popPage(state.panelStack) };
    expect(afterBack.panelStack).toEqual([{ kind: "jobs" }]);
    expect(layers(afterBack, true)).toEqual(["sheet", "panelPage"]);
  });

  it("侧边栏和从它进去的「今天」各占一层，别的标签不占", () => {
    const chat = { page: "main", mobile: "chat", gsel: "t-1", panelStack: [] } as State;
    expect(layers(chat, true)).toEqual([]);
    expect(layers({ ...chat, mobile: "drawer" }, true)).toEqual(["drawer"]);
    expect(layers({ ...chat, mobile: "list", mtab: "today" }, true)).toEqual(["today"]);
    expect(layers({ ...chat, mobile: "list", mtab: "me" }, true)).toEqual([]);
  });

  it("收藏页独占一层，侧滑能退回首页", () => {
    const state = { page: "stars", mobile: "list", panelStack: [] } as unknown as State;
    expect(layers(state, true)).toEqual(["stars"]);
    expect(layers(state, false)).toEqual([]);
  });

  it("应用页和动态页各自成层；从对话进应用叠在对话层之上", () => {
    const appsList = { page: "apps", openAppId: null, appReturn: null, appFromTab: false, mobile: "list", panelStack: [] } as unknown as State;
    expect(layers(appsList, true)).toEqual(["apps"]);
    expect(layers({ ...appsList, openAppId: "daka" } as State, true)).toEqual(["apps", "app"]);
    expect(layers({ ...appsList, openAppId: "daka", appFromTab: true } as State, true)).toEqual(["app"]);
    expect(layers({ ...appsList, page: "main", sel: "hob", mobile: "chat", openAppId: "daka" } as State, true)).toEqual([]);
    expect(layers({ ...appsList, sel: "hob", mobile: "chat", openAppId: "daka", appReturn: [] } as State, true)).toEqual(["app"]);
    expect(layers({ ...appsList, sel: "hob", mobile: "chat", openAppId: "daka", appReturn: [], appReturnSheet: true } as State, true)).toEqual(["sheet", "app"]);
    expect(layers({ ...appsList, gsel: "g-1", mobile: "chat", openAppId: "nas", appReturn: [] } as State, true)).toEqual(["app"]);
    expect(layers({ ...appsList, page: "settings", section: "apps", settingsReturn: { openAppId: "stock", appReturn: [], appReturnSheet: false, appFromTab: false } } as State, true)).toEqual(["app", "section"]);
    expect(layers({ page: "feed", mobile: "list", panelStack: [] } as unknown as State, true)).toEqual(["feed"]);
  });
});
