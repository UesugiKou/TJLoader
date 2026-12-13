/**
 * 抓 IAM authorize 端点 200 错误页的完整内容，看它到底为什么拒绝。
 * 只用假流程（不提交任何凭证）：走入口链到 authorize 那跳，打印错误页全文（脱敏）。
 */
import { HttpClient, LOGIN_TIMEOUT_MS } from '../src/services/http';
import { SessionCookieJar } from '../src/services/casLogin';
import { redactLogMessage } from '../src/services/logger';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function nav(jar: SessionCookieJar, url: string, ua: string) {
  const cookieHeader = jar.getCookieHeaderForUrl(url);
  const headers: Record<string, string> = {};
  if (ua) headers['User-Agent'] = ua;
  if (cookieHeader) headers.Cookie = cookieHeader;
  const res = await HttpClient.request<unknown>(url, {
    method: 'GET',
    headers,
    disableRedirects: true,
    skipStoredCookies: true,
    timeout: LOGIN_TIMEOUT_MS,
  });
  jar.ingestHeaders(res.headers, res.rawHeaders, res.url || url);
  return res;
}

async function runOnce(label: string, ua: string) {
  console.log(`\n===== ${label} =====`);
  const jar = new SessionCookieJar();
  let url = 'https://all.tongji.edu.cn';
  for (let hop = 0; hop < 8; hop++) {
    const res = await nav(jar, url, ua);
    const loc = res.headers.location ? String(res.headers.location) : '';
    console.log(`[hop ${hop + 1}] ${res.status} ${url.slice(0, 70)} -> ${(loc || res.url || '').slice(0, 70)}`);
    if (res.status < 300 || res.status >= 400 || !loc) {
      const body = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
      // 只打印 <body> 部分，并脱敏
      const bodyMatch = body.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      const bodyText = bodyMatch ? bodyMatch[1] : body;
      const text = redactLogMessage(bodyText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      console.log(`[error-page body] ${text.slice(0, 1500)}`);
      console.log(`[finalUrl] ${(res.url || url).slice(0, 200)}`);
      return;
    }
    url = new URL(loc, url).toString();
  }
}

async function main() {
  // 对比两种 UA：undici 默认（不设 UA 头）vs Chrome
  await runOnce('undici 默认 UA', '');
  await runOnce('Chrome UA', BROWSER_UA);
}

main().catch((err) => {
  console.error('probe failed:', err);
  process.exit(1);
});
