import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { build, createServer as createViteServer, preview, type InlineConfig, type PreviewServer, type ViteDevServer as SourceServer } from "vite";

const CANDIDATES = [
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

/** 解析测试可用的 Chrome / Chromium 路径，兼容 Linux、macOS 与自定义 HOB_TEST_CHROME。 */
export function findChromeExecutable(): string | undefined {
  return process.env.HOB_TEST_CHROME ?? CANDIDATES.find((path) => existsSync(path));
}

/** 启动供前端集成测试使用的 Chromium 实例。 */
export function launchTestBrowser(extraArgs: string[] = [], options?: { ignoreDefaultArgs?: string[] }): Promise<Browser> {
  const executablePath = findChromeExecutable();
  // macOS 上 Google Chrome 默认开启 MacAppCodeSignClone，每次启动都会把整个 .app 克隆到
  // com.google.Chrome.code_sign_clone 并顺手清理旧目录；多 worker 并发起 Chrome 时克隆与清理会撞车，
  // 导致子进程 dyld 找不到 Google Chrome Framework 而 SIGABRT。测试场景关掉即可，Playwright 会自动合并 --disable-features。
  const darwinArgs = process.platform === "darwin" ? ["--disable-features=MacAppCodeSignClone"] : [];
  return chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    ...(options?.ignoreDefaultArgs ? { ignoreDefaultArgs: options.ignoreDefaultArgs } : {}),
    args: ["--no-sandbox", ...darwinArgs, ...extraArgs],
  });
}

/** 构建好的网页放在哪：按源文件的路径、大小和修改时间取名，没改过就接着用，改过就重新构建（约 5 秒）。 */
let built: Promise<string> | undefined;
function builtWeb(): Promise<string> {
  return built ??= (async () => {
    const hash = createHash("sha1").update(process.cwd());
    for (const root of ["web", "shared", "vite.config.ts", "package-lock.json"]) {
      const files = statSync(root).isDirectory() ? readdirSync(root, { recursive: true }).map((name) => join(root, String(name))).filter((name) => !/\.test\.tsx?$|__screenshots__/.test(name)).sort() : [root];
      for (const file of files) { const at = statSync(file); if (at.isFile()) hash.update(`${file}|${at.size}|${at.mtimeMs}\n`); }
    }
    const name = `hob-test-web-${hash.digest("hex").slice(0, 16)}`, dir = join(tmpdir(), name);
    if (existsSync(dir)) return dir;
    const draft = mkdtempSync(join(tmpdir(), "hob-test-web-draft-"));
    // 不压缩，出错时看得懂；NODE_ENV 是 test，所以和开发时一样不注册 service worker
    const fixtures = readdirSync(join("web", "test")).filter((file) => file.endsWith(".html")).map((file) => join("web", "test", file));
    await build({ logLevel: "error", build: { outDir: draft, emptyOutDir: true, minify: false, reportCompressedSize: false, rollupOptions: { input: ["web/index.html", "web/card.html", "web/share.html", ...fixtures] } } });
    // 几个进程同时构建时，先改好名的那份算数
    try { renameSync(draft, dir); } catch { rmSync(draft, { recursive: true, force: true }); }
    for (const other of readdirSync(tmpdir())) {
      if (!other.startsWith("hob-test-web-") || other === name) continue;
      try { if (Date.now() - statSync(join(tmpdir(), other)).mtimeMs > 86_400_000) rmSync(join(tmpdir(), other), { recursive: true, force: true }); } catch { /* 别的进程刚删掉 */ }
    }
    return dir;
  })();
}

/**
 * 测试用的网页服务。所有文件共用一份构建好的网页：开发服务器每开一次页面要重新取几百个源文件，
 * 每个测试文件还要从头预打包一遍依赖，浏览器测试的时间大半花在这上面。
 * 页面里要直接 import 源文件的用 startSourceVite。
 */
export type ViteDevServer = PreviewServer & { listen: () => Promise<void> };
export async function createServer(config: InlineConfig = {}): Promise<ViteDevServer> {
  const { port = 0, host = "127.0.0.1", strictPort, proxy } = config.server ?? {};
  // 转发写在 server 里：preview 默认照它来，还会和 vite.config.ts 里的合在一起（带上同源校验要的 x-forwarded-host）
  const server = await preview({ logLevel: config.logLevel ?? "error", build: { outDir: await builtWeb() }, server: proxy ? { proxy } : {}, preview: { port, host, strictPort } });
  return Object.assign(server, { listen: async () => {} });
}

export interface TestViteServer {
  server: { httpServer: PreviewServer["httpServer"] | SourceServer["httpServer"] };
  url: string;
  close: () => Promise<void>;
}

const urlOf = (server: TestViteServer["server"]): string => {
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("测试服务器没有端口");
  return `http://127.0.0.1:${address.port}`;
};

export async function startTestVite(prefix?: string, config: InlineConfig = {}): Promise<TestViteServer> {
  // 换模块、挂插件这些只有现编译才做得到
  if (Object.keys(config).some((key) => key !== "server" && key !== "logLevel")) return startSourceVite(prefix, config);
  const server = await createServer(config);
  return { server, url: urlOf(server), close: () => server.close() };
}

/**
 * 启动带独立依赖预构建缓存（cacheDir）的 Vite 开发服务器。
 * 多 worker 并发跑浏览器测试时共用 node_modules/.vite 会互相顶掉预构建结果（504 Outdated Optimize Dep），导致页面白屏超时。
 */
export async function startSourceVite(prefix = "hob-web-vite-", config: InlineConfig = {}): Promise<TestViteServer & { server: SourceServer }> {
  const cacheDir = mkdtempSync(join(tmpdir(), prefix));
  const server = await createViteServer({
    ...config,
    cacheDir,
    server: { port: 0, host: "127.0.0.1", ...config.server },
  });
  await server.listen();
  return {
    server,
    url: urlOf(server),
    close: async () => {
      await server.close();
      rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}

/**
 * 把页面里的时钟钉在一个固定时刻（本地时间 2026-03-15 02:30）。
 * 演示数据按页面加载那一刻的真实时间算「今天」，首页又按真实时间算「今天做完」「下一个定时」；
 * 跑测试跨过午夜，「今天」的条目就落到前一天，这两个模块忽然变空。
 * 钉住时钟后，测试结果和跑测试的真实时刻无关。
 */
export async function freezeClock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Real = Date;
    const skew = new Real(2026, 2, 15, 2, 30, 0, 0).getTime() - Real.now();
    class FixedDate extends Real {
      constructor(...values: any[]) {
        super(...(values.length === 0 ? [Real.now() + skew] : values));
      }
      static now(): number {
        return Real.now() + skew;
      }
    }
    (globalThis as { Date: DateConstructor }).Date = FixedDate as unknown as DateConstructor;
  });
}

/** 对话只加载屏幕附近的消息：往上滚，直到要找的那条出来 */
export async function scrollUpTo(page: Page, target: Locator): Promise<Locator> {
  const list = page.locator(".msgs, .mmsgs").first();
  await list.waitFor();
  for (let n = 0; n < 60 && !(await target.count()); n += 1) {
    await list.evaluate((element) => { element.scrollTop -= element.clientHeight * 0.6; });
    await page.waitForTimeout(100);
  }
  return target;
}
