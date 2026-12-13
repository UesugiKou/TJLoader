/**
 * 上海直连登录链测试：从能直连 Tongji 的 Linux 机器上，用应用自身的
 * HttpClient + SessionCookieJar + 解析/加密/分类函数，走完整 CAS 登录链。
 *
 * 只用假凭证（学号 0000000 / 密码 FakeTest123，仓库 mock-identity 规则），
 * 绝不用真凭证。预期假凭证在 AuthnEngine POST 步被拒；本脚本的核心是看
 * 直连下每一步的实际行为（状态码、最终 URL、Set-Cookie、分类结果）与
 * 云端浏览器真账号测试的失败模式有何异同。
 *
 * 步骤：
 *  A. GET all.tongji.edu.cn → 跟随到 ActionAuthChain 登录页，解析登录页
 *  B. GET crypt.js 取 RSA 公钥
 *  C. 加密假密码，POST AuthnEngine，用应用分类器分类
 *  D. 若通过（假凭证不应通过），跟随 SSO 端点 → GET 工作台
 *  E. GET loginIn → 1 系统登录页，再 POST 假凭证，分类
 *  F. GET getSessionUser，记状态与 sessionid 有无
 */
import { HttpClient, LOGIN_TIMEOUT_MS } from '../src/services/http';
import {
  SessionCookieJar,
  parseIamLoginPage,
  extractRsaPublicKeyFromCryptJs,
  encryptPasswordWithRsa,
  buildAuthnEngineFormBody,
  classifyAuthnEngineHttpResponse,
  isSsoAuthorizationComplete,
  generateAuthnLcKey,
} from '../src/services/casLogin';
import { redactLogMessage } from '../src/services/logger';

// 假凭证：仓库 mock-identity 规则（学号 0000000），绝非真凭证。
const FAKE_USERNAME = '0000000';
const FAKE_PASSWORD = 'FakeTest123';

// 浏览器 UA：验证 IAM 是否按 User-Agent 区分对待（Node undici 默认 UA 下
// authorize 端点返回 200 错误页，而原生 URLSession 下返回 302）。
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PORTAL_ENTRY_URL = 'https://all.tongji.edu.cn';
const WORKBENCH_URL = 'https://1.tongji.edu.cn/workbench';
const LOGIN_IN_URL = 'https://1.tongji.edu.cn/api/ssoservice/system/loginIn';
const SESSION_USER_URL = 'https://1.tongji.edu.cn/api/sessionservice/session/getSessionUser';

interface StepResult {
  status: number;
  finalUrl: string;
  setCookieCount: number;
  jar: string;
  ms: number;
  contentType: string;
  bodySummary: string;
  data: unknown;
  location: string;
  /** 未截断的完整 Location（供跟随跳转用；location 字段仅供显示，截断到 120 字符）。 */
  locationFull: string;
  headers: Record<string, string>;
}

function jarSummary(jar: SessionCookieJar): string {
  const maps = jar.getDomainCookieMaps();
  const parts = Object.entries(maps).map(([d, m]) => `${d}:${Object.keys(m).join(',') || '(空)'}`);
  return parts.length > 0 ? parts.join(' | ') : '(jar 为空)';
}

function setCookieCount(headers: Record<string, string | string[] | undefined>): number {
  const v = headers['set-cookie'];
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'string' && v.trim()) return 1;
  return 0;
}

function bodySummary(data: unknown): string {
  if (data == null) return '(无)';
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  const compact = redactLogMessage(text.replace(/\s+/g, ' ').trim());
  return compact ? compact.slice(0, 300) : '(空)';
}

async function nav(
  jar: SessionCookieJar,
  url: string,
  opts: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string } = {},
): Promise<StepResult> {
  const t0 = Date.now();
  const cookieHeader = jar.getCookieHeaderForUrl(url);
  const headers: Record<string, string> = { 'User-Agent': BROWSER_UA, ...(opts.headers ?? {}) };
  if (cookieHeader && !headers.Cookie && !headers.cookie) headers.Cookie = cookieHeader;
  const res = await HttpClient.request<unknown>(url, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body,
    disableRedirects: true,
    skipStoredCookies: true,
    timeout: LOGIN_TIMEOUT_MS,
  });
  jar.ingestHeaders(res.headers, res.rawHeaders, res.url || url);
  return {
    status: res.status,
    finalUrl: res.url || url,
    setCookieCount: setCookieCount(res.rawHeaders ?? res.headers),
    jar: jarSummary(jar),
    ms: Date.now() - t0,
    contentType: (res.headers as Record<string, string | undefined>)['content-type'] ?? '(无)',
    bodySummary: bodySummary(res.data),
    data: res.data,
    location: res.headers.location ? String(res.headers.location).slice(0, 120) : '(无)',
    locationFull: res.headers.location ? String(res.headers.location) : '',
    headers: res.headers,
  };
}

function printStep(tag: string, r: StepResult, extra = '') {
  console.log(`\n[${tag}] status=${r.status} ms=${r.ms}`);
  console.log(`  finalUrl=${r.finalUrl.slice(0, 120)}`);
  console.log(`  location=${r.location}`);
  console.log(`  Set-Cookie×${r.setCookieCount} jar=[${r.jar}]`);
  console.log(`  contentType=${r.contentType}`);
  console.log(`  body=${r.bodySummary}`);
  if (extra) console.log(`  ${extra}`);
}

/**
 * 逐跳跟随重定向链（与应用 followRedirectsManually 同逻辑的精简版）：
 * 每跳都把 Set-Cookie 吃进 jar，直到非 3xx 或 Location 为空。
 * 必须逐跳，否则中间跳的会话 Cookie（JSESSIONID、_idp_authn_lc_key）收不到，
 * POST 只能带 1 条 Cookie，服务端无法关联会话。
 */
async function followChain(jar: SessionCookieJar, startUrl: string, maxHops = 12): Promise<StepResult> {
  let url = startUrl;
  let last: StepResult | null = null;
  for (let hop = 0; hop < maxHops; hop++) {
    const r = await nav(jar, url);
    last = r;
    console.log(`  [hop ${hop + 1}] ${r.status} ${url.slice(0, 80)} -> ${(r.location === '(无)' ? r.finalUrl : r.location).slice(0, 80)} Set-Cookie×${r.setCookieCount}`);
    if (r.status < 300 || r.status >= 400 || r.location === '(无)') return r;
    url = new URL(r.locationFull, url).toString();
  }
  if (!last) throw new Error('followChain 无响应');
  return last;
}

/** 在一个登录页上提交假凭证：取 crypt.js → 加密 → POST → 用应用分类器分类。 */
async function submitAuthn(
  jar: SessionCookieJar,
  loginPageUrl: string,
): Promise<{ outcome: string; detail: string }> {
  const page = await nav(jar, loginPageUrl);
  printStep('login-page', page);
  const pageHtml = typeof page.data === 'string' ? page.data : '';
  const parsed = parseIamLoginPage(pageHtml, page.finalUrl);
  console.log(`[parse] action=${parsed.actionUrl.slice(0, 110)}`);
  console.log(
    `[parse] entityId=${parsed.entityId} captcha=${parsed.captchaRequired} cryptJs=${parsed.cryptJsUrl.slice(0, 90)}`,
  );
  if (parsed.captchaRequired) return { outcome: 'needs_captcha', detail: '登录页要求验证码' };

  const crypt = await nav(jar, parsed.cryptJsUrl);
  printStep('crypt.js', crypt);
  const publicKey = extractRsaPublicKeyFromCryptJs(typeof crypt.data === 'string' ? crypt.data : '');
  console.log(`[crypt] publicKey=${publicKey ? `已提取 (${publicKey.length} 字符)` : '提取失败'}`);

  const encrypted = encryptPasswordWithRsa(FAKE_PASSWORD, publicKey);
  const formBody = buildAuthnEngineFormBody(parsed.fields, FAKE_USERNAME, FAKE_PASSWORD, encrypted);
  const loginOrigin = new URL(parsed.actionUrl).origin;
  const postCookie = jar.getCookieHeaderForUrl(parsed.actionUrl);
  console.log(
    `\n[pre-post] postCookie=${postCookie ? `有(${postCookie.split(';').length}条)` : '无'} jar=[${jarSummary(jar)}]`,
  );
  const post = await nav(jar, parsed.actionUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      Origin: loginOrigin,
      Referer: loginPageUrl,
    },
    body: formBody,
  });
  const outcome = classifyAuthnEngineHttpResponse(post.status, post.data, post.headers, post.finalUrl);
  printStep(
    'post-authn',
    post,
    `outcome=${outcome.status} message=${(outcome as { message?: string }).message ?? ''}`,
  );
  // 关键验证：POST 的 302 只说明 AuthnEngine 交给了 SSO 流程，不等于认证成功。
  // 跟随 SSO 端点，看它是否真的签发 code 回 loginSuccess（真认证），
  // 还是打回登录页/返回错误（假凭证应有的拒绝）。
  if (post.status >= 300 && post.status < 400 && post.locationFull) {
    console.log('\n[post-authn] 跟随 SSO 端点验证会话是否真的建立：');
    const sso = await followChain(jar, new URL(post.locationFull, parsed.actionUrl).toString());
    printStep('sso-follow', sso);
    const backToLogin = sso.finalUrl.includes('ActionAuthChain') || sso.finalUrl.includes('AuthnEngine');
    const gotCode = /[?&]code=/.test(sso.finalUrl) || /[?&]code=/.test(sso.locationFull);
    const ssoOk = isSsoAuthorizationComplete(sso.finalUrl);
    console.log(
      `[sso-verdict] ${backToLogin ? 'SSO 打回登录页（凭证被拒）' : gotCode ? 'SSO 签发 code 回业务系统（认证成立）' : `SSO 终点=${sso.finalUrl.slice(0, 80)} status=${sso.status}`}`,
    );
    console.log(
      `[sso-verdict] 修正判定 isSsoAuthorizationComplete=${ssoOk} → 本次 POST ${ssoOk ? '真正认证通过' : '分类器误报：POST 302 只说明进入 SSO 流程，SSO 端点未签发 code，凭证未通过'}`,
    );
  }
  return { outcome: outcome.status, detail: (outcome as { message?: string }).message ?? '' };
}

async function main() {
  console.log('====================================================');
  console.log('   🔗 上海直连 CAS 登录链测试（假凭证 0000000）');
  console.log('====================================================');
  const jar = new SessionCookieJar();

  // A. 入口：逐跳跟随到 ActionAuthChain 登录页
  console.log('\n--- A. 入口 all.tongji.edu.cn（逐跳跟随） ---');
  const entry = await followChain(jar, PORTAL_ENTRY_URL);
  printStep('entry', entry);
  let loginPageUrl = entry.finalUrl;
  if (!loginPageUrl.includes('ActionAuthChain')) {
    // 入口未落到登录页：直接构造 IAM 登录页兜底（与应用逻辑一致）
    const directUrl = `https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?entityId=SYS20230075&authnLcKey=${generateAuthnLcKey()}`;
    console.log(`[entry] 未到 ActionAuthChain，改走直接 IAM 登录页: ${directUrl.slice(0, 100)}`);
    loginPageUrl = directUrl;
  }

  // B/C. all 系统登录页 + POST 假凭证
  console.log('\n--- B/C. 统一身份认证 SYS20230075（假凭证）---');
  const allRes = await submitAuthn(jar, loginPageUrl);
  console.log(`\n[all] outcome=${allRes.outcome} detail=${allRes.detail}`);

  if (allRes.outcome === 'authenticated') {
    console.log('\n--- D. 工作台 ---');
    const wb = await nav(jar, WORKBENCH_URL);
    printStep('workbench', wb);
  } else {
    console.log('\n[skip] all 系统未通过，跳过工作台（假凭证预期行为）');
  }

  // E. 1 系统：逐跳跟随 loginIn
  console.log('\n--- E. 1 系统 loginIn（假凭证，逐跳跟随）---');
  const loginIn = await followChain(jar, LOGIN_IN_URL);
  printStep('loginIn', loginIn);
  if (loginIn.finalUrl.includes('ActionAuthChain')) {
    const oneRes = await submitAuthn(jar, loginIn.finalUrl);
    console.log(`\n[1-system] outcome=${oneRes.outcome} detail=${oneRes.detail}`);
  } else {
    console.log(`[1-system] loginIn 未落到登录页（finalUrl=${loginIn.finalUrl.slice(0, 100)}），不再提交凭证`);
  }

  // F. getSessionUser
  console.log('\n--- F. getSessionUser ---');
  const su = await nav(jar, SESSION_USER_URL);
  printStep('getSessionUser', su);
  console.log('\n====================================================');
  console.log('   测试结束（以上均为假凭证直连结果）');
  console.log('====================================================');
}

main().catch((err) => {
  console.error('❌ direct login test failed:', err);
  process.exit(1);
});
