// 手机的侧边栏（照 App）：从对话左边拉出来，上面是助手和群，下面是选中那一个的话题，最下面搜索。
import { memo, useMemo, useRef, useState, type RefObject, type TouchEvent } from "react";
import { asksUser } from "../../../shared/activity-text.ts";
import { t } from "../../../shared/i18n.ts";
import { elsewhere, homeGroups, isLive, rowMark, type ConversationEntry } from "../home.ts";
import { Icon } from "../icons.tsx";
import { Avatar } from "../sprites.tsx";
import { openDrawer, openNewAssistantTopic, select, selectGroup, setMobileTab, shallow, showPhoneChat, useAppSelect, type State } from "../store.ts";
import { assistantTopicsOf, ownerGroup, topicsOf } from "../topics.ts";
import { triggerCommandPalette } from "./CommandPalette.tsx";
import { PlusButton } from "./GroupCreate.tsx";
import { GroupCluster, GroupRow, UnreadCount } from "./Groups.tsx";
import { AssistantRow } from "./HomeSections.tsx";
import { AssistantTopicRows, GroupTopicRows, NewTopicDialog } from "./Topics.tsx";

const pickDrawer = (s: State) => ({
  assistants: s.assistants, assistantTopics: s.assistantTopics, groups: s.groups, jobs: s.jobs, approvals: s.approvals, delegations: s.delegations,
  homeOrder: s.homeOrder, sel: s.sel, gsel: s.gsel, tsel: s.tsel,
});
const source = (s: ReturnType<typeof pickDrawer>) => ({ ...s, routines: [], query: "" });

/** 左上角打开侧边栏的按钮。别的对话有动静时，三条线旁边露出那一位的头像，角标说明是什么事；是眼前这位的别的话题就画 #。 */
export const DrawerButton = memo(function DrawerButton() {
  const s = useAppSelect(pickDrawer, shallow);
  const hit = useMemo(() => elsewhere(source(s), { gsel: s.gsel, sel: s.sel, tsel: s.tsel }), [s]);
  const row = hit?.row, name = row?.kind === "group" ? row.g.name : row?.a.name;
  const what = hit && name ? `${name}${t("，")}${hit.mark === "ask" ? t("等你处理") : hit.mark === "stuck" ? t("受阻") : hit.mark === "busy" ? t("进行中") : t("有新消息")}` : "";
  return (
    <button className="hob-icon-btn hob-icon-btn-float chead-btn left dr-open" title={t("侧边栏")} aria-label={what ? `${t("侧边栏")}${t("，")}${what}` : t("侧边栏")} onClick={openDrawer}>
      <Icon name="menu" size={20} />
      {hit && row ? (
        <span className="dr-face" key={row.id}>
          {hit.own ? <span className="topic-hash"><Icon name="hash" size={15} /></span>
            : row.kind === "group" ? <GroupCluster g={row.g} assistants={s.assistants} size={28} mark={hit.mark === "ask" || hit.mark === "busy" ? hit.mark : undefined} />
              : <Avatar assistantId={row.a.id} sprite={row.a.sprite} size={28} mark={hit.mark} />}
          {hit.own || !hit.mark ? <i className={`dr-dot${hit.mark === "ask" ? " ask" : ""}`} /> : null}
        </span>
      ) : null}
    </button>
  );
});

/** 平时只列五个，下面的话题才看得见；等你处理的、受阻的和选中的一定在里面，先后不变。 */
export function briefRows(rows: ConversationEntry[], must: (row: ConversationEntry) => boolean): ConversationEntry[] {
  if (rows.length <= 6) return rows;
  let left = 5 - rows.filter(must).length;
  return rows.filter((row) => must(row) || --left >= 0);
}

export const Drawer = memo(function Drawer() {
  const s = useAppSelect(pickDrawer, shallow);
  const [all, setAll] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [creating, setCreating] = useState(false);
  const g = useMemo(() => homeGroups(source(s)), [s.assistants, s.assistantTopics, s.groups, s.jobs, s.approvals, s.delegations, s.homeOrder]);
  const group = ownerGroup(s.groups, s.gsel), host = s.assistants.find((a) => a.id === s.sel);
  const hostId = group?.id ?? host?.id;
  const rows = [...g.pins, ...g.attention, ...g.rows];
  const few = all ? rows : briefRows(rows, (row) => row.id === hostId || ["ask", "stuck"].includes(rowMark(row, s) ?? ""));
  const rest = rows.filter((row) => !few.includes(row));
  const asks = Object.values(s.approvals).filter((ap) => ap.status === "pending" && asksUser(ap)).length, live = Object.values(s.jobs).filter(isLive).length;
  // 有话题的留在这里接着选话题；没有的、已经选中的直接去对话
  const pick = (id: string) => {
    const group = s.groups.some((x) => x.id === id);
    const topics: { closedAt?: string }[] = group ? topicsOf(s.groups, id) : assistantTopicsOf(s.assistantTopics, id);
    void (group ? selectGroup(id) : select(id));
    if (id !== hostId && topics.some((x) => !x.closedAt)) openDrawer();
    setAll(false);
  };
  const line = (row: ConversationEntry) => row.kind === "assistant"
    ? <AssistantRow key={row.id} a={row.a} size={40} sel={row.id === hostId} allowPin={false} onClick={() => pick(row.id)} />
    : <GroupRow key={row.id} g={row.g} size={40} sel={row.id === hostId} allowPin={false} onClick={() => pick(row.id)} />;
  const more = (label: string, open: boolean, toggle: () => void, unread = 0) => (
    <button className="dr-more" aria-expanded={open} onClick={toggle}><Icon name="down" size={15} /><span>{label}</span><UnreadCount n={unread} /></button>
  );
  return (
    <aside className="mdrawer" aria-label={t("侧边栏")}>
      <div className="dr-head">
        <h1 className="mtitle">{t("对话")}</h1>
        {asks ? <button className="dr-chip ask" onClick={() => setMobileTab("today")}>{t("{n} 件待处理", { n: asks })}</button> : null}
        {live ? <button className="dr-chip" onClick={() => setMobileTab("today")}>{t("{n} 个进行中", { n: live })}</button> : null}
      </div>
      <div className="dr-scroll">
        <div className="dr-sec"><span>{t("助手")}</span><PlusButton size={18} /></div>
        {few.map(line)}
        {all || rest.length ? more(all ? t("收起列表") : t("其余 {n} 个", { n: rest.length }), all, () => setAll(!all), rest.reduce((n, row) => n + (row.kind === "assistant" ? row.a.unread : row.g.unread), 0)) : null}
        {g.hidden.length && (all || !rest.length) ? more(`${t("收起的助手")} ${g.hidden.length}`, showHidden, () => setShowHidden(!showHidden)) : null}
        {showHidden && (all || !rest.length) ? g.hidden.map((a) => <AssistantRow key={a.id} a={a} size={40} sel={a.id === hostId} allowPin={false} onClick={() => pick(a.id)} />) : null}
        {group || host?.topics ? (
          <div className="dr-topics">
            <div className="dr-sec">
              <span>{t("话题")}</span>
              <button className="hob-icon-btn" title={t("创建新话题")} aria-label={t("创建新话题")} onClick={() => (group ? setCreating(true) : openNewAssistantTopic(host!.id))}><Icon name="plus" size={18} /></button>
            </div>
            {group ? <GroupTopicRows g={group} selectedId={s.gsel} /> : <AssistantTopicRows a={host!} assistants={s.assistants} drawer />}
          </div>
        ) : null}
      </div>
      <button className="dr-search" onClick={triggerCommandPalette}><Icon name="search" size={17} />{t("搜索对话和消息")}</button>
      {creating && group ? <NewTopicDialog group={group} onClose={() => setCreating(false)} /> : null}
    </aside>
  );
});

/** 手指在对话上往右拖就把侧边栏拉出来，往左拖收回；自己能横着滚的内容、正在改的字不抢。 */
export function useDrawerSwipe(stage: RefObject<HTMLDivElement | null>, state: "chat" | "drawer" | "list") {
  const drag = useRef<{ x: number; y: number; at: number; on: boolean; dx: number } | null>(null);
  const settle = () => { const el = stage.current; if (el) { el.style.transform = ""; el.style.transition = ""; } drag.current = null; };
  if (state === "list") return {};
  const open = state === "drawer";
  return {
    onTouchStart(event: TouchEvent) {
      drag.current = null;
      let el = event.target as HTMLElement | null;
      if (event.touches.length !== 1 || el?.closest("input[type=range]") || window.getSelection()?.toString()) return;
      for (; el && el !== event.currentTarget; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return;
      drag.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY, at: event.timeStamp, on: false, dx: 0 };
    },
    onTouchMove(event: TouchEvent) {
      const now = drag.current, el = stage.current;
      if (!now || !el) return;
      const dx = event.touches[0]!.clientX - now.x, dy = Math.abs(event.touches[0]!.clientY - now.y);
      if (!now.on) {
        if (dy > 10 && dy > Math.abs(dx)) { drag.current = null; return; }
        if (Math.abs(dx) < 12 || Math.abs(dx) < dy * 1.5) return;
        if (open ? dx > 0 : dx < 0) { drag.current = null; return; }
        now.on = true;
      }
      now.dx = dx;
      const width = Math.min(el.clientWidth * 0.82, 340);
      el.style.transition = "none";
      el.style.transform = `translateX(${Math.min(Math.max((open ? width : 0) + dx, 0), width)}px)`;
    },
    onTouchEnd(event: TouchEvent) {
      const now = drag.current;
      settle();
      if (!now?.on) return;
      const speed = now.dx / Math.max(event.timeStamp - now.at, 1);
      if (Math.abs(now.dx) > 110 || Math.abs(speed) > 0.35) open ? showPhoneChat() : openDrawer();
    },
    onTouchCancel: settle,
  };
}
