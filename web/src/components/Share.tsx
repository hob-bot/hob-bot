// 分享会话：对话里的确认卡，和别人打开链接看到的那一页。卡上的缩略图就是这一页缩小了画的，看到的和发出去的一样。
import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Card, CardRecord } from "../../../shared/cards.ts";
import { currentLocale, t } from "../../../shared/i18n.ts";
import type { AppSummary, Approval, SharedConversation, SharedItem } from "../../../shared/types.ts";
import { splitTables } from "../markdown.ts";
import { Icon } from "../icons.tsx";
import { appUrl } from "../base-url.ts";
import { savePicture } from "../save-picture.ts";
import { answer, loadShare, revokeShare, setNotice } from "../store.ts";
import { copyText } from "../clipboard.ts";
import { Avatar } from "../sprites.tsx";
import { AppIcon } from "./AppIcon.tsx";
import { CardView } from "./CardView.tsx";
import { Markdown } from "./Markdown.tsx";

const inlineCard = (card: Card): CardRecord => ({ id: "inline", owner: { type: "assistant", assistantId: "" }, card, status: "open", createdAt: "" });

/** image：图片地址怎么拼，默认就在这台 Hob 上。 */
export function SharePage({ share, footer, image = appUrl }: { share: SharedConversation; footer?: ReactNode; image?: (path: string) => string }) {
  return (
    <article className="share-page">
      <header>
        <h1>{share.title}</h1>
        <small>{new Date(share.at).toLocaleDateString(currentLocale(), { dateStyle: "long" })}</small>
      </header>
      {share.messages.map((message, i) => {
        const name = message.name && message.name !== share.messages[i - 1]?.name ? <small key={`${i}-n`} className="share-name">{message.name}</small> : null;
        if (message.card) return [name, <div key={i} className="share-sui"><CardView record={inlineCard(message.card)} fresh={false} bare readOnly className="inline-card" /></div>];
        if (message.image) return [name, <img key={i} className="share-img" src={image(message.image)} alt={t("图片")} />];
        if (message.from === "user") return <div key={i} className="u"><span className="u-text">{message.text}</span></div>;
        return [name, ...splitTables(message.text ?? "").map((part, j) => <div key={`${i}-${j}`} className={part.table ? "tablecard" : "b"}><Markdown text={part.md} /></div>)];
      })}
      {footer}
    </article>
  );
}

const PART_ICON = { rules: "rule", skill: "book", routine: "clock", plugin: "plugin", reminder: "bell", data: "lock" } as const;

/** 别人打开助手、应用的链接看到的介绍页：是什么、能怎么用、装进去有哪些东西，点一下装进自己的 Hob。 */
export function SharedItemPage({ item, onAdd, footer }: { item: SharedItem; onAdd: (hob?: string) => void; footer?: ReactNode }) {
  const app = item.kind === "app", [own, setOwn] = useState(false), [hob, setHob] = useState(""), [copied, setCopied] = useState(false);
  return (
    <article className="share-page share-item">
      <header>
        {app ? <AppIcon app={{ id: item.name, icon: item.icon } as AppSummary} size={72} /> : <Avatar assistantId="shared" sprite={item.sprite ?? "hob"} size={80} />}
        <h1>{item.name}</h1>
        <p>{item.summary}</p>
        <div className="share-add">
          <button className="hob-btn hob-btn-primary" onClick={() => onAdd()}>{app ? t("安装到我的 Hob") : t("添加到我的 Hob")}</button>
          {own ? <form className="share-own-form" onSubmit={(e) => { e.preventDefault(); onAdd(hob.trim()); }}>
            <div><input type="url" required autoFocus placeholder="https://hob.example.com" aria-label={t("Hob 的地址")} value={hob} onChange={(e) => setHob(e.target.value)} /><button className="hob-btn">{t("打开")}</button></div>
            <button type="button" className="share-own" onClick={() => void copyText(location.href).then(setCopied)}>{copied ? t("已复制") : t("或复制链接，发送给自己的 Hob")}</button>
          </form> : <button className="share-own" onClick={() => setOwn(true)}>{t("使用自部署的 Hob")}</button>}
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
  const share = approval.share!, full = useRef<HTMLDialogElement>(null), page = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false), [whole, setWhole] = useState<SharedConversation>();
  const pending = approval.status === "pending", done = approval.status === "answered" && Boolean(share.url || share.file) && !share.revoked;
  const list = (items: string[]) => new Intl.ListFormat(currentLocale()).format(items);
  const until = new Date(Date.parse(approval.answeredAt ?? share.at) + share.days * 86400000), expired = Boolean(share.url) && until.getTime() < Date.now();
  const live = done && !expired;
  const copy = async () => { setCopied(await copyText(share.url!)); window.setTimeout(() => setCopied(false), 2000); };
  const load = async () => { const value = whole ?? ((share.count ?? 0) > share.messages.length ? await loadShare(approval.id) : share); if (value) flushSync(() => setWhole(value)); return value; };
  const download = async () => { const value = await load(); return Boolean(value) && await savePicture(value!.title, page.current!).catch(() => { setNotice(t("图片生成失败")); return false; }); };
  const save = () => void download().then((saved) => { if (saved && pending) void answer(approval.id, { key: share.reach === "none" ? "A" : "C" }); });
  const nearby = share.reach === "local" ? t("该链接仅限同一网络内打开。") : "";
  const [state, note] = pending ? [t("隐私信息可能有遗漏，分享前请查看完整内容。"), [share.hidden.length && t("已隐去{list}。", { list: list(share.hidden) }), share.kept?.length && t("仍包含{list}。", { list: list(share.kept) }), (share.reach === "none" ? t("未开启远程访问，将保存为图片，可直接发送给他人。") : t("获得链接的人都可以查看，{n} 天后失效。", { n: share.days })) + nearby].filter(Boolean).join(currentLocale() === "en" ? " " : "")]
    : live ? (share.file ? [t("已保存为图片"), t("发送该图片即可分享。")] : [t("已分享"), t("{date}前，获得链接的人都可以查看。", { date: until.toLocaleDateString(currentLocale(), { month: "long", day: "numeric" }) }) + nearby])
    : share.revoked ? [t("已收回"), t("链接已不能打开。")] : expired ? [t("已到期"), t("链接已不能打开。")] : [t("未分享"), t("没有生成链接。")];
  const saveButton = (main: boolean, label: string) => <button className={`hob-btn${main ? " hob-btn-primary" : ""}`} onClick={save}>{label}</button>;
  return (
    <div className={`b q qhandoff share-card${fresh ? " enter" : ""}${pending || live ? "" : " off"}`}>
      <button className="share-thumb" title={t("查看完整内容")} aria-label={t("查看完整内容")} onClick={() => { full.current?.showModal(); void load(); }}>
        <span inert><SharePage share={share} /></span>
        <em>{t("查看完整内容")}</em>
      </button>
      <div className="qhandoff-task">{state}</div>
      <div className="qhandoff-screen">{note}</div>
      {pending ? <div className="share-acts">
        {saveButton(share.reach === "none", t("保存图片"))}
        {share.reach !== "none" ? <button className="hob-btn hob-btn-primary" onClick={() => void answer(approval.id, { key: "A" })}>{t("分享")}</button> : null}
      </div> : live ? <div className="share-acts">
        {share.file ? saveButton(false, t("再次保存")) : <>
          <button className="hob-btn" onClick={() => void revokeShare(approval.id)}>{t("收回")}</button>
          <button className="hob-btn hob-btn-primary" onClick={() => void copy()}>{copied ? t("已复制") : t("复制链接")}</button>
        </>}
      </div> : null}
      <dialog className="share-full" ref={full} onClick={(e) => { if (e.target === e.currentTarget) full.current?.close(); }}>
        <button className="hob-icon-btn hob-icon-btn-lg share-close" title={t("关闭")} aria-label={t("关闭")} onClick={() => full.current?.close()}><Icon name="close" size={18} /></button>
        <div ref={page}><SharePage share={whole ?? share} footer={<ShareFooter />} /></div>
      </dialog>
    </div>
  );
}
