#!/usr/bin/env node
/**
 * TJLoader 白屏诊断抓取脚本（可复用）
 *
 * 用无头 Chromium 加载构建产物，尽可能详细地抓取应用启动时的状态，
 * 用于分析白屏原因（JS 未挂载 / 路由挂起 / 插件异常 / 资源 404 等）。
 *
 * 依赖：playwright-core + 系统 Chromium（不下载浏览器）。
 *   - 本机：npm i -D playwright-core（或用仓库已装好的版本）
 *   - InstaBox：playwright-core 在 /data/home/tjloader-har/node_modules，
 *     系统 Chromium 在 /usr/bin/chromium。
 *
 * 用法：
 *   node scripts/diagnose-whitescreen.mjs \
 *     --url http://localhost:8080/ \
 *     --out /tmp/whitescreen-diagnose.json \
 *     --shot /tmp/whitescreen.png \
 *     --wait 10
 *
 *   --url   待测页面地址（默认 http://localhost:8080/）
 *   --out   抓取结果 JSON 输出路径（默认 ./whitescreen-diagnose.json）
 *   --shot  截图输出路径（默认 ./whitescreen.png，--no-shot 可跳过）
 *   --wait  加载后观察总秒数，DOM 快照取 1s/3s/5s/10s（默认 10）
 *
 * 注意：脚本只做 typeof 级别的 Capacitor 探测，绝不调用任何原生插件方法，
 * 不登录、不碰凭证。
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function loadPlaywrightCore() {
  const candidates = [
    () => require('playwright-core'),
    () => require(process.env.PLAYWRIGHT_CORE_PATH),
    () => require('/data/home/tjloader-har/node_modules/playwright-core'),
  ];
  for (const fn of candidates) {
    try {
      const mod = fn();
      if (mod) return mod;
    } catch {
      // try next
    }
  }
  throw new Error(
    '找不到 playwright-core。请先安装（npm i -D playwright-core）或设置 PLAYWRIGHT_CORE_PATH。'
  );
}
const { chromium } = loadPlaywrightCore();

function parseArgs(argv) {
  const args = { url: 'http://localhost:8080/', out: './whitescreen-diagnose.json', shot: './whitescreen.png', wait: 10 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) args.url = argv[++i];
    else if (a === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (a === '--shot' && argv[i + 1]) args.shot = argv[++i];
    else if (a === '--no-shot') args.shot = null;
    else if (a === '--wait' && argv[i + 1]) args.wait = Number(argv[++i]);
  }
  return args;
}

const args = parseArgs(process.argv);
const SNAP_TIMES = [1, 3, 5, 10].filter((t) => t <= args.wait);
if (!SNAP_TIMES.includes(args.wait)) SNAP_TIMES.push(args.wait);

const t0 = Date.now();
const rel = () => Date.now() - t0;

const result = {
  tool: 'scripts/diagnose-whitescreen.mjs',
  url: args.url,
  startedAt: new Date(t0).toISOString(),
  waitSeconds: args.wait,
  navError: null,
  console: [], // {atMs, type, text, location}
  pageErrors: [], // {atMs, message, stack}
  unhandledRejections: [], // {atMs, reason, stack}（页面内捕获）
  requests: [], // {atMs, method, url, resourceType}
  responses: [], // {atMs, url, status, contentLength, bodyHead?}
  failedRequests: [], // {atMs, url, failure}
  domSnapshots: [], // {atMs, t, readyState, appChildCount, appHtmlLen, appHtmlHead, bodyTextLen, bodyTextHead, ionApp, ionRouterOutlet}
  storage: null, // {localStorage: [{key, valueLen}], sessionStorage: [...]}
  capacitor: null, // typeof 探测结果
  screenshot: args.shot,
  verdict: null,
};

const exeCandidates = [
  process.env.CHROME_PATH,
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
].filter(Boolean);
let executablePath = null;
for (const p of exeCandidates) {
  if (fs.existsSync(p)) { executablePath = p; break; }
}

const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); // iPhone 尺寸视口

// 页面内兜底捕获：window error / unhandledrejection（Playwright pageerror 之外的补充）
await page.addInitScript(() => {
  window.__tjDiagErrors = [];
  window.addEventListener('error', (e) => {
    window.__tjDiagErrors.push({ kind: 'error', message: String(e.message), stack: e.error ? String(e.error.stack || '') : '', at: Date.now() });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    window.__tjDiagErrors.push({ kind: 'unhandledrejection', message: String(r && r.message ? r.message : r), stack: String(r && r.stack ? r.stack : ''), at: Date.now() });
  });
});

page.on('console', (m) => {
  result.console.push({
    atMs: rel(),
    type: m.type(),
    text: m.text(),
    location: m.location() ? `${m.location().url}:${m.location().lineNumber}:${m.location().columnNumber}` : '',
  });
});
page.on('pageerror', (e) => {
  result.pageErrors.push({ atMs: rel(), message: String(e && e.message ? e.message : e), stack: String(e && e.stack ? e.stack : '') });
});
page.on('request', (r) => {
  result.requests.push({ atMs: rel(), method: r.method(), url: r.url(), resourceType: r.resourceType() });
});
page.on('response', async (r) => {
  const rec = { atMs: rel(), url: r.url(), status: r.status(), contentLength: null, bodyHead: null };
  try {
    const h = r.headers()['content-length'];
    if (h) rec.contentLength = Number(h);
  } catch { /* ignore */ }
  // index.html 与 /assets/*.js 记录响应体前 200 字符（确认是否拿到正确内容而非错误页）
  if (r.status() < 400 && (r.url().endsWith('/index.html') || /\/assets\/[^/]+\.(js|css)$/.test(r.url()))) {
    try {
      const text = await r.text();
      rec.bodyHead = text.slice(0, 200);
      if (rec.contentLength == null) rec.contentLength = text.length;
    } catch (e) {
      rec.bodyHead = `(读取响应体失败: ${e})`;
    }
  }
  result.responses.push(rec);
});
page.on('requestfailed', (r) => {
  result.failedRequests.push({ atMs: rel(), url: r.url(), failure: r.failure() ? r.failure().errorText : '' });
});

// CDP：补抓 Runtime.exceptionThrown（含完整堆栈）
let cdp = null;
try {
  cdp = await page.context().newCDPSession(page);
  await cdp.send('Runtime.enable');
  cdp.on('Runtime.exceptionThrown', (ev) => {
    const d = ev.exceptionDetails || {};
    const ex = d.exception || {};
    result.pageErrors.push({
      atMs: rel(),
      message: `CDP: ${ex.description || d.text || ''}`,
      stack: d.stackTrace ? JSON.stringify(d.stackTrace.callFrames || []).slice(0, 2000) : '',
    });
  });
} catch (e) {
  result.console.push({ atMs: rel(), type: 'warning', text: `CDP 启用失败: ${e}`, location: '' });
}

async function domSnapshot(t) {
  const s = await page.evaluate(() => {
    const app = document.getElementById('app');
    return {
      readyState: document.readyState,
      appExists: !!app,
      appChildCount: app ? app.children.length : -1,
      appHtmlLen: app ? app.innerHTML.length : -1,
      appHtmlHead: app ? app.innerHTML.slice(0, 500) : '',
      bodyTextLen: document.body ? document.body.innerText.length : -1,
      bodyTextHead: document.body ? document.body.innerText.slice(0, 300) : '',
      ionApp: !!document.querySelector('ion-app'),
      ionRouterOutlet: !!document.querySelector('ion-router-outlet'),
    };
  });
  result.domSnapshots.push({ atMs: rel(), t, ...s });
  return s;
}

try {
  await page.goto(args.url, { waitUntil: 'load', timeout: 30000 });
} catch (e) {
  result.navError = String(e);
}

let elapsed = 0;
for (const t of SNAP_TIMES) {
  const waitMs = Math.max(0, t * 1000 - elapsed);
  if (waitMs > 0) await page.waitForTimeout(waitMs);
  elapsed = t * 1000;
  await domSnapshot(t);
}
if (elapsed < args.wait * 1000) {
  await page.waitForTimeout(args.wait * 1000 - elapsed);
}

// 页面内捕获的 error / unhandledrejection
try {
  const inPage = await page.evaluate(() => window.__tjDiagErrors || []);
  for (const e of inPage) {
    result.unhandledRejections.push({ atMs: e.at - t0, kind: e.kind, message: e.message, stack: e.stack });
  }
} catch { /* ignore */ }

// localStorage / sessionStorage：只记键名与值长度，不含值
try {
  result.storage = await page.evaluate(() => {
    const dump = (s) => {
      const out = [];
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        out.push({ key: k, valueLen: (s.getItem(k) || '').length });
      }
      return out;
    };
    return { localStorage: dump(window.localStorage), sessionStorage: dump(window.sessionStorage) };
  });
} catch (e) {
  result.storage = { error: String(e) };
}

// Capacitor 探测：只做 typeof，不调用任何原生插件方法
try {
  result.capacitor = await page.evaluate(() => {
    const cap = window.Capacitor;
    const plugins = cap ? cap.Plugins : undefined;
    let platform = null;
    try {
      if (cap && typeof cap.getPlatform === 'function') platform = cap.getPlatform();
    } catch (e) {
      platform = `(getPlatform 抛错: ${e})`;
    }
    return {
      hasWindowCapacitor: typeof window.Capacitor !== 'undefined',
      capacitorType: typeof window.Capacitor,
      hasPlugins: typeof plugins !== 'undefined',
      secureStorageType: plugins ? typeof plugins.SecureStorage : 'n/a',
      preferencesType: plugins ? typeof plugins.Preferences : 'n/a',
      isNativePlatformType: cap ? typeof cap.isNativePlatform : 'n/a',
      platform,
    };
  });
} catch (e) {
  result.capacitor = { error: String(e) };
}

if (args.shot) {
  try {
    await page.screenshot({ path: args.shot, fullPage: true });
  } catch (e) {
    result.console.push({ atMs: rel(), type: 'warning', text: `截图失败: ${e}`, location: '' });
  }
}

await browser.close();

// 结论
const lastSnap = result.domSnapshots[result.domSnapshots.length - 1] || {};
const mounted = !!(lastSnap.appChildCount > 0 || lastSnap.ionApp);
const firstError = result.pageErrors[0] || result.unhandledRejections[0] || result.console.find((c) => c.type === 'error') || null;
const badResponses = result.responses.filter((r) => r.status >= 400);
result.verdict = {
  mounted,
  mountEvidence: {
    appChildCount: lastSnap.appChildCount,
    appHtmlLen: lastSnap.appHtmlLen,
    ionApp: lastSnap.ionApp,
  },
  firstError: firstError ? (firstError.message || firstError.text || JSON.stringify(firstError)) : null,
  firstErrorStack: firstError ? (firstError.stack || '') : null,
  firstFailedRequest: result.failedRequests[0] || null,
  badResponses,
  nConsole: result.console.length,
  nPageErrors: result.pageErrors.length,
  nUnhandledRejections: result.unhandledRejections.length,
  nRequests: result.requests.length,
  nFailedRequests: result.failedRequests.length,
  nBadResponses: badResponses.length,
  summary: mounted
    ? '应用已挂载：JS 本身可正常启动，白屏更可能在 iOS 原生侧。'
    : '应用未挂载：JS 启动链被阻断（路由守卫挂起或未捕获异常），属 JS 侧问题。',
};

fs.writeFileSync(args.out, JSON.stringify(result, null, 2));
console.log(`诊断完成，结果已写 ${args.out}`);
console.log(JSON.stringify(result.verdict, null, 2));
