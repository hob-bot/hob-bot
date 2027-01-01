// 分享会话：对话里的确认卡，和别人打开链接看到的那一页。卡上的缩略图就是这一页缩小了画的，看到的和发出去的一样。
import { useRef, type ReactNode } from "react";
import { currentLocale, t } from "../../../shared/i18n.ts";
import type { Approval, SharedConversation } from "../../../shared/types.ts";
import { splitTables } from "../markdown.ts";
import { Icon } from "../icons.tsx";
import { answer, revokeShare } from "../store.ts";
import { copyText } from "../clipboard.ts";
import { Avatar } from "../sprites.tsx";
import { Markdown } from "./Markdown.tsx";

export function SharePage({ share, footer }: { share: SharedConversation; footer?: ReactNode }) {
  return (
    <article className="share-page">
      <header>
        <h1>{share.title}</h1>
        <small>{new Date(share.at).toLocaleDateString(currentLocale(), { dateStyle: "long" })}</small>
      </header>
      {share.messages.map((message, i) => message.from === "user"
        ? <div key={i} className="u"><span className="u-text">{message.text}</span></div>
        : splitTables(message.text).map((part, j) => <div key={`${i}-${j}`} className={part.table ? "tablecard" : "b"}><Markdown text={part.md} /></div>))}
      {footer}
    </article>
  );
}

/** 分享页最下面：说明是谁做的。 */
export function ShareFooter() {
  return (
    <footer className="share-foot">
      <Avatar assistantId="hob" sprite="hob" size={36} />
      <span><strong>{t("由 Hob 完成")}</strong><small>{t("能替你做事的 AI 助手")}</small></span>
      <a className="hob-btn" href="https://hob-bot.com" target="_blank" rel="noreferrer">{t("了解 Hob")}</a>
    </footer>
  );
}

/** 分享卡：看一眼要发出去的样子、隐去了什么，点一下才生成链接。分享以后收成一行，能再复制、能收回。 */
export function ShareCard({ approval, fresh }: { approval: Approval; fresh: boolean }) {
  const share = approval.share!, full = useRef<HTMLDialogElement>(null);
  if (approval.status !== "pending") {
    const live = approval.status === "answered" && share.url && !share.revoked;
    return (
      <div className={`b q qhandoff qhandoff-done share-done${fresh ? " enter" : ""}`}>
        <Icon name="share" size={14} />
        <span className="qhandoff-done-state">{live ? t("已分享") : share.revoked ? t("已收回") : t("未分享")}</span>
        <span className="qhandoff-done-text">{share.title}</span>
        {live ? <><button onClick={() => void copyText(share.url!)}>{t("复制链接")}</button><button onClick={() => void revokeShare(approval.id)}>{t("收回")}</button></> : null}
      </div>
    );
  }
  return (
    <div className={`b q qhandoff share-card${fresh ? " enter" : ""}`}>
      <button className="share-thumb" title={t("查看完整内容")} aria-label={t("查看完整内容")} onClick={() => full.current?.showModal()}>
        <span inert><SharePage share={share} /></span>
      </button>
      {share.hidden.length ? <div className="qhandoff-task">{t("已隐去{list}。", { list: new Intl.ListFormat(currentLocale()).format(share.hidden) })}</div> : null}
      <div className="qhandoff-screen">{t("获得链接的人都可以查看，{n} 天后失效。", { n: share.days })}</div>
      <button className="hob-btn hob-btn-primary share-go" onClick={() => void answer(approval.id, { key: "A" })}>{t("分享")}</button>
      <dialog className="share-full" ref={full} onClick={(e) => { if (e.target === e.currentTarget) full.current?.close(); }}>
        <button className="hob-icon-btn hob-icon-btn-lg share-close" title={t("关闭")} aria-label={t("关闭")} onClick={() => full.current?.close()}><Icon name="close" size={18} /></button>
        <SharePage share={share} footer={<ShareFooter />} />
      </dialog>
    </div>
  );
}
