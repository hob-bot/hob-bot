// 别人打开分享链接看到的网页：/share.html?id=<随机地址>。不登录也能看，只读，不收进搜索引擎。
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { localeFromBrowser, setLocale, t } from "../../shared/i18n.ts";
import type { SharedConversation, SharedItem } from "../../shared/types.ts";
import { req } from "./api.ts";
import { ShareFooter, SharedItemPage, SharePage } from "./components/Share.tsx";
import "github-markdown-css/github-markdown.css";
import "./styles.css";

const params = new URLSearchParams(location.search);
const locale = localeFromBrowser([params.get("lang") ?? navigator.language]);
setLocale(locale);
document.documentElement.lang = locale;

async function load(): Promise<SharedConversation | SharedItem> {
  const demo = params.get("mock");
  if (demo === "assistant" || demo === "app") return (await import("./mock.ts")).sharedItemDemo(demo);
  if (params.has("mock")) return (await (await import("./mock.ts")).createMock("share").bootstrap()).approvals.find((approval) => approval.share)!.share!;
  return req<SharedConversation>(`api/shares/${encodeURIComponent(params.get("id") ?? "")}`);
}

function Page() {
  const [share, setShare] = useState<SharedConversation | SharedItem | "gone">();
  useEffect(() => { void load().then((value) => { document.title = "kind" in value ? value.name : value.title; setShare(value); }, () => setShare("gone")); }, []);
  if (!share) return null;
  if (share === "gone") return <p className="share-gone">{t("此链接已失效。")}</p>;
  if ("kind" in share) return <SharedItemPage item={share} onAdd={() => {}} onOwn={() => {}} footer={<ShareFooter item />} />;
  return <SharePage share={share} footer={<ShareFooter />} />;
}

createRoot(document.getElementById("root")!).render(<Page />);
