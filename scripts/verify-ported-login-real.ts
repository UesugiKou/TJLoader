/**
 * 上海直连：验证已移植的 CasLoginService 真实登录链（真凭证，一次）。
 *
 * 与 probe-preauth-login.ts（独立探针脚本）的区别：本脚本直接调用
 * CasLoginService 的私有方法 submitAuthnEngineLogin 与
 * exchangeSsoTokenForApiSession（经 any 绕过 private），验证“移植后的
 * 应用代码”本身（而非探针的复现）能完成：预认证 XHR → 表单导航 POST →
 * loginIn → token 换 sessionid → getSessionUser → 课表同步。
 *
 * 真凭证只从环境变量 TJLOADER_TEST_USER / TJLOADER_TEST_PASS 读，
 * 绝不打印凭证值、密文、Cookie、sessionid、authnLcKey 的具体值。
 * 用法（上海）：source ~/.tjloader-test-env && npx vite-node scripts/verify-ported-login-real.ts --real
 * 不带 --real 时只用假凭证走到浏览器式拒绝点（不提交真凭证）。
 */
import { HttpClient, LOGIN_TIMEOUT_MS } from '../src/services/http';
import {
  SessionCookieJar,
  parseIamLoginPage,
  CasLoginService,
} from '../src/services/casLogin';
import { TongjiApiSession } from '../src/services/tongjiApiSession';
import { Tongji1SystemParser } from '../src/parsers/tongji1';

const FAKE_USERNAME = '0000000';
const FAKE_PASSWORD = 'FakeTest123';

const PORTAL_ENTRY_URL = 'https://all.tongji.edu.cn';
const WORKBENCH_URL = 'https://1.tongji.edu.cn/workbench';
const LOGIN_IN_URL = 'https://1.tongji.edu.cn/api/ssoservice/system/loginIn';
const SESSION_USER_URL = 'https://1.tongji.edu.cn/api/sessionservice/session/getSessionUser';
const CURRENT_TERM_URL =
  'https://1.tongji.edu.cn/api/baseresservice/schoolCalendar/currentTermCalendar';
const TIMETABLE_URL =
  'https://1.tongji.edu.cn/api/electionservice/reportManagement/findStudentTimetab';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

type CasLoginPorted = {
  submitAuthnEngineLogin: (
    parsedPage: ReturnType<typeof parseIamLoginPage>,
    loginPageUrl: string,
    jar: SessionCookieJar,
    credentials: { username: string; password: string },
  ) => Promise<
    | { status: 'authenticated'; postLocation: string }
    | { status: 'failed'; message: string }
    | { status: 'needs_captcha'; message: string }
    | { status: 'needs_mfa'; message: string; view: string }
  >;
  exchangeSsoTokenForApiSession: (
    jar: SessionCookieJar,
    ssologinUrl: string,
  ) => Promise<{ sessionId: string; uid?: string; aesKey?: string; aesIv?: string } | null>;
};

function jarSummary(jar: SessionCookieJar): string {
  const parts: string[] = [];
  for (const domain of ['all.tongji.edu.cn', 'iam.tongji.edu.cn', '1.tongji.edu.cn']) {
    const names = jar.getDomainCookieEntries(domain).map((c) => c.name);
    if (names.length > 0) parts.push(`${domain}:${names.join(',')}`);
  }
  return parts.join(' | ') || '(空)';
}

async function followChain(jar: SessionCookieJar, startUrl: string, maxHops = 12) {
  let url = startUrl;
  for (let hop = 1; hop <= maxHops; hop++) {
    const cookie = jar.getCookieHeaderForUrl(url);
    const headers: Record<string, string> = {
      Accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'User-Agent': BROWSER_UA,
    };
    if (cookie) headers.Cookie = cookie;
    const res = await HttpClient.request<string | object>(url, {
      method: 'GET',
      headers,
      disableRedirects: true,
      skipStoredCookies: true,
      timeout: LOGIN_TIMEOUT_MS,
    });
    jar.ingestHeaders(res.headers, res.rawHeaders, url);
    const loc = res.headers.location || res.headers.Location || '';
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url).toString();
      continue;
    }
    return { status: res.status, finalUrl: url, data: res.data };
  }
  return { status: 0, finalUrl: url, data: null };
}

async function main() {
  const useReal = process.argv.includes('--real');
  const username = useReal ? process.env.TJLOADER_TEST_USER ?? '' : FAKE_USERNAME;
  const password = useReal ? process.env.TJLOADER_TEST_PASS ?? '' : FAKE_PASSWORD;
  if (useReal && (!username || !password)) {
    console.error('真凭证模式需要环境变量 TJLOADER_TEST_USER / TJLOADER_TEST_PASS');
    process.exit(1);
  }
  console.log('====================================================');
  console.log(`   移植后 CasLoginService 真实登录链验证（${useReal ? '真凭证' : '假凭证'}）`);
  console.log('====================================================');
  console.log(`[凭证] 模式=${useReal ? '真凭证' : '假凭证'} 用户名长度=${username.length}（不打印值）`);

  const jar = new SessionCookieJar();
  const ported = CasLoginService as unknown as CasLoginPorted;

  // A. 入口链 → 登录页 → 解析
  console.log('\n--- A. 入口链与登录页解析 ---');
  const entry = await followChain(jar, PORTAL_ENTRY_URL);
  console.log(`[entry] status=${entry.status} finalUrl=${String(entry.finalUrl).slice(0, 100)}`);
  let loginPageUrl = entry.finalUrl;
  let loginPageHtml = typeof entry.data === 'string' ? entry.data : '';
  if (entry.status >= 300 && entry.status < 400) {
    const again = await followChain(jar, loginPageUrl);
    loginPageUrl = again.finalUrl;
    loginPageHtml = typeof again.data === 'string' ? again.data : '';
  }
  const parsedPage = parseIamLoginPage(loginPageHtml, loginPageUrl);
  console.log(
    `[parse] entityId=${parsedPage.entityId} spAuthChainCode(len)=${parsedPage.fields.spAuthChainCode?.length ?? 0} j_checkcode(len)=${parsedPage.fields.j_checkcode?.length ?? 0} captcha=${parsedPage.captchaRequired}`
  );

  // B. 直接调移植后的 submitAuthnEngineLogin（预认证 XHR → 表单导航 POST → SSO 跟随）
  console.log('\n--- B. submitAuthnEngineLogin（移植后的方法） ---');
  const authn = await ported.submitAuthnEngineLogin(parsedPage, loginPageUrl, jar, {
    username,
    password,
  });
  console.log(`[submitAuthnEngineLogin] status=${authn.status} jar=[${jarSummary(jar)}]`);
  if (authn.status !== 'authenticated') {
    console.log(`[结果] 未通过：${authn.status}（假凭证时应为 failed/needs_captcha；真凭证时应为 authenticated）`);
    console.log('====================================================');
    console.log('   验证结束：submitAuthnEngineLogin 未通过');
    console.log('====================================================');
    return;
  }
  console.log(`[submitAuthnEngineLogin] 已通过，postLocation=${String(authn.postLocation).slice(0, 100)}`);

  // C. 工作台
  console.log('\n--- C. 工作台 ---');
  const wb = await followChain(jar, WORKBENCH_URL);
  console.log(`[workbench] status=${wb.status} finalUrl=${String(wb.finalUrl).slice(0, 100)}`);

  // D. loginIn → token 换 sessionid（移植后的方法）
  console.log('\n--- D. loginIn 与 token 换 sessionid（移植后的方法） ---');
  const loginIn = await followChain(jar, LOGIN_IN_URL);
  console.log(`[loginIn] status=${loginIn.status} finalUrl=${String(loginIn.finalUrl).slice(0, 100)}`);
  let exchanged: { sessionId: string; uid?: string; aesKey?: string; aesIv?: string } | null = null;
  if (String(loginIn.finalUrl).includes('/ssologin')) {
    exchanged = await ported.exchangeSsoTokenForApiSession(jar, String(loginIn.finalUrl));
    console.log(
      `[exchangeSsoTokenForApiSession] sessionid=${exchanged ? '已返回' : '未返回'} uid=${exchanged?.uid ? '已返回' : '未返回'}`
    );
    if (exchanged) {
      await TongjiApiSession.adoptSession(exchanged);
      console.log('[adoptSession] 已写入 TongjiApiSession');
    }
  } else {
    console.log('[loginIn] 未落到 ssologin，无法换 sessionid');
  }

  // E. getSessionUser（经 TongjiApiSession.ensureApiSession）
  console.log('\n--- E. getSessionUser（经 TongjiApiSession.ensureApiSession） ---');
  try {
    const session = await TongjiApiSession.ensureApiSession();
    console.log(
      `[ensureApiSession] sessionid=${session.sessionId ? '已返回' : '未返回'} uid=${session.uid ? '已返回' : '未返回'} aesKey=${session.aesKey ? '已返回' : '未返回'}`
    );
  } catch (e) {
    console.log(`[ensureApiSession] 失败：${e instanceof Error ? e.message : String(e)}`);
    console.log('====================================================');
    console.log('   验证结束：ensureApiSession 失败');
    console.log('====================================================');
    return;
  }

  // F. 课表同步（currentTermCalendar + findStudentTimetab）。
  // 注意：/api/ 接口除 X-Token 外还认 1 系统会话 Cookie（JSESSIONID），
  // 必须像探针一样把 jar 的 Cookie 头也带上；只带 X-Token 时
  // currentTermCalendar 返回 200 但无 calendarId。
  console.log('\n--- F. 课表同步 ---');
  const sessionId = TongjiApiSession.getSessionId();
  const apiCookie = jar.getCookieHeaderForUrl(CURRENT_TERM_URL);
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (sessionId) headers['X-Token'] = sessionId;
  if (apiCookie) headers.Cookie = apiCookie;
  const termRes = await HttpClient.request<unknown>(CURRENT_TERM_URL, {
    method: 'GET',
    headers,
    params: { flag: 0 },
    skipStoredCookies: true,
    timeout: LOGIN_TIMEOUT_MS,
  });
  const termData: Record<string, unknown> =
    termRes.data && typeof termRes.data === 'object'
      ? ((termRes.data as Record<string, unknown>).data as Record<string, unknown>) ??
        (termRes.data as Record<string, unknown>)
      : {};
  // calendarId 以 schoolCalendar.id 为准（探针证实），其次顶层 id / calendarId
  const schoolCalendar =
    termData.schoolCalendar && typeof termData.schoolCalendar === 'object'
      ? (termData.schoolCalendar as Record<string, unknown>)
      : {};
  const calendarId =
    schoolCalendar.id ?? termData.id ?? termData.calendarId ?? null;
  console.log(
    `[currentTermCalendar] status=${termRes.status} calendarId=${calendarId !== null && calendarId !== '' ? '已返回' : '未返回'}`
  );
  let courseCount = 0;
  if (calendarId !== null && calendarId !== '') {
    const ttRes = await HttpClient.request<unknown>(TIMETABLE_URL, {
      method: 'GET',
      headers,
      params: { calendarId: String(calendarId) },
      skipStoredCookies: true,
      timeout: LOGIN_TIMEOUT_MS,
    });
    const parsed = await new Tongji1SystemParser().parseScheduleWithTerms(
      typeof ttRes.data === 'string' ? ttRes.data : JSON.stringify(ttRes.data ?? ''),
    );
    courseCount = parsed.courses.length;
    console.log(
      `[timetable] status=${ttRes.status} term=${parsed.term || '(无)'} courses=${courseCount} availableTerms=${parsed.availableTerms.length}`
    );
  }

  console.log('\n====================================================');
  console.log(
    `   验证结束：submitAuthnEngineLogin 已通过，token 换取=${exchanged ? '成功' : '失败'}，课表课程数=${courseCount}`
  );
  console.log('====================================================');
}

main().catch((e) => {
  console.error('验证脚本异常：', e instanceof Error ? e.message : String(e));
  process.exit(1);
});
