// 常用应用：图标加名字的小块，点一下直接打开用；右键或长按出菜单（详情、设为常用）。
import { useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../../shared/i18n.ts";
import type { AppSummary } from "../../../shared/types.ts";
import { openApp, setAppPinned } from "../store.ts";
import { AppIcon } from "./AppIcon.tsx";
import { useContextBox, useHoldMenu } from "./hold-menu.ts";

/** 设成常用的应用，先设的在前。 */
export const pinnedApps = (apps: AppSummary[]): AppSummary[] => apps.filter((app) => app.pinnedAt).sort((a, b) => a.pinnedAt!.localeCompare(b.pinnedAt!));

/** 一个应用的右键 / 长按菜单：handlers 挂在它的按钮上，点击时先问 takeHeld（长按后补的那次点击不算）。 */
export function useAppMenu(app: AppSummary) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const box = useContextBox(at, () => setAt(null));
  const hold = useHoldMenu((x, y) => setAt({ x, y }));
  const run = (go: () => void) => () => { setAt(null); go(); };
  return {
    ...hold,
    menu: at ? createPortal(
      <div className="amenu" role="menu" aria-label={app.name} ref={box}>
        <button role="menuitem" onClick={run(() => openApp(app.id, false, true))}>{t("详情")}</button>
        <button role="menuitem" onClick={run(() => void setAppPinned(app.id, !app.pinnedAt))}>{app.pinnedAt ? t("取消常用") : t("设为常用")}</button>
      </div>, document.body) : null,
  };
}

/** 图标在上、名字在下的一块。 */
export function AppTile({ app, size, className = "", on, onOpen }: { app: AppSummary; size: number; className?: string; on?: boolean; onOpen?: () => void }) {
  const menu = useAppMenu(app);
  return (
    <>
      <button type="button" className={`app-tile ${className}${on ? " on" : ""}`} title={app.name} aria-current={on ? "page" : undefined} {...menu.handlers}
        onClick={() => { if (menu.takeHeld()) return; onOpen?.(); openApp(app.id); }}>
        <AppIcon app={app} size={size} />
        <span className="app-tile-name">{app.name}</span>
      </button>
      {menu.menu}
    </>
  );
}
