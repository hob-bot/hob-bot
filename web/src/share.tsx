// 别人打开分享链接看到的网页：/share.html?id=<随机地址>，多用户的服务器上再带 &u=<谁的>。不登录也能看，只读，不收进搜索引擎。
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { setCustomFaces } from "../../shared/faces.ts";
import { localeFromBrowser, setLocale, t } from "../../shared/i18n.ts";
import type { SharedConversation } from "../../shared/types.ts";
import { req } from "./api.ts";
import { appUrl } from "./base-url.ts";
import { ShareFooter, SharedItemPage, SharePage } from "./components/Share.tsx";
import "github-markdown-css/github-markdown.css";
import "./styles.css";
import "simple-intelligent-ui/styles.css";

const params = new URLSearchParams(location.search);
const locale = localeFromBrowser([params.get("lang") ?? navigator.language]);
setLocale(locale);
document.documentElement.lang = locale;

/** 多用户的服务器上，地址里写明是谁分享的。 */
const home = params.get("u") ? `u/${encodeURIComponent(params.get("u")!)}/` : "";

async function load(): Promise<SharedConversation> {
  const demo = params.get("mock");
  if (demo === "assistant" || demo === "app") return { title: "", at: "", messages: [], item: (await import("./mock.ts")).sharedItemDemo(demo) };
  if (params.has("mock")) return (await (await import("./mock.ts")).createMock("share-done").bootstrap()).approvals.find((approval) => approval.share)!.share!;
  return req<SharedConversation>(`${home}api/shares/${encodeURIComponent(params.get("id") ?? "")}`);
}

/** 装到哪个 Hob：填了地址就去那里；没填的，在多用户的服务器上打开的就是这一个，不然去官方的。 */
function add(hob?: string) {
  const from = new URL(appUrl("share.html"), location.href);
  for (const name of ["id", "u"]) if (params.has(name)) from.searchParams.set(name, params.get(name)!);
  location.href = `${hob ?? (home ? appUrl("./") : "https://app.hob-bot.com/")}#/add?from=${encodeURIComponent(from.href)}`;
}

function Page() {
  const [share, setShare] = useState<SharedConversation | "gone">();
  useEffect(() => { void load().then((value) => { document.title = value.item?.name ?? value.title; if (value.item?.face) setCustomFaces([value.item.face]); setShare(value); }, () => setShare("gone")); }, []);
  if (!share) return null;
  if (share === "gone") return <p className="share-gone">{t("此链接已失效。")}</p>;
  if (share.item) return <SharedItemPage item={share.item} onAdd={add} footer={<ShareFooter item />} />;
  return <SharePage share={share} image={(path) => appUrl(`${home}${path}`)} footer={<ShareFooter />} />;
}

createRoot(document.getElementById("root")!).render(<Page />);
