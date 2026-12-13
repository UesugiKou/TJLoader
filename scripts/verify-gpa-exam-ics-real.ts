/**
 * 上海直连：一次登录验证 GPA 同步、考试同步与日历 .ics 导出（真凭证，第 2 次登录）。
 *
 * v2 修正（相对 v1）：
 * - F: calendarId 取 schoolCalendar.id（探针已证实；v1 只取顶层 calendarId 导致课表 0 门）。
 * - 成绩/考试走前端 JS 包逆向确认的真实接口（app.js + chunk 664/519 实测）：
 *   成绩 POST /api/scoremanagementservice/studentScoreQuery/listMyScorePage
 *        体 {pageNum_, pageSize_, condition:{calendarId}}，响应 {code:200, data:{list, total}}
 *   成绩 GET  /api/scoremanagementservice/studentScoreQuery/countStudentScore（按学期汇总统计）
 *   成绩 GET  /api/scoremanagementservice/studentScoreQuery/getAllowPublishScoreType
 *   考试 POST /api/electionservice/undergraduateExamQuery/getStudentListPage
 *        体 {pageNum_, pageSize_, condition:{calendarId, examSituation, examType:1}}，
 *        响应 {code:200, data:{data:{list, total_}, switchRrmark}}
 *   原 tongji1.ts 猜测的 findMyScore / findStudentExam GET 路径已证伪（v1 返回 500），不再调用。
 * - validateIcs 只统计 VEVENT 块内的 DTSTART/DTEND（v1 把 VTIMEZONE 的 DTSTART 计入 badDt）。
 * - 成绩/考试均同时测“应用解析器直接吃原始响应”与“喂已提取的 rows”，定位信封嵌套问题。
 *
 * 安全红线：绝不打印凭证值、Cookie 值、sessionid、成绩分数、绩点数值、课程名、学号。
 * 只输出数量、状态码、键名、布尔值、日期（学期起止等公开校历信息）。
 * 用法（上海）：source ~/.tjloader-test-env && npx vite-node scripts/verify-gpa-exam-ics-real.ts --real
 */
import { writeFileSync } from 'node:fs';
import { HttpClient, LOGIN_TIMEOUT_MS } from '../src/services/http';
import {
  SessionCookieJar,
  parseIamLoginPage,
  CasLoginService,
} from '../src/services/casLogin';
import { TongjiApiSession } from '../src/services/tongjiApiSession';
import {
  Tongji1SystemParser,
  TONGJI1_ENDPOINTS,
} from '../src/parsers/tongji1';
import {
  generateScheduleIcs,
  generateExamIcs,
  expandCourseOccurrences,
  buildExamEventWindow,
} from '../src/utils/calendar';
import type { Course, ExamSchedule } from '../src/types/campus';

const FAKE_USERNAME = '0000000';
const FAKE_PASSWORD = 'FakeTest123';

const PORTAL_ENTRY_URL = 'https://all.tongji.edu.cn';
const WORKBENCH_URL = 'https://1.tongji.edu.cn/workbench';
const LOGIN_IN_URL = 'https://1.tongji.edu.cn/api/ssoservice/system/loginIn';
const CURRENT_TERM_URL =
  'https://1.tongji.edu.cn/api/baseresservice/schoolCalendar/currentTermCalendar';
const TIMETABLE_URL =
  'https://1.tongji.edu.cn/api/electionservice/reportManagement/findStudentTimetab';
const GRADES_PAGE_URL = `https://1.tongji.edu.cn${TONGJI1_ENDPOINTS.gradesPage}`;
const EXAMS_PAGE_URL = `https://1.tongji.edu.cn${TONGJI1_ENDPOINTS.examsPage}`;
const GRADES_LIST_URL =
  'https://1.tongji.edu.cn/api/scoremanagementservice/studentScoreQuery/listMyScorePage';
const GRADES_STATS_URL =
  'https://1.tongji.edu.cn/api/scoremanagementservice/studentScoreQuery/countStudentScore';
const GRADES_PUBLISH_URL =
  'https://1.tongji.edu.cn/api/scoremanagementservice/studentScoreQuery/getAllowPublishScoreType';
const EXAMS_LIST_URL =
  'https://1.tongji.edu.cn/api/electionservice/undergraduateExamQuery/getStudentListPage';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 仅描述 JSON 结构：键名、数组长度、标量类型；绝不输出任何值。 */
function describeShape(v: unknown, depth = 0): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) {
    if (v.length === 0) return 'array[0]';
    const first = depth < 2 ? describeShape(v[0], depth + 1) : '…';
    return `array[${v.length}]<${first}>`;
  }
  if (typeof v === 'object') {
    const keys = Object.keys(v as Record<string, unknown>);
    if (depth >= 2) return `object{keys:[${keys.join(',')}]}`;
    const inner = keys
      .slice(0, 12)
      .map((k) => `${k}:${describeShape((v as Record<string, unknown>)[k], depth + 1)}`)
      .join(',');
    return `object{${inner}${keys.length > 12 ? ',…' : ''}}`;
  }
  return typeof v;
}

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

function apiHeaders(jar: SessionCookieJar, sessionId: string | null, url: string) {
  const cookie = jar.getCookieHeaderForUrl(url);
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest',
    'User-Agent': BROWSER_UA,
  };
  if (sessionId) headers['X-Token'] = sessionId;
  if (cookie) headers.Cookie = cookie;
  return headers;
}

async function apiGet(
  jar: SessionCookieJar,
  sessionId: string | null,
  url: string,
  params?: Record<string, string | number>,
) {
  const res = await HttpClient.request<unknown>(url, {
    method: 'GET',
    headers: apiHeaders(jar, sessionId, url),
    params,
    skipStoredCookies: true,
    timeout: LOGIN_TIMEOUT_MS,
  });
  jar.ingestHeaders(res.headers, res.rawHeaders, url);
  return res;
}

async function apiPost(
  jar: SessionCookieJar,
  sessionId: string | null,
  url: string,
  body: Record<string, unknown>,
) {
  const headers = apiHeaders(jar, sessionId, url);
  headers['Content-Type'] = 'application/json';
  const res = await HttpClient.request<unknown>(url, {
    method: 'POST',
    headers,
    body,
    skipStoredCookies: true,
    timeout: LOGIN_TIMEOUT_MS,
  });
  jar.ingestHeaders(res.headers, res.rawHeaders, url);
  return res;
}

/** 回读校验 .ics 文本：只统计 VEVENT 块；返回计数与布尔值。 */
function validateIcs(
  ics: string,
  opts: { minDate: string; maxDate: string },
): {
  events: number;
  valarms: number;
  triggers60: number;
  uniqueUids: boolean;
  balanced: boolean;
  badDt: number;
  outOfRange: number;
  endBeforeStart: number;
  firstDt: string;
  lastDt: string;
} {
  const blocks = ics.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || [];
  const balanced =
    blocks.length === (ics.match(/BEGIN:VEVENT/g) || []).length &&
    ics.includes('BEGIN:VCALENDAR') &&
    ics.includes('END:VCALENDAR');
  const uids = blocks.map((b) => (b.match(/^UID:(.+)$/m) || [])[1]?.trim() ?? '');
  const uniqueUids = new Set(uids).size === uids.length && uids.every(Boolean);
  const valarms = (ics.match(/BEGIN:VALARM/g) || []).length;
  const triggers60 = (ics.match(/TRIGGER:-PT60M/g) || []).length;
  let badDt = 0;
  let outOfRange = 0;
  let endBeforeStart = 0;
  const dts: string[] = [];
  for (const b of blocks) {
    const s = (b.match(/^DTSTART[^:]*:(\d{8}T\d{6})$/m) || [])[1];
    const e = (b.match(/^DTEND[^:]*:(\d{8}T\d{6})$/m) || [])[1];
    if (!s || !e) {
      badDt++;
      continue;
    }
    const sd = s.slice(0, 8);
    if (sd < opts.minDate || sd > opts.maxDate) outOfRange++;
    if (e <= s) endBeforeStart++;
    dts.push(s);
  }
  dts.sort();
  return {
    events: blocks.length,
    valarms,
    triggers60,
    uniqueUids,
    balanced,
    badDt,
    outOfRange,
    endBeforeStart,
    firstDt: dts[0] ?? '(无)',
    lastDt: dts[dts.length - 1] ?? '(无)',
  };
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
  console.log(`   GPA + 考试 + .ics 一次登录验证 v2（${useReal ? '真凭证' : '假凭证'}）`);
  console.log('====================================================');
  console.log(`[凭证] 模式=${useReal ? '真凭证' : '假凭证'} 用户名长度=${username.length}（不打印值）`);

  const jar = new SessionCookieJar();
  const ported = CasLoginService as unknown as CasLoginPorted;
  const parser = new Tongji1SystemParser();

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
    `[parse] entityId=${parsedPage.entityId} spAuthChainCode(len)=${parsedPage.fields.spAuthChainCode?.length ?? 0} captcha=${parsedPage.captchaRequired}`,
  );

  // B. 移植后登录
  console.log('\n--- B. submitAuthnEngineLogin（移植后的方法） ---');
  const authn = await ported.submitAuthnEngineLogin(parsedPage, loginPageUrl, jar, {
    username,
    password,
  });
  console.log(`[submitAuthnEngineLogin] status=${authn.status} jar=[${jarSummary(jar)}]`);
  if (authn.status !== 'authenticated') {
    console.log(`[结果] 未通过：${authn.status}`);
    return;
  }

  // C. 工作台
  console.log('\n--- C. 工作台 ---');
  const wb = await followChain(jar, WORKBENCH_URL);
  console.log(`[workbench] status=${wb.status} finalUrl=${String(wb.finalUrl).slice(0, 100)}`);

  // D. loginIn → token 换 sessionid
  console.log('\n--- D. loginIn 与 token 换 sessionid ---');
  const loginIn = await followChain(jar, LOGIN_IN_URL);
  console.log(`[loginIn] status=${loginIn.status} finalUrl=${String(loginIn.finalUrl).slice(0, 100)}`);
  let exchanged: { sessionId: string; uid?: string; aesKey?: string; aesIv?: string } | null = null;
  if (String(loginIn.finalUrl).includes('/ssologin')) {
    exchanged = await ported.exchangeSsoTokenForApiSession(jar, String(loginIn.finalUrl));
    console.log(
      `[exchange] sessionid=${exchanged ? '已返回' : '未返回'} uid=${exchanged?.uid ? '已返回' : '未返回'}`,
    );
    if (exchanged) await TongjiApiSession.adoptSession(exchanged);
  } else {
    console.log('[loginIn] 未落到 ssologin，无法换 sessionid');
  }

  // E. getSessionUser
  console.log('\n--- E. getSessionUser ---');
  try {
    const session = await TongjiApiSession.ensureApiSession();
    console.log(
      `[ensureApiSession] sessionid=${session.sessionId ? '已返回' : '未返回'} uid=${session.uid ? '已返回' : '未返回'} aesKey=${session.aesKey ? '已返回' : '未返回'}`,
    );
  } catch (e) {
    console.log(`[ensureApiSession] 失败：${e instanceof Error ? e.message : String(e)}`);
    return;
  }

  const sessionId = TongjiApiSession.getSessionId();

  // F. 课表同步（取学期日历 + 课表，供 .ics 用）
  console.log('\n--- F. 课表同步（供 .ics） ---');
  const termRes = await apiGet(jar, sessionId, CURRENT_TERM_URL, { flag: 0 });
  const termData: Record<string, unknown> =
    termRes.data && typeof termRes.data === 'object'
      ? ((termRes.data as Record<string, unknown>).data as Record<string, unknown>) ??
        (termRes.data as Record<string, unknown>)
      : {};
  const schoolCalendar =
    termData.schoolCalendar && typeof termData.schoolCalendar === 'object'
      ? (termData.schoolCalendar as Record<string, unknown>)
      : {};
  // calendarId 以 schoolCalendar.id 为准（探针证实），其次顶层 id / calendarId
  const calendarId =
    schoolCalendar.id ?? termData.id ?? termData.calendarId ?? null;
  console.log(
    `[currentTermCalendar] status=${termRes.status} calendarId=${calendarId !== null && calendarId !== '' ? '已返回' : '未返回'} schoolCalendar keys=[${Object.keys(schoolCalendar).join(',')}] shape=${describeShape(termRes.data)}`,
  );
  const beginDayRaw = schoolCalendar.beginDay;
  let termStartDate = '2026-09-14';
  let termStartSource = 'fallback 2026-09-14';
  if (typeof beginDayRaw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(beginDayRaw)) {
    termStartDate = beginDayRaw.slice(0, 10);
    termStartSource = 'currentTermCalendar.beginDay';
  } else if (typeof beginDayRaw === 'number' && Number.isFinite(beginDayRaw) && beginDayRaw > 0) {
    const d = new Date(beginDayRaw > 1e12 ? beginDayRaw : beginDayRaw * 1000);
    if (!isNaN(d.getTime())) {
      termStartDate = d.toISOString().slice(0, 10);
      termStartSource = 'currentTermCalendar.beginDay(时间戳)';
    }
  }
  console.log(`[termStartDate] ${termStartDate}（来源=${termStartSource}）`);
  let courses: Course[] = [];
  if (calendarId !== null && calendarId !== '') {
    const ttRes = await apiGet(jar, sessionId, TIMETABLE_URL, {
      calendarId: String(calendarId),
    });
    const parsed = await parser.parseScheduleWithTerms(
      typeof ttRes.data === 'string' ? ttRes.data : JSON.stringify(ttRes.data ?? ''),
    );
    courses = parsed.courses;
    console.log(
      `[timetable] status=${ttRes.status} term=${parsed.term || '(无)'} courses=${courses.length} availableTerms=${parsed.availableTerms.length}`,
    );
  }

  // G. 成绩同步（真实 JSON 接口）
  console.log('\n--- G. 成绩同步（真实 JSON 接口） ---');
  const gradesPage = await followChain(jar, `${GRADES_PAGE_URL}?t=${Date.now()}`);
  const gradesHtml = typeof gradesPage.data === 'string' ? gradesPage.data : '';
  console.log(
    `[gradesPage] status=${gradesPage.status} bytes=${gradesHtml.length} tables=${(gradesHtml.match(/<table/gi) || []).length}（SPA 壳，预期无表格）`,
  );
  // G1. 列表：POST listMyScorePage（先当前学期 calendarId，空则改 calendarId:""）
  let gradeRows: unknown[] = [];
  let gradeTotal: unknown = null;
  for (const [label, cal] of [
    ['当前学期', calendarId],
    ['全部学期', ''],
  ] as const) {
    if (gradeRows.length > 0) break;
    const res = await apiPost(jar, sessionId, GRADES_LIST_URL, {
      pageNum_: 1,
      pageSize_: 100,
      condition: { calendarId: cal ?? '' },
    });
    const data =
      res.data && typeof res.data === 'object'
        ? ((res.data as Record<string, unknown>).data as Record<string, unknown>) ?? {}
        : {};
    const list = Array.isArray(data.list) ? (data.list as unknown[]) : [];
    gradeTotal = data.total ?? null;
    console.log(
      `[listMyScorePage ${label}] status=${res.status} shape=${describeShape(res.data)} list=${list.length} total=${typeof gradeTotal === 'number' ? gradeTotal : typeof gradeTotal}`,
    );
    if (list.length > 0) {
      gradeRows = list;
      const first = list[0] as Record<string, unknown>;
      console.log(`[gradeRow keys] [${Object.keys(first).join(',')}]`);
      try {
        const gRaw = await parser.parseGrades(res.data as object);
        console.log(`[parseGrades-原始响应] grades=${gRaw.length}`);
      } catch (e) {
        console.log(
          `[parseGrades-原始响应] 解析异常：${e instanceof Error ? e.message : String(e)}`,
        );
      }
      try {
        const gRows = await parser.parseGrades({ rows: list });
        console.log(`[parseGrades-rows直喂] grades=${gRows.length}`);
      } catch (e) {
        console.log(
          `[parseGrades-rows直喂] 解析异常：${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }
  // G2. 汇总统计 GET countStudentScore（只报分组数，不报数值）
  const statsRes = await apiGet(jar, sessionId, GRADES_STATS_URL);
  console.log(
    `[countStudentScore] status=${statsRes.status} shape=${describeShape(statsRes.data)}`,
  );
  // G3. 可发布成绩类型 GET getAllowPublishScoreType（只报结构）
  const pubRes = await apiGet(jar, sessionId, GRADES_PUBLISH_URL);
  console.log(
    `[getAllowPublishScoreType] status=${pubRes.status} shape=${describeShape(pubRes.data)}`,
  );

  // H. 考试同步（真实 JSON 接口）
  console.log('\n--- H. 考试同步（真实 JSON 接口） ---');
  const examsPage = await followChain(jar, `${EXAMS_PAGE_URL}?t=${Date.now()}`);
  const examsHtml = typeof examsPage.data === 'string' ? examsPage.data : '';
  console.log(
    `[examsPage] status=${examsPage.status} bytes=${examsHtml.length} tables=${(examsHtml.match(/<table/gi) || []).length}（SPA 壳，预期无表格）`,
  );
  let exams: ExamSchedule[] = [];
  let examRows: unknown[] = [];
  for (const [label, body] of [
    ['期末/当前学期', { pageNum_: 1, pageSize_: 50, condition: { calendarId: calendarId ?? '', examSituation: '', examType: 1 } }],
    ['期末/全部学期', { pageNum_: 1, pageSize_: 50, condition: { calendarId: '', examSituation: '', examType: 1 } }],
    ['重考/当前学期', { pageNum_: 1, pageSize_: 50, condition: { calendarId: calendarId ?? '', examSituation: '', examType: 2 } }],
  ] as const) {
    if (examRows.length > 0) break;
    const res = await apiPost(jar, sessionId, EXAMS_LIST_URL, body);
    const outer =
      res.data && typeof res.data === 'object'
        ? ((res.data as Record<string, unknown>).data as Record<string, unknown>) ?? {}
        : {};
    const inner =
      outer.data && typeof outer.data === 'object'
        ? (outer.data as Record<string, unknown>)
        : {};
    const list = Array.isArray(inner.list) ? (inner.list as unknown[]) : [];
    console.log(
      `[getStudentListPage ${label}] status=${res.status} shape=${describeShape(res.data)} list=${list.length} total_=${typeof inner.total_ === 'number' ? inner.total_ : typeof inner.total_} switchRrmark=${'switchRrmark' in outer ? '有' : '无'}`,
    );
    if (list.length > 0) {
      examRows = list;
      const first = list[0] as Record<string, unknown>;
      console.log(
        `[examRow keys] [${Object.keys(first).join(',')}] hasExamTime=${'examTime' in first} hasExamSite=${'examSite' in first} hasExamLocation=${'examLocation' in first}`,
      );
      try {
        const exRaw = await parser.parseExams(res.data as object);
        console.log(`[parseExams-原始响应] exams=${exRaw.length}`);
      } catch (e) {
        console.log(
          `[parseExams-原始响应] 解析异常：${e instanceof Error ? e.message : String(e)}`,
        );
      }
      try {
        const exRows = await parser.parseExams({ rows: list });
        const timed = exRows.filter((e) => buildExamEventWindow(e) !== null).length;
        const assessed = exRows.filter((e) => e.entryType === 'assessment').length;
        const withLocation = exRows.filter((e) => e.location).length;
        exams = exRows;
        console.log(
          `[parseExams-rows直喂] exams=${exRows.length} timed=${timed} assessment=${assessed} withLocation=${withLocation}`,
        );
      } catch (e) {
        console.log(
          `[parseExams-rows直喂] 解析异常：${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }
  console.log(`[exams-结论] rows=${examRows.length} parsed=${exams.length}`);

  // I. .ics 导出与回读验证
  console.log('\n--- I. .ics 导出与回读验证 ---');
  const occurrences = expandCourseOccurrences(courses, termStartDate);
  const scheduleIcs = generateScheduleIcs(courses, {
    termStartDate,
    calendarName: '同济大学课程表',
  });
  writeFileSync('/tmp/tjloader-schedule-2026-12-09.ics', scheduleIcs);
  const schedVal = validateIcs(scheduleIcs, { minDate: '20260914', maxDate: '20270115' });
  console.log(
    `[scheduleIcs] bytes=${scheduleIcs.length} expectedEvents=${occurrences.length} actualEvents=${schedVal.events} VALARM=${schedVal.valarms} uniqueUids=${schedVal.uniqueUids} balanced=${schedVal.balanced} badDt=${schedVal.badDt} outOfRange=${schedVal.outOfRange} endBeforeStart=${schedVal.endBeforeStart} firstDt=${schedVal.firstDt} lastDt=${schedVal.lastDt}`,
  );
  const examIcs = generateExamIcs(exams, { calendarName: '同济大学考试安排' });
  writeFileSync('/tmp/tjloader-exams-2026-12-09.ics', examIcs.ics);
  const examVal = validateIcs(examIcs.ics, { minDate: '20260914', maxDate: '20270228' });
  console.log(
    `[examIcs] bytes=${examIcs.ics.length} exported=${examIcs.exported} skipped=${examIcs.skipped} actualEvents=${examVal.events} VALARM=${examVal.valarms} TRIGGER60=${examVal.triggers60} uniqueUids=${examVal.uniqueUids} balanced=${examVal.balanced} badDt=${examVal.badDt} outOfRange=${examVal.outOfRange} endBeforeStart=${examVal.endBeforeStart} firstDt=${examVal.firstDt} lastDt=${examVal.lastDt}`,
  );
  console.log(
    `[examIcs-empty-check] ${examIcs.exported === 0 ? '无考试事件：文件为合法空日历（仅 VCALENDAR 头尾，无 VEVENT），未伪造考试事件' : '含考试事件'}`,
  );

  console.log('\n====================================================');
  console.log(
    `   验证结束：登录=成功 课表=${courses.length}门 成绩rows=${gradeRows.length} 考试rows=${examRows.length} 课程.ics事件=${schedVal.events} 考试.ics导出=${examIcs.exported}`,
  );
  console.log('====================================================');
}

main().catch((e) => {
  console.error('验证脚本异常：', e instanceof Error ? e.message : String(e));
  process.exit(1);
});
