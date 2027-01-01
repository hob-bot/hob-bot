import { useEffect, useLayoutEffect, useRef, useState } from "react";

const MENU_ITEM_SELECTOR = "button:not([disabled]), [role='menuitem']:not([disabled]), [role='menuitemradio']:not([disabled])";

export function menuItemsIn(box: HTMLElement | null): HTMLElement[] {
  if (!box) return [];
  return Array.from(box.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
    (el) => !el.hidden && el.getClientRects().length > 0,
  );
}

/** 在菜单项之间用方向键 / Home / End 移动焦点；返回是否已处理。 */
export function moveMenuFocus(box: HTMLElement | null, key: string): boolean {
  const items = menuItemsIn(box);
  if (!items.length) return false;
  const active = document.activeElement instanceof HTMLElement ? items.indexOf(document.activeElement) : -1;
  if (key === "ArrowDown") {
    items[(active + 1 + items.length) % items.length]!.focus();
    return true;
  }
  if (key === "ArrowUp") {
    items[(active - 1 + items.length) % items.length]!.focus();
    return true;
  }
  if (key === "Home") {
    items[0]!.focus();
    return true;
  }
  if (key === "End") {
    items[items.length - 1]!.focus();
    return true;
  }
  return false;
}

/** 手机上的小图标键：菜单就从这颗键里长出来，盖在它原来的位置上（和 App 的系统菜单一样）；别处贴着按钮往下开。 */
const growsFrom = (anchor: HTMLElement) => window.innerWidth < 768 && anchor.offsetWidth > 0 && anchor.offsetWidth <= 56;

/** 展开和收回：整块从按钮那么大长到菜单那么大（收回反过来），投影和圆角跟着变，行靠在按钮那一角淡入淡出。 */
function morph(el: HTMLElement, button: DOMRect, opening: boolean) {
  const left = parseFloat(el.style.left), top = parseFloat(el.style.top), width = el.offsetWidth, height = el.offsetHeight;
  const rows = Array.from(el.children) as HTMLElement[];
  const sizes = rows.map((row) => `${row.offsetWidth}px`);
  const old = el.getAttribute("style") ?? "";
  // 长大的过程里行不跟着变窄换行，只是被盖住；用 clip 是因为聚焦第一行时不能把它滚走
  Object.assign(el.style, {
    animation: "none", display: "flex", flexDirection: "column", overflow: "clip", minWidth: "0", minHeight: "0",
    alignItems: button.left - left > left + width - button.right ? "flex-end" : "flex-start",
    justifyContent: button.top - top > top + height - button.bottom ? "flex-end" : "flex-start",
  });
  rows.forEach((row, i) => Object.assign(row.style, { width: sizes[i], flex: "none" }));
  for (const row of rows) {
    const gone = { opacity: 0, filter: "blur(4px)" }, here = { opacity: 1, filter: "blur(0)" };
    row.animate(opening ? [gone, here] : [here, gone], { duration: opening ? 200 : 110, delay: opening ? 80 : 0, easing: "ease-out", fill: "both" });
  }
  const px = (box: { left: number; top: number; width: number; height: number }) => ({ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  const small = { ...px(button), borderRadius: `${Math.min(button.width, button.height) / 2}px` };
  const full = { ...px({ left, top, width, height }), borderRadius: getComputedStyle(el).borderRadius };
  const run = el.animate(opening ? [small, full] : [full, small], { duration: opening ? 380 : 220, easing: opening ? "cubic-bezier(0.3, 1.2, 0.45, 1)" : "cubic-bezier(0.4, 0, 0.2, 1)", fill: opening ? "none" : "forwards" });
  return run.finished.then(() => {
    if (!opening) return;
    el.setAttribute("style", `${old};animation:none`);
    for (const row of rows) { row.style.width = ""; row.style.flex = ""; for (const move of row.getAnimations()) move.cancel(); }
  }, () => {});
}

/** 行尾的菜单向左展开（right）；行首的按钮向右展开（left）。 */
export function useMenu(align: "left" | "right" = "right", options?: { onEscape?: () => boolean }) {
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const onEscapeRef = useRef(options?.onEscape);
  onEscapeRef.current = options?.onEscape;

  const close = (restoreFocus = false) => {
    const anchor = menu?.anchor;
    setMenu(null);
    if (restoreFocus && anchor && anchor.isConnected && !anchor.closest("[inert]")) {
      requestAnimationFrame(() => anchor.focus());
    }
  };

  useLayoutEffect(() => {
    // 正在长大时量到的是半截的尺寸，等它到位
    if (!menu || !box.current || box.current.dataset.moving) return;
    const anchor = menu.anchor.getBoundingClientRect();
    const width = box.current.offsetWidth, height = box.current.offsetHeight;
    const grow = growsFrom(menu.anchor);
    const x = align === "left" ? anchor.left : anchor.right - width;
    box.current.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
    // 下面放不下就往上开（比如输入框里的加号）；贴着按钮开的不压住按钮
    const down = grow ? anchor.top : anchor.bottom + 6;
    const up = (grow ? anchor.bottom : anchor.top - 6) - height;
    const below = down + height <= window.innerHeight - 8;
    box.current.style.top = `${below ? down : Math.max(8, up)}px`;
    box.current.style.transformOrigin = `${align === "left" ? "left" : "right"} ${below ? "top" : "bottom"}`;
  });

  // 按钮保持按下的样子（data-menu 见 styles.css）；手机上从按钮里长出来，关掉时缩回去
  useLayoutEffect(() => {
    const el = box.current;
    if (!menu || !el) return;
    const { anchor } = menu;
    const grow = growsFrom(anchor);
    anchor.dataset.menu = grow ? "grown" : "open";
    const moves = grow && typeof el.animate === "function" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (moves) {
      el.dataset.moving = "1";
      void morph(el, anchor.getBoundingClientRect(), true).then(() => { delete el.dataset.moving; });
    }
    return () => {
      delete anchor.dataset.menu;
      // 这时菜单已经从页面上拿掉了，用一份副本缩回按钮
      if (!moves || el.isConnected || !anchor.isConnected) return;
      const ghost = el.cloneNode(true) as HTMLElement;
      ghost.inert = true;
      ghost.setAttribute("aria-hidden", "true");
      ghost.style.pointerEvents = "none";
      document.body.append(ghost);
      anchor.animate([{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }], { duration: 260 });
      void morph(ghost, anchor.getBoundingClientRect(), false).then(() => ghost.remove());
    };
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const raf = requestAnimationFrame(() => {
      if (box.current && !box.current.contains(document.activeElement)) {
        menuItemsIn(box.current)[0]?.focus();
      }
    });
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !menu.anchor.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (onEscapeRef.current?.()) return;
        const anchor = menu.anchor;
        setMenu(null);
        if (anchor.isConnected && !anchor.closest("[inert]")) anchor.focus();
        return;
      }
      if (e.key === "Tab") {
        const anchor = menu.anchor;
        setMenu(null);
        if (anchor.isConnected && !anchor.closest("[inert]")) anchor.focus();
        return;
      }
      if (moveMenuFocus(box.current, e.key)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget;
      if (next instanceof Node && !box.current?.contains(next) && !menu.anchor.contains(next)) {
        setMenu(null);
      }
    };
    // 菜单自己能滚（知识库多时）；外面滚动时，只有按钮跟着动了才关。
    // 回复边出边自动滚到底，滚的是对话列表，输入框上的按钮不动，菜单照常开着
    const at = menu.anchor.getBoundingClientRect();
    const scroll = (e: Event) => {
      if (box.current?.contains(e.target as Node)) return;
      const now = menu.anchor.getBoundingClientRect();
      if (now.top !== at.top || now.left !== at.left) setMenu(null);
    };
    const el = box.current;
    el?.addEventListener("focusout", onFocusOut);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", scroll, true);
    return () => {
      cancelAnimationFrame(raf);
      el?.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", scroll, true);
    };
  }, [menu]);

  return {
    menu, box, close,
    toggle: (id: string, anchor: HTMLElement) => setMenu((current) => current?.id === id ? null : { id, anchor }),
  };
}
