// 手机（宽 < 768px）：底部标签栏（对话、发现、应用、我）和对话以外那几页 + 右栏内容的整页。对话那一页在 App.tsx，侧边栏在 Drawer.tsx。
import { Fragment, memo, useRef, type ReactNode } from "react";
import { t } from "../../../shared/i18n.ts";
import { useLayerMotion } from "../motion.ts";
import { Icon, type IconName } from "../icons.tsx";
import { hasAccount } from "../account.ts";
import { HomeNotice, hostedPages, useHostedNews, useHostedPageNews } from "../hosted.tsx";
import { openKnowledge, openPlugins, openSettings, openSettingsSection, openStars, setMobileTab, shallow, showPhoneChat, useAppSelect, type MobileTab, type PanelPage, type State } from "../store.ts";
import { PhoneHome } from "./PhoneHome.tsx";
import { FeedPage } from "./HomeBoard.tsx";
import { Apps } from "./Apps.tsx";
import { Panel } from "./Panel.tsx";
import { UpdateDot, availableVersion } from "./SettingsParts.tsx";

/** 「我」：最上面是自己的账号（几个人一起用时才有），下面是电脑左栏底部那几项，照手机设置页的分组卡片排；插件和设置有新版本时带着小圆点。 */
export function MobileMe() {
  const s = useAppSelect((st: State) => ({ update: st.update, pluginUpdates: st.pluginUpdates, desktop: st.desktop, me: st.me }), shallow);
  const pageNews = useHostedPageNews();
  const updateVersion = availableVersion(s.update);
  const desktopUpdate = s.desktop?.needsUpdate === true;
  const pluginUpdateCount = (s.pluginUpdates ?? []).length;
  const item = (icon: IconName, label: string, open: () => void, dot?: ReactNode) => (
    <button type="button" className="setitem" onClick={open}>
      <Icon name={icon} size={16} className="setitem-ic" />
      <span className="setitem-label">{label}{dot}</span>
      <Icon name="chev" size={15} className="setitem-chev" />
    </button>
  );
  return (
    <div className="mme">
      <div className="mhead"><h1 className="mtitle">{t("我")}</h1></div>
      <div className="setbody">
        <HomeNotice />
        {hasAccount(s.me) ? (
          <section className="set-mgroup">
            <div className="set-mgroup-card">
              <button type="button" className="setitem me-account" onClick={() => openSettingsSection("account")}>
                <Icon name="user" size={16} className="setitem-ic" />
                <span className="setitem-label"><strong>{s.me?.name}</strong>{s.me?.email ? <small>{s.me.email}</small> : null}</span>
                <Icon name="chev" size={15} className="setitem-chev" />
              </button>
            </div>
          </section>
        ) : null}
        <section className="set-mgroup">
          <div className="set-mgroup-card">
            {item("star", t("收藏"), openStars)}
            {item("archive", t("知识库"), openKnowledge)}
          </div>
        </section>
        <section className="set-mgroup">
          <div className="set-mgroup-card">
            {item("plugin", t("插件"), () => openPlugins(), pluginUpdateCount ? <UpdateDot label={t("{n} 个插件有新版本", { n: pluginUpdateCount })} /> : null)}
            {item("gear", t("设置"), openSettings, updateVersion || desktopUpdate ? <UpdateDot label={desktopUpdate && !updateVersion ? t("云桌面需要更新") : undefined} version={updateVersion ?? undefined} /> : null)}
            {hostedPages.filter((page) => page.shown(s.me)).map((page) => <Fragment key={page.id}>{item(page.icon, page.label(), () => openSettingsSection(page.id), pageNews[page.id] ? <UpdateDot label={pageNews[page.id]} /> : null)}</Fragment>)}
          </div>
        </section>
      </div>
    </div>
  );
}

const pickTabBar = (s: State) => ({
  tab: s.mobile === "list" && s.mtab !== "today" ? s.mtab : "chats",
  feedUnreadCount: s.feedUnreadCount,
  feed: s.feed,
  update: s.update,
  pluginUpdates: s.pluginUpdates,
});

/** 底部标签栏：「发现」写没看过的条数，「我」有新版本时带圆点。等你处理的事在对话左上角和侧边栏里提示。 */
export const TabBar = memo(function TabBar() {
  const s = useAppSelect(pickTabBar, shallow);
  const news = useHostedNews();
  const fresh = s.feedUnreadCount ?? s.feed.filter((post) => post.unread).length;
  const updateVersion = availableVersion(s.update);
  const pluginUpdateCount = (s.pluginUpdates ?? []).length;
  const updates = Boolean(updateVersion) || pluginUpdateCount > 0 || Boolean(news);
  const meUpdateLabel = [
    updateVersion ? t("有新版本 {version}", { version: updateVersion }) : null,
    pluginUpdateCount ? t("{n} 个插件有新版本", { n: pluginUpdateCount }) : null,
    news,
  ].filter(Boolean).join(t("，")) || undefined;
  const tabs: { id: MobileTab | "chats"; icon: IconName; label: string; ariaLabel?: string; badge?: ReactNode }[] = [
    { id: "chats", icon: "chat", label: t("对话") },
    { id: "feed", icon: "spark", label: t("发现"), badge: fresh ? <span className="tab-count">{fresh > 99 ? "99+" : fresh}</span> : null },
    { id: "apps", icon: "apps", label: t("应用") },
    { id: "me", icon: "user", label: t("我"), ariaLabel: meUpdateLabel ? `${t("我")}${t("，")}${meUpdateLabel}` : undefined, badge: updates ? <span className="tab-dot" aria-hidden="true" /> : null },
  ];
  return (
    <nav className="mtabs" aria-label={t("标签栏")}>
      {tabs.map((item) => (
        <button key={item.id} type="button" className={`mtab${s.tab === item.id ? " on" : ""}`} aria-current={s.tab === item.id ? "page" : undefined} aria-label={item.ariaLabel} onClick={() => (item.id === "chats" ? showPhoneChat() : setMobileTab(item.id))}>
          <span className="mtab-ic"><Icon name={item.icon} size={24} />{item.badge}</span>
          <span className="mtab-label">{item.label}</span>
        </button>
      ))}
    </nav>
  );
});

/** 对话以外的几页：切走的那页留着（滚动位置不丢）。今天那一页是从侧边栏顶上进来的。 */
export function MobileTabs() {
  const tab = useAppSelect((st: State) => st.mtab);
  return (
    <>
      {tab === "today" ? (
        <div className="mtabpage mhome">
          <button className="hob-icon-btn ph-back" title={t("返回")} aria-label={t("返回")} onClick={showPhoneChat}><Icon name="left" size={22} /></button>
          <PhoneHome />
        </div>
      ) : null}
      <div className="mtabpage mfeed" hidden={tab !== "feed"}><FeedPage active={tab === "feed"} /></div>
      <div className="mtabpage mapps" hidden={tab !== "apps"}>{tab === "apps" ? <Apps narrow tab /> : null}</div>
      <div className="mtabpage" hidden={tab !== "me"}><MobileMe /></div>
    </>
  );
}

export function Sheet({ leaving, page }: { leaving: boolean; page?: PanelPage | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayerMotion(ref, { kind: "sheet", leaving, enabled: !page });
  return (
    <div ref={ref} className={`mfull${leaving ? " leaving" : ""}`}>
      <Panel mobile page={page} leaving={leaving} />
    </div>
  );
}
