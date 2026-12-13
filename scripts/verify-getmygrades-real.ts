/**
 * 上海直连：一次登录验证 getMyGrades 迁移、考试同步与日历 .ics 导出（真凭证，第 5 次登录）。
 *
 * v3（相对 v2）：
 * - 成绩主接口改为 GET /api/scoremanagementservice/scoreGrades/getMyGrades?studentId=<uid>
 *   （chunk 581 实测：/oldStysteMyGrades 页的真实接口，一次返回全部学期；与 fetchGrades
 *   的调用完全一致，含 t 参数）。同时用解析器 parseGrades 与 parseGradesSummary 吃原始响应。
 * - 对照 GET queryMyGrades（同服务、同 chunk 581、同参数），比较学期数与总行数。
 * - listMyScorePage 按前端原值 condition:{calendarId:null}（pageSize 20）与当前学期 id 各一次。
 * - countStudentScore 只报数组长度；listAllCalendar 走 JS 实际路径
 *   GET /api/baseresservice/schoolCalendar/list，比对 currentTermFlag 项 id 与
 *   currentTermCalendar 的 id（推测的 /listAllCalendar 路径在 JS 里不存在）。
 * - 考试：examType:1（期末）与 examType:2（重考）各一次；可选交叉核对
 *   POST /api/electionservice/common/fxExamSwitch/getExamCalendar?examType=1
 *   （chunk 425 实测：/fxStuExamEnquiries 页的真实路径；推测的 undergraduateExamQuery/fxExamSwitch
 *   在 JS 里不存在；switchType 按 JS 逻辑取 null，body 为 examType 值本身）。
 *
 * 安全红线：绝不打印凭证值、Cookie 值、sessionid、成绩分数、绩点数值、课程名、学号。
 * 只输出数量、状态码、键名、布尔值、日期（学期起止等公开校历信息）。
 * 用法（上海）：source ~/.tjloader-test-env && npx vite-node scripts/verify-getmygrades-real.ts --real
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
import { CampusSyncService } from '../src/services/campusSync';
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
const GETMYGRADES_URL =
  'https://1.tongji.edu.cn/api/scoremanagementservice/scoreGrades/getMyGrades';
const QUERYMYGRADES_URL =
  'https://1.tongji.edu.cn/api/scoremanagementservice/scoreGrades/queryMyGrades';
const LIST_CALENDAR_URL =
  'https://1.tongji.edu.cn/api/baseresservice/schoolCalendar/list';
const EXAM_CALENDAR_URL =
  'https://1.tongji.edu.cn/api/electionservice/common/fxExamSwitch/getExamCalendar';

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
  console.log(`   getMyGrades 迁移一次登录验证 v3（${useReal ? '真凭证' : '假凭证'}）`);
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
  console.log('\n--- G. 成绩同步（getMyGrades 为主） ---');
  const gradesPage = await followChain(jar, `${GRADES_PAGE_URL}?t=${Date.now()}`);
  const gradesHtml = typeof gradesPage.data === 'string' ? gradesPage.data : '';
  console.log(
    `[gradesPage] status=${gradesPage.status} bytes=${gradesHtml.length} tables=${(gradesHtml.match(/<table/gi) || []).length}（SPA 壳，预期无表格）`,
  );
  const uid = TongjiApiSession.getUid();
  console.log(`[uid] ${uid ? '已返回' : '未返回'}（不打印值）`);
  // G1. 主接口：GET getMyGrades?studentId=<uid>（与 fetchGrades 完全一致，含 t 参数）
  let getMyGradesTerms = 0;
  let getMyGradesRows = 0;
  if (uid) {
    const res = await apiGet(jar, sessionId, GETMYGRADES_URL, {
      studentId: uid,
      t: String(Date.now()),
    });
    const data =
      res.data && typeof res.data === 'object'
        ? ((res.data as Record<string, unknown>).data as Record<string, unknown>) ?? {}
        : {};
    const terms = Array.isArray(data.term) ? (data.term as Record<string, unknown>[]) : [];
    getMyGradesTerms = terms.length;
    getMyGradesRows = terms.reduce(
      (n, t) => n + (Array.isArray(t.creditInfo) ? (t.creditInfo as unknown[]).length : 0),
      0,
    );
    const summaryKeys = ['totalGradePoint', 'actualCredit', 'failingCredits', 'failingCourseCount'];
    const summaryPresent = summaryKeys.map((k) => `${k}=${k in data ? '有' : '无'}`).join(' ');
    console.log(
      `[getMyGrades] status=${res.status} shape=${describeShape(res.data)} terms=${getMyGradesTerms} rows=${getMyGradesRows} ${summaryPresent}`,
    );
    if (terms.length > 0) {
      const first = terms[0];
      console.log(
        `[getMyGrades-term keys] [${Object.keys(first).join(',')}] creditInfo=${Array.isArray(first.creditInfo) ? (first.creditInfo as unknown[]).length : '非数组'}`,
      );
      const firstRow = Array.isArray(first.creditInfo)
        ? (first.creditInfo[0] as Record<string, unknown> | undefined)
        : undefined;
      if (firstRow) console.log(`[getMyGrades-row keys] [${Object.keys(firstRow).join(',')}]`);
    }
    try {
      const gRaw = await parser.parseGrades(res.data as object);
      console.log(`[parseGrades-原始响应] grades=${gRaw.length}`);
    } catch (e) {
      console.log(
        `[parseGrades-原始响应] 解析异常：${e instanceof Error ? e.message : String(e)}`,
      );
    }
    try {
      const summary = parser.parseGradesSummary(res.data as object);
      console.log(
        `[parseGradesSummary] termSummaries=${summary.termSummaries.length} overall=${summary.overall ? '有' : '无'} summaryCourseCount=${summary.overall?.courseCount ?? '无'}`,
      );
    } catch (e) {
      console.log(
        `[parseGradesSummary] 解析异常：${e instanceof Error ? e.message : String(e)}`,
      );
    }
    // G2. 对照：GET queryMyGrades 同参数
    const qRes = await apiGet(jar, sessionId, QUERYMYGRADES_URL, {
      studentId: uid,
      t: String(Date.now()),
    });
    const qData =
      qRes.data && typeof qRes.data === 'object'
        ? ((qRes.data as Record<string, unknown>).data as Record<string, unknown>) ?? {}
        : {};
    const qTerms = Array.isArray(qData.term) ? (qData.term as Record<string, unknown>[]) : [];
    const qRows = qTerms.reduce(
      (n, t) => n + (Array.isArray(t.creditInfo) ? (t.creditInfo as unknown[]).length : 0),
      0,
    );
    console.log(
      `[queryMyGrades] status=${qRes.status} shape=${describeShape(qRes.data)} terms=${qTerms.length} rows=${qRows}`,
    );
  }
  // G3. 交叉核对：POST listMyScorePage，前端原值 condition:{calendarId:null}（pageSize 20）与当前学期 id 各一次
  for (const [label, cal] of [
    ['calendarId:null', null],
    ['当前学期id', calendarId],
  ] as const) {
    const res = await apiPost(jar, sessionId, GRADES_LIST_URL, {
      pageNum_: 1,
      pageSize_: 20,
      condition: { calendarId: cal },
    });
    const data =
      res.data && typeof res.data === 'object'
        ? ((res.data as Record<string, unknown>).data as Record<string, unknown>) ?? {}
        : {};
    const list = Array.isArray(data.list) ? (data.list as unknown[]) : [];
    console.log(
      `[listMyScorePage ${label}] status=${res.status} list=${list.length} total=${typeof data.total === 'number' ? data.total : typeof data.total}`,
    );
  }
  // G4. 汇总统计 GET countStudentScore（只报数组长度，不报数值）
  const statsRes = await apiGet(jar, sessionId, GRADES_STATS_URL);
  const statsData =
    statsRes.data && typeof statsRes.data === 'object'
      ? ((statsRes.data as Record<string, unknown>).data as unknown)
      : null;
  console.log(
    `[countStudentScore] status=${statsRes.status} shape=${describeShape(statsRes.data)} arrayLen=${Array.isArray(statsData) ? statsData.length : '非数组'}`,
  );
  // G5. 学校日历：GET /api/baseresservice/schoolCalendar/list（JS 函数名 listAllCalendar 的实际路径）
  const calRes = await apiGet(jar, sessionId, LIST_CALENDAR_URL);
  const calData =
    calRes.data && typeof calRes.data === 'object'
      ? ((calRes.data as Record<string, unknown>).data as unknown)
      : null;
  const calList = Array.isArray(calData) ? (calData as Record<string, unknown>[]) : [];
  const currentFlagItems = calList.filter((c) => c.currentTermFlag);
  const currentFlagId = currentFlagItems.length > 0 ? currentFlagItems[0].id : undefined;
  console.log(
    `[listAllCalendar] status=${calRes.status} items=${calList.length} currentTermFlag项=${currentFlagItems.length} flagId与currentTermCalendar.id一致=${currentFlagId !== undefined && calendarId !== null && String(currentFlagId) === String(calendarId)}`,
  );
  // G6. 可发布成绩类型 GET getAllowPublishScoreType（只报结构）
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
  async function fetchExamList(label: string, examType: number) {
    const res = await apiPost(jar, sessionId, EXAMS_LIST_URL, {
      pageNum_: 1,
      pageSize_: 50,
      condition: { calendarId: calendarId ?? '', examSituation: '', examType },
    });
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
    return { res, list };
  }
  // H1. 期末考试 examType:1（当前学期）
  const e1 = await fetchExamList('期末/当前学期', 1);
  examRows = e1.list;
  if (e1.list.length > 0) {
    const first = e1.list[0] as Record<string, unknown>;
    console.log(
      `[examRow keys] [${Object.keys(first).join(',')}] hasExamTime=${'examTime' in first} hasExamSite=${'examSite' in first} hasExamLocation=${'examLocation' in first}`,
    );
    try {
      const exRaw = await parser.parseExams(e1.res.data as object);
      console.log(`[parseExams-原始响应] exams=${exRaw.length}`);
    } catch (err) {
      console.log(
        `[parseExams-原始响应] 解析异常：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      const exRows = await parser.parseExams({ rows: e1.list });
      const timed = exRows.filter((e) => buildExamEventWindow(e) !== null).length;
      const assessed = exRows.filter((e) => e.entryType === 'assessment').length;
      const withLocation = exRows.filter((e) => e.location).length;
      exams = exRows;
      console.log(
        `[parseExams-rows直喂] exams=${exRows.length} timed=${timed} assessment=${assessed} withLocation=${withLocation}`,
      );
    } catch (err) {
      console.log(
        `[parseExams-rows直喂] 解析异常：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  // H2. 重考 examType:2（当前学期，决定 fetchExams 是否兼查重考）
  const e2 = await fetchExamList('重考/当前学期', 2);
  console.log(`[examType2-结论] rows=${e2.list.length}`);
  // H3（可选）. 考试日历交叉核对：POST /api/electionservice/common/fxExamSwitch/getExamCalendar?examType=1（JS 实际路径；switchType 按 JS 逻辑取 null，body 为 examType 值本身）
  try {
    const ecRes = await HttpClient.request<unknown>(EXAM_CALENDAR_URL, {
      method: 'POST',
      headers: {
        ...apiHeaders(jar, sessionId, EXAM_CALENDAR_URL),
        'Content-Type': 'application/json',
      },
      params: { examType: 1, switchType: 'null' },
      body: 1,
      skipStoredCookies: true,
      timeout: LOGIN_TIMEOUT_MS,
    });
    jar.ingestHeaders(ecRes.headers, ecRes.rawHeaders, EXAM_CALENDAR_URL);
    const ecData =
      ecRes.data && typeof ecRes.data === 'object'
        ? ((ecRes.data as Record<string, unknown>).data as Record<string, unknown>) ?? {}
        : {};
    const ecCalId =
      (ecData as Record<string, unknown>).calendarId ??
      (ecData as Record<string, unknown>).id ??
      null;
    console.log(
      `[getExamCalendar] status=${ecRes.status} shape=${describeShape(ecRes.data)} calendarId=${ecCalId !== null && ecCalId !== '' ? '已返回' : '未返回'} 与currentTermCalendar.id一致=${ecCalId !== null && calendarId !== null && String(ecCalId) === String(calendarId)}`,
    );
  } catch (err) {
    console.log(`[getExamCalendar] 调用异常：${err instanceof Error ? err.message : String(err)}`);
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

  // J. fetchGrades/fetchExams 端到端（应用真实方法，带防护，绝不触发二次登录）
  // 防护：先用无重试的 HttpClient 直接调一次同接口，只有 200 才调应用方法；
  // 401 重试路径会清会话并可能重跑程序化登录（二次提交凭证），故 200 之外一律不调。
  console.log('\n--- J. fetchGrades/fetchExams 端到端（应用真实方法） ---');
  if (uid) {
    try {
      const hcRes = await HttpClient.get<unknown>(GETMYGRADES_URL, {
        studentId: uid,
        t: Date.now(),
      });
      console.log(`[HttpClient-getMyGrades] status=${hcRes.status}（X-Token 自动附带，无重试）`);
      if (hcRes.status === 200) {
        try {
          const gRaw = await parser.parseGrades(hcRes.data as object);
          console.log(`[HttpClient-parseGrades] grades=${gRaw.length}（与 G1 对照）`);
        } catch (e) {
          console.log(
            `[HttpClient-parseGrades] 解析异常：${e instanceof Error ? e.message : String(e)}`,
          );
        }
        try {
          const fg = await CampusSyncService.fetchGrades(true);
          console.log(
            `[fetchGrades-真实方法] 成功 grades=${fg.grades.length} termSummaries=${fg.reportSummary.termSummaries.length} overall=${fg.reportSummary.overall ? '有' : '无'} summaryCourseCount=${fg.reportSummary.overall?.courseCount ?? '无'}`,
          );
        } catch (e) {
          console.log(
            `[fetchGrades-真实方法] 失败：${e instanceof Error ? e.message : String(e)}`,
          );
        }
      } else {
        console.log('[fetchGrades-真实方法] 跳过：HttpClient 直调非 200，不触发 401 重试/重登录');
      }
    } catch (e) {
      console.log(
        `[HttpClient-getMyGrades] 调用异常：${e instanceof Error ? e.message : String(e)}（不调应用方法）`,
      );
    }
    try {
      const hcExam = await HttpClient.post<unknown>(EXAMS_LIST_URL, {
        pageNum_: 1,
        pageSize_: 20,
        condition: { calendarId: calendarId ?? '', examSituation: '', examType: 1 },
      });
      console.log(`[HttpClient-getStudentListPage] status=${hcExam.status}（无重试）`);
      if (hcExam.status === 200) {
        try {
          const fe = await CampusSyncService.fetchExams(undefined, true);
          const feTimed = fe.filter((x: ExamSchedule) => buildExamEventWindow(x) !== null).length;
          console.log(`[fetchExams-真实方法] 成功 exams=${fe.length} timed=${feTimed}`);
        } catch (e) {
          console.log(
            `[fetchExams-真实方法] 失败：${e instanceof Error ? e.message : String(e)}`,
          );
        }
      } else {
        console.log('[fetchExams-真实方法] 跳过：HttpClient 直调非 200，不触发 401 重试/重登录');
      }
    } catch (e) {
      console.log(
        `[HttpClient-getStudentListPage] 调用异常：${e instanceof Error ? e.message : String(e)}（不调应用方法）`,
      );
    }
  } else {
    console.log('[J] 跳过：无 uid');
  }

  console.log('\n====================================================');
  console.log(
    `   验证结束：登录=成功 课表=${courses.length}门 getMyGrades学期=${getMyGradesTerms}行=${getMyGradesRows} 考试rows=${examRows.length} 课程.ics事件=${schedVal.events} 考试.ics导出=${examIcs.exported}`,
  );
  console.log('====================================================');
}

main().catch((e) => {
  console.error('验证脚本异常：', e instanceof Error ? e.message : String(e));
  process.exit(1);
});