import { t } from "../../shared/i18n.ts";
import type { AssistantSummary, AssistantTopicSummary, GroupSummary } from "../../shared/types.ts";
import { exportConversationMarkdown } from "./download.ts";
import type { IconName } from "./icons.tsx";
import { pickToShare, startShare } from "./store.ts";

/** 眼前这段对话能做的事：手机在对话右上角的「…」里，电脑在右栏标题旁的「…」里。 */
export function conversationActions({ g, a, topic }: { g?: GroupSummary; a?: Pick<AssistantSummary, "id" | "primary">; topic?: Pick<AssistantTopicSummary, "id"> }): { icon: IconName; label: string; run: () => void }[] {
  return [
    { icon: "share", label: t("分享对话"), run: () => pickToShare() },
    ...(!g && !topic && a && !a.primary ? [{ icon: "user" as const, label: t("分享助手"), run: () => void startShare() }] : []),
    { icon: "dl", label: t("导出 Markdown"), run: () => void exportConversationMarkdown(g ? { kind: "group", id: g.id } : { kind: "assistant", id: a!.id, ...(topic ? { topicId: topic.id } : {}) }) },
  ];
}
