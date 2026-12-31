// 手机上「今天」那一页（侧边栏顶上的「N 件待处理」「N 个进行中」点进来）：按单手看一眼的节奏排。
// 从上往下：问候和日期；三个数字小方块，点了跳到下面那一块；等你处理一张张横着滑，选项直接点；
// 进行中一行一件；今天接下来的定时和做完的。区段、行和卡是两端共用的（HomeBits），这里只排顺序和间距。
import { memo, useMemo, useRef } from "react";
import { AgentTag } from "../brand-icons.tsx";
import { currentLocale, t } from "../../../shared/i18n.ts";
import { homeFeed } from "../home.ts";
import { Icon } from "../icons.tsx";
import { ChannelBadge } from "../channel-icons.tsx";
import { jumpToJob, openRoutine, shallow, useAppSelect, type State } from "../store.ts";
import { clock } from "../util.ts";
import { greeting } from "./Home.tsx";
import { AskCard, HomeSec, HomeTiles, LiveRow, type HomeTile } from "./HomeBits.tsx";
import { HomeScene } from "./HomeScene.tsx";

type Part = "asks" | "live" | "today";

const pickPhoneHome = (s: State) => ({
  assistants: s.assistants,
  assistantTopics: s.assistantTopics,
  groups: s.groups,
  jobs: s.jobs,
  approvals: s.approvals,
  routines: s.routines,
  channels: s.channels,
  apps: s.apps,
  query: s.query,
  tick: s.tick,
});

export const PhoneHome = memo(function PhoneHome() {
  const s = useAppSelect(pickPhoneHome, shallow);
  const page = useRef<HTMLElement>(null);
  const { now, data } = useMemo(() => {
    const now = Date.now();
    return { now, data: homeFeed(s, now) };
  }, [s.assistants, s.assistantTopics, s.groups, s.jobs, s.approvals, s.routines, s.apps, s.query, s.tick]);
  const primary = s.assistants.find((a) => a.primary) ?? s.assistants[0];
  const hour = new Date(now).getHours();
  const date = new Date(now).toLocaleDateString(currentLocale() === "en" ? "en-US" : "zh-CN", { month: "long", day: "numeric", weekday: "long" });
  const jump = (part: Part) => page.current?.querySelector(`[data-part="${part}"]`)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  const next = data.routines[0];
  const tiles: HomeTile[] = [
    ...(data.asks.length ? [{ n: data.asks.length, label: t("等你处理"), hot: true, onClick: () => jump("asks") }] : []),
    ...(data.live.length ? [{ n: data.live.length, label: t("进行中"), onClick: () => jump("live") }] : []),
    ...(data.done.length ? [{ n: data.done.length, label: t("今日已完成"), onClick: () => jump("today") }] : []),
    ...(!data.done.length && next ? [{ n: clock(new Date(next.at)), label: next.routine.name, onClick: () => openRoutine(next.routine.id) }] : []),
  ];
  return (
    <main className="ph" ref={page}>
      <header className="ph-head">
        <div className="ph-hi">
          <h1>{greeting(hour)}</h1>
          <p>{date}</p>
        </div>
        <HomeScene assistant={primary} hour={hour} busy={data.live.length > 0} compact />
      </header>

      <HomeTiles tiles={tiles} calm={data.asks.length ? undefined : t("暂无待处理")} />

      {data.asks.length ? (
        <HomeSec part="asks" icon="bell" title={t("等你处理")} count={data.asks.length}>
          <div className="hs-asks ph-asks">
            {data.asks.map((approval) => <AskCard key={approval.id} approval={approval} />)}
          </div>
        </HomeSec>
      ) : null}

      {data.live.length ? (
        <HomeSec part="live" icon="tasks" title={t("进行中")} count={data.live.length}>
          <div className="hs-live-list">
            {data.live.map((job) => <LiveRow key={job.id} job={job} now={now} />)}
          </div>
        </HomeSec>
      ) : null}

      {data.routines.length || data.done.length ? (
        <HomeSec part="today" icon="cal" title={t("今天")}>
          <div className="hs-group hs-today-g">
            {data.routines.slice(0, 3).map((item, idx) => {
              const platform = item.routine.channel ? s.channels?.lines.find((line) => line.id === item.routine.channel)?.platform : undefined;
              return (
                <button key={item.routine.id} className={`hs-row${idx === 0 ? " hs-next-up" : " hs-upcoming"}`} onClick={() => openRoutine(item.routine.id)}>
                  <span className={`hs-ic${idx === 0 ? " next" : " soon"}`}><Icon name="clock" size={idx === 0 ? 15 : 14} /></span>
                  <span className="hs-main"><span className="hs-t">{item.routine.name}{platform ? <ChannelBadge platform={platform} /> : null}</span></span>
                  <span className="hs-time">{clock(new Date(item.at))}</span>
                </button>
              );
            })}
            {data.done.length ? (
              <div className={`hs-done-list${data.routines.length ? " has-up" : ""}`}>
                {data.done.slice(0, 5).map((job) => (
                  <button key={job.id} className="hs-row hs-done" onClick={() => void jumpToJob(job.id)}>
                    <span className="hs-ic done"><Icon name="check" size={14} /></span>
                    <span className="hs-main"><span className="hs-t"><AgentTag agent={job.agent} named={false} />{job.title}</span></span>
                    <span className="hs-time">{clock(new Date(job.endedAt ?? job.createdAt))}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </HomeSec>
      ) : null}
    </main>
  );
});
