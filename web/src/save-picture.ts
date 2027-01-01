// 把页面上的一块存成一张 PNG：只带用得到的样式，在一个手机宽的空白页里排好，再交给浏览器画出来。

const dataUrl = async (url: string): Promise<string> => {
  const blob = await (await fetch(url)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
};

/** 这条规则管不管得到 root 里的东西；管 :root、html、body 的是颜色和字号变量，都要。 */
function applies(selector: string, root: Element): boolean {
  if (/(^|,)\s*(:root|html|body|\*|:where\(html|:is\(html)/.test(selector)) return true;
  // 伪元素、悬停这些查不了，去掉再查
  const plain = selector.replace(/::?(before|after|placeholder|marker|selection|hover|active|focus(-visible|-within)?|-webkit-[a-z-]+|-moz-[a-z-]+)(\([^)]*\))?/g, "");
  try { return plain.split(",").some((part) => !part.trim()) || Boolean(root.querySelector(plain)) || root.matches(plain); } catch { return false; }
}

function usedCss(rules: CSSRuleList, root: Element): string {
  return [...rules].map((rule) => {
    if (rule instanceof CSSStyleRule) return applies(rule.selectorText, root) ? rule.cssText : "";
    if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule || rule instanceof CSSLayerBlockRule) {
      const inside = usedCss(rule.cssRules, root);
      return inside && `${rule.cssText.slice(0, rule.cssText.indexOf("{"))}{${inside}}`;
    }
    // 画图时读不到字体文件，用系统字体
    return "";
  }).filter(Boolean).join("\n");
}

const WIDTH = 420;
/** 手机浏览器的画布最多这么多像素、这么高，再长就画小一点。 */
const MAX_PIXELS = 16_000_000, MAX_SIDE = 16_000;

async function draw(source: HTMLElement): Promise<Blob> {
  const copy = source.cloneNode(true) as HTMLElement;
  for (const image of copy.querySelectorAll("img")) image.src = await dataUrl(image.src).catch(() => "");
  // 图上点不了按钮，写成网址
  for (const link of copy.querySelectorAll<HTMLAnchorElement>("a.hob-btn")) link.textContent = new URL(link.href).hostname;
  const css = [...document.styleSheets].map((sheet) => { try { return usedCss(sheet.cssRules, source); } catch { return ""; } }).join("\n");
  // 放进单独的窗口里排：宽度按手机算，不受眼前窗口多宽影响，也总是浅色
  const frame = document.createElement("iframe");
  frame.style.cssText = `position:fixed;left:-9999px;width:${WIDTH}px;height:10px;border:0`;
  document.body.append(frame);
  try {
    const page = frame.contentDocument!;
    page.documentElement.lang = document.documentElement.lang;
    page.head.append(Object.assign(page.createElement("style"), { textContent: `${css}\n:root, html, body { height: auto !important; overflow: hidden !important; margin: 0; background: var(--bg); }` }));
    page.body.append(copy);
    await Promise.all([...copy.querySelectorAll("img")].map((image) => image.decode().catch(() => undefined)));
    const height = Math.ceil(copy.getBoundingClientRect().height);
    // 画图时最外层是这个 svg，rem 按它的字号算，要和量的时候一样
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" style="font-size:${getComputedStyle(page.documentElement).fontSize}" width="${WIDTH}" height="${height}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(page.documentElement)}</foreignObject></svg>`;
    const picture = new Image();
    picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await picture.decode();
    const scale = Math.min(2, MAX_SIDE / height, Math.sqrt(MAX_PIXELS / (WIDTH * height)));
    const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(WIDTH * scale), height: Math.round(height * scale) });
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG"))), "image/png"));
  } finally { frame.remove(); }
}

/** 手机上交给系统分享（能存相册、能直接发给别人），电脑上下载。返回有没有存成。 */
export async function saveFile(blob: Blob, title: string, ext: string): Promise<boolean> {
  const file = new File([blob], `${title.replace(/[/\\:*?"<>|\n]+/g, "-").slice(0, 60)}.${ext}`, { type: blob.type });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (error) { if ((error as Error).name === "AbortError") return false; }
  }
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement("a"), { href: url, download: file.name }).click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

export const savePicture = async (title: string, source: HTMLElement): Promise<boolean> => saveFile(await draw(source), title, "png");
