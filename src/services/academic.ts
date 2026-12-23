/**
 * 教务只读数据（2026-12-21 接口抓取实测，见 election-api-capture 文档）：
 * 选课追踪（轮次/已选/教学班余量，只读，绝不实现选退课提交）、
 * 培养方案进度、劳动学时（全校课表服务层保留，UI 不暴露）。
 * 全部走 1 系统 X-Token 会话（TongjiApiSession），401 重建重试一次。
 */
import { HttpClient } from './http';
import { TongjiApiSession } from './tongjiApiSession';
import { StorageService } from './storage';
import { logger } from './logger';

const BASE = 'https://1.tongji.edu.cn';

async function apiGet(path: string, params: Record<string, string | number> = {}) {
  await TongjiApiSession.ensureApiSession();
  let res = await HttpClient.get<any>(`${BASE}${path}`, params);
  if (res.status === 401) {
    await TongjiApiSession.clear();
    await TongjiApiSession.ensureApiSession();
    res = await HttpClient.get<any>(`${BASE}${path}`, params);
  }
  return res;
}

async function apiPost(path: string, body?: unknown, params?: Record<string, string | number>) {
  await TongjiApiSession.ensureApiSession();
  const url = params
    ? `${BASE}${path}?${new URLSearchParams(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
      ).toString()}`
    : `${BASE}${path}`;
  let res = await HttpClient.post<any>(url, body, { 'Content-Type': 'application/json' });
  if (res.status === 401) {
    await TongjiApiSession.clear();
    await TongjiApiSession.ensureApiSession();
    res = await HttpClient.post<any>(url, body, { 'Content-Type': 'application/json' });
  }
  return res;
}

function unwrap(data: any): any {
  if (data && typeof data === 'object' && 'data' in data) return data.data;
  return data;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

/* ================= 选课只读追踪 ================= */

export interface ElectionRound {
  id: string;
  name: string;
  calendarId: string;
  calendarName: string;
  open: boolean;
  beginTime: string;
  endTime: string;
}

export interface SelectedCourse {
  courseCode: string;
  courseName: string;
  credits: number;
  labelName: string;
}

export interface TeachClassInfo {
  teachClassId: string;
  teachClassCode: string;
  teacher: string;
  capacity: number;
  enrolled: number;
  remaining: number;
  timeText: string;
  campus: string;
}

export interface ElectionSnapshot {
  fetchedAt: number;
  rounds: ElectionRound[];
  selected: SelectedCourse[];
  planTotal: number;
  unFinishedCount: number;
}

const ELECTION_SNAPSHOT_KEY = 'election_snapshot';
export const ELECTION_WATCH_KEY = 'election_watch_teach_classes';

export interface WatchedTeachClass {
  roundId: string;
  courseCode: string;
  courseName: string;
  teachClassId: string;
  teachClassCode: string;
  lastRemaining: number;
}

export function parseRounds(raw: unknown): ElectionRound[] {
  const list = unwrap(raw);
  if (!Array.isArray(list)) return [];
  return list.map((r: any) => ({
    id: str(r.id),
    name: str(r.name),
    calendarId: str(r.calendarId),
    calendarName: str(r.calendarName),
    open: num(r.openFlag) === 1,
    beginTime: str(r.beginTime),
    endTime: str(r.endTime),
  }));
}

export function parseSelectedCourses(dataBk: any): SelectedCourse[] {
  const list = dataBk?.selectedCourses;
  if (!Array.isArray(list)) return [];
  return list.map((item: any) => {
    const c = item?.course ?? item ?? {};
    return {
      courseCode: str(c.courseCode ?? item?.courseCode),
      courseName: str(c.courseName ?? item?.courseName),
      credits: num(c.credits ?? item?.credits),
      labelName: str(item?.labelName ?? c.labelName),
    };
  });
}

export function parseTeachClasses(raw: unknown): TeachClassInfo[] {
  const list = unwrap(raw);
  if (!Array.isArray(list)) return [];
  return list.map((t: any) => {
    const capacity = num(t.maxNumber);
    const enrolled = num(t.currentNumber);
    const times = Array.isArray(t.times)
      ? t.times
          .map(
            (x: any) =>
              `周${'一二三四五六日'[num(x.dayOfWeek) - 1] ?? x.dayOfWeek} ${str(x.timeStart)}-${str(x.timeEnd)}`,
          )
          .join('；')
      : str(t.timeAndRoom);
    return {
      teachClassId: str(t.teachClassId ?? t.id),
      teachClassCode: str(t.teachClassCode ?? t.newTeachClassCode),
      teacher: str(t.teacherName ?? t.teacherCodeAndNames),
      capacity,
      enrolled,
      remaining: Math.max(0, capacity - enrolled),
      timeText: times,
      campus: str(t.campus),
    };
  });
}

export class ElectionService {
  static async fetchSnapshot(): Promise<ElectionSnapshot> {
    const roundsRes = await apiPost('/api/electionservice/student/getRounds', undefined, {
      projectId: 1,
    });
    if (roundsRes.status !== 200) throw new Error(`选课轮次接口异常 (${roundsRes.status})`);
    const rounds = parseRounds(roundsRes.data);
    let selected: SelectedCourse[] = [];
    let planTotal = 0;
    let unFinishedCount = 0;
    const round = rounds.find((r) => r.open) ?? rounds[0];
    if (round) {
      const res = await apiPost(`/api/electionservice/student/${round.id}/getDataBk`, {});
      if (res.status === 200) {
        const data = unwrap(res.data) ?? {};
        selected = parseSelectedCourses(data);
        planTotal = Array.isArray(data.planCourses) ? data.planCourses.length : 0;
        unFinishedCount = Array.isArray(data.unFinishedCourses)
          ? data.unFinishedCourses.length
          : 0;
      }
    }
    const snapshot: ElectionSnapshot = {
      fetchedAt: Date.now(),
      rounds,
      selected,
      planTotal,
      unFinishedCount,
    };
    await StorageService.set(ELECTION_SNAPSHOT_KEY, snapshot);
    logger.info(
      `[选课] 只读同步：轮次 ${rounds.length}，已选 ${selected.length}，方案课程 ${planTotal}`,
    );
    return snapshot;
  }

  static async loadSnapshot(): Promise<ElectionSnapshot | null> {
    return StorageService.get<ElectionSnapshot>(ELECTION_SNAPSHOT_KEY);
  }

  /** 查某课程教学班余量（只读）。 */
  static async fetchTeachClasses(
    roundId: string,
    courseCode: string,
    calendarId: string,
  ): Promise<TeachClassInfo[]> {
    const uid = TongjiApiSession.getUid();
    const res = await apiPost('/api/electionservice/student/getTeachClass4Limit', undefined, {
      roundId,
      courseCode,
      studentId: uid ?? '',
      calendarId,
      showCourseCode: courseCode,
    });
    if (res.status !== 200) throw new Error(`教学班接口异常 (${res.status})`);
    return parseTeachClasses(res.data);
  }

  static async getWatchList(): Promise<WatchedTeachClass[]> {
    const list = await StorageService.get<WatchedTeachClass[]>(ELECTION_WATCH_KEY);
    return Array.isArray(list) ? list : [];
  }

  static async toggleWatch(item: WatchedTeachClass): Promise<WatchedTeachClass[]> {
    const list = await this.getWatchList();
    const exists = list.some((w) => w.teachClassId === item.teachClassId);
    const next = exists
      ? list.filter((w) => w.teachClassId !== item.teachClassId)
      : [...list, item];
    await StorageService.set(ELECTION_WATCH_KEY, next);
    return next;
  }

  /**
   * 余量监控检查：逐个盯的教学班刷新余量，返回有余量（>0）且此前为 0 的项。
   * 低频调用（打开选课页/手动刷新/日同步时），不高频轮询。
   */
  static async checkWatchRemaining(): Promise<WatchedTeachClass[]> {
    const list = await this.getWatchList();
    if (!list.length) return [];
    const gained: WatchedTeachClass[] = [];
    const next: WatchedTeachClass[] = [];
    for (const w of list) {
      try {
        const classes = await this.fetchTeachClasses(w.roundId, w.courseCode, '');
        const found = classes.find((c) => c.teachClassId === w.teachClassId);
        const remaining = found?.remaining ?? w.lastRemaining;
        if (remaining > 0 && w.lastRemaining === 0) gained.push({ ...w, lastRemaining: remaining });
        next.push({ ...w, lastRemaining: remaining });
      } catch {
        next.push(w);
      }
    }
    await StorageService.set(ELECTION_WATCH_KEY, next);
    return gained;
  }
}

/* ================= 全校课表搜索 ================= */

export interface ArrangementCourse {
  courseCode: string;
  courseName: string;
  credits: number;
  nature: string;
  campus: string;
  faculty: string;
  teacher: string;
  teachClassCode: string;
  capacity: number;
  enrolled: number;
  timeAndRoom: string;
}

export function parseArrangementRow(row: any): ArrangementCourse {
  return {
    courseCode: str(row.newCourseCode ?? row.courseCode),
    courseName: str(row.courseName),
    credits: num(row.credits),
    nature: str(row.nature ?? row.labelName),
    campus: str(row.campus),
    faculty: str(row.faculty),
    teacher: str(row.teacherName ?? row.teacherCodeAndNames),
    teachClassCode: str(row.newTeachClassCode ?? row.teachClassCode),
    capacity: num(row.maxNumber),
    enrolled: num(row.currentNumber),
    timeAndRoom: str(row.timeAndRoom),
  };
}

export interface ArrangementFilter {
  keyword?: string;
  teacher?: string;
  faculty?: string;
  campus?: string;
  weekday?: number; // 1-7
  section?: number; // 1-11
}

const WEEKDAY_CN = ['', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];

/** 本地筛选全校课表（纯函数）。 */
export function filterArrangements(
  rows: ArrangementCourse[],
  filter: ArrangementFilter,
): ArrangementCourse[] {
  const kw = (filter.keyword ?? '').trim();
  const teacher = (filter.teacher ?? '').trim();
  return rows.filter((r) => {
    if (kw && !r.courseName.includes(kw) && !r.courseCode.includes(kw)) return false;
    if (teacher && !r.teacher.includes(teacher)) return false;
    if (filter.faculty && r.faculty !== filter.faculty) return false;
    if (filter.campus && !r.campus.includes(filter.campus)) return false;
    if (filter.weekday && !r.timeAndRoom.includes(WEEKDAY_CN[filter.weekday])) return false;
    if (filter.section) {
      const m = r.timeAndRoom.match(/(\d+)-(\d+)节/);
      if (!m) return false;
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (filter.section < a || filter.section > b) return false;
    }
    return true;
  });
}

const ARRANGEMENT_CACHE_PREFIX = 'arrangement_courses_';
const ARRANGEMENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class ArrangementService {
  /** 拉全量（分页 1000，约 2 次请求），本地缓存 7 天。 */
  static async fetchAll(calendarId: string, force = false): Promise<ArrangementCourse[]> {
    const cacheKey = `${ARRANGEMENT_CACHE_PREFIX}${calendarId}`;
    if (!force) {
      const cached = await StorageService.get<{ fetchedAt: number; rows: ArrangementCourse[] }>(
        cacheKey,
      );
      if (cached && Date.now() - cached.fetchedAt < ARRANGEMENT_TTL_MS) return cached.rows;
    }
    const rows: ArrangementCourse[] = [];
    let page = 1;
    let total = Infinity;
    while (rows.length < total && page <= 5) {
      const res = await apiPost('/api/electionservice/student/round/allArrangementCourses', {
        pageNum_: page,
        pageSize_: 1000,
        condition: {
          calendarId,
          newCourseCode: '',
          teachClassCode: '',
          courseName: '',
          teacherName: '',
          faculty: '',
          nature: '',
          trainingLevel: '',
          campu: '',
          formLearning: '',
        },
      });
      if (res.status !== 200) throw new Error(`全校课表接口异常 (${res.status})`);
      const data = unwrap(res.data) ?? {};
      const list = Array.isArray(data.list) ? data.list : [];
      total = num(data.total_) || list.length;
      rows.push(...list.map(parseArrangementRow));
      if (!list.length) break;
      page += 1;
    }
    await StorageService.set(cacheKey, { fetchedAt: Date.now(), rows });
    logger.info(`[全校课表] calendarId=${calendarId} 共 ${rows.length} 条已缓存`);
    return rows;
  }
}

/* ================= 培养方案进度 ================= */

export interface SchemeProgressItem {
  label: string;
  requiredCredits: number;
  earnedCredits: number;
}

export interface SchemeInfo {
  schemeId: string;
  schemeName: string;
  grade: string;
  major: string;
  items: SchemeProgressItem[];
}

/**
 * 由方案课程分组 + 已修成绩估算类别学分完成度（纯函数）。
 * planCourses 来自 getDataBk（含 labelName 与 course.credits/chosen），
 * completedCodes 为已通过课程代码集合。口径仅供参考，以教务为准。
 */
export function computeSchemeProgress(
  planCourses: any[],
  completedCodes: Set<string>,
): SchemeProgressItem[] {
  const groups = new Map<string, SchemeProgressItem>();
  for (const item of planCourses ?? []) {
    const label = str(item?.labelName) || '其他';
    const course = item?.course ?? {};
    const credits = num(course.credits ?? item?.credits);
    const code = str(course.courseCode ?? item?.courseCode);
    const group = groups.get(label) ?? { label, requiredCredits: 0, earnedCredits: 0 };
    group.requiredCredits += credits;
    if (code && completedCodes.has(code)) group.earnedCredits += credits;
    groups.set(label, group);
  }
  return Array.from(groups.values()).map((g) => ({
    label: g.label,
    requiredCredits: Number(g.requiredCredits.toFixed(1)),
    earnedCredits: Number(g.earnedCredits.toFixed(1)),
  }));
}

/** 绑定方案 id：字段名各版本不一，按候选顺序取第一个非空。 */
export function extractSchemeId(scheme: any): string {
  const candidates = [
    scheme?.cultureSchemeId, scheme?.schemeId, scheme?.bclCultureSchemeId,
    scheme?.cultureScheme?.id, scheme?.scheme?.id, scheme?.id,
  ];
  for (const c of candidates) {
    const v = str(c).trim();
    if (v) return v;
  }
  return '';
}

export class SchemeService {
  /**
   * 下载绑定培养方案 PDF（exportCultureSchemePdf，token 走 query x-token）。
   * 返回 base64；校验 %PDF 魔数，失败抛中文错误。
   */
  static async downloadSchemePdf(schemeId: string): Promise<string> {
    await TongjiApiSession.ensureApiSession();
    const id = schemeId || extractSchemeId(
      unwrap((await apiGet('/api/cultureservice/bclStudentCultureRel/queryStudentCultureScheme', {
        stuid: TongjiApiSession.getUid() ?? '',
      })).data)?.[0],
    );
    if (!id) throw new Error('未获取到培养方案标识，无法下载');
    const fetchPdf = () => HttpClient.request<string>(
      `${BASE}/api/cultureservice/bclCultureScheme/exportCultureSchemePdf`,
      {
        method: 'GET',
        params: { id, 'x-token': TongjiApiSession.getSessionId() ?? '', language: 'cn' },
        responseType: 'arraybuffer',
        timeout: 60000,
      },
    );
    let res = await fetchPdf();
    if (res.status === 401) {
      await TongjiApiSession.clear();
      await TongjiApiSession.ensureApiSession();
      res = await fetchPdf();
    }
    const base64 = typeof res.data === 'string' ? res.data : '';
    // %PDF 的 base64 前缀为 JVBERi
    if (res.status !== 200 || !base64.startsWith('JVBERi')) {
      throw new Error(`培养方案 PDF 下载失败（${res.status}）`);
    }
    return base64;
  }

  static async fetchScheme(): Promise<SchemeInfo> {
    await TongjiApiSession.ensureApiSession();
    const uid = TongjiApiSession.getUid();
    if (!uid) throw new Error('未获取到用户标识');
    const relRes = await apiGet(
      '/api/cultureservice/bclStudentCultureRel/queryStudentCultureScheme',
      { stuid: uid },
    );
    const rel = unwrap(relRes.data);
    const scheme = Array.isArray(rel) ? rel[0] : rel;
    // 进度数据：借选课主数据的 planCourses/completedCourses 分组估算
    let items: SchemeProgressItem[] = [];
    try {
      const rounds = parseRounds(
        (await apiPost('/api/electionservice/student/getRounds', undefined, { projectId: 1 })).data,
      );
      const round = rounds.find((r) => r.open) ?? rounds[0];
      if (round) {
        const res = await apiPost(`/api/electionservice/student/${round.id}/getDataBk`, {});
        const data = unwrap(res.data) ?? {};
        const completed = new Set<string>(
          (Array.isArray(data.completedCourses) ? data.completedCourses : [])
            .filter((c: any) => c?.isPass !== false)
            .map((c: any) => str(c?.course?.courseCode ?? c?.courseCode))
            .filter(Boolean),
        );
        items = computeSchemeProgress(
          Array.isArray(data.planCourses) ? data.planCourses : [],
          completed,
        );
      }
    } catch {
      // 进度估算失败不阻断方案基本信息展示
    }
    return {
      schemeId: extractSchemeId(scheme),
      schemeName: str(scheme?.schemeName ?? scheme?.name ?? scheme?.cultureSchemeName),
      grade: str(scheme?.grade),
      major: str(scheme?.major ?? scheme?.majorName ?? scheme?.faculty),
      items,
    };
  }
}

/* ================= 劳动学时 ================= */

export interface LabourHours {
  theoryScore: number | string;
  necessaryHour: number;
  electiveHour: number;
  finalResult: string;
  totalRequired: number;
  /** 按封顶折算的达标学时（理论8+必修封顶8+选修封顶16=32）。 */
  countedTotal: number;
}

export function countedLabourTotal(necessary: number, elective: number, theoryDone: boolean): number {
  return (theoryDone ? 8 : 0) + Math.min(necessary, 8) + Math.min(elective, 16);
}

/** 解析 queryFinalResult 分页响应（纯函数）：data.list 中按 studentId 找本人行。
 * 注意：该接口不带 condition.studentIds 时返回全校分页列表（total 十余万），
 * 旧实现把分页对象当单行解析，字段全空显示 0（2026-12-21 真机）。 */
export function parseLabourResult(payload: unknown, uid: string): LabourHours {
  const data = unwrap(payload) ?? {};
  const list = Array.isArray(data) ? data : Array.isArray(data.list) ? data.list : [data];
  const row = list.find((r: any) => String(r?.studentId) === String(uid)) ?? {};
  const necessary = num(row.necessaryHour);
  const elective = num(row.electiveHour);
  const theoryScore = row.theoryScore ?? '';
  return {
    theoryScore,
    necessaryHour: necessary,
    electiveHour: elective,
    finalResult: str(row.finalResult),
    totalRequired: 32,
    countedTotal: countedLabourTotal(necessary, elective, num(theoryScore) > 0),
  };
}

export class LabourService {
  static async fetchLabour(): Promise<LabourHours> {
    await TongjiApiSession.ensureApiSession();
    const uid = TongjiApiSession.getUid();
    if (!uid) throw new Error('未获取到用户标识');
    const res = await apiPost(
      '/api/scoremanagementservice/labourPracticeHour/queryFinalResult',
      { condition: { studentIds: [uid] }, pageNum_: 1, pageSize_: 10 },
    );
    if (res.status !== 200) throw new Error(`劳动学时接口异常 (${res.status})`);
    return parseLabourResult(res.data, uid);
  }
}
