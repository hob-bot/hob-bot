import { describe, expect, it, vi } from "vitest";
import type { Approval, AssistantSummary, AssistantTopicSummary, GroupSummary, Job } from "../../shared/types.ts";
import { conversations, elsewhere } from "../src/home.ts";

vi.stubGlobal("window", { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, innerWidth: 390 });
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
vi.stubGlobal("location", { search: "", hash: "", pathname: "/" });
const { briefRows } = await import("../src/components/Drawer.tsx");

const at = (n: number) => new Date(Date.UTC(2026, 10, 2, 12) - n * 60_000).toISOString();
const person = (id: string, extra: Partial<AssistantSummary> = {}): AssistantSummary =>
  ({ id, name: id, duty: "", sprite: "hob", primary: id === "hob", pinned: false, hidden: false, notify: false, createdAt: at(9999), unread: 0, busy: false, ...extra });
const team = (id: string, extra: Partial<GroupSummary> = {}): GroupSummary =>
  ({ id, name: id, purpose: "", ownerId: "hob", members: ["hob"], createdAt: at(9999), unread: 0, busy: [], ...extra });
const topic = (id: string, assistantId: string, extra: Partial<AssistantTopicSummary> = {}): AssistantTopicSummary =>
  ({ id, assistantId, name: id, createdAt: at(99), createdBy: "user", unread: 0, busy: false, ...extra });
const ask = (extra: Partial<Approval>): Record<string, Approval> =>
  ({ ap: { id: "ap", assistantId: "hob", title: "?", options: [{ key: "A", label: "好" }], status: "pending", source: "router", createdAt: at(1), ...extra } as Approval });
const stuck = (assistantId: string): Record<string, Job> =>
  ({ j: { id: "j", assistantId, title: "j", instruction: "", status: "failed", createdAt: at(9), endedAt: at(1), stats: { reads: 0, commands: 0, edits: 0 }, activity: [] } as Job });

const world = (extra: Partial<Parameters<typeof elsewhere>[0]> = {}) =>
  ({ assistants: [person("hob"), person("garden"), person("trip")], groups: [], jobs: {}, approvals: {}, routines: [], query: "", ...extra }) as Parameters<typeof elsewhere>[0];
const inHob = { gsel: null, sel: "hob", tsel: null };
const show = (s: Parameters<typeof elsewhere>[0], here: Parameters<typeof elsewhere>[1] = inHob) => {
  const hit = elsewhere(s, here);
  return hit && [hit.row.id, hit.mark, hit.own];
};

describe("侧边栏按钮上露出的那一位", () => {
  it("别处没有动静、只有眼前这位有动静时，什么都不露", () => {
    expect(show(world())).toBeUndefined();
    expect(show(world({ assistants: [person("hob", { unread: 2, busy: true }), person("garden")] }))).toBeUndefined();
    expect(show(world({ approvals: ask({ assistantId: "hob" }) }))).toBeUndefined();
  });

  it("先后是等你处理、受阻、有新消息、进行中", () => {
    const busy = person("trip", { busy: true }), unread = person("garden", { unread: 1 });
    expect(show(world({ assistants: [person("hob"), busy] }))).toEqual(["trip", "busy", false]);
    expect(show(world({ assistants: [person("hob"), busy, unread] }))).toEqual(["garden", undefined, false]);
    expect(show(world({ assistants: [person("hob"), unread, { ...busy, unread: 1 }], jobs: stuck("trip") }))?.slice(0, 2)).toEqual(["trip", "stuck"]);
    expect(show(world({ assistants: [person("hob"), person("garden"), { ...busy, unread: 1 }], jobs: stuck("trip"), approvals: ask({ assistantId: "garden" }) }))).toEqual(["garden", "ask", false]);
  });

  it("眼前这位的别的话题有动静，算自己的；正开着的那个话题不算", () => {
    const s = world({ assistants: [person("hob", { unread: 3 }), person("garden")], assistantTopics: [topic("t1", "hob", { unread: 3 }), topic("t2", "hob")] });
    expect(show(s, { gsel: null, sel: "hob", tsel: "t2" })).toEqual(["hob", undefined, true]);
    expect(show(s, { gsel: null, sel: "hob", tsel: "t1" })).toBeUndefined();
    const asking = world({ approvals: ask({ assistantId: "hob", topicId: "t1" }), assistantTopics: [topic("t1", "hob")] });
    expect(show(asking)).toEqual(["hob", "ask", true]);
    expect(show(asking, { gsel: null, sel: "hob", tsel: "t1" })).toBeUndefined();
  });

  it("在群里时，同一个群的别的话题算自己的，助手算别人", () => {
    const groups = [team("g"), team("g-1", { parentId: "g" }), team("g-2", { parentId: "g" })];
    const s = world({ groups, approvals: ask({ assistantId: "hob", groupId: "g-2" }) });
    expect(show(s, { gsel: "g-1", sel: null, tsel: null })).toEqual(["g", "ask", true]);
    expect(show(s, { gsel: "g-2", sel: null, tsel: null })).toBeUndefined();
    expect(show(s)).toEqual(["g", "ask", false]);
  });
});

describe("侧边栏平时列几行", () => {
  const rows = conversations(Array.from({ length: 9 }, (_, i) => person(`a${i}`)), []);
  const ids = (must: string[], list = rows) => briefRows(list, (row) => must.includes(row.id)).map((row) => row.id);
  const order = rows.map((row) => row.id);

  it("六个以内全列；再多只列五个，先后不变", () => {
    expect(ids([], rows.slice(0, 6))).toHaveLength(6);
    expect(ids([])).toEqual(order.slice(0, 5));
  });

  it("必须露出来的排在后面也在里面，占掉前面的名额；多过五个就都列", () => {
    expect(ids([order[8]!])).toEqual([...order.slice(0, 4), order[8]]);
    expect(ids(order.slice(2))).toEqual(order.slice(2));
  });
});
