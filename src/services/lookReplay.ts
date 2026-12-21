/**
 * Look（智慧教学，look.tongji.edu.cn）课程详情回放。
 *
 * 已确认事实（2026-12-12 两次批准登录验证 + 本轮一次验证登录）：
 * - Look 会话换取：GET casapi/index.php?r=auth/login&auType=auth2&
 * tenant_code=222&forward=... 跟随 IAM OAuth2 静默认证回 Look，
 * 下发 `_token` Cookie（Domain tongji.edu.cn，非 HttpOnly）。
 * 本轮实测 _token 原值 637 字符、decodeURIComponent 后 601 字符，
 * 内层为 JWT-like token；`Authorization: Bearer <原值>` 可通
 * /userapi/v1/infosimple（200），但 /vlabpassportapi/* 返回 403。
 * 上一轮记录“部分接口裸 Authorization”，故本模块对每个接口族
 * 按候选顺序试 Bearer / 裸 token 变体并缓存可用变体（见
 * authVariantOrder），401/403 时换变体、再不行重新静默换取会话；
 * 绝不向 Look 单独提交账号密码，IAM 会话失效走现有重登流程。
 * - 接口：term-list（current 标志）、account-profile/course 分页
 * （Id/Title/Teacher/Teachers/TermName/KkxyName，无课程代码）、
 * account-profile/study（只返回 2 条，含 course_code/kcwybm/kcbh，
 * 与课表代码等价关系未证实）、get-course-detail 的 data.sub_list
 * （id/type/sub_title/lecturer_name/sub_status/play_time；
 * sub_status 1 直播中 2 未开始 3 生成中 5 无回放 6 回放可用）。
 * courselives 带 course_id、catalogue 结构、sub 单次时间/教室
 * 确切字段名本轮因 vlabpassport 403 未能采集，解析层按多别名防御，
 * 匹配不到单次时降级打开 Look 课程页，不猜测。
 * - token 只存内存会话层，不落日志、不持久化。
 */
import { Capacitor, CapacitorCookies } from '@capacitor/core';
import { HttpClient, LOGIN_TIMEOUT_MS } from './http';
import { SessionCookieJar, CasLoginService } from './casLogin';
import { CookieStorageService } from './cookieStorage';
import { logger } from './logger';
import { StorageService } from './storage';
import { TONGJI_SECTION_TIMES } from '@/utils/calendar';
import type { Course } from '@/types/campus';

export const LOOK_BASE_URL = 'https://look.tongji.edu.cn';
export const LOOK_TENANT_CODE = '222';

/* ================= 纯逻辑：token 候选 ================= */

/**
 * 从 `_token` Cookie 原值提取 token 候选（去重、按可信度排序）：
 * 内层 JWT-like 子串 > JSON 字段值 > decodeURIComponent > 原值。
 * 原值可能是 URL 编码串或 JSON 包装，内层才是接口认的 token。
 */
export function extractLookTokenCandidates(raw: string): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v.length >= 20 && !out.includes(v)) out.push(v);
  };
  if (!raw) return out;
  const decoded = (() => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  })();
  // JWT-like 子串（header.payload.signature，base64url 字符集）
  const jwtRe = /[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
  // 只从解码文本提取：编码原值里 %22 的 "22" 会被误拼进 JWT 首段。
  const jwts = [...decoded.matchAll(jwtRe)]
    .map((m) => m[0])
    .sort((a, b) => b.length - a.length);
  for (const j of jwts) push(j);
  // JSON 包装字段
  for (const text of [decoded, raw]) {
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      if (obj && typeof obj === 'object') {
        for (const key of ['token', '_token', 'access_token', 'accessToken', 'jwt']) {
          push(obj[key]);
        }
      }
    } catch {
      /* 非 JSON 包装 */
    }
  }
  push(decoded);
  push(raw);
  return out;
}

export interface LookAuthVariant {
  /** 变体标识（只记标识进日志，绝不记 token 值）。 */
  id: string;
  authorization: string | null;
}

/**
 * 某接口族的 Authorization 变体尝试顺序。
 * userapi 已实测 Bearer+原值可用；vlabpassport/courseapi 已实测
 * Bearer+原值 403，按上一轮“裸 Authorization”记录优先裸内层 token。
 * 末位为仅 Cookie（Electron 桥/Web 端拿不到 _token 值时靠会话 Cookie）。
 */
export function authVariantOrder(family: string, candidates: string[]): LookAuthVariant[] {
  const variants: LookAuthVariant[] = [];
  const seen = new Set<string>();
  const add = (id: string, authorization: string | null) => {
    const key = authorization ?? '(cookie-only)';
    if (seen.has(key)) return;
    seen.add(key);
    variants.push({ id, authorization });
  };
  const inner = candidates[0];
  const rawLike = candidates[candidates.length - 1];
  if (family === 'userapi') {
    if (rawLike) add('bearer-raw', `Bearer ${rawLike}`);
    if (inner) add('bearer-inner', `Bearer ${inner}`);
    if (inner) add('bare-inner', inner);
  } else {
    if (inner) add('bare-inner', inner);
    if (inner) add('bearer-inner', `Bearer ${inner}`);
    for (const c of candidates.slice(1)) {
      add('bare-alt', c);
      add('bearer-alt', `Bearer ${c}`);
    }
  }
  add('cookie-only', null);
  return variants;
}

/* ================= 纯逻辑：数据模型与解析 ================= */

export interface LookTerm {
  id: string;
  termName: string;
  current: boolean;
  beginDate?: string;
  endDate?: string;
}

export interface LookCourse {
  id: string;
  title: string;
  teachers: string[];
  termName: string;
  /** study 补充的代码字段（course_code/kcwybm/kcbh 等），可能为空。 */
  codes: string[];
}

export interface LookStudyRow {
  codes: string[];
  /** 可能指向 Look 课程 Id 的字段值。 */
  courseIdCandidates: string[];
  titleCandidates: string[];
}

export interface LookSub {
  id: string;
  type: string;
  title: string;
  lecturer: string;
  status: number;
  startAt: Date | null;
  endAt: Date | null;
  room: string;
  /** startAt 只有日期、没有时刻（服务端只给日期字段时）。 */
  dateOnly?: boolean;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

/** 在信封里找最长的对象数组（data / data.list / params 等形状兼容）。 */
export function findObjectList(payload: unknown): Record<string, unknown>[] {
  let best: Record<string, unknown>[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 4 || v === null || v === undefined) return;
    if (Array.isArray(v)) {
      const objs = v.filter((x) => asRecord(x)) as Record<string, unknown>[];
      if (objs.length === v.length && objs.length > best.length) best = objs;
      return;
    }
    const rec = asRecord(v);
    if (rec) for (const val of Object.values(rec)) walk(val, depth + 1);
  };
  walk(payload, 0);
  return best;
}

export function parseLookTerms(payload: unknown): LookTerm[] {
  return findObjectList(payload)
    .map((t) => ({
      id: str(t.id ?? t.term_id ?? t.termId),
      termName: str(t.term_name ?? t.termName ?? t.name),
      current: t.current === 1 || t.current === true || t.current === '1',
      beginDate: str(t.begin_date ?? t.beginDate) || undefined,
      endDate: str(t.end_date ?? t.endDate) || undefined,
    }))
    .filter((t) => t.id || t.termName);
}

export function splitTeacherNames(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      const rec = asRecord(item);
      const name = rec
        ? str(rec.name ?? rec.Name ?? rec.teacher_name ?? rec.teacherName ?? rec.realname)
        : str(item);
      if (name) out.push(...splitTeacherNames(name));
    }
    return [...new Set(out)];
  }
  return [
    ...new Set(
      str(raw)
        .split(/[,，、;；/／|]+/)
        // 课表侧教师常带工号括号（如「姓名(17016)」），Look 侧只有姓名，剥掉再比。
        .map((s) =>
          s
            .replace(/[（(\[【]\s*\d+\s*[）)\]】]/g, '')
            .replace(/^\d+\s*[-_]/, '')
            // 职称后缀与间隔号变体（Look 侧偶带「教授/老师」）
            .replace(/(副教授|教授|讲师|助教|研究员|老师)$/, '')
            .replace(/[·・\s]/g, '')
            .trim()
        )
        .filter(Boolean)
    ),
  ];
}

export function parseLookCourses(payload: unknown): LookCourse[] {
  return findObjectList(payload)
    .map((c) => {
      const teachers = [
        ...splitTeacherNames(c.Teacher ?? c.teacher ?? c.teacher_name),
        ...splitTeacherNames(c.Teachers ?? c.teachers),
      ];
      return {
        id: str(c.Id ?? c.id ?? c.course_id ?? c.courseId),
        title: str(c.Title ?? c.title ?? c.course_name ?? c.name),
        teachers: [...new Set(teachers)],
        termName: str(c.TermName ?? c.term_name ?? c.termName),
        codes: [],
      };
    })
    .filter((c) => c.id && c.title);
}

export function parseLookStudy(payload: unknown): LookStudyRow[] {
  return findObjectList(payload).map((r) => ({
    codes: [
      str(r.course_code),
      str(r.kcwybm),
      str(r.kcbh),
      str(r.class_id),
      str(r.class_code),
      str(r.new_course_code),
    ].filter(Boolean),
    courseIdCandidates: [str(r.course_id), str(r.courseId), str(r.Id), str(r.id), str(r.class_id)].filter(Boolean),
    titleCandidates: [
      str(r.course_name),
      str(r.Title),
      str(r.title),
      str(r.class_name),
      str(r.name),
    ].filter(Boolean),
  }));
}

/** 解析 Look 时间字段：unix 秒/毫秒、ISO、yyyy-MM-dd HH:mm:ss、yyyy/MM/dd、中文日期。 */
export function parseLookDateTime(v: unknown): Date | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    const d = new Date(v > 1e12 ? v : v * 1000);
    return isNaN(d.getTime()) ? null : d;
  }
  const s = str(v);
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) return parseLookDateTime(Number(s));
  const m = s.match(
    /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (m) {
    const d = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4] ?? 0),
      Number(m[5] ?? 0),
      Number(m[6] ?? 0)
    );
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

const SUB_START_FIELDS = [
  'start_at',
  'start_time',
  'begin_time',
  'live_start_time',
  'startTime',
  'play_time',
  'begin_at',
  'date_time',
  'live_time',
  'class_time',
  'play_start_time',
  'record_start_time',
  'start',
  'begin',
  'start_timestamp',
  'begin_timestamp',
  'schedule_time',
  'course_time',
  'lesson_time',
  'teach_time',
  '上课时间',
  '开始时间',
];
const SUB_END_FIELDS = [
  'end_at',
  'end_time',
  'finish_time',
  'live_end_time',
  'endTime',
  'finish_at',
  'play_end_time',
  'end',
];
/** 只有日期的字段（与时刻字段拆开给时拼合）。 */
const SUB_DATE_FIELDS = [
  'live_date',
  'class_date',
  'sub_date',
  'play_date',
  'start_date',
  'begin_date',
  'date',
  'day',
];
const SUB_ROOM_FIELDS = ['room_name', 'room', 'classroom', 'classroom_name', 'place', 'location', '教室', '地点', '上课地点'];

function firstDate(rec: Record<string, unknown>, fields: string[]): Date | null {
  for (const f of fields) {
    const d = parseLookDateTime(rec[f]);
    if (d) return d;
  }
  // 嵌套播放详情对象（如 detail/play_info）里再找一层
  for (const val of Object.values(rec)) {
    const nested = asRecord(val);
    if (!nested) continue;
    for (const f of fields) {
      const d = parseLookDateTime(nested[f]);
      if (d) return d;
    }
  }
  return null;
}

function firstString(rec: Record<string, unknown>, fields: string[]): string {
  for (const f of fields) {
    const s = str(rec[f]);
    if (s) return s;
  }
  for (const val of Object.values(rec)) {
    const nested = asRecord(val);
    if (!nested) continue;
    for (const f of fields) {
      const s = str(nested[f]);
      if (s) return s;
    }
  }
  return '';
}

/** 原始值是否只有日期没有时刻（如 "2026-12-15"）。 */
function isDateOnlyValue(v: unknown): boolean {
  return typeof v === 'string' && /^\s*\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s*$/.test(v);
}

function firstDateWithKind(
  rec: Record<string, unknown>,
  fields: string[]
): { date: Date; dateOnly: boolean } | null {
  for (const f of fields) {
    const d = parseLookDateTime(rec[f]);
    if (d) return { date: d, dateOnly: isDateOnlyValue(rec[f]) };
  }
  for (const val of Object.values(rec)) {
    const nested = asRecord(val);
    if (!nested) continue;
    for (const f of fields) {
      const d = parseLookDateTime(nested[f]);
      if (d) return { date: d, dateOnly: isDateOnlyValue(nested[f]) };
    }
  }
  return null;
}

/** 日期字段 + 纯时刻字段（如 play_time="10:00-11:35"）拼合。 */
function combineDateAndClock(
  rec: Record<string, unknown>
): { date: Date; dateOnly: boolean } | null {
  const datePart = firstDateWithKind(rec, SUB_DATE_FIELDS);
  if (!datePart) return null;
  const clockText = firstString(rec, SUB_START_FIELDS);
  const clock = clockText.match(/(\d{1,2}):(\d{2})/);
  if (!clock) return { date: datePart.date, dateOnly: true };
  const d = new Date(datePart.date);
  d.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
  return { date: d, dateOnly: false };
}

export function parseLookSubs(payload: unknown): LookSub[] {
  const root = asRecord(payload);
  const data = root ? (asRecord(root.data) ?? root) : null;
  const rawList =
    data && Array.isArray(data.sub_list) ? (data.sub_list as unknown[]) : findObjectList(payload);
  return rawList
    .map((item) => {
      const s = asRecord(item);
      if (!s) return null;
      const title = str(s.sub_title ?? s.title ?? s.name);
      let start = firstDateWithKind(s, SUB_START_FIELDS);
      // 起始字段只有日期时，试着用日期+时刻拆分字段补时刻
      if (!start || start.dateOnly) {
        const combined = combineDateAndClock(s);
        if (combined && (!start || !combined.dateOnly)) start = combined;
      }
      if (!start && title) {
        const d = parseLookDateTime(title);
        if (d) start = { date: d, dateOnly: !/\d{1,2}:\d{2}/.test(title) };
      }
      return {
        id: str(s.id ?? s.sub_id ?? s.subId),
        type: str(s.type ?? s.sub_type),
        title,
        lecturer: str(s.lecturer_name ?? s.teacher_name ?? s.lecturer ?? s.teacher ?? s['授课教师'] ?? s['主讲教师']),
        status: Number(s.sub_status ?? s.status ?? NaN),
        startAt: start?.date ?? null,
        endAt: firstDate(s, SUB_END_FIELDS),
        room: firstString(s, SUB_ROOM_FIELDS),
        dateOnly: start?.dateOnly ?? false,
      } as LookSub;
    })
    .filter((s): s is LookSub => !!s && !!s.id);
}

/* ================= 纯逻辑：匹配 ================= */

const ROMAN_NUMERALS: Record<string, string> = {
  'Ⅰ': 'i', 'Ⅱ': 'ii', 'Ⅲ': 'iii', 'Ⅳ': 'iv', 'Ⅴ': 'v', 'Ⅵ': 'vi',
  'Ⅶ': 'vii', 'Ⅷ': 'viii', 'Ⅸ': 'ix', 'Ⅹ': 'x', 'Ⅺ': 'xi', 'Ⅻ': 'xii',
  'ⅰ': 'i', 'ⅱ': 'ii', 'ⅲ': 'iii', 'ⅳ': 'iv', 'ⅴ': 'v', 'ⅵ': 'vi',
  'ⅶ': 'vii', 'ⅷ': 'viii', 'ⅸ': 'ix', 'ⅹ': 'x', 'ⅺ': 'xi', 'ⅻ': 'xii',
};

export function normalizeCourseName(name: unknown): string {
  return str(name)
    // 全角字母/数字折半角（课表与 Look 两侧形态可能不一致）
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    // 罗马数字单字折字母（如课表「…I」与 Look「…Ⅰ」）
    .replace(/[Ⅰ-Ⅻⅰ-ⅻ]/g, (c) => ROMAN_NUMERALS[c] ?? c)
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/[\]]/g, ')')
    .toLowerCase();
}

const CN_DIGITS: Record<string, string> = {
  一: '1', 二: '2', 三: '3', 四: '4', 五: '5',
  六: '6', 七: '7', 八: '8', 九: '9', 十: '10',
};
const ROMAN_SUFFIX: Record<string, string> = {
  i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6',
};

/**
 * 宽松课程名键：去括号内容与标点、中文/罗马数字后缀折阿拉伯数字。
 * 只用于精确名无候选时的第二层匹配（如课表「实验1」对 Look
 * 「实验（I）」），仍要求宽松键相等且候选唯一/可消歧，不做子串猜测。
 */
export function looseCourseNameKey(name: unknown): string {
  let v = normalizeCourseName(name)
    // 括号内是数字/罗马数字时保留内容去括号（实验（I）→实验i），其余括号内容去掉
    .replace(/\((iv|iii|ii|vi|i|v|\d+|[一二三四五六七八九十])\)/g, '$1')
    .replace(/\([^)]*\)/g, '')
    .replace(/[·・\-—_/\\,，.。:：;；、'"“”‘’]/g, '');
  v = v.replace(/[一二三四五六七八九十]/g, (c) => CN_DIGITS[c] ?? c);
  v = v.replace(/([\u4e00-\u9fff])(iv|iii|ii|vi|i|v)$/, (_m, head, roman) =>
    `${head}${ROMAN_SUFFIX[roman] ?? roman}`
  );
  return v;
}

/**
 * 代码相容判定：相等，或一方为另一方前缀且长度差 ≤2
 * （教学班代码 = 课程代码 + 2 位序号，两侧粒度可能不一致）。
 * 要求较短一方至少 6 位，避免短代码误撞；调用方仍要求唯一命中。
 */
export function codesCompatible(a: string, b: string): boolean {
  const x = a.trim().toUpperCase();
  const y = b.trim().toUpperCase();
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 6 && long.length - short.length <= 2 && long.startsWith(short);
}

/** 学期归一键：从 "2026-2027-1" / "2026-2027学年第一学期" 等提取学年+学期序。 */
export function termKey(raw: unknown): string {
  const s = str(raw);
  const years = s.match(/(\d{4})\s*[-—]\s*(\d{4})/);
  if (!years) {
    // 单年+季节形态（如「2026秋季」「2027年春季」）映射到学年学期
    const single = s.match(/(\d{4})\s*年?\s*(秋|春|夏)/);
    if (!single) return '';
    const y = Number(single[1]);
    if (single[2] === '秋') return `${y}-${y + 1}-1`;
    if (single[2] === '春') return `${y - 1}-${y}-2`;
    return `${y - 1}-${y}-3`;
  }
  let season = '';
  if (/第一学期|上学期|秋季|秋/.test(s)) season = '1';
  else if (/第二学期|下学期|春季|春/.test(s)) season = '2';
  else if (/第三学期|夏季|夏/.test(s)) season = '3';
  else {
    const tail = s.slice((years.index ?? 0) + years[0].length);
    const digit = tail.match(/[-_\s]([123])\b/);
    if (digit) season = digit[1];
  }
  return season ? `${years[1]}-${years[2]}-${season}` : `${years[1]}-${years[2]}`;
}

/** 教师集合是否相交（含课表侧多教师无分隔拼接时的子串判定）。 */
export function teachersMatch(a: string[], b: string[]): boolean {
  for (const x of a) {
    for (const y of b) {
      if (!x || !y) continue;
      if (x === y) return true;
      if (x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x))) {
        return true;
      }
    }
  }
  return false;
}

/** 课表课程的代码候选集合（课程代码/新代码/教学班编号/教学班 ID）。 */
export function timetableCourseCodes(course: Course): string[] {
  return [
    course.code,
    course.newCourseCode,
    course.classCode,
    course.newClassCode,
    course.teachingClassId,
  ]
    .map((c) => str(c))
    .filter(Boolean);
}

export type LookMatchMethod =
  | 'code'
  | 'name-teacher'
  | 'name-loose'
  | 'cross-check'
  | 'manual'
  | 'cached'
  | 'none';

export interface LookCourseMatch {
  lookCourse: LookCourse | null;
  method: LookMatchMethod;
  /** 同名候选数（降级原因诊断，不含课程名）。 */
  candidateCount: number;
  /** 消歧后仍剩的候选（多候选时供场次交叉验证/手动选择）。 */
  candidates: LookCourse[];
}

/**
 * 课表课程 → Look 课程匹配。
 * 优先级：代码精确（study 补充代码与课表代码集合相交，且能定位到
 * 唯一 Look 课程）→ 课程名归一化 + 学期 + 教师唯一候选 → 不猜测降级。
 */
export function matchLookCourse(
  course: Course,
  lookCourses: LookCourse[],
  studyRows: LookStudyRow[] = []
): LookCourseMatch {
  const codes = new Set(timetableCourseCodes(course));
  if (codes.size > 0 && studyRows.length > 0) {
    const collectHits = (compatible: boolean): Set<string> => {
      const hitIds = new Set<string>();
      for (const row of studyRows) {
        const hit = compatible
          ? row.codes.some((c) => [...codes].some((t) => codesCompatible(c, t)))
          : row.codes.some((c) => codes.has(c));
        if (!hit) continue;
      for (const id of row.courseIdCandidates) {
        if (lookCourses.some((l) => l.id === id)) hitIds.add(id);
      }
        if (hitIds.size === 0) {
          for (const title of row.titleCandidates) {
            const byTitle = lookCourses.filter(
              (l) => normalizeCourseName(l.title) === normalizeCourseName(title)
            );
            if (byTitle.length === 1) hitIds.add(byTitle[0].id);
          }
        }
      }
      return hitIds;
    };
    // 精确代码优先；无命中再试前缀相容（教学班/课程代码粒度差），均要求唯一。
    for (const compatible of [false, true]) {
      const hitIds = collectHits(compatible);
      if (hitIds.size === 1) {
        const found = lookCourses.find((l) => l.id === [...hitIds][0]) ?? null;
        if (found) {
          return { lookCourse: found, method: 'code', candidateCount: 1, candidates: [found] };
        }
      }
      if (hitIds.size > 1) break;
    }
  }

  const courseTermKey = termKey(course.term);
  let loose = false;
  let candidates = lookCourses.filter(
    (l) => normalizeCourseName(l.title) === normalizeCourseName(course.name)
  );
  if (candidates.length === 0) {
    // 第二层：宽松名键（括号/标点/数字形态差异），仍走同样的学期/教师消歧。
    const key = looseCourseNameKey(course.name);
    if (key) {
      candidates = lookCourses.filter((l) => looseCourseNameKey(l.title) === key);
      loose = candidates.length > 0;
    }
  }
  const candidateCount = candidates.length;
  if (courseTermKey) {
    const byTerm = candidates.filter((l) => {
      const k = termKey(l.termName);
      return !k || k === courseTermKey;
    });
    // 学期过滤后为空说明 TermName 格式与课表学期对不上，不据此误杀全部候选
    if (byTerm.length > 0) candidates = byTerm;
  }
  const courseTeachers = splitTeacherNames(course.teacher).filter((t) => t && t !== '待定教师');
  // 教师只用于在多个同名候选间消歧：唯一候选时教师形态对不上
  // （工号括号、代课教师等）不应误杀，否则整门课降级首页。
  if (candidates.length > 1 && courseTeachers.length > 0 && candidates.some((l) => l.teachers.length > 0)) {
    const byTeacher = candidates.filter(
      (l) => l.teachers.length === 0 || teachersMatch(courseTeachers, l.teachers)
    );
    // 教师全对不上时不自动选，但保留候选供场次交叉验证/手动选择
    if (byTeacher.length > 0) candidates = byTeacher;
    else return { lookCourse: null, method: 'none', candidateCount, candidates };
  }
  if (candidates.length === 1) {
    return {
      lookCourse: candidates[0],
      method: loose ? 'name-loose' : 'name-teacher',
      candidateCount,
      candidates,
    };
  }
  return { lookCourse: null, method: 'none', candidateCount, candidates };
}

/** 具体一次上课的日期时间区间（由学期起始周一 + 周次 + 星期 + 节次推算）。 */
export function courseOccurrence(
  course: Course,
  termStartDate: string,
  week: number
): { start: Date; end: Date; dateKey: string; week: number } | null {
  const base = new Date(`${termStartDate}T00:00:00`);
  if (isNaN(base.getTime()) || !Number.isFinite(week) || week < 1) return null;
  const day = new Date(base);
  day.setDate(day.getDate() + (week - 1) * 7 + (course.dayOfWeek - 1));
  const startText = course.startTime || TONGJI_SECTION_TIMES[course.startSection]?.start;
  const endText = course.endTime || TONGJI_SECTION_TIMES[course.endSection]?.end;
  if (!startText || !endText) return null;
  const [sh, sm] = startText.split(':').map(Number);
  const [eh, em] = endText.split(':').map(Number);
  const start = new Date(day);
  start.setHours(sh, sm, 0, 0);
  const end = new Date(day);
  end.setHours(eh, em, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    start,
    end,
    dateKey: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
    week,
  };
}

function dateKeyOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 教室归一化：去校区括号/空格/全角，提取楼栋+房号核心（如 博楼B304）。 */
export function normalizeRoom(raw: unknown): string {
  return str(raw)
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function roomsMatch(a: string, b: string): boolean {
  const x = normalizeRoom(a);
  const y = normalizeRoom(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  // 一侧只有房号（如 B304）、另一侧带楼名时按房号核心比对
  const core = (v: string) => v.match(/[a-z]?\d{3,4}/)?.[0] ?? '';
  const cx = core(x);
  return !!cx && cx === core(y);
}

export interface LookSubDiagnostics {
  total: number;
  withStart: number;
  sameDate: number;
  /** 状态计数，如 "6:12,3:1"（不含课程名）。 */
  statusCounts: string;
  /** 同日候选与目标开始时间的最小差（分钟），无同日候选为 null。 */
  nearestDiffMin: number | null;
}

export function lookSubDiagnostics(
  subs: LookSub[],
  occurrence: { start: Date; dateKey: string }
): LookSubDiagnostics {
  const counts = new Map<number, number>();
  let withStart = 0;
  let sameDate = 0;
  let nearest: number | null = null;
  for (const sub of subs) {
    counts.set(sub.status, (counts.get(sub.status) ?? 0) + 1);
    if (!sub.startAt) continue;
    withStart += 1;
    if (dateKeyOf(sub.startAt) !== occurrence.dateKey) continue;
    sameDate += 1;
    if (!sub.dateOnly) {
      const diff = Math.abs(sub.startAt.getTime() - occurrence.start.getTime()) / 60_000;
      if (nearest === null || diff < nearest) nearest = diff;
    }
  }
  return {
    total: subs.length,
    withStart,
    sameDate,
    statusCounts: [...counts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([k, v]) => `${Number.isNaN(k) ? '?' : k}:${v}`)
      .join(','),
    nearestDiffMin: nearest === null ? null : Math.round(nearest),
  };
}

const WEEKDAY_CHARS = ['', '一', '二', '三', '四', '五', '六', '日'];

/**
 * 单次课堂匹配：同日期 + 时间重叠/容差内（连堂多节可映射同一 sub），
 * 教师/教室作加分；最高分并列且无法区分时不猜测（返回 null）。
 * 放宽（均要求唯一、不猜多义）：
 * - 同日只有一个 sub（哪怕只有日期、时刻对不上）；
 * - 同日最近候选在 3 小时内且与次近拉开 45 分钟以上；
 * - 无时间字段但标题含「第N周」+ 星期且唯一。
 */
export function matchLookSub(
  course: Course,
  occurrence: { start: Date; end: Date; dateKey: string; week?: number },
  subs: LookSub[],
  toleranceMinutes = 45
): LookSub | null {
  const courseTeachers = splitTeacherNames(course.teacher);
  const sameDate = subs.filter(
    (s) => s.startAt && dateKeyOf(s.startAt) === occurrence.dateKey
  );
  let best: { sub: LookSub; score: number } | null = null;
  let tied = false;
  for (const sub of sameDate) {
    if (sub.dateOnly) continue;
    const subEnd = sub.endAt ?? new Date(sub.startAt!.getTime() + 45 * 60_000);
    const overlaps = sub.startAt! <= occurrence.end && subEnd >= occurrence.start;
    const startDiffMin = Math.abs(sub.startAt!.getTime() - occurrence.start.getTime()) / 60_000;
    if (!overlaps && startDiffMin > toleranceMinutes) continue;
    let score = overlaps ? 100 : 50;
    score -= Math.min(40, startDiffMin);
    if (sub.lecturer && teachersMatch(courseTeachers, splitTeacherNames(sub.lecturer))) {
      score += 20;
    }
    if (roomsMatch(sub.room, course.location)) score += 10;
    if (!best || score > best.score) {
      best = { sub, score };
      tied = false;
    } else if (score === best.score && sub.id !== best.sub.id) {
      tied = true;
    }
  }
  if (best && !tied) return best.sub;
  if (best && tied) return null;

  // 同日唯一 sub：日期已对上且无第二场，不因时刻形态放弃
  if (sameDate.length === 1) return sameDate[0];

  // 同日多场但时刻都远：最近者明显胜出才取
  const timed = sameDate
    .filter((s) => !s.dateOnly)
    .map((s) => ({
      sub: s,
      diff: Math.abs(s.startAt!.getTime() - occurrence.start.getTime()) / 60_000,
    }))
    .sort((a, b) => a.diff - b.diff);
  if (
    timed.length > 0 &&
    timed[0].diff <= 180 &&
    (timed.length === 1 || timed[1].diff - timed[0].diff >= 45)
  ) {
    return timed[0].sub;
  }

  // 无时间字段：标题「第N周」+ 星期唯一命中
  if (occurrence.week) {
    const weekday = WEEKDAY_CHARS[course.dayOfWeek] ?? '';
    const byTitle = subs.filter((s) => {
      if (s.startAt) return false;
      const m = s.title.match(/第\s*(\d{1,2})\s*周/);
      if (!m || Number(m[1]) !== occurrence.week) return false;
      return !weekday || s.title.includes(`周${weekday}`) || s.title.includes(`星期${weekday}`);
    });
    if (byTitle.length === 1) return byTitle[0];
  }
  return null;
}


/**
 * 多候选场次交叉验证：逐候选看其场次是否与本次上课同日重叠，
 * 教室/主讲教师一致加分。唯一最高分且有同日重叠才选，并列不猜。
 */
export function pickCandidateBySubs(
  course: Course,
  occurrence: { start: Date; end: Date; dateKey: string },
  candidateSubs: { course: LookCourse; subs: LookSub[] }[]
): LookCourse | null {
  const courseTeachers = splitTeacherNames(course.teacher);
  let best: { course: LookCourse; score: number } | null = null;
  let tied = false;
  for (const { course: cand, subs } of candidateSubs) {
    let score = 0;
    for (const sub of subs) {
      if (!sub.startAt || dateKeyOf(sub.startAt) !== occurrence.dateKey) continue;
      if (sub.dateOnly) {
        score = Math.max(score, roomsMatch(sub.room, course.location) ? 60 : 30);
        continue;
      }
      const subEnd = sub.endAt ?? new Date(sub.startAt.getTime() + 45 * 60_000);
      if (sub.startAt <= occurrence.end && subEnd >= occurrence.start) {
        let v = 100;
        if (roomsMatch(sub.room, course.location)) v += 20;
        if (sub.lecturer && teachersMatch(courseTeachers, splitTeacherNames(sub.lecturer))) v += 20;
        score = Math.max(score, v);
      }
    }
    if (score === 0) continue;
    if (!best || score > best.score) {
      best = { course: cand, score };
      tied = false;
    } else if (score === best.score && cand.id !== best.course.id) {
      tied = true;
    }
  }
  return best && !tied && best.score >= 60 ? best.course : null;
}

/* ================= 纯逻辑：状态文案与深链 ================= */

export interface LookSubAction {
  label: string;
  /** 是否可直接打开单次回放/直播深链。 */
  openable: boolean;
}

export function lookSubAction(status: number): LookSubAction {
  switch (status) {
    case 6:
      return { label: '查看回放', openable: true };
    case 1:
      return { label: '进入直播', openable: true };
    case 3:
      return { label: '回放生成中', openable: false };
    case 5:
      return { label: '无回放', openable: false };
    case 2:
      return { label: '尚未开始', openable: false };
    default:
      return { label: '回放状态未知', openable: false };
  }
}

const LIVE_TYPES = new Set(['course_live', 'olive', 'ilive', 'live', 'living', 'large_class_live']);

/** 按 type/status 拼单次深链（外部浏览器打开）。 */
export function buildLookSubUrl(courseId: string, sub: LookSub): string {
  const cid = encodeURIComponent(courseId);
  const sid = encodeURIComponent(sub.id);
  // 回放可用（6）一律走 coursevideo；直播中（1）走 livingroom；
  // 其余状态按 type 猜测入口（降级打开时由课程页兜底）。
  if (sub.status === 1 || (sub.status !== 6 && LIVE_TYPES.has(sub.type))) {
    return `${LOOK_BASE_URL}/livingroom?course_id=${cid}&sub_id=${sid}&tenant_code=${LOOK_TENANT_CODE}`;
  }
  return `${LOOK_BASE_URL}/coursevideo?id=${cid}&sub_id=${sid}&tenant_code=${LOOK_TENANT_CODE}`;
}

/** 课程匹配成功但单次未匹配时的课程页降级链接。 */
export function buildLookCourseUrl(courseId: string): string {
  return `${LOOK_BASE_URL}/coursevideo?id=${encodeURIComponent(courseId)}&tenant_code=${LOOK_TENANT_CODE}`;
}

export function buildLookHomeUrl(): string {
  return `${LOOK_BASE_URL}/`;
}

/* ================= 会话层与服务 ================= */

export type LookReplayOutcome =
  | {
      kind: 'sub';
      lookCourseId: string;
      sub: LookSub;
      action: LookSubAction;
      url: string;
      /** 单次不可打开（生成中/无回放/未开始）时的课程页降级链接。 */
      courseUrl: string;
      method: LookMatchMethod;
    }
  | { kind: 'course-page'; lookCourseId: string; url: string; method: LookMatchMethod }
  | {
      kind: 'choose';
      url: string;
      reason: string;
      candidates: { id: string; title: string; teachers: string[]; termName: string }[];
    }
  | { kind: 'home'; url: string; reason: string };

/**
 * 课程详情回放请求门控：每打开一门课发一个递增令牌，只有最新令牌
 * 的结果可写入界面。先开无回放课（首次匹配含会话换取、较慢）、再切
 * 有回放课时，旧请求后完成也不能覆盖新课程的匹配结果；关闭详情
 * invalidate 后迟到结果一律丢弃。
 */
export class ReplayRequestGate {
  private seq = 0;
  private courseId = '';

  begin(courseId: string): number {
    this.courseId = courseId;
    return ++this.seq;
  }

  isCurrent(token: number, courseId: string): boolean {
    return token === this.seq && courseId === this.courseId;
  }

  invalidate(): void {
    this.seq += 1;
    this.courseId = '';
  }
}


/* ================= 匹配结果持久化（跨重启） ================= */

const MATCH_STORE_KEY = 'look_match_v1';
const AUTO_MATCH_TTL_MS = 30 * 24 * 60 * 60_000;
const NONE_MATCH_TTL_MS = 3 * 24 * 60 * 60_000;

interface PersistedMatch {
  lookCourseId?: string;
  manual?: boolean;
  none?: boolean;
  savedAt: number;
}

/** 缓存键只存哈希，课程名/教师不落持久化存储。 */
export function matchStoreKey(course: Course, termLabel?: string): string {
  const raw = `${course.term ?? termLabel ?? ''}|${timetableCourseCodes(course).join(',')}|${normalizeCourseName(course.name)}|${course.teacher}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    h1 = Math.imul(h1 ^ raw.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + raw.charCodeAt(i), 31) >>> 0;
  }
  return `${h1.toString(36)}-${h2.toString(36)}`;
}

async function loadPersistedMatches(): Promise<Record<string, PersistedMatch>> {
  try {
    const v = await StorageService.get<Record<string, PersistedMatch>>(MATCH_STORE_KEY);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

async function savePersistedMatch(key: string, entry: PersistedMatch): Promise<void> {
  try {
    const all = await loadPersistedMatches();
    all[key] = entry;
    // 防无限增长：只保留最近 200 条
    const keys = Object.keys(all);
    if (keys.length > 200) {
      keys
        .sort((a, b) => (all[a].savedAt ?? 0) - (all[b].savedAt ?? 0))
        .slice(0, keys.length - 200)
        .forEach((k) => delete all[k]);
    }
    await StorageService.set(MATCH_STORE_KEY, all);
  } catch {
    /* 持久化失败不影响本次匹配 */
  }
}

const SUB_CACHE_TTL_MS = 5 * 60_000;
const COURSE_CACHE_TTL_MS = 30 * 60_000;

export class LookReplayService {
  private static jar: SessionCookieJar | null = null;
  private static tokenCandidates: string[] = [];
  private static account = '';
  private static sessionReady = false;
  private static inflightSession: Promise<void> | null = null;
  private static workingVariant = new Map<string, string>();
  private static coursesCache: {
    fetchedAt: number;
    termName: string;
    courses: LookCourse[];
    study: LookStudyRow[];
  } | null = null;
  private static subCache = new Map<string, { fetchedAt: number; subs: LookSub[] }>();
  private static matchCache = new Map<string, LookCourseMatch>();

  /** 课表刷新后失效映射与课程缓存（会话 token 与手动选择保留）。 */
  static invalidateCaches(): void {
    this.coursesCache = null;
    this.subCache.clear();
    this.matchCache.clear();
    void loadPersistedMatches().then(async (all) => {
      const kept = Object.fromEntries(Object.entries(all).filter(([, v]) => v.manual));
      await StorageService.set(MATCH_STORE_KEY, kept).catch(() => undefined);
    });
  }

  /** 登出/清凭证时清掉内存会话。 */
  static resetSession(): void {
    this.jar = null;
    this.tokenCandidates = [];
    this.account = '';
    this.sessionReady = false;
    this.workingVariant.clear();
    this.coursesCache = null;
    this.subCache.clear();
    this.matchCache.clear();
    void StorageService.remove(MATCH_STORE_KEY).catch(() => undefined);
  }

  private static async seedJarFromStoredSessions(): Promise<SessionCookieJar> {
    const jar = new SessionCookieJar();
    try {
      const sessions = await CookieStorageService.getAllDomainSessions();
      for (const session of Object.values(sessions)) {
        for (const [name, value] of Object.entries(session.cookies || {})) {
          jar.put({
            name,
            value,
            domain: session.domain,
            hostOnly: false,
            path: '/',
            httpOnly: false,
            secure: true,
            isExpired: false,
          });
        }
      }
    } catch {
      /* 无已存会话时靠原生容器/浏览器 Cookie 与重登流程 */
    }
    return jar;
  }

  /**
   * 静默换取 Look 会话：跟随 casapi 链（IAM 已有会话时无凭证提交），
   * 从响应 Set-Cookie / 原生容器提取 _token。落到 IAM 登录页说明
   * IAM 会话失效 → 走现有 ensureValidSession 重登后重试一次。
   */
  private static async exchangeSession(allowRelogin: boolean): Promise<void> {
    const jar = await this.seedJarFromStoredSessions();
    const forward = encodeURIComponent(`${LOOK_BASE_URL}/`);
    let url =
      `${LOOK_BASE_URL}/casapi/index.php?r=auth/login&auType=auth2` +
      `&tenant_code=${LOOK_TENANT_CODE}&forward=${forward}`;
    let landedOnLogin = false;
    for (let hop = 0; hop < 15; hop++) {
      if (url.startsWith('http://') && url.includes('.tongji.edu.cn')) {
        url = `https://${url.slice('http://'.length)}`;
      }
      const cookie = jar.getCookieHeaderForUrl(url);
      const headers: Record<string, string> = {};
      if (cookie) headers.Cookie = cookie;
      const res = await HttpClient.request<unknown>(url, {
        method: 'GET',
        headers,
        disableRedirects: true,
        skipStoredCookies: true,
        skipApiSession: true,
        timeout: LOGIN_TIMEOUT_MS,
      });
      // Web 端 fetch 自动跟随重定向，res.url 为还原后的最终地址。
      const effectiveUrl = res.url || url;
      jar.ingestHeaders(res.headers, res.rawHeaders, effectiveUrl);
      const loc = res.headers.location ? String(res.headers.location) : '';
      if (res.status >= 300 && res.status < 400 && loc) {
        url = new URL(loc, url).toString();
        continue;
      }
      landedOnLogin = effectiveUrl.includes('ActionAuthChain');
      break;
    }
    if (landedOnLogin) {
      if (!allowRelogin) {
        throw new Error('统一身份认证会话已失效，请先重新登录后再查看回放。');
      }
      logger.info('[Look] IAM 会话失效，走现有重登流程后重试换取');
      const authRes = await CasLoginService.ensureValidSession();
      if (authRes.status !== 'success') {
        throw new Error(authRes.message);
      }
      return this.exchangeSession(false);
    }

    // _token 提取：响应头 jar 优先，原生容器回捕兜底（_token 非 HttpOnly）。
    let rawToken = '';
    for (const domain of ['tongji.edu.cn', 'look.tongji.edu.cn']) {
      const entry = jar.getDomainCookieEntries(domain).find((c) => c.name === '_token');
      if (entry?.value) {
        rawToken = entry.value;
        break;
      }
    }
    if (!rawToken && Capacitor.isNativePlatform()) {
      try {
        const map = await CapacitorCookies.getCookies({ url: `${LOOK_BASE_URL}/` });
        if (map && typeof map._token === 'string') rawToken = map._token;
      } catch {
        /* 原生容器不可用时走仅 Cookie 变体 */
      }
    }
    this.jar = jar;
    this.tokenCandidates = extractLookTokenCandidates(rawToken);
    this.sessionReady = true;
    logger.info(`[Look] 会话换取完成，token 候选 ${this.tokenCandidates.length} 个（值不记日志）`);
  }

  private static async ensureSession(): Promise<void> {
    if (this.sessionReady) return;
    if (!this.inflightSession) {
      this.inflightSession = this.exchangeSession(true).finally(() => {
        this.inflightSession = null;
      });
    }
    await this.inflightSession;
  }

  /**
   * Look 接口 GET：按接口族试 Authorization 变体，401/403 换变体；
   * 全部失败时重新静默换取会话再试一轮。返回解析后的 JSON。
   */
  private static async lookGet(path: string): Promise<unknown> {
    await this.ensureSession();
    const family = path.split('/').filter(Boolean)[0] ?? '';
    for (let round = 0; round < 2; round++) {
      const variants = authVariantOrder(family, this.tokenCandidates);
      const preferred = this.workingVariant.get(family);
      const ordered = preferred
        ? [
            ...variants.filter((v) => v.id === preferred),
            ...variants.filter((v) => v.id !== preferred),
          ]
        : variants;
      let lastStatus = 0;
      for (const variant of ordered) {
        const url = `${LOOK_BASE_URL}${path}`;
        const headers: Record<string, string> = {
          Accept: 'application/json, text/plain, */*',
          'tenant-id': LOOK_TENANT_CODE,
        };
        if (variant.authorization) headers.Authorization = variant.authorization;
        const cookie = this.jar?.getCookieHeaderForUrl(url);
        if (cookie) headers.Cookie = cookie;
        const res = await HttpClient.request<unknown>(url, {
          method: 'GET',
          headers,
          disableRedirects: true,
          skipStoredCookies: true,
          skipApiSession: true,
          timeout: LOGIN_TIMEOUT_MS,
        });
        this.jar?.ingestHeaders(res.headers, res.rawHeaders, url);
        lastStatus = res.status;
        if (res.status === 200) {
          this.workingVariant.set(family, variant.id);
          return typeof res.data === 'string' ? safeJsonParse(res.data) : res.data;
        }
        // 401/403/3xx（跳回登录）都按鉴权失败处理：换变体或重新换取会话。
        if (
          res.status !== 401 &&
          res.status !== 403 &&
          !(res.status >= 300 && res.status < 400)
        ) {
          throw new Error(`Look 接口返回异常状态码 (${res.status})`);
        }
      }
      if (round === 0) {
        logger.info(`[Look] ${family} 接口鉴权失败 (${lastStatus})，重新静默换取会话`);
        this.sessionReady = false;
        this.workingVariant.delete(family);
        await this.ensureSession();
      } else {
        throw new Error(`Look 接口鉴权失败 (${lastStatus})，请稍后重试。`);
      }
    }
    throw new Error('Look 接口请求失败');
  }

  private static async fetchAccount(accountHint?: string): Promise<string> {
    if (this.account) return this.account;
    try {
      const payload = await this.lookGet('/userapi/v1/infosimple');
      const root = asRecord(payload);
      const params = root ? (asRecord(root.params) ?? asRecord(root.data) ?? root) : null;
      const account = params ? str(params.account ?? params.username) : '';
      if (account) {
        this.account = account;
        return account;
      }
    } catch (err) {
      logger.info(
        `[Look] infosimple 取 account 失败，改用登录账号：${err instanceof Error ? err.message : String(err)}`
      );
    }
    this.account = accountHint ?? '';
    return this.account;
  }

  /** 当前学期 + 我的课程（分页）+ study 代码补充，按学期缓存。 */
  private static async fetchLookCourses(): Promise<{
    courses: LookCourse[];
    study: LookStudyRow[];
    termName: string;
  }> {
    if (this.coursesCache && Date.now() - this.coursesCache.fetchedAt < COURSE_CACHE_TTL_MS) {
      return this.coursesCache;
    }
    let termName = '';
    try {
      const terms = parseLookTerms(await this.lookGet('/vlabpassportapi/v1/course/term-list'));
      termName = terms.find((t) => t.current)?.termName ?? '';
    } catch (err) {
      logger.info(
        `[Look] term-list 失败，课程匹配不按当前学期过滤：${err instanceof Error ? err.message : String(err)}`
      );
    }
    const courses: LookCourse[] = [];
    const seenIds = new Set<string>();
    const pageSize = 100;
    // 服务端可能封顶实际每页条数（请求 100 只回更少），不能以
    // batch<pageSize 判末页，否则课程多时只拿到第一页、后面的课全匹配不到。
    // 改为：空页或整页无新 id（服务端忽略 page 参数）时停。
    for (let page = 1; page <= 20; page++) {
      const payload = await this.lookGet(
        `/vlabpassportapi/v1/account-profile/course?page=${page}&pageSize=${pageSize}`
      );
      const batch = parseLookCourses(payload);
      const fresh = batch.filter((c) => !seenIds.has(c.id));
      for (const c of fresh) seenIds.add(c.id);
      courses.push(...fresh);
      if (fresh.length === 0) break;
    }
    let study: LookStudyRow[] = [];
    try {
      study = parseLookStudy(
        await this.lookGet('/vlabpassportapi/v1/account-profile/study?page=1&pageSize=100')
      );
    } catch (err) {
      logger.info(
        `[Look] study 代码补充失败，仅用名+教师匹配：${err instanceof Error ? err.message : String(err)}`
      );
    }
    this.coursesCache = { fetchedAt: Date.now(), termName, courses, study };
    return this.coursesCache;
  }

  private static async fetchSubs(lookCourseId: string, accountHint?: string): Promise<LookSub[]> {
    const cached = this.subCache.get(lookCourseId);
    if (cached && Date.now() - cached.fetchedAt < SUB_CACHE_TTL_MS) {
      return cached.subs;
    }
    const account = await this.fetchAccount(accountHint);
    const payload = await this.lookGet(
      `/courseapi/v3/multi-search/get-course-detail?course_id=${encodeURIComponent(lookCourseId)}` +
        `&student=${encodeURIComponent(account)}`
    );
    const subs = parseLookSubs(payload);
    this.subCache.set(lookCourseId, { fetchedAt: Date.now(), subs });
    return subs;
  }

  /**
   * 课程详情回放主入口：映射课程 → 拉单次列表 → 按具体上课时间匹配。
   * 任一环节不确定都降级（课程页 / Look 首页），不猜测深链。
   */
  /** 手动选择候选后记住映射（跨重启，下次直接用）。 */
  static async rememberManualChoice(
    course: Course,
    termLabel: string | undefined,
    lookCourseId: string
  ): Promise<void> {
    await savePersistedMatch(matchStoreKey(course, termLabel), {
      lookCourseId,
      manual: true,
      savedAt: Date.now(),
    });
    this.matchCache.clear();
  }

  static async getReplayForCourse(
    course: Course,
    options: {
      termStartDate: string;
      week: number;
      accountHint?: string;
      /** 课表课程 term 为空时的学期兜底（store 选中学期）。 */
      termLabel?: string;
      /** 强制重新匹配（跳过持久化缓存，用户点「重新匹配」时）。 */
      forceRematch?: boolean;
    }
  ): Promise<LookReplayOutcome> {
    const occurrence = courseOccurrence(course, options.termStartDate, options.week);
    const storeKey = matchStoreKey(course, options.termLabel);

    // 持久化命中：手动选择永久、自动匹配 30 天、无回放负缓存 3 天。
    // 命中正缓存时不拉课程列表，直接定位单次；单次拉取失败再走全量匹配。
    if (!options.forceRematch) {
      const persisted = (await loadPersistedMatches())[storeKey];
      if (persisted?.none && Date.now() - persisted.savedAt < NONE_MATCH_TTL_MS) {
        return {
          kind: 'home',
          url: buildLookHomeUrl(),
          reason: '未在 Look 中匹配到这门课程（近期已确认），可打开 Look 首页或重新匹配。',
        };
      }
      const ttl = persisted?.manual ? Infinity : AUTO_MATCH_TTL_MS;
      if (persisted?.lookCourseId && Date.now() - persisted.savedAt < ttl) {
        try {
          return await this.outcomeForLookCourse(
            course,
            persisted.lookCourseId,
            persisted.manual ? 'manual' : 'cached',
            occurrence,
            options
          );
        } catch {
          logger.info('[Look] 持久化映射定位失败，回落全量匹配');
        }
      }
    }

    const { courses, study } = await this.fetchLookCourses();
    const effectiveCourse: Course = course.term
      ? course
      : { ...course, term: options.termLabel };
    const cacheKey = storeKey;
    let match = options.forceRematch ? undefined : this.matchCache.get(cacheKey);
    if (!match) {
      match = matchLookCourse(effectiveCourse, courses, study);
      if (match.lookCourse) this.matchCache.set(cacheKey, match);
      logger.info(
        `[Look] 课程匹配 method=${match.method} 同名候选=${match.candidateCount} ` +
          `消歧后=${match.candidates.length} Look课程总数=${courses.length}`
      );
    }

    // 多候选：先用场次（同日时间/教室/主讲）交叉验证，唯一胜出才自动选。
    if (!match.lookCourse && match.candidates.length >= 2 && match.candidates.length <= 4 && occurrence) {
      try {
        const candidateSubs = await Promise.all(
          match.candidates.map(async (cand) => ({
            course: cand,
            subs: await this.fetchSubs(cand.id, options.accountHint),
          }))
        );
        const picked = pickCandidateBySubs(course, occurrence, candidateSubs);
        if (picked) {
          logger.info('[Look] 多候选场次交叉验证唯一胜出');
          match = {
            lookCourse: picked,
            method: 'cross-check',
            candidateCount: match.candidateCount,
            candidates: match.candidates,
          };
          this.matchCache.set(cacheKey, match);
        }
      } catch {
        logger.info('[Look] 场次交叉验证失败，转手动选择');
      }
    }

    if (!match.lookCourse) {
      if (match.candidates.length >= 2 && match.candidates.length <= 6) {
        return {
          kind: 'choose',
          url: buildLookHomeUrl(),
          reason: 'Look 中有多个同名课程，请选择一次，之后会记住。',
          candidates: match.candidates.map((c) => ({
            id: c.id,
            title: c.title,
            teachers: c.teachers,
            termName: c.termName,
          })),
        };
      }
      await savePersistedMatch(storeKey, { none: true, savedAt: Date.now() });
      return {
        kind: 'home',
        url: buildLookHomeUrl(),
        reason: '未在 Look 中匹配到这门课程，已打开 Look 首页。',
      };
    }

    await savePersistedMatch(storeKey, {
      lookCourseId: match.lookCourse.id,
      savedAt: Date.now(),
    });
    return this.outcomeForLookCourse(course, match.lookCourse.id, match.method, occurrence, options);
  }

  /** 已知 Look 课程 id 时定位单次并组装结果。 */
  private static async outcomeForLookCourse(
    course: Course,
    lookCourseId: string,
    method: LookMatchMethod,
    occurrence: ReturnType<typeof courseOccurrence>,
    options: { termStartDate: string; week: number; accountHint?: string }
  ): Promise<LookReplayOutcome> {
    if (occurrence) {
      const subs = await this.fetchSubs(lookCourseId, options.accountHint);
      const fallbackWeeks = [...new Set(course.weeks)]
        .filter((w) => w < options.week)
        .sort((a, b) => b - a);
      let matchedWeek = options.week;
      let sub = matchLookSub(course, occurrence, subs);
      if (!sub) {
        for (const w of fallbackWeeks) {
          const occ = courseOccurrence(course, options.termStartDate, w);
          if (!occ) continue;
          sub = matchLookSub(course, occ, subs);
          if (sub) {
            matchedWeek = w;
            break;
          }
        }
      }
      const diag = lookSubDiagnostics(subs, occurrence);
      logger.info(
        `[Look] 单次定位 目标周=${options.week} 日期=${occurrence.dateKey} ` +
          `sub总数=${diag.total} 有时间=${diag.withStart} 同日=${diag.sameDate} ` +
          `状态=${diag.statusCounts || '-'} 最近时间差分=${diag.nearestDiffMin ?? '-'} ` +
          `命中=${sub ? `第${matchedWeek}周` : '无'}`
      );
      if (sub) {
        return {
          kind: 'sub',
          lookCourseId,
          sub,
          action: lookSubAction(sub.status),
          url: buildLookSubUrl(lookCourseId, sub),
          courseUrl: buildLookCourseUrl(lookCourseId),
          method,
        };
      }
    }
    return {
      kind: 'course-page',
      lookCourseId,
      url: buildLookCourseUrl(lookCourseId),
      method,
    };
  }

}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
