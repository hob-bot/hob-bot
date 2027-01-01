import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n.ts";
import type { Assistant, AssistantSummary, AssistantTopic, Draft } from "../../shared/types.ts";
import {
  assistantTopicDir,
  assistantTopicFile,
  assistantTopicRuleOverridesPath,
  assistantTopicsDir,
  assistantTopicStatePath,
  LAYOUT_VERSION,
} from "../src/config.ts";
import { createApp } from "../src/http.ts";
import { buildRouterTools } from "../src/router-tools.ts";
import type { HobRuntime } from "../src/runtime.ts";
import { Store } from "../src/store.ts";
import { makeHob, text, type TestHob } from "./helpers.ts";
import { fileOf, readFileSync, writeFileSync } from "./stored-files.ts";

afterEach(() => setLocale("zh-CN"));

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function addAssistant(hob: TestHob, id = "writer", extra: Partial<Assistant> = {}): Assistant {
  const base = hob.runtime.store.assistant("hob")!;
  const assistant: Assistant = {
    ...base,
    id,
    name: "写作助手",
    duty: "周报和文档",
    primary: false,
    pinned: false,
    sprite: "page",
    createdAt: "2026-11-26T00:00:00.000Z",
    ...extra,
  };
  hob.runtime.store.saveAssistant(assistant);
  return assistant;
}

async function appWithCookie(runtime: HobRuntime, home: string) {
  const app = createApp(runtime, { home });
  const login = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "test" }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  return { app, cookie };
}

describe("助手多话题：存储路径与 Store helper", () => {
  it("路径 helper、读写 AssistantTopic、空目录、坏文件抛错、state 局部更新与老数据兼容", () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      const store = hob.runtime.store;
      const aid = "writer";
      addAssistant(hob, aid);

      expect(LAYOUT_VERSION).toBe(2);
      expect(assistantTopicsDir(hob.home, aid)).toBe(join(hob.home, "assistants", aid, "topics"));
      expect(assistantTopicDir(hob.home, aid, "tp-1")).toBe(join(hob.home, "assistants", aid, "topics", "tp-1"));
      expect(assistantTopicFile(hob.home, aid, "tp-1")).toBe(join(hob.home, "assistants", aid, "topics", "tp-1", "topic.json"));
      expect(assistantTopicStatePath(hob.home, aid, "tp-1")).toBe(join(hob.home, "assistants", aid, "topics", "tp-1", "state.json"));
      expect(assistantTopicRuleOverridesPath(hob.home, aid, "tp-1")).toBe(join(hob.home, "assistants", aid, "topics", "tp-1", "rule-overrides.json"));
      expect(fileOf(store.assistantTopicLog(aid, "tp-1"))).toBe(join(hob.home, "assistants", aid, "topics", "tp-1", "router.jsonl"));

      // 老数据：没有 topics 字段读出就是单会话，没有 topics/ 目录返回 []
      expect(store.assistant(aid)?.topics).toBeUndefined();
      expect(store.assistantTopics(aid)).toEqual([]);
      expect(store.assistantTopic(aid, "tp-missing")).toBeUndefined();

      const t2: AssistantTopic = {
        id: "tp-second",
        assistantId: aid,
        name: "第二个话题",
        nameAuto: true,
        cwd: "/tmp/work",
        overrides: { models: { work: { ref: "hob-faux/faux-1", thinking: "low" } } },
        createdAt: "2026-11-26T02:00:00.000Z",
        createdBy: aid,
        closedAt: "2026-11-26T03:00:00.000Z",
        closeNote: "已完成",
      };
      const t1: AssistantTopic = {
        id: "tp-first",
        assistantId: aid,
        name: "第一个话题",
        createdAt: "2026-11-26T01:00:00.000Z",
        createdBy: "user",
      };
      store.saveAssistantTopic(t2);
      store.saveAssistantTopic(t1);

      // topics/ 下的非目录文件忽略，按 createdAt 排序
      writeFileSync(join(assistantTopicsDir(hob.home, aid), ".DS_Store"), "junk");
      const reopened = new Store(hob.home);
      expect(reopened.assistantTopic(aid, "tp-first")).toEqual(t1);
      expect(reopened.assistantTopic(aid, "tp-second")).toEqual(t2);
      expect(reopened.assistantTopics(aid)).toEqual([t1, t2]);

      // state 读写支持局部合并
      expect(reopened.assistantTopicState(aid, "tp-first")).toEqual({});
      reopened.saveAssistantTopicState(aid, "tp-first", { readAt: "2026-11-26T01:05:00.000Z" });
      reopened.saveAssistantTopicState(aid, "tp-first", { reactions: { m1: { user: "👍" } } });
      expect(reopened.assistantTopicState(aid, "tp-first")).toEqual({
        readAt: "2026-11-26T01:05:00.000Z",
        reactions: { m1: { user: "👍" } },
      });

      // 按 id 读坏 topic.json 抛错；列表 assistantTopics() 记日志并跳过坏文件
      const badDir = assistantTopicDir(hob.home, aid, "tp-bad");
      mkdirSync(badDir, { recursive: true });
      writeFileSync(join(badDir, "topic.json"), '"不是一个话题"');
      expect(() => reopened.assistantTopic(aid, "tp-bad")).toThrow(relative(hob.home, join(badDir, "topic.json")));
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect(reopened.assistantTopics(aid)).toEqual([t1, t2]);
      expect(errSpy).toHaveBeenCalled();
      errSpy.mockRestore();

      // 非法结构也抛错
      writeFileSync(join(badDir, "topic.json"), "[]");
      expect(() => reopened.assistantTopic(aid, "tp-bad")).toThrow(relative(hob.home, join(badDir, "topic.json")));
    } finally {
      hob.close();
    }
  });
});

describe("所有助手都能开话题", () => {
  it("以前的单会话助手直接就能开话题，原来的对话一字不动；旧版 App 的 topic-mode 原样返回", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      addAssistant(hob, "writer");
      hob.faux.setResponses([text("第一轮回复"), text("话题里的回复")]);
      await hob.runtime.router.send("writer", { text: "帮我记一件事" });
      await hob.runtime.router.waitIdle("writer");
      const log = fileOf(hob.runtime.store.routerLog("writer")), before = sha256(readFileSync(log));
      const { app, cookie } = await appWithCookie(hob.runtime, hob.home);

      expect((await app.request("/api/assistants/nope/topic-mode", { method: "POST", headers: { cookie } })).status).toBe(404);
      for (const [method, path, body] of [["POST", "/topic-mode", {}], ["PATCH", "", { topics: null }]] as const) {
        const res = await app.request(`/api/assistants/writer${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
        expect(res.status).toBe(200);
      }
      expect(hob.runtime.router.summary(hob.runtime.store.assistant("writer")!).topics?.enabledAt).toBe(hob.runtime.store.assistant("writer")!.createdAt);

      const made = await app.request("/api/assistants/writer/topics", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ text: "另外一件事" }) });
      expect(made.status).toBe(201);
      const [topic] = hob.runtime.store.assistantTopics("writer");
      await hob.runtime.router.waitIdle(`writer@${topic!.id}`);
      expect(sha256(readFileSync(log))).toBe(before);
    } finally {
      hob.close();
    }
  });

  it("新建的助手都带话题，旧版 App 传 topics: false 也一样", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      const tool = buildRouterTools(hob.runtime, "hob").find((item) => item.name === "create_assistant")!;
      expect((tool.parameters as { properties: Record<string, unknown> }).properties.topics).toBeUndefined();
      await tool.execute("call-1", { name: "规划搭子", duty: "计划安排", dutyLong: "负责行程和日常规划。", sprite: "page" });
      const made = hob.runtime.store.drafts().find((d) => d.name === "规划搭子")!;
      expect(hob.runtime.store.assistant(made.createdAssistantId!)?.topics?.enabledAt).toBeTruthy();

      const { app, cookie } = await appWithCookie(hob.runtime, hob.home);
      const draft: Draft = { id: "d-1", assistantId: "hob", status: "pending", name: "草稿", duty: "协作", dutyLong: "从草稿创建。", sprite: "page", topics: false, routines: [], routinesText: "", askFirst: [], createdAt: "2026-11-26T00:00:00.000Z" };
      hob.runtime.store.saveDraft(draft);
      const res = await app.request("/api/drafts/d-1/create", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ topics: false }) });
      expect(res.status).toBe(200);
      const { assistant } = (await res.json()) as { assistant: AssistantSummary };
      expect(hob.runtime.store.assistant(assistant.id)?.topics?.enabledAt).toBeTruthy();
    } finally {
      hob.close();
    }
  });
});
