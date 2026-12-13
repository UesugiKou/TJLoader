/**
 * 浏览器完整登录序列复现探针：入口链 → getLoginPageData → displayVerificationCode.do
 * → XHR POST ActionAuthChain（预认证，原文密文）→ 表单 POST AuthnEngine（编码后密文，
 * 导航头）→ 跟随 SSO → loginSuccess；随后 1 系统同样流程 + getSessionUser + 课表。
 *
 * 依据：HAR 对照记录（har-browser-vs-node-2026-12-09.md）。浏览器先 XHR 预认证
 * （响应 JSON 键 loginFailed）建立服务端认证会话，页面 JS 等它返回后才提交表单；
 * 跳过这一步直接 POST AuthnEngine 会导致 SSO 端点报「无登录认证用户信息」。
 *
 * 凭证：默认假凭证（0000000 / FakeTest123）。真凭证仅当同时满足以下两点时使用：
 *   1. 环境变量 TJLOADER_TEST_USER / TJLOADER_TEST_PASS 已设置；
 *   2. 命令行传入 --real。
 * 真凭证 POST 次数全程受控（all 系统 1 次、1 系统 1 次），绝不盲目重试。
 * 绝不打印凭证值、密文值、Cookie 值、sessionid、authnLcKey 具体值；只报告
 * 存在性、个数、长度、成功/失败。
 */
import { HttpClient, LOGIN_TIMEOUT_MS } from '../src/services/http';
import {
  SessionCookieJar,
  parseIamLoginPage,
  extractSpAuthChainCode,
  extractRsaPublicKeyFromCryptJs,
  encryptPasswordWithRsa,
  buildAuthnEngineFormBody,
  classifyAuthnEngineHttpResponse,
  classifyPreAuthXhrResponse,
  isSsoAuthorizationComplete,
  generateAuthnLcKey,
} from '../src/services/casLogin';
import { redactLogMessage } from '../src/services/logger';
import { Tongji1SystemParser } from '../src/parsers/tongji1';

const USE_REAL = process.argv.includes('--real');
const FAKE_USERNAME = '0000000';
const FAKE_PASSWORD = 'FakeTest123';
const USERNAME = USE_REAL ? (process.env.TJLOADER_TEST_USER ?? '') : FAKE_USERNAME;
const PASSWORD = USE_REAL ? (process.env.TJLOADER_TEST_PASS ?? '') : FAKE_PASSWORD;
if (USE_REAL && (!USERNAME || !PASSWORD)) {
  console.error('❌ --real 但缺少 TJLOADER_TEST_USER / TJLOADER_TEST_PASS 环境变量，退出');
  process.exit(2);
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PORTAL_ENTRY_URL = 'https://all.tongji.edu.cn';
const WORKBENCH_URL = 'https://1.tongji.edu.cn/workbench';
const LOGIN_IN_URL = 'https://1.tongji.edu.cn/api/ssoservice/system/loginIn';
const SESSION_USER_URL = 'https://1.tongji.edu.cn/api/sessionservice/session/getSessionUser';
const SESSION_LOGIN_URL = 'https://1.tongji.edu.cn/api/sessionservice/session/login';
const IAM_ORIGIN = 'https://iam.tongji.edu.cn';
const GET_LOGIN_PAGE_DATA_URL = `${IAM_ORIGIN}/idp/federalTrust/getLoginPageData`;
const DISPLAY_VERIFICATION_CODE_URL = `${IAM_ORIGIN}/idp/displayVerificationCode.do`;
const ACTION_AUTH_CHAIN_URL = `${IAM_ORIGIN}/idp/authcenter/ActionAuthChain`;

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

/**
 * 页面加载期 XHR：getLoginPageData。响应 JSON 键为 data、appUrl。
 * 实测 data 为空数组，与三个登录字段无关（仅作联邦登录链接渲染）。
 * 调用仅为确认响应结构，不取字段。返回解析后的对象（只报告键名与值长度）。
 */
async function fetchLoginPageData(
  jar: SessionCookieJar,
  loginPageUrl: string,
  entityId: string,
): Promise<Record<string, unknown>> {
  const body = new URLSearchParams({ entityId }).toString();
  const r = await nav(jar, GET_LOGIN_PAGE_DATA_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      Origin: IAM_ORIGIN,
      Referer: loginPageUrl,
    },
    body,
  });
  printStep('getLoginPageData', r);
  const data = r.data as Record<string, unknown> | null;
  if (!data || typeof data !== 'object') {
    console.log('[getLoginPageData] 响应非 JSON 对象，无法提取字段');
    return {};
  }
  for (const [k, v] of Object.entries(data)) {
    const len = typeof v === 'string' ? v.length : JSON.stringify(v ?? '').length;
    console.log(`  [getLoginPageData] key=${k} type=${typeof v} len=${len}`);
  }
  return data;
}

/**
 * 验证码检查：displayVerificationCode.do。体为 j_username、j_authMethodID（=1）、
 * spAuthChainCode（已填 32 字符常量）。响应为裸 JSON 布尔值：false=无需验证码，
 * true=需要验证码。注意：结果受 chain code 影响，必须带已填的 chain code 再测。
 */
async function checkVerificationCode(
  jar: SessionCookieJar,
  loginPageUrl: string,
  spAuthChainCode: string,
): Promise<StepResult> {
  const body = new URLSearchParams({
    j_username: USERNAME,
    j_authMethodID: '1',
    spAuthChainCode,
  }).toString();
  const r = await nav(jar, DISPLAY_VERIFICATION_CODE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      Origin: IAM_ORIGIN,
      Referer: loginPageUrl,
    },
    body,
  });
  printStep('displayVerificationCode', r);
  return r;
}

/**
 * 预认证 XHR：POST ActionAuthChain?authnLcKey=<36 字符>（URL 只有 authnLcKey
 * 一个查询参数，无 entityId），原文密文（不 percent-encode），XHR 头。
 * 响应 200 JSON，键 loginFailed。返回 loginFailed 的布尔值（null 表示响应异常）。
 */
async function submitPreAuthXhr(
  jar: SessionCookieJar,
  loginPageUrl: string,
  parsed: ReturnType<typeof parseIamLoginPage>,
  encryptedRaw: string,
): Promise<{ loginFailed: boolean | null; errorTip?: string; raw: StepResult }> {
  // 与表单体同名同顺序，但 j_password 用原文密文（浏览器 XHR [12] 形态）。
  const formBody = buildAuthnEngineFormBody(
    parsed.fields,
    USERNAME,
    PASSWORD,
    encryptedRaw,
    parsed.fields.j_checkcode ?? '',
    { encodePassword: false },
  );
  const xhrUrl = `${ACTION_AUTH_CHAIN_URL}?authnLcKey=${encodeURIComponent(parsed.authnLcKey)}`;
  const r = await nav(jar, xhrUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Accept: '*/*',
      Origin: IAM_ORIGIN,
      Referer: loginPageUrl,
    },
    body: formBody,
  });
  printStep('preauth-xhr', r);
  let loginFailed: boolean | null = null;
  let errorTip: string | undefined;
  try {
    const verdict = classifyPreAuthXhrResponse(r.data);
    loginFailed = verdict.loginFailed;
    errorTip = verdict.errorTip;
    console.log(`  [preauth-xhr] loginFailed=${loginFailed}${errorTip ? ` errorTip=${errorTip}` : ''}`);
  } catch (err) {
    console.log(`  [preauth-xhr] 响应判定异常：${err instanceof Error ? err.message : String(err)}`);
  }
  return { loginFailed, errorTip, raw: r };
}

/**
 * 在一个登录页上走完整提交序列：getLoginPageData → 验证码检查 → 预认证 XHR
 * → 表单 POST AuthnEngine → 跟随 SSO。返回最终认证结论。
 */
async function submitFullSequence(
  jar: SessionCookieJar,
  loginPageUrl: string,
  label: string,
): Promise<{ outcome: string; detail: string }> {
  const page = await nav(jar, loginPageUrl);
  printStep(`${label}-login-page`, page);
  const pageHtml = typeof page.data === 'string' ? page.data : '';
  const parsed = parseIamLoginPage(pageHtml, page.finalUrl);
  console.log(`[${label}-parse] action=${parsed.actionUrl.slice(0, 110)}`);
  console.log(
    `[${label}-parse] entityId=${parsed.entityId} captcha=${parsed.captchaRequired} spAuthChainCode(len)=${(parsed.fields.spAuthChainCode ?? '').length} j_checkcode(len)=${(parsed.fields.j_checkcode ?? '').length}`,
  );
  if (parsed.captchaRequired) return { outcome: 'needs_captcha', detail: '登录页要求验证码' };

  // 字段填入（第 1 步结论）：
  // - spAuthChainCode：登录页内联脚本 #5 的 32 位 hex 常量（运行时提取，不硬编码）；
  // - j_checkcode：HTML 原值（6 字符占位文本），表单体经 URLSearchParams 编码后为 54 字符；
  // - Cookie x：来源未解，先按无 x 走通（关键验证：若预认证 XHR 返回正常 loginFailed，
  //   则 x 很可能非必需）。
  try {
    parsed.fields.spAuthChainCode = extractSpAuthChainCode(pageHtml);
    console.log(
      `[${label}-fields] spAuthChainCode 已提取（32 字符） j_checkcode(len)=${(parsed.fields.j_checkcode ?? '').length}（HTML 原值）`,
    );
  } catch (err) {
    console.log(`[${label}-fields] 提取 spAuthChainCode 失败：${err instanceof Error ? err.message : String(err)}`);
    return { outcome: 'failed', detail: '未能从登录页提取 spAuthChainCode' };
  }

  // 页面加载期 XHR：getLoginPageData（仅确认响应结构；实测 data 为空数组，
  // 与三个登录字段无关，不取字段）。
  const pageData = await fetchLoginPageData(jar, page.finalUrl, parsed.entityId);
  const dataVal = pageData.data;
  console.log(
    `[${label}-pagedata] data=${Array.isArray(dataVal) ? `空数组(len=${dataVal.length})` : typeof dataVal} appUrl(len)=${typeof pageData.appUrl === 'string' ? pageData.appUrl.length : '(无)'}`,
  );

  // 验证码检查：带已填 chain code，期望 false（无需验证码）。
  // 注意：假账号（不存在的用户名）时服务端返回 true（要求验证码），
  // 这是服务端对无效账号的行为，浏览器里同样会弹出验证码。
  // 探针为验证后序序列形态，记录结果后继续（生产代码中 true 应返回 needs_captcha）。
  const vc = await checkVerificationCode(jar, page.finalUrl, parsed.fields.spAuthChainCode);
  const vcNeedsCaptcha = vc.data === true || (typeof vc.data === 'string' && vc.data.trim() === 'true');
  if (vcNeedsCaptcha) {
    console.log(`[${label}] displayVerificationCode 返回 true（要求验证码；假账号时服务端如此响应，探针继续以验证后序序列）`);
  } else {
    console.log(`[${label}] displayVerificationCode 返回 false，无需验证码，继续`);
  }

  const crypt = await nav(jar, parsed.cryptJsUrl);
  printStep(`${label}-crypt.js`, crypt);
  const publicKey = extractRsaPublicKeyFromCryptJs(typeof crypt.data === 'string' ? crypt.data : '');
  console.log(`[${label}-crypt] publicKey=${publicKey ? `已提取 (${publicKey.length} 字符)` : '提取失败'}`);

  const encrypted = encryptPasswordWithRsa(PASSWORD, publicKey);
  console.log(`[${label}-encrypt] 密文长度=${encrypted.length}（浏览器 172，含 = 填充）`);

  // 预认证 XHR（原文密文）
  const pre = await submitPreAuthXhr(jar, page.finalUrl, parsed, encrypted);
  if (pre.loginFailed === true) {
    const isCaptcha = (pre.errorTip ?? '').includes('验证码');
    console.log(
      `[${label}] 预认证 XHR：loginFailed=true，凭证被拒（浏览器式拒绝点）${isCaptcha ? '，原因：验证码错误' : ''}`,
    );
    return {
      outcome: isCaptcha ? 'needs_captcha' : 'failed',
      detail: isCaptcha ? '预认证 XHR：图形验证码错误' : '预认证 XHR loginFailed=true（凭证被拒）',
    };
  }
  if (pre.loginFailed === null) {
    console.log(`[${label}] 预认证 XHR：未取到 loginFailed，响应异常，停止`);
    return { outcome: 'failed', detail: '预认证 XHR 响应异常（无 loginFailed）' };
  }
  console.log(`[${label}] 预认证 XHR：loginFailed=false，服务端认证会话已建立，继续表单 POST`);

  // 表单 POST AuthnEngine（编码后密文，导航头）
  const formBody = buildAuthnEngineFormBody(
    parsed.fields,
    USERNAME,
    PASSWORD,
    encrypted,
    parsed.fields.j_checkcode ?? '',
  );
  const loginOrigin = new URL(parsed.actionUrl).origin;
  const postCookie = jar.getCookieHeaderForUrl(parsed.actionUrl);
  console.log(
    `\n[${label}-pre-post] postCookie=${postCookie ? `有(${postCookie.split(';').length}条)` : '无'} jar=[${jarSummary(jar)}]`,
  );
  const post = await nav(jar, parsed.actionUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      Origin: loginOrigin,
      Referer: loginPageUrl,
    },
    body: formBody,
  });
  const outcome = classifyAuthnEngineHttpResponse(post.status, post.data, post.headers, post.finalUrl);
  printStep(
    `${label}-post-authn`,
    post,
    `outcome=${outcome.status} message=${(outcome as { message?: string }).message ?? ''}`,
  );
  if (post.status >= 300 && post.status < 400 && post.locationFull) {
    console.log(`\n[${label}-post-authn] 跟随 SSO 端点验证会话是否真的建立：`);
    const sso = await followChain(jar, new URL(post.locationFull, parsed.actionUrl).toString());
    printStep(`${label}-sso-follow`, sso);
    const ssoOk = isSsoAuthorizationComplete(sso.finalUrl);
    console.log(`[${label}-sso-verdict] isSsoAuthorizationComplete=${ssoOk}`);
    if (!ssoOk) {
      return { outcome: 'failed', detail: 'SSO 端点未签发授权码（终点仍在 IAM 域内）' };
    }
    return { outcome: 'authenticated', detail: '' };
  }
  return { outcome: outcome.status, detail: (outcome as { message?: string }).message ?? '' };
}

async function main() {
  console.log('====================================================');
  console.log(
    `   🔗 浏览器完整登录序列复现（${USE_REAL ? '真凭证（env 读取）' : '假凭证 0000000'}）`,
  );
  console.log('====================================================');
  const jar = new SessionCookieJar();

  console.log('\n--- A. 入口 all.tongji.edu.cn（逐跳跟随） ---');
  const entry = await followChain(jar, PORTAL_ENTRY_URL);
  printStep('entry', entry);
  let loginPageUrl = entry.finalUrl;
  if (!loginPageUrl.includes('ActionAuthChain')) {
    const directUrl = `https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?entityId=SYS20230075&authnLcKey=${generateAuthnLcKey()}`;
    console.log(`[entry] 未到 ActionAuthChain，改走直接 IAM 登录页: ${directUrl.slice(0, 100)}`);
    loginPageUrl = directUrl;
  }

  console.log('\n--- B/C. 统一身份认证 SYS20230075（完整序列）---');
  const allRes = await submitFullSequence(jar, loginPageUrl, 'all');
  console.log(`\n[all] outcome=${allRes.outcome} detail=${allRes.detail}`);

  if (allRes.outcome === 'authenticated') {
    console.log('\n--- D. 工作台 ---');
    const wb = await nav(jar, WORKBENCH_URL);
    printStep('workbench', wb);
  } else {
    console.log('\n[skip] all 系统未通过，跳过工作台');
  }

  console.log('\n--- E. 1 系统 loginIn（完整序列）---');
  const loginIn = await followChain(jar, LOGIN_IN_URL);
  printStep('loginIn', loginIn);
  // loginIn SSO 落到 ssologin?token=...&uid=...&ts=... 后，SPA 的 ssologin 组件
  // 会拿这三个参数 POST /api/sessionservice/session/login 换 sessionid
  //（SPA app.js 模块 uJl2 的 d 函数；只凭 loginIn 的 JSESSIONID 调
  // getSessionUser 会 401，因为 API 会话尚未建立）。
  let ssoToken: { uid: string; token: string; ts: string } | null = null;
  try {
    const ssologinUrl = new URL(loginIn.finalUrl);
    const uid = ssologinUrl.searchParams.get('uid') ?? '';
    const token = ssologinUrl.searchParams.get('token') ?? '';
    const ts = ssologinUrl.searchParams.get('ts') ?? '';
    if (uid && token && ts) {
      ssoToken = { uid, token, ts };
      console.log('[ssologin] 拿到 token 三参数（uid/token/ts 均有值，不打印）');
    } else {
      console.log('[ssologin] 最终 URL 未含完整 token 三参数，无法换 sessionid');
    }
  } catch {
    console.log('[ssologin] 最终 URL 解析失败，无法换 sessionid');
  }
  if (allRes.outcome !== 'authenticated') {
    console.log('[1-system] all 系统未通过，跳过 1 系统 POST（节省真凭证尝试次数）');
  } else if (loginIn.finalUrl.includes('ActionAuthChain')) {
    const oneRes = await submitFullSequence(jar, loginIn.finalUrl, '1-system');
    console.log(`\n[1-system] outcome=${oneRes.outcome} detail=${oneRes.detail}`);
  } else {
    console.log(`[1-system] loginIn 未落到登录页（finalUrl=${loginIn.finalUrl.slice(0, 100)}），不再提交凭证`);
  }

  // E2. token 换 sessionid：POST /api/sessionservice/session/login，JSON 体 {uid, token, ts}。
  let exchangedSessionId: string | null = null;
  if (ssoToken) {
    console.log('\n--- E2. token 换 sessionid（POST /api/sessionservice/session/login）---');
    const loginRes = await nav(jar, SESSION_LOGIN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ssoToken),
    });
    printStep('session-login', loginRes);
    const loginData: Record<string, unknown> =
      loginRes.data && typeof loginRes.data === 'object'
        ? (loginRes.data as Record<string, unknown>)
        : {};
    const code = loginData.code;
    const dataObj =
      loginData.data && typeof loginData.data === 'object'
        ? (loginData.data as Record<string, unknown>)
        : {};
    const sid = dataObj.sessionid;
    exchangedSessionId = typeof sid === 'string' && sid.length > 0 ? sid : null;
    console.log(
      `[session-login] code=${String(code)} sessionid=${exchangedSessionId ? '已返回' : '未返回'} uid=${dataObj.uid !== undefined && dataObj.uid !== null && dataObj.uid !== '' ? '已返回' : '未返回'}`,
    );
  }

  console.log('\n--- F. getSessionUser ---');
  const su = await nav(jar, SESSION_USER_URL);
  const suBody: unknown = su.data;
  const suData: Record<string, unknown> =
    suBody && typeof suBody === 'object'
      ? ((suBody as Record<string, unknown>).data as Record<string, unknown>) ??
        (suBody as Record<string, unknown>)
      : {};
  const hasSessionId = typeof suData.sessionid === 'string' && suData.sessionid.length > 0;
  const hasUid = suData.uid !== undefined && suData.uid !== null && suData.uid !== '';
  console.log(
    `[getSessionUser] status=${su.status} ms=${su.ms} sessionid=${hasSessionId ? '已返回' : '未返回'} uid=${hasUid ? '已返回' : '未返回'}`,
  );
  // API 会话 sessionid 优先用 token 换来的（E2），其次用 getSessionUser 返回的。
  const sessionId = exchangedSessionId ?? (hasSessionId ? (suData.sessionid as string) : null);
  console.log(
    `[session] 可用 sessionid 来源=${exchangedSessionId ? 'token 换取（E2）' : hasSessionId ? 'getSessionUser' : '无'}`,
  );
  if (!sessionId) {
    console.log('[getSessionUser] 未建立 1 系统 API 会话，停止后续同步验证');
    console.log('\n====================================================');
    console.log('   探针结束：getSessionUser 未返回 sessionid');
    console.log('====================================================');
    return;
  }

  console.log('\n--- G. 课表同步（JSON 接口） ---');
  const calRes = await nav(
    jar,
    `https://1.tongji.edu.cn/api/baseresservice/schoolCalendar/currentTermCalendar?flag=0&t=${Date.now()}`,
    { headers: { 'X-Token': sessionId } },
  );
  const calDataRaw: unknown = calRes.data;
  const calData: Record<string, unknown> =
    calDataRaw && typeof calDataRaw === 'object'
      ? ((calDataRaw as Record<string, unknown>).data as Record<string, unknown>) ??
        (calDataRaw as Record<string, unknown>)
      : {};
  const calendarId = (calData.schoolCalendar as Record<string, unknown> | undefined)?.id ??
    calData.id ?? calData.calendarId;
  console.log(
    `[calendar] status=${calRes.status} calendarId=${calendarId !== undefined && calendarId !== null && calendarId !== '' ? '已返回' : '未返回'}`,
  );
  if (calendarId !== undefined && calendarId !== null && calendarId !== '') {
    const ttParser = new Tongji1SystemParser();
    const ttRes = await nav(
      jar,
      `https://1.tongji.edu.cn/api/electionservice/reportManagement/findStudentTimetab?calendarId=${calendarId}&t=${Date.now()}`,
      { headers: { 'X-Token': sessionId } },
    );
    console.log(`[timetable-api] status=${ttRes.status}`);
    try {
      const parsed = await ttParser.parseScheduleWithTerms(ttRes.data);
      console.log(
        `[timetable] term=${parsed.term || '(无)'} courses=${parsed.courses.length} availableTerms=${parsed.availableTerms.length}`,
      );
    } catch (err) {
      console.log(`[timetable] 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log('\n--- H. 我的考试 ---');
  try {
    const exRes = await nav(jar, `https://1.tongji.edu.cn/StuExamEnquiries?t=${Date.now()}`);
    console.log(`[exams-page] status=${exRes.status}`);
    const exParser = new Tongji1SystemParser();
    const exams = await exParser.parseExams(exRes.data);
    console.log(`[exams] count=${exams.length}`);
  } catch (err) {
    console.log(`[exams] 失败：${err instanceof Error ? err.message : String(err)}`);
  }

  console.log('\n====================================================');
  console.log('   探针结束');
  console.log('====================================================');
}

main().catch((err) => {
  console.error('❌ probe failed:', err);
  process.exit(1);
});
