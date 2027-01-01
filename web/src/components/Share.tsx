// 分享会话、助手和应用：对话里的确认卡，和别人打开链接看到的那一页。卡上的缩略图就是这一页缩小了画的，看到的和发出去的一样。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Card, CardRecord } from "../../../shared/cards.ts";
import { cronToChinese } from "../../../shared/cron-text.ts";
import { currentLocale, t } from "../../../shared/i18n.ts";
import type { AppSummary, Approval, ConversationPreview, Draft, SharedConversation, SharedItem } from "../../../shared/types.ts";
import { splitTables } from "../markdown.ts";
import { Icon } from "../icons.tsx";
import { appUrl } from "../base-url.ts";
import { saveFile, savePicture } from "../save-picture.ts";
import { answer, createDraft, loadShare, previewPicked, revokeShare, select, setNotice, sharePack, sharePicked, sharePickedMessages, stopPicking, useAppSelect } from "../store.ts";
import { copyText } from "../clipboard.ts";
import { Avatar } from "../sprites.tsx";
import { AppIcon } from "./AppIcon.tsx";
import { CardView } from "./CardView.tsx";
import { Markdown } from "./Markdown.tsx";

const inlineCard = (card: Card): CardRecord => ({ id: "inline", owner: { type: "assistant", assistantId: "" }, card, status: "open", createdAt: "" });

/** image：图片地址怎么拼，默认就在这台 Hob 上。 */
export function SharePage({ share, footer, image = appUrl, onTitle }: { share: SharedConversation; footer?: ReactNode; image?: (path: string) => string; onTitle?: (title: string) => void }) {
  return (
    <article className="share-page">
      <header>
        {onTitle ? <h1 contentEditable="plaintext-only" suppressContentEditableWarning role="textbox" aria-label={t("标题")} title={t("点击修改标题")} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} onInput={(e) => onTitle(e.currentTarget.textContent ?? "")}>{share.title}</h1> : <h1>{share.title}</h1>}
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

const PART_ICON = { rules: "rule", skill: "book", routine: "clock", plugin: "plugin", config: "gear", data: "lock" } as const;

const list = (names: string[]) => new Intl.ListFormat(currentLocale()).format(names);
/** 每一行的标题和说明：名字是用户起的，其余按看的人的语言写。 */
function partText({ kind, names, schedules = [] }: SharedItem["parts"][number]): [string, string] {
  if (kind === "rules") return [t("工作规则"), names.join(currentLocale() === "en" ? " " : "")];
  if (kind === "skill") return [list(names), t("{n} 个技能", { n: names.length })];
  if (kind === "routine") return [names[0]!, list(schedules.map((at) => cronToChinese(at, currentLocale())))];
  if (kind === "plugin") return [list(names), t("添加后需连接自己的账号")];
  if (kind === "config") return [list(names), t("安装时填写")];
  return [t("数据仅保存在自己的 Hob 中"), t("不包含分享者的数据")];
}

const OWN_KEY = "hob.own-address";
/** 分享的人用的是内网地址：官方服务取不到，只能装到同一个网络里的 Hob。 */
const nearby = () => /^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)|\.(local|lan|ts\.net)$/.test(location.hostname);

/** 添加到哪里：直接装，或者填自己部署的那台的地址，或者把链接发给它。 */
function AddTo({ app, onAdd }: { app: boolean; onAdd: (hob?: string) => void }) {
  const [lan] = useState(nearby), [own, setOwn] = useState(lan), [hob, setHob] = useState(() => localStorage.getItem(OWN_KEY) ?? ""), [copied, setCopied] = useState(false);
  const open = () => {
    const url = URL.parse(/^https?:\/\//i.test(hob.trim()) ? hob.trim() : `https://${hob.trim()}`);
    if (!url) return;
    const address = `${url.origin}${url.pathname.replace(/\/+$/, "")}/`;
    localStorage.setItem(OWN_KEY, address);
    onAdd(address);
  };
  return (
    <div className="share-add">
      {lan ? null : <button className="hob-btn hob-btn-primary" onClick={() => onAdd()}>{app ? t("安装到我的 Hob") : t("添加到我的 Hob")}</button>}
      {own ? <form className="share-own-form" onSubmit={(e) => { e.preventDefault(); open(); }}>
        <div><input inputMode="url" autoCapitalize="none" autoCorrect="off" required autoFocus={!lan} placeholder="https://hob.example.com" aria-label={t("Hob 的地址")} value={hob} onChange={(e) => setHob(e.target.value)} /><button className="hob-btn">{t("打开")}</button></div>
        <button type="button" className="share-own" onClick={() => void copyText(location.href).then(setCopied)}>{copied ? t("已复制") : t("或复制链接，发送给自己的 Hob")}</button>
      </form> : <button className="share-own" onClick={() => setOwn(true)}>{t("使用自部署的 Hob")}</button>}
    </div>
  );
}

/** 别人打开助手、应用的链接看到的介绍页：是什么、能怎么用、装进去有哪些东西，点一下装进自己的 Hob。onAdd 不给就是分享的人自己在看。 */
export function SharedItemPage({ item, onAdd, footer }: { item: SharedItem; onAdd?: (hob?: string) => void; footer?: ReactNode }) {
  const app = item.kind === "app";
  return (
    <article className="share-page share-item">
      <header>
        {app ? <AppIcon app={{ id: item.name, icon: item.icon } as AppSummary} size={72} /> : <Avatar assistantId="shared" sprite={item.sprite ?? "hob"} size={80} />}
        <h1>{item.name}</h1>
        <p>{item.summary}</p>
        {onAdd ? <AddTo app={app} onAdd={onAdd} /> : null}
      </header>
      {item.shots?.length ? <div className="share-shots">{item.shots.map((src) => <img key={src} src={src} alt="" />)}</div> : null}
      {item.asks?.length ? <section>
        <h2>{t("使用示例")}</h2>
        <ul className="share-asks">{item.asks.map((ask) => <li key={ask}><Icon name="follow" size={14} /><span>{ask}</span></li>)}</ul>
      </section> : null}
      {item.parts.length ? <section>
        <h2>{app ? t("安装后") : t("包含内容")}</h2>
        <Parts parts={item.parts} />
      </section> : null}
      {footer}
    </article>
  );
}

export function Parts({ parts }: Pick<SharedItem, "parts">) {
  return <ul className="share-parts">{parts.map((part, i) => { const [title, note] = partText(part); return <li key={i}><Icon name={PART_ICON[part.kind]} size={18} /><span><strong>{title}</strong><small>{note}</small></span></li>; })}</ul>;
}

/** 收到别人分享的助手：和分享页一个样子，点「添加」才装。 */
export function SharedDraftCard({ draft, shared: { item, scripts } }: { draft: Draft; shared: NonNullable<Draft["shared"]> }) {
  const made = useAppSelect((s) => s.assistants.find((one) => one.id === draft.createdAssistantId)), pending = draft.status === "pending";
  const add = () => { if (!scripts || window.confirm(t("该助手包含会自动运行的脚本，请确认来源可信。继续添加？"))) void createDraft(draft.id); };
  return (
    <div className="b q qhandoff share-card share-item share-got">
      <header>
        <Avatar assistantId={made?.id ?? "shared"} sprite={made?.sprite ?? draft.sprite} size={52} />
        <span><strong>{made?.name ?? draft.name}</strong><small>{item.summary}</small></span>
      </header>
      {pending && item.parts.length ? <Parts parts={item.parts} /> : null}
      {pending || made ? <div className="share-acts"><button className="hob-btn hob-btn-primary" onClick={() => (pending ? add() : void select(made!.id))}>{pending ? t("添加") : t("打开")}</button></div> : null}
    </div>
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

/** 勾选要分享的消息时，输入框的位置换成这一条。 */
export function SharePickBar({ mobile = false }: { mobile?: boolean }) {
  const count = useAppSelect((s) => sharePicked(s)?.length ?? 0), [preview, setPreview] = useState(false);
  const bar = (
    <div className={`${mobile ? "mcomp" : "comp"} share-pick-bar`}>
      <button className="hob-btn" onClick={stopPicking}>{t("取消")}</button>
      <span role="status">{count ? t("已选 {n} 条", { n: count }) : t("请选择要分享的消息")}</span>
      <button className="hob-btn hob-btn-primary" disabled={!count} onClick={() => setPreview(true)}>{t("下一步")}</button>
      {preview ? createPortal(<SharePreview onClose={() => setPreview(false)} />, document.body) : null}
    </div>
  );
  return mobile ? <div className="mcomp-wrap">{bar}</div> : <div className="compwrap"><div className="col">{bar}</div></div>;
}

/** 分享之前看到的样子：和别人打开的一样，标题可以改。 */
function SharePreview({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), page = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ConversationPreview>(), [title, setTitle] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const failed = (e: unknown) => setError(e instanceof Error && e.message ? e.message : t("分享失败"));
  useEffect(() => { dialog.current?.showModal(); previewPicked().then((value) => { setView(value); setTitle(value.share.title); }, failed); }, []);
  const run = (work: () => Promise<unknown>) => { setBusy(true); setError(""); work().catch(failed).finally(() => setBusy(false)); };
  const offline = view?.reach === "none", note = error || (offline ? t("未开启远程访问，仅可保存为图片。") : view?.reach === "local" ? t("该链接仅限同一网络内打开。") : "");
  return (
    <dialog className="share-full" ref={dialog} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <button className="hob-icon-btn hob-icon-btn-lg share-close" title={t("关闭")} aria-label={t("关闭")} onClick={() => dialog.current?.close()}><Icon name="close" size={18} /></button>
      {view ? <div ref={page}><SharePage share={view.share} onTitle={setTitle} footer={<ShareFooter />} /></div> : <div className="share-page" />}
      <div className="share-check stack">
        {note ? <span role="status">{note}</span> : null}
        <div className="share-acts">
          <button className={`hob-btn${offline ? " hob-btn-primary" : ""}`} disabled={!view || busy} onClick={() => run(() => savePicture(title, page.current!))}>{t("保存图片")}</button>
          {offline ? null : <button className="hob-btn hob-btn-primary" disabled={!view || busy} onClick={() => run(() => sharePickedMessages(title))}>{t("生成链接")}</button>}
        </div>
      </div>
    </dialog>
  );
}

/** 分享卡。助手和应用：看一眼要发出去的样子、隐去了什么，点一下才生成链接；对话在预览里就分享好了。分享以后是这张卡，换成链接到什么时候、复制和收回。 */
export function ShareCard({ approval, fresh }: { approval: Approval; fresh: boolean }) {
  const share = approval.share!, item = share.item, full = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false), [whole, setWhole] = useState<SharedConversation>();
  const pending = approval.status === "pending", done = approval.status === "answered" && Boolean(share.url || share.file) && !share.revoked;
  const until = new Date(Date.parse(approval.answeredAt ?? share.at) + share.days * 86400000), expired = Boolean(share.url) && until.getTime() < Date.now();
  const live = done && !expired, date = until.toLocaleDateString(currentLocale(), { month: "long", day: "numeric" });
  const copy = async () => { setCopied(await copyText(share.url!)); window.setTimeout(() => setCopied(false), 2000); };
  const load = async () => { const value = whole ?? (item || (share.count ?? 0) > share.messages.length ? await loadShare(approval.id) : share); if (value) setWhole(value); };
  const save = () => void sharePack(approval.id).then((zip) => saveFile(zip, share.title, "zip")).then((saved) => { if (saved && pending) void answer(approval.id, { key: share.reach === "none" ? "A" : "C" }); }, () => setNotice(t("文件保存失败")));
  const lanOnly = share.reach === "local" ? t("该链接仅限同一网络内打开。") : "";
  const [state, note] = pending ? [share.hidden.length ? t("已隐去{list}。", { list: list(share.hidden) }) : "", (share.reach === "none" ? t("未开启远程访问，将保存为文件，可直接发送给他人。") : t("获得链接的人都可以添加，{n} 天后失效。", { n: share.days })) + lanOnly]
    : live ? (share.file ? [t("已保存为文件"), t("对方将文件发送给自己的 Hob 即可添加。")] : [t("已分享"), (item ? t("{date}前，获得链接的人都可以添加。", { date }) : t("{date}前，获得链接的人都可以查看。", { date })) + lanOnly])
    : share.revoked ? [t("已收回"), t("链接已不能打开。")] : expired ? [t("已到期"), t("链接已不能打开。")] : [t("未分享"), t("没有生成链接。")];
  const view = () => { full.current?.showModal(); void load(); };
  const saveButton = (main: boolean, label: string) => <button className={`hob-btn${main ? " hob-btn-primary" : ""}`} onClick={save}>{label}</button>;
  return (
    <div className={`b q qhandoff share-card${fresh ? " enter" : ""}${pending || live ? "" : " off"}`}>
      <button className="share-thumb" title={t("查看完整内容")} aria-label={t("查看完整内容")} onClick={view}>
        <span inert>{item ? <SharedItemPage item={item} /> : <SharePage share={share} />}</span>
      </button>
      {state ? <div className="qhandoff-task">{state}</div> : null}
      {pending && share.kept?.length ? <div className="qhandoff-screen">{t("仍包含{list}。", { list: list(share.kept) })}</div> : null}
      <div className="qhandoff-screen">{note}</div>
      {pending ? <div className="share-acts">
        {saveButton(share.reach === "none", t("保存文件"))}
        {share.reach !== "none" ? <button className="hob-btn hob-btn-primary" onClick={view}>{t("分享")}</button> : null}
      </div> : live ? <div className="share-acts">
        {share.file ? saveButton(false, t("再次保存")) : <>
          <button className="hob-btn" onClick={() => void revokeShare(approval.id)}>{t("收回")}</button>
          <button className="hob-btn hob-btn-primary" onClick={() => void copy()}>{copied ? t("已复制") : t("复制链接")}</button>
        </>}
      </div> : null}
      <dialog className="share-full" ref={full} onClick={(e) => { if (e.target === e.currentTarget) full.current?.close(); }}>
        <button className="hob-icon-btn hob-icon-btn-lg share-close" title={t("关闭")} aria-label={t("关闭")} onClick={() => full.current?.close()}><Icon name="close" size={18} /></button>
        {item ? <>
          <SharedItemPage item={item} />
          {whole?.full ? <section className="share-texts">
            <h2>{t("全部内容")}</h2>
            {whole.full.map((part, i) => <details key={i} open={part.text.length < 600}><summary>{part.title}</summary><p>{part.text}</p></details>)}
          </section> : null}
        </> : <SharePage share={whole ?? share} footer={<ShareFooter />} />}
        {pending ? <div className="share-check">
          <span>{t("请检查是否仍有隐私信息。")}</span>
          {share.reach === "none" ? saveButton(true, t("保存文件")) : <button className="hob-btn hob-btn-primary" onClick={() => { full.current?.close(); void answer(approval.id, { key: "A" }); }}>{t("确认分享")}</button>}
        </div> : null}
      </dialog>
    </div>
  );
}
