// 分享会话：对话里的确认卡，和别人打开链接看到的那一页。卡上的缩略图就是这一页缩小了画的，看到的和发出去的一样。
import { useRef, useState, type ReactNode } from "react";
import { currentLocale, t } from "../../../shared/i18n.ts";
import type { AppSummary, Approval, SharedConversation, SharedItem } from "../../../shared/types.ts";
import { splitTables } from "../markdown.ts";
import { Icon } from "../icons.tsx";
import { answer, revokeShare } from "../store.ts";
import { copyText } from "../clipboard.ts";
import { Avatar } from "../sprites.tsx";
import { AppIcon } from "./AppIcon.tsx";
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

const PART_ICON = { rules: "rule", skill: "book", routine: "clock", plugin: "plugin", reminder: "bell", data: "lock" } as const;

/** 别人打开助手、应用的链接看到的介绍页：是什么、能怎么用、装进去有哪些东西，点一下装进自己的 Hob。 */
export function SharedItemPage({ item, onAdd, onOwn, footer }: { item: SharedItem; onAdd: () => void; onOwn: () => void; footer?: ReactNode }) {
  const app = item.kind === "app";
  return (
    <article className="share-page share-item">
      <header>
        {app ? <AppIcon app={{ id: item.name, icon: item.icon } as AppSummary} size={72} /> : <Avatar assistantId="shared" sprite={item.sprite ?? "hob"} size={80} />}
        <h1>{item.name}</h1>
        <p>{item.summary}</p>
        <div className="share-add">
          <button className="hob-btn hob-btn-primary" onClick={onAdd}>{app ? t("安装到我的 Hob") : t("添加到我的 Hob")}</button>
          <button className="share-own" onClick={onOwn}>{t("使用自部署的 Hob")}</button>
        </div>
      </header>
      {item.shots?.length ? <div className="share-shots">{item.shots.map((src) => <img key={src} src={src} alt="" />)}</div> : null}
      {item.asks?.length ? <section>
        <h2>{t("使用示例")}</h2>
        <ul className="share-asks">{item.asks.map((ask) => <li key={ask}><Icon name="follow" size={14} /><span>{ask}</span></li>)}</ul>
      </section> : null}
      <section>
        <h2>{app ? t("安装后") : t("包含内容")}</h2>
        <ul className="share-parts">{item.parts.map((part) => <li key={part.title}><Icon name={PART_ICON[part.kind]} size={18} /><span><strong>{part.title}</strong><small>{part.note}</small></span></li>)}</ul>
      </section>
      {footer}
    </article>
  );
}

/** 分享页最下面：说明是谁做的。 */
export function ShareFooter({ item }: { item?: boolean }) {
  return (
    <footer className="share-foot">
      <Avatar assistantId="hob" sprite="hob" size={36} />
      <span><strong>{item ? "Hob" : t("由 Hob 完成")}</strong><small>{t("你的 7×24 小时 AI 助手团队")}</small></span>
      <a className="hob-btn" href="https://hob-bot.com" target="_blank" rel="noreferrer">{t("了解 Hob")}</a>
    </footer>
  );
}

/** 分享卡：看一眼要发出去的样子、隐去了什么，点一下才生成链接。分享以后还是这张卡，换成链接到什么时候、复制和收回。 */
export function ShareCard({ approval, fresh }: { approval: Approval; fresh: boolean }) {
  const share = approval.share!, full = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  const pending = approval.status === "pending", live = approval.status === "answered" && share.url && !share.revoked;
  const until = new Date(Date.parse(approval.answeredAt ?? share.at) + share.days * 86400000).toLocaleDateString(currentLocale(), { month: "long", day: "numeric" });
  const copy = async () => { setCopied(await copyText(share.url!)); window.setTimeout(() => setCopied(false), 2000); };
  return (
    <div className={`b q qhandoff share-card${fresh ? " enter" : ""}${pending || live ? "" : " off"}`}>
      <button className="share-thumb" title={t("查看完整内容")} aria-label={t("查看完整内容")} onClick={() => full.current?.showModal()}>
        <span inert><SharePage share={share} /></span>
      </button>
      {pending
        ? share.hidden.length ? <div className="qhandoff-task">{t("已隐去{list}。", { list: new Intl.ListFormat(currentLocale()).format(share.hidden) })}</div> : null
        : <div className="qhandoff-task">{live ? t("已分享") : share.revoked ? t("已收回") : t("未分享")}</div>}
      <div className="qhandoff-screen">{pending ? t("获得链接的人都可以查看，{n} 天后失效。", { n: share.days }) : live ? t("{date}前，获得链接的人都可以查看。", { date: until }) : share.revoked ? t("链接已不能打开。") : t("没有生成链接。")}</div>
      {pending ? <div className="share-acts"><button className="hob-btn hob-btn-primary" onClick={() => void answer(approval.id, { key: "A" })}>{t("分享")}</button></div>
        : live ? <div className="share-acts">
          <button className="hob-btn" onClick={() => void revokeShare(approval.id)}>{t("收回")}</button>
          <button className="hob-btn hob-btn-primary" onClick={() => void copy()}>{copied ? t("已复制") : t("复制链接")}</button>
        </div> : null}
      <dialog className="share-full" ref={full} onClick={(e) => { if (e.target === e.currentTarget) full.current?.close(); }}>
        <button className="hob-icon-btn hob-icon-btn-lg share-close" title={t("关闭")} aria-label={t("关闭")} onClick={() => full.current?.close()}><Icon name="close" size={18} /></button>
        <SharePage share={share} footer={<ShareFooter />} />
      </dialog>
    </div>
  );
}
