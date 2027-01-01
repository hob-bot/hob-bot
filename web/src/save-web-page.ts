// 把页面上的一块存成单独的网页文件：只带用得到的样式，图片收进文件里，没有网也能打开。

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
    // 字体文件太大，用系统字体
    return "";
  }).filter(Boolean).join("\n");
}

export async function saveWebPage(title: string, source: HTMLElement): Promise<void> {
  const copy = source.cloneNode(true) as HTMLElement;
  for (const image of copy.querySelectorAll("img")) image.src = await dataUrl(image.src).catch(() => "");
  const css = [...document.styleSheets].map((sheet) => { try { return usedCss(sheet.cssRules, source); } catch { return ""; } }).join("\n");
  const page = document.implementation.createHTMLDocument(title);
  page.documentElement.lang = document.documentElement.lang;
  page.documentElement.className = document.documentElement.className;
  page.head.insertAdjacentHTML("afterbegin", '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">');
  page.head.append(Object.assign(page.createElement("style"), { textContent: `${css}\nhtml:root, html:root body { height: auto; overflow: visible; background: var(--bg); }` }));
  page.body.append(copy);
  const url = URL.createObjectURL(new Blob(["<!doctype html>\n", page.documentElement.outerHTML], { type: "text/html" }));
  Object.assign(document.createElement("a"), { href: url, download: `${title.replace(/[/\\:*?"<>|\n]+/g, "-").slice(0, 60)}.html` }).click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
