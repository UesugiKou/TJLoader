import { Capacitor } from '@capacitor/core';
import { HttpClient, HttpClientError } from '@/services/http';
import { CasLoginService, type CasLoginStatus } from '@/services/casLogin';
import { TongjiApiSession } from '@/services/tongjiApiSession';
import { logger, redactLogMessage } from '@/services/logger';
import { TONGJI1_ENDPOINTS, Tongji1SystemParser } from '@/parsers/tongji1';
import { mondayOfTermWeek1 } from '@/utils/calendar';
import { currentWeekNumber } from '@/utils/nextClass';
import {
  detectTermMismatch,
  mergeTermOptions,
  parseSchoolCalendarList,
  resolveCalendarIdForTerm,
} from '@/utils/termOptions';
import type {
  EmptyClassroom,
  ExamSchedule,
  Grade,
  GradesReportSummary,
  ParsedScheduleResult,
  ScheduleTermOption,
} from '@/types/campus';

export interface CampusSyncResult {
  scheduleCount: number;
  examsCount: number;
  gradesCount: number;
  errors: string[];
  authStatus?: CasLoginStatus;
}

const parser = new Tongji1SystemParser();

/**
 * 同步诊断：记录最近一次同步每一步的请求状态与解析结果，供真机定位。
 * 只记元数据（URL、状态码、内容种类与长度、解析条数、错误信息），不记 Cookie 值与个人数据。
 */
const syncDiagnostics: string[] = [];
const MAX_SYNC_DIAG_ENTRIES = 40;
function recordSyncDiag(step: string, detail: string): void {
  syncDiagnostics.push(`[${step}] ${detail}`);
  if (syncDiagnostics.length > MAX_SYNC_DIAG_ENTRIES) {
    syncDiagnostics.splice(0, syncDiagnostics.length - MAX_SYNC_DIAG_ENTRIES);
  }
  // 同步写入统一运行日志：运行日志已取代按模块分的诊断卡片，是唯一的日志视图。
  logger.info(`[同步/${step}] ${detail}`);
}
export function getLastSyncDiagnosticsText(): string {
  const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
  const header = `同步诊断（${stamp}，最近一次同步）`;
  return syncDiagnostics.length > 0
    ? `${header}\n${syncDiagnostics.join('\n')}`
    : `${header}\n（暂无同步记录，请先点一次“同步课表”）`;
}
/**
 * 提取服务端业务错误文案（响应 JSON 的 message / msg 字符串字段，截断 200 字）。
 * 只取这两个字段，不碰 data 等可能含个人数据的部分；取不到返回 null。
 * 背景（2026-12-12 真机考试 400）：日志当时只记 JSON keys=[message]，
 * 服务端到底报什么错无从得知，排查只能靠代码推断。错误文案本身不含隐私，
 * 记录前再过一遍 redactLogMessage 兜底脱敏。
 */
export function extractServerErrorMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  for (const key of ['message', 'msg']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return redactLogMessage(val.trim().slice(0, 200));
    }
  }
  return null;
}

export function describeSyncPayload(data: unknown, status?: number): string {
  if (typeof data === 'string') {
    const isHtml = /<\s*html|<!doctype html/i.test(data);
    if (isHtml) return `HTML len=${data.length} ${describeHtmlPreview(data)}`;
    return `文本 len=${data.length}`;
  }
  if (data && typeof data === 'object') {
    const base = `JSON keys=[${Object.keys(data as Record<string, unknown>).slice(0, 8).join(',')}]`;
    // 非 2xx 或业务 code!=200 时附带服务端错误文案，下次可直接确诊；
    // 成功响应即使带 message（如 "success"）也不记，避免日志噪声。
    const code = (data as Record<string, unknown>).code;
    const isError =
      (status !== undefined && (status < 200 || status >= 300)) ||
      (typeof code === 'number' && code !== 200);
    if (isError) {
      const serverMsg = extractServerErrorMessage(data);
      if (serverMsg) return `${base} message="${serverMsg}"`;
    }
    return base;
  }
  return `类型=${typeof data}`;
}

/**
 * 提取 HTML 响应的结构摘要，用于判断它是课表页、SPA 空壳、跳转页还是错误页。
 * 只取标题、跳转目标、脚本文件名与前 200 字可见正文，数字打码（防学号/电话等个人信息外泄），不含 Cookie 与密码。
 */
function describeHtmlPreview(html: string): string {
  const titleMatch = html.match(/<title[^>]*>([\s\S]{0,120}?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '(无标题)';
  const refreshMatch = html.match(
    /<meta[^>]*http-equiv=["']?refresh["']?[^>]*content=["']?[^"'>]*url=([^"'>\s]+)/i
  );
  const refreshTarget = refreshMatch ? refreshMatch[1].slice(0, 80) : '';
  const jsRedirect = /window\.location\s*=|location\.href\s*=|location\.replace\s*\(/i.test(html);
  const bodyText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
    .replace(/\d/g, '*');
  const scriptSrcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => m[1].split('/').pop() || '')
    .filter(Boolean)
    .slice(0, 4)
    .join(',');
  return `title=${title} refresh=${refreshTarget || '(无)'} jsRedirect=${jsRedirect ? '有' : '无'} scripts=[${scriptSrcs || '无'}] body="${bodyText}"`;
}

function formatSyncError(moduleName: string, err: unknown): string {
  if (err instanceof HttpClientError) {
    if (err.code === 'NETWORK_ERROR' && !Capacitor.isNativePlatform()) {
      return `${moduleName}：受浏览器跨域策略限制，无法在当前环境直接抓取 1.tongji.edu.cn，请在手机/桌面客户端中同步。`;
    }
    return `${moduleName}：${err.message}`;
  }
  if (err instanceof Error && err.message.trim()) {
    return `${moduleName}：${err.message}`;
  }
  return `${moduleName}：同步失败，请确认已完成同济统一身份认证登录。`;
}

/**
 * 端侧真实教务数据同步服务
 * 严格直连 1.tongji.edu.cn 已确认的页面路由，绝不接入开放平台 API 或 Mock 数据。
 */
export class CampusSyncService {
  private static async ensureAuthenticated(): Promise<void> {
    const authRes = await CasLoginService.ensureValidSession();
    if (authRes.status !== 'success') {
      throw new Error(authRes.message);
    }
  }

  /**
   * 取当前学期日历 ID（/api/baseresservice/schoolCalendar/currentTermCalendar?flag=0）。
   * 返回 {code, data:{schoolCalendar:{id}}}；id 用于课表接口的 calendarId 参数。
   * 同时返回由 beginDay 推算的学期第 1 周周一（功能 2 下一节课推算用）。
   * 调用前先建立 1 系统 API 会话（X-Token），否则接口返回 401。
   */
  private static async fetchCurrentTermCalendar(): Promise<{
    calendarId: string;
    termStartDate: string | null;
  }> {
    await this.ensureApiSessionForDiag();
    const url = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.currentTermCalendarApi}`;
    const res = await this.getWithApiSessionRetry(url, { flag: 0, t: Date.now() });
    recordSyncDiag('fetch-学期', `GET ${url} -> status=${res.status} ${describeSyncPayload(res.data, res.status)}`);
    const data: any =
      res.data && typeof res.data === 'object' ? (res.data as any).data ?? res.data : null;
    const calendarId =
      data?.schoolCalendar?.id ?? data?.id ?? data?.calendarId ?? data?.calendar?.id;
    if (calendarId === undefined || calendarId === null || calendarId === '') {
      throw new Error('当前学期接口未返回 calendarId');
    }
    const beginDay = data?.schoolCalendar?.beginDay ?? data?.beginDay;
    return { calendarId: String(calendarId), termStartDate: mondayOfTermWeek1(beginDay) };
  }

  /**
   * 取全部学期选项（schoolCalendar/list，历史学期选择器数据源）。
   * 失败时抛错由调用方降级（保留仅当前学期的旧行为），不阻断课表同步。
   */
  private static async fetchTermOptions(): Promise<ScheduleTermOption[]> {
    await this.ensureApiSessionForDiag();
    const url = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.schoolCalendarListApi}`;
    const res = await this.getWithApiSessionRetry(url, { t: Date.now() });
    const options = parseSchoolCalendarList(res.data);
    recordSyncDiag(
      'fetch-学期列表',
      `GET ${url} -> status=${res.status} options=${options.length} current=${options.filter((o) => o.isCurrent).length}`
    );
    if (res.status !== 200 || options.length === 0) {
      throw new Error(`学期列表接口未返回可用选项（status=${res.status}）`);
    }
    return options;
  }

  /** 建立 1 系统 API 会话并记诊断（只记是否成功，不记 sessionid 值）。 */
  private static async ensureApiSessionForDiag(): Promise<void> {
    try {
      await TongjiApiSession.ensureApiSession();
      recordSyncDiag('fetch-会话', 'getSessionUser 成功，已建立 1 系统 API 会话（X-Token）');
    } catch (err) {
      recordSyncDiag('fetch-会话', `失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * 带 401 重试的 /api/ GET：首次 401 时清除缓存的 sessionid 并重建会话后重试一次
   *（sessionid 随 IAM 会话失效而失效；重建后仍 401 则如实抛出）。
   */
  private static async getWithApiSessionRetry(
    url: string,
    params: Record<string, string | number>
  ): Promise<{ status: number; data: string | object }> {
    const res = await HttpClient.get<string | object>(url, params);
    if (res.status === 401) {
      recordSyncDiag('fetch-会话', '接口返回 401，清除缓存 sessionid 并重建会话后重试');
      await TongjiApiSession.clear();
      await TongjiApiSession.ensureApiSession();
      return HttpClient.get<string | object>(url, params);
    }
    return res;
  }

  /**
   * 经课表 JSON 接口取课（本科 /api/electionservice/reportManagement/findStudentTimetab，
   * 研究生 /api/electionservice/reportManagement/findSchoolTimetab2）。
   * 只传 calendarId（studentCode 为可选加密学号，省略时服务端按会话识别本人），
   * 响应 {code:200, data} 由现有解析器直接解析（timeTableList 结构已兼容）。
   * 调用前先建立 1 系统 API 会话（X-Token），否则接口返回 401。
   */
  private static async fetchScheduleFromApi(
    calendarId: string,
    endpoint: string
  ): Promise<ParsedScheduleResult> {
    await this.ensureApiSessionForDiag();
    const url = `${TONGJI1_ENDPOINTS.baseUrl}${endpoint}`;
    const res = await this.getWithApiSessionRetry(url, { calendarId, t: Date.now() });
    recordSyncDiag('fetch-课表API', `GET ${url}?calendarId=${calendarId} -> status=${res.status} ${describeSyncPayload(res.data, res.status)}`);
    const result = await parser.parseScheduleWithTerms(res.data);
    recordSyncDiag(
      'parse-课表API',
      `term=${result.term || '(无)'} courses=${result.courses.length} availableTerms=${result.availableTerms.length}`
    );
    return result;
  }

  /**
   * 拉取个人课表（支持按学期选项拉取历史学期）。
   * 优先走课表 JSON 接口（课表页本身是 Vue SPA 空壳，HTML 解析永远返回 0 条）；
   * 接口失败或返回 0 条时再回退到 HTML 页面抓取。
   */
  static async fetchSchedule(
    termOption?: ScheduleTermOption,
    skipSessionCheck = false
  ): Promise<ParsedScheduleResult> {
    if (!skipSessionCheck) {
      await this.ensureAuthenticated();
    }

    // 1) 确定 calendarId：显式学期选项优先，否则取当前学期接口。
    //    同步当前学期时顺带拉学期列表填充选择器（历史学期入口）；
    //    显式选项缺 calendarId（如考试学期推导）时用学期列表按学期编码解析。
    let calendarId: string | undefined;
    let termStartDate: string | undefined;
    let termOptions: ScheduleTermOption[] = [];
    calendarId = resolveCalendarIdForTerm(termOption);
    if (!calendarId && termOption?.term) {
      try {
        termOptions = await this.fetchTermOptions();
        calendarId = resolveCalendarIdForTerm(termOption, termOptions);
      } catch (err) {
        recordSyncDiag('fetch-学期列表', `失败：${err instanceof Error ? err.message : String(err)}`);
      }
      if (!calendarId) {
        // 解析不到 calendarId 时不再把学期编码冒充 calendarId 请求（必然 0 条/报错），
        // 直接走下方 HTML 回退并如实诊断。
        recordSyncDiag('fetch-学期', `学期 ${termOption.term} 未解析到 calendarId，跳过 JSON 接口`);
      }
    }
    // 显式历史学期：calendarId 已按所选学期解析，绝不能再被当前学期
    // calendarId 覆盖（2026-12-12 真机：选历史学期恒拉回当前课表，
    // 再被 applyTermOption 强制标成历史学期存档，历史课表永远加载不出）。
    const explicitHistorical = termOption !== undefined && termOption.isCurrent === false;
    if (!explicitHistorical) {
      try {
        const termInfo = await this.fetchCurrentTermCalendar();
        calendarId = termInfo.calendarId;
        termStartDate = termInfo.termStartDate ?? undefined;
      } catch (err) {
        recordSyncDiag('fetch-学期', `失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (termOptions.length === 0) {
      try {
        termOptions = await this.fetchTermOptions();
      } catch (err) {
        recordSyncDiag('fetch-学期列表', `失败：${err instanceof Error ? err.message : String(err)}，降级为仅当前学期`);
      }
    }

    // 2) 走 JSON 接口（本科先行，0 条时试研究生接口）
    if (calendarId) {
      logger.info(`开始经 JSON 接口取课，calendarId=${calendarId}`);
      try {
        const apiResult = await this.fetchScheduleFromApi(
          calendarId,
          TONGJI1_ENDPOINTS.studentTimetableApi
        );
        if (
          apiResult.courses.length > 0 &&
          detectTermMismatch(
            termOption?.term,
            apiResult.term,
            apiResult.courses.map((c) => c.term)
          )
        ) {
          // 服务端未按 calendarId 返回所选学期（恒返回当前学期）：
          // 如实报错，绝不把当前课表冒充历史学期存档污染缓存。
          recordSyncDiag(
            'fetch-课表API',
            `响应学期 ${apiResult.term ?? '(无)'} 与请求学期 ${termOption?.term} 不一致，拒绝存档`
          );
          throw new Error(
            `教务系统未返回所选学期（${termOption?.term}）的课表，返回的是 ${apiResult.term ?? '其他学期'}；历史学期课表暂不可用`
          );
        }
        if (apiResult.courses.length > 0) {
          logger.info(`本科课表接口返回 ${apiResult.courses.length} 条课程`);
          return this.applyTermOption(apiResult, termOption, termStartDate, termOptions, calendarId);
        }
        logger.info('本科接口返回 0 条，尝试研究生接口');
        recordSyncDiag('fetch-课表API', '本科接口返回 0 条，尝试研究生接口');
        const gradResult = await this.fetchScheduleFromApi(
          calendarId,
          TONGJI1_ENDPOINTS.graduateTimetableApi
        );
        if (
          gradResult.courses.length > 0 &&
          detectTermMismatch(
            termOption?.term,
            gradResult.term,
            gradResult.courses.map((c) => c.term)
          )
        ) {
          recordSyncDiag(
            'fetch-课表API',
            `研究生接口响应学期 ${gradResult.term ?? '(无)'} 与请求学期 ${termOption?.term} 不一致，拒绝存档`
          );
          throw new Error(
            `教务系统未返回所选学期（${termOption?.term}）的课表，返回的是 ${gradResult.term ?? '其他学期'}；历史学期课表暂不可用`
          );
        }
        if (gradResult.courses.length > 0) {
          return this.applyTermOption(gradResult, termOption, termStartDate, termOptions, calendarId);
        }
        recordSyncDiag('fetch-课表API', '研究生接口亦返回 0 条，回退 HTML 页面');
      } catch (err) {
        if (err instanceof Error && err.message.includes('未返回所选学期')) {
          throw err;
        }
        recordSyncDiag('fetch-课表API', `失败：${err instanceof Error ? err.message : String(err)}，回退 HTML 页面`);
      }
    }

    // 3) 回退：HTML 页面抓取（SPA 空壳下通常仍为 0 条，仅作兼容）
    const url = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.timetablePage}`;
    const params: Record<string, string | number> = { t: Date.now() };
    if (calendarId) {
      params.calendarId = calendarId;
    }

    try {
      const res = await HttpClient.get<string | object>(url, params);
      recordSyncDiag('fetch-课表', `GET ${url} -> status=${res.status} ${describeSyncPayload(res.data, res.status)}`);
      const result = await parser.parseScheduleWithTerms(res.data);
      recordSyncDiag(
        'parse-课表',
        `term=${result.term || '(无)'} courses=${result.courses.length} availableTerms=${result.availableTerms.length}`
      );
      if (
        result.courses.length > 0 &&
        detectTermMismatch(
          termOption?.term,
          result.term,
          result.courses.map((c) => c.term)
        )
      ) {
        throw new Error(
          `教务系统未返回所选学期（${termOption?.term}）的课表，返回的是 ${result.term ?? '其他学期'}；历史学期课表暂不可用`
        );
      }
      return this.applyTermOption(result, termOption, termStartDate, termOptions, calendarId);
    } catch (err) {
      recordSyncDiag('fetch-课表', `失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * 将显式学期选项、学期列表与学期起始日写回解析结果。
   * 显式选项的学期编码为缓存键事实源（课表响应自带 calendarName 归一化后
   * 可能与选项键不一致，强制对齐避免同学期双份缓存）；
   * 历史学期不写 termStartDate，避免污染当前周/今日/下一节课推算。
   */
  private static applyTermOption(
    result: ParsedScheduleResult,
    termOption?: ScheduleTermOption,
    termStartDate?: string,
    termOptions: ScheduleTermOption[] = [],
    calendarId?: string
  ): ParsedScheduleResult {
    if (termOptions.length > 0) {
      result.availableTerms = mergeTermOptions(result.availableTerms, termOptions);
    }
    if (termOption?.term && !termOption.term.startsWith('cal-')) {
      result.term = termOption.term;
      result.courses = result.courses.map((c) => ({ ...c, term: termOption.term }));
      result.availableTerms = mergeTermOptions(result.availableTerms, [
        { ...termOption, calendarId: termOption.calendarId || calendarId },
      ]);
    } else if (calendarId && result.term) {
      // cal-<id> 键（列表名称未归一化）不强制对齐：保留响应归一化学期键，
      // 选项经 calendarId 别名合并到该键，避免考试按 cal- 键过滤成 0。
      // 当前学期同步：确保当前选项带 calendarId 与 isCurrent。
      result.availableTerms = mergeTermOptions(result.availableTerms, [
        { term: result.term, label: result.term, calendarId, isCurrent: true },
      ]);
    }
    const isHistorical = termOption !== undefined && termOption.isCurrent === false;
    if (termStartDate && !result.termStartDate && !isHistorical) {
      result.termStartDate = termStartDate;
    }
    return result;
  }

  /**
   * 带 401 重试的 /api/ POST（与 getWithApiSessionRetry 同机制）。
   */
  private static async postWithApiSessionRetry(
    url: string,
    body: Record<string, unknown>
  ): Promise<{ status: number; data: string | object }> {
    const res = await HttpClient.post<string | object>(url, body);
    if (res.status === 401) {
      recordSyncDiag('fetch-会话', '接口返回 401，清除缓存 sessionid 并重建会话后重试');
      await TongjiApiSession.clear();
      await TongjiApiSession.ensureApiSession();
      return HttpClient.post<string | object>(url, body);
    }
    return res;
  }

  /**
   * 拉取选课网我的成绩与汇总
   * 2026-12-09 迁移：改走 GET getMyGrades（选课网我的成绩的真实接口，一次返回全部学期）；
   * listMyScorePage 对该用户返回 0 条（离线调查已证伪 calendarId 假设），不再作为主数据源；
   * /oldStysteMyGrades 是 SPA 空壳，HTML 回退恒 0 条，不再回退，失败时如实报诊断。
   */
  static async fetchGrades(
    skipSessionCheck = false
  ): Promise<{ grades: Grade[]; reportSummary: GradesReportSummary }> {
    if (!skipSessionCheck) {
      await this.ensureAuthenticated();
    }
    await this.ensureApiSessionForDiag();
    const uid = TongjiApiSession.getUid();
    if (!uid) {
      throw new Error('未获取到用户标识，无法查询成绩');
    }
    const url = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.studentGradesReal}`;
    try {
      const res = await this.getWithApiSessionRetry(url, { studentId: uid, t: Date.now() });
      recordSyncDiag('fetch-成绩', `GET ${url}?studentId=<uid> -> status=${res.status} ${describeSyncPayload(res.data, res.status)}`);
      if (res.status !== 200) {
        // 与 fetchExams 一致：非 200 是同步失败而非“暂无成绩”，抛错让上层
        // 显示成绩模块失败，不再解析出 0 条当成功。
        const serverMsg = extractServerErrorMessage(res.data);
        throw new Error(
          `成绩接口返回异常状态码 (${res.status})${serverMsg ? `：${serverMsg}` : ''}`
        );
      }
      // 特殊分类字典（官网同法）：courseLabName 方括号代码经 queryCourseTag 映射类型名；
      // 拉取失败不阻断成绩同步，类别退化为仅 courseLabel 图例映射。
      let courseTags: Array<{ id?: unknown; shortName?: unknown }> | undefined;
      try {
        const tagUrl = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.courseTag}`;
        const tagRes = await this.getWithApiSessionRetry(tagUrl, { studentId: uid });
        const tagData = (tagRes.data as { data?: unknown })?.data;
        if (tagRes.status === 200 && Array.isArray(tagData)) {
          courseTags = tagData as Array<{ id?: unknown; shortName?: unknown }>;
        }
        recordSyncDiag('fetch-成绩', `queryCourseTag -> status=${tagRes.status} tags=${courseTags?.length ?? 0}`);
      } catch (tagErr) {
        recordSyncDiag('fetch-成绩', `queryCourseTag 失败（不阻断）：${tagErr instanceof Error ? tagErr.message : String(tagErr)}`);
      }
      const grades = await parser.parseGrades(res.data, courseTags);
      const reportSummary = parser.parseGradesSummary(res.data);
      recordSyncDiag('parse-成绩', `grades=${grades.length} terms=${reportSummary.termSummaries.length}`);
      return { grades, reportSummary };
    } catch (err) {
      recordSyncDiag('fetch-成绩', `失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * 拉取我的考试安排（如已开放）
   * 2026-12-09 迁移：改走 POST getStudentListPage（已实调验证返回 9 条，examType 1=期末考试）；
   * /StuExamEnquiries 是 SPA 空壳（当前构建路由表里甚至没有该路由），HTML 回退恒 0 条，不再回退。
   * 重考（examType 2）是否兼查，待登录实调清单第 6 项结果再定，目前只查期末考试。
   */
  static async fetchExams(
    termOption?: ScheduleTermOption,
    skipSessionCheck = false
  ): Promise<ExamSchedule[]> {
    if (!skipSessionCheck) {
      await this.ensureAuthenticated();
    }
    await this.ensureApiSessionForDiag();
    // calendarId 解析（2026-12-12 考试回归修复）：旧逻辑在选项缺
    // calendarId 时把学期编码冒充 calendarId 请求，服务端对未知
    // calendarId 返回 200 + 0 条，空结果再覆盖好缓存，考试变 0。
    // 现顺序：选项自带/cal- 键内嵌 → 学期列表按学期键匹配 →
    // 当前（或未知）学期取 currentTermCalendar；历史学期解析不到
    // 直接抛错，绝不拿学期编码请求。
    let calendarId = resolveCalendarIdForTerm(termOption);
    let fetchedOptions: ScheduleTermOption[] = [];
    if (!calendarId && termOption?.term) {
      try {
        fetchedOptions = await this.fetchTermOptions();
        calendarId = resolveCalendarIdForTerm(termOption, fetchedOptions);
      } catch (err) {
        recordSyncDiag('fetch-考试', `学期列表解析 calendarId 失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!calendarId) {
      // 仅当学期列表成功返回且当前学期明确是另一学期时，才认定所选为
      // 历史学期并抛错；列表失败/键形态错位时回退 currentTermCalendar，
      // 避免遗留状态把当前学期考试误判历史而恒空。
      const currentOpt = fetchedOptions.find((o) => o.isCurrent);
      const genuineHistorical =
        termOption?.isCurrent === false &&
        currentOpt !== undefined &&
        currentOpt.term !== termOption.term &&
        !termOption.term.startsWith('cal-');
      if (termOption && genuineHistorical) {
        throw new Error(`学期 ${termOption.term} 未解析到 calendarId，无法查询该学期考试安排`);
      }
      try {
        const termInfo = await this.fetchCurrentTermCalendar();
        calendarId = termInfo.calendarId;
      } catch (err) {
        recordSyncDiag('fetch-考试', `取当前学期 calendarId 失败：${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
    }
    const url = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.studentExams}`;
    try {
      const res = await this.postWithApiSessionRetry(url, {
        pageNum_: 1,
        pageSize_: 20,
        condition: { calendarId, examSituation: '', examType: 1 },
      });
      recordSyncDiag('fetch-考试', `POST ${url} -> status=${res.status} ${describeSyncPayload(res.data, res.status)}`);
      if (res.status !== 200) {
        // 非 200 是同步失败而非“本学期无考试”：抛错让上层显示失败，
        // 不再解析出 0 条当成功（2026-12-12 真机 400 时 UI 只显示为空）。
        const serverMsg = extractServerErrorMessage(res.data);
        throw new Error(
          `考试接口返回异常状态码 (${res.status})${serverMsg ? `：${serverMsg}` : ''}`
        );
      }
      const exams = await parser.parseExams(res.data);
      recordSyncDiag('parse-考试', `exams=${exams.length}`);
      return exams;
    } catch (err) {
      recordSyncDiag('fetch-考试', `失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * 拉取教室使用情况报表（空闲教室）。
   *
   * 2026-12-12 迁移：原实现 GET /classroomUsageReport 页面后解析 HTML，
   * 但该路由是 Vue SPA 空壳（约 1104 字节），解析恒 0 条（真机“没法同步”）。
   * 真实接口由前端 bundle 逆向确认：POST classroomUsageReportCountQuery，
   * 参数与页面 query 一致；响应 data.list 行含 timeBit 占用位图。
   * 服务端按单周查询：week 缺省取当前周（由 currentTermCalendar 的
   * beginDay 推算），星期不限（weekDayList=[]，与页面默认一致），分页拉全。
   */
  static async fetchClassrooms(
    week?: number,
    skipSessionCheck = false
  ): Promise<EmptyClassroom[]> {
    if (!skipSessionCheck) {
      await this.ensureAuthenticated();
    }
    await this.ensureApiSessionForDiag();
    const termInfo = await this.fetchCurrentTermCalendar();
    const queryWeek =
      week && Number.isFinite(week) && week >= 1
        ? Math.floor(week)
        : termInfo.termStartDate
          ? currentWeekNumber(termInfo.termStartDate)
          : 1;
    const url = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.classroomUsageReportApi}`;
    const pageSize = 500;
    const maxPages = 30;
    let pageTotal: number | undefined;
    const fetchPage = async (pageNum: number): Promise<EmptyClassroom[]> => {
      const res = await this.postWithApiSessionRetry(url, {
        pageNum_: pageNum,
        pageSize_: pageSize,
        calendarId: termInfo.calendarId,
        campus: '',
        towerCode: '',
        weekAt: String(queryWeek),
        weekDayList: [],
        timeStart: '',
        timeEnd: '',
        conditionValue: '',
      });
      recordSyncDiag(
        'fetch-教室',
        `POST ${url} week=${queryWeek} page=${pageNum} -> status=${res.status} ${describeSyncPayload(res.data, res.status)}`
      );
      if (res.status !== 200) {
        const serverMsg = extractServerErrorMessage(res.data);
        throw new Error(
          `教室接口返回异常状态码 (${res.status})${serverMsg ? `：${serverMsg}` : ''}`
        );
      }
      return parser.parseClassrooms(res.data);
    };
    try {
      // 先拉第 1 页拿到总数，其余页并行（并发 4）——旧版 200/页串行逐页等。
      const first = await fetchPage(1);
      pageTotal = first.find((c) => typeof c.pageTotal === 'number')?.pageTotal;
      const pages: EmptyClassroom[][] = [first];
      if (first.length >= pageSize && (pageTotal === undefined || first.length < pageTotal)) {
        const totalPages = Math.min(
          maxPages,
          pageTotal !== undefined ? Math.ceil(pageTotal / pageSize) : maxPages
        );
        const rest: number[] = [];
        for (let p = 2; p <= totalPages; p++) rest.push(p);
        const results = new Map<number, EmptyClassroom[]>();
        let cursor = 0;
        const worker = async () => {
          while (cursor < rest.length) {
            const p = rest[cursor++];
            // 总数未知时，任一页返回不满页即视为末页，后续页不再拉。
            if (pageTotal === undefined && [...results.values()].some((r) => r.length < pageSize)) return;
            results.set(p, await fetchPage(p));
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, rest.length) }, worker));
        for (const p of rest) {
          const rooms = results.get(p);
          if (!rooms) break;
          pages.push(rooms);
          if (rooms.length < pageSize) break;
        }
      }
      const classrooms = pages.flat();
      recordSyncDiag(
        'parse-教室',
        `week=${queryWeek} classrooms=${classrooms.length} total=${pageTotal ?? '未知'}`
      );
      return classrooms;
    } catch (err) {
      recordSyncDiag('fetch-教室', `失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * 登录后自动抓取课表、考试与成绩并写入对应 store
   * 同步前先轻量校验已存会话；失效时清空旧会话并自动重登；无有效会话时不发三模块请求。
   */
  static async syncAllAfterLogin(
    options: { skipSessionCheck?: boolean } = {}
  ): Promise<CampusSyncResult> {
    if (!options.skipSessionCheck) {
      const authRes = await CasLoginService.ensureValidSession();
      if (authRes.status !== 'success') {
        return {
          scheduleCount: 0,
          examsCount: 0,
          gradesCount: 0,
          errors: [authRes.message],
          authStatus: authRes.status,
        };
      }
    }

    const [{ useScheduleStore }, { useGradesStore }, { useCampusServiceStore }] =
      await Promise.all([
        import('@/stores/schedule'),
        import('@/stores/grades'),
        import('@/stores/campusService'),
      ]);

    const scheduleStore = useScheduleStore();
    const gradesStore = useGradesStore();
    const campusStore = useCampusServiceStore();

    const result: CampusSyncResult = {
      scheduleCount: 0,
      examsCount: 0,
      gradesCount: 0,
      errors: [],
      authStatus: 'success',
    };

    const [scheduleRes, examsRes, gradesRes] = await Promise.allSettled([
      this.fetchSchedule(undefined, true),
      this.fetchExams(undefined, true),
      this.fetchGrades(true),
    ]);

    if (scheduleRes.status === 'fulfilled') {
      await scheduleStore.applyParsedSchedule(scheduleRes.value);
      result.scheduleCount = scheduleRes.value.courses.length;
    } else {
      const msg = formatSyncError('课表', scheduleRes.reason);
      scheduleStore.error = msg;
      result.errors.push(msg);
    }

    if (examsRes.status === 'fulfilled') {
      await campusStore.saveExams(examsRes.value);
      result.examsCount = examsRes.value.length;
    } else {
      const msg = formatSyncError('考试', examsRes.reason);
      campusStore.examsError = msg;
      result.errors.push(msg);
    }

    if (gradesRes.status === 'fulfilled') {
      await gradesStore.applyParsedGrades(
        gradesRes.value.grades,
        gradesRes.value.reportSummary
      );
      result.gradesCount = gradesRes.value.grades.length;
    } else {
      const msg = formatSyncError('成绩', gradesRes.reason);
      gradesStore.error = msg;
      result.errors.push(msg);
    }

    recordSyncDiag(
      'sync',
      `结果：课表=${result.scheduleCount}条 考试=${result.examsCount}项 成绩=${result.gradesCount}条 errors=[${result.errors.join(' | ') || '无'}]`
    );
    // 课表刷新后 Look 课程映射失效（下次打开详情重新映射）；
    // 同步顺带刷新真实姓名/院系（getSessionUser 已在同步中调用）。
    if (scheduleRes.status === 'fulfilled') {
      try {
        const { LookReplayService } = await import('./lookReplay');
        LookReplayService.invalidateCaches();
      } catch {
        /* 缓存失效失败不阻断同步结果 */
      }
    }
    try {
      const { useAuthStore } = await import('@/stores/auth');
      const authStore = useAuthStore();
      if (authStore.needsProfileRefresh()) {
        await authStore.refreshProfile();
      }
    } catch {
      /* 资料刷新失败不阻断同步结果 */
    }
    // B 块：同步中途重建会话时撞上验证码/二次认证——把该状态带回 TabsPage，
    // 由它提示验证码/二次认证，而不是只当作一条模块失败。
    for (const settled of [scheduleRes, examsRes, gradesRes]) {
      if (settled.status === 'rejected') {
        const authStatus = (settled.reason as { authStatus?: string } | null)?.authStatus;
        if (authStatus === 'needs_captcha' || authStatus === 'needs_mfa') {
          result.authStatus = authStatus;
          break;
        }
      }
    }
    return result;
  }
}
