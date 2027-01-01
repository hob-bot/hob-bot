// 右上角的「…」：「发现」里的卡片和右栏标题都用它，不常用的操作收在里面，不摆成一排按钮或混进信息列表。
import type { MouseEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../../../shared/i18n.ts";
import { Icon, type IconName } from "../icons.tsx";
import { useMenu } from "./use-menu.ts";

export function CardMore({ items, className = "card-more", size = 16 }: { items: { icon: IconName; label: string; run: () => void }[]; className?: string; size?: number }) {
  const menu = useMenu();
  return (
    <>
      <button type="button" className={className} title={t("更多操作")} aria-label={t("更多操作")} aria-haspopup="menu" aria-expanded={menu.menu !== null} onClick={(event) => menu.toggle("card", event.currentTarget)}>
        <Icon name="more" size={size} />
      </button>
      {menu.menu ? createPortal(
        <div className="plus-menu card-menu" ref={menu.box} role="menu">
          {items.map((item) => <button key={item.label} type="button" role="menuitem" onClick={() => { menu.close(); item.run(); }}><span className="pm-ic"><Icon name={item.icon} size={17} /></span><span>{item.label}</span></button>)}
        </div>,
        document.body,
      ) : null}
    </>
  );
}

/** 点卡片空白和正文时做什么；点到链接、按钮、图片，或者正在选字，都不算。键盘从「…」里的同一项走。 */
export const onCard = (run: () => void) => (event: MouseEvent<HTMLElement>) => {
  if (!event.currentTarget.contains(event.target as Node) || (event.target as HTMLElement).closest("a, button, img, video") || String(getSelection() ?? "")) return;
  run();
};
