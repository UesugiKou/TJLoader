import { BaseCampusParser } from './base';
import {
  extractAttr,
  extractHtmlSelects,
  extractHtmlTables,
  stripHtmlTags,
} from './htmlHelper';
import {
  TONGJI_SECTION_TIMES,
  TONGJI_ALL_SECTIONS,
  TONGJI_MAX_SECTION,
} from '@/utils/calendar';
import type {
  Course,
  Grade,
  GradeSummary,
  GradesReportSummary,
  GradesTermSummary,
  ExamSchedule,
  EmptyClassroom,
  SelectedCourseEntry,
  SelectedCourseTimeSlot,
  ScheduleTermOption,
  ParsedScheduleResult,
} from '@/types/campus';

/**
 * 同济大学 1.tongji.edu.cn 教务系统参考端点常量
 *
 * 说明：
 * - 门户工作台入口 (`/workbench`) 及四功能页面驼峰路由
 *   (`/GraduateStudentTimeTable`、`/oldStysteMyGrades`、`/StuExamEnquiries`、`/classroomUsageReport`)
 *   已由 docs/tongji-portals-functions.md 实测确认；
 * - 以下标注 [UNVERIFIED] 的 JSON 微服务路径与 `{ code, message, data }` 字段猜测
 *   尚未在抓包中核实（四功能页实际为 Vue SPA，数据由 /api/ JSON 接口返回），继续保留 [UNVERIFIED] 标记。
 *   课表接口已于 2026-11-30 由前端 JS 包逆向确认（见下方 currentTermCalendarApi 等）。
 */
export const TONGJI1_ENDPOINTS = {
  baseUrl: 'https://1.tongji.edu.cn',
  /** 已由功能调研确认：教学管理信息系统工作台入口 (docs/tongji-portals-functions.md) */
  workbench: '/workbench',
  /** 个人课表页（Vue SPA 空壳，仅作回退；真实数据走 studentTimetableApi/graduateTimetableApi） */
  timetablePage: '/GraduateStudentTimeTable',
  /** 已由功能调研确认：选课网我的成绩服务端渲染页面 */
  gradesPage: '/oldStysteMyGrades',
  /** 已由功能调研确认：我的考试服务端渲染页面 */
  examsPage: '/StuExamEnquiries',
  /**
   * 教室使用情况报表页（Vue SPA 路由，返回约 1104 字节空壳，HTML 解析恒 0 条；
   * 真实数据走下方 classroomUsageReportApi，2026-12-12 由前端 bundle 逆向确认）。
   */
  classroomReportPage: '/classroomUsageReport',
  /**
   * 教室使用情况报表：POST {pageNum_, pageSize_, calendarId, campus, towerCode,
   * weekAt, weekDayList, timeStart, timeEnd, conditionValue}，
   * 返回 {code:200, data:{list:[{calendarName, classroomName, towerName,
   * campusI18n, weekAt, weekDayStr, timeBit}], total_}}。
   * timeBit 为占用位图：第 sec 节占用 ⇔ bit (sec-1) 为 1（页面橙色高亮，
   * EduTable 以 columnIndex 匹配 cellFillingList，节次列自第 6 列起）。
   */
  classroomUsageReportApi:
    '/api/baseresservice/classroomOccupation/classroomUsageReportCountQuery',
  /**
   * 1.tongji.edu.cn Vue SPA 的 JSON 数据接口（2026-11-30 由前端 JS 包逆向确认）。
   * 课表页 /GraduateStudentTimeTable 本身只是约 1096 字节的 SPA 空壳（<div id=app> + app.js），
   * 不含任何服务端渲染表格；真实课表数据由以下接口返回，响应为 {code:200, data:[{timeTableList:[...]}]}，
   * data 经 JSON.stringify/parse 深拷贝后由 getTimeTableData 渲染（无需额外解密；m() 即 JSON.stringify）。
   */
  /** 当前学期日历：GET，返回 {code, data:{schoolCalendar:{id}}} */
  currentTermCalendarApi: '/api/baseresservice/schoolCalendar/currentTermCalendar',
  /**
   * 全部学期日历列表：GET，返回 {code, data:[{id, currentTermFlag, ...}]}。
   * 2026-12-09 真凭证探针验证：200、66 项，currentTermFlag 项 id 与
   * currentTermCalendar 的 schoolCalendar.id 一致；名称/起始日字段名未逐项记录，
   * 解析层（utils/termOptions）多别名防御。历史学期课表按 calendarId 拉取。
   */
  schoolCalendarListApi: '/api/baseresservice/schoolCalendar/list',
  /** 本科生课表：GET ?calendarId=<id>（studentCode 为可选加密学号，省略时服务端按会话识别本人） */
  studentTimetableApi: '/api/electionservice/reportManagement/findStudentTimetab',
  /** 研究生课表：GET ?calendarId=<id>&studentCode=<加密学号>，返回 {code, data:{list, timeTables}} */
  graduateTimetableApi: '/api/electionservice/reportManagement/findSchoolTimetab2',
  /**
   * 1 系统 API 会话：GET /api/sessionservice/session/getSessionUser（无请求体，凭 CAS/IAM 会话 Cookie 识别本人），
   * 返回 {code:200, data:{sessionid, uid, user, aesKey, aesIv, ...}}。
   * sessionid 是 /api/ 请求的 X-Token 请求头值；没有它 /api/ 接口返回 401。
   */
  sessionUserApi: '/api/sessionservice/session/getSessionUser',
  /**
   * 1 系统 SSO 登录入口：GET 后 302 到 IAM OAuth2 授权（client_id=SYS20230001），
   * IAM 凭已有会话发授权码回跳本接口，1 系统据此下发自有会话 Cookie。
   * getSessionUser 401 时走这里重建 1 系统会话（登录时也会先走一次，见 CasLoginService）。
   */
  ssoLoginInApi: '/api/ssoservice/system/loginIn',
  /**
   * 对应调研确认菜单：我的选课 → 个人课表（微服务名 electionservice 来自公开社区参考）；
   * [UNVERIFIED] 具体接口路径与实际响应内层字段未在调研中抓包，仍需登录后核验
   */
  studentTimetable: '/api/electionservice/reportManagement/findStudentTimetab',
  /**
   * 对应调研确认菜单：我的选课 → 专业课表（微服务名 arrangementservice 来自公开参考）；
   * [UNVERIFIED] 实际响应内层字段未在调研中抓包，仍需登录后核验
   */
  majorTimetable: '/api/arrangementservice/timetable/major',
  /**
   * 对应调研确认菜单：我的成绩 → 选课网我的成绩。
   * 2026-12-09 离线调查（前端 JS 包逐行核对，chunk 581/665）：用户在网站上看到详细成绩的
   * 页面是 /oldStysteMyGrades，它用 GET getMyGrades（见 studentGradesReal），一次返回全部学期；
   * listMyScorePage 属于另一页面 /myScoreQuery（菜单“成绩查询”），前端请求构造与实调完全一致
   * （condition 仅 calendarId；“全部”传 null），实调当前学期与全部两种取值均 0 条，
   * 故 calendarId 假设已证伪——该接口后端对该用户确实无行，与 getMyGrades 数据范围不同。
   * 成绩同步以 getMyGrades 为唯一事实源；listMyScorePage 仅作登录实调交叉核对时用。
   * - 列表 POST /api/scoremanagementservice/studentScoreQuery/listMyScorePage，
   *   体 {pageNum_, pageSize_, condition:{calendarId}}，响应 {code:200, data:{list, total}}；
   *   行字段含 courseName / courseCode / newCourseCode / credit / totalMarkScore /
   *   isPass / calendar / calendarId。
   * - 汇总 GET /api/scoremanagementservice/studentScoreQuery/countStudentScore（按学期数组）。
   * - 旧猜测 GET findMyScore 已证伪（返回 500），不得再用。
   */
  studentGrades: '/api/scoremanagementservice/studentScoreQuery/listMyScorePage',
  /**
   * 选课网我的成绩的真实接口（2026-12-09 离线调查，chunk 581）：
   * GET /api/scoremanagementservice/scoreGrades/getMyGrades?studentId=<uid>，无分页、无 calendarId，
   * 一次返回全部学期：{code:200, data:{term:[{termName, averagePoint, creditInfo:[...]}],
   * totalGradePoint, actualCredit, failingCredits, failingCourseCount}}；
   * 行字段：newCourseCode / courseCode / courseName / courseLabName（或 courseTypeI18n）/
   * scoreEaxmTypeI18n / credit / gradePoint / score / isPass（或 isPassName）/ updateTime。
   * uid 取自 getSessionUser 返回的 uid（TongjiApiSession.getUid()）。
   * 同服务另有 queryMyGrades（/myGrades 页用），JS 层面除调用页外无可见区别，需登录实调比较。
   */
  studentGradesReal: '/api/scoremanagementservice/scoreGrades/getMyGrades',
  /**
   * 特殊分类字典（2026-12-16 前端 chunk 580 逆向确认，/myGrades 页）：
   * GET /api/scoremanagementservice/studentScoreBk/queryCourseTag?studentId=<uid>，
   * 返回有序数组 [{id, shortName, ...}]；成绩行 courseLabName 形态为
   * 「方向名[代码,代码…]」，官网按 id 匹配字典、序号=数组下标+1 显示圈号，
   * 图例即字典 shortName 顺序。代码与序号不直等（实测 41/121/124 等），必须查字典。
   */
  courseTag: '/api/scoremanagementservice/studentScoreBk/queryCourseTag',
  /** 成绩汇总统计（GET，无请求体；返回按学期分组的学分/门数数组）。 */
  studentGradesStats: '/api/scoremanagementservice/studentScoreQuery/countStudentScore',
  /**
   * 对应调研确认菜单：我的考试 → 我的考试。
   * 已核验（2026-12-09，前端 JS 包 chunk 519 逆向确认；真凭证实调待后续验证）：
   * - 列表 POST /api/electionservice/undergraduateExamQuery/getStudentListPage，
   *   体 {pageNum_, pageSize_, condition:{calendarId, examSituation, examType}}（examType 1=期末考试，2=重考），
   *   响应 {code:200, data:{data:{list, total_}, switchRrmark}}（注意双层 data 嵌套）；
   *   行字段含 courseName / newTeachingClassCode / teachingClassCode / examTime /
   *   examSite / examSituation(1正常/2缓考/3无资格/4免试) / examType / remark / calendarIdI18n。
   * - 旧猜测 GET /api/arrangementservice/exam/findStudentExam 已证伪（返回 500），不得再用。
   */
  studentExams: '/api/electionservice/undergraduateExamQuery/getStudentListPage',
  /**
   * 对应调研确认菜单：资源管理 → 教室使用情况报表；
   * [UNVERIFIED] 1.tongji.edu.cn 内部接口路径与返回字段未在调研中抓包，仍需登录后核验；
   * 对应同济开放平台公开端点为:
   * - /v1/rt/onetongji/classroom/get_classroom_by_tower
   * - /v1/rt/onetongji/classroom/get_timetable_by_classroom
   */
  emptyClassrooms: '/api/baseresservice/classroom/findFreeClassroom',
} as const;

/**
 * 修正说明（2026-11-25）：经 1.tongji.edu.cn 课表与教室报表实测核对，实际节次为 1-11 节（非 1-12 节）。
 */
const ALL_SECTIONS: number[] = [...TONGJI_ALL_SECTIONS];

const CHINESE_GRADE_POINT_MAP: Record<string, { point: number; passed: boolean }> = {
  优: { point: 5.0, passed: true },
  优秀: { point: 5.0, passed: true },
  'A+': { point: 5.0, passed: true },
  A: { point: 5.0, passed: true },
  良: { point: 4.0, passed: true },
  良好: { point: 4.0, passed: true },
  B: { point: 4.0, passed: true },
  中: { point: 3.0, passed: true },
  中等: { point: 3.0, passed: true },
  C: { point: 3.0, passed: true },
  及格: { point: 2.0, passed: true },
  合格: { point: 2.0, passed: true },
  通过: { point: 2.0, passed: true },
  P: { point: 2.0, passed: true },
  D: { point: 2.0, passed: true },
  不及格: { point: 0, passed: false },
  不合格: { point: 0, passed: false },
  不通过: { point: 0, passed: false },
  NP: { point: 0, passed: false },
  F: { point: 0, passed: false },
};

/**
 * 同济大学新版教务系统 (1.tongji.edu.cn) 解析器
 *
 * 架构原则：
 * 1. 仅解析端侧直连拿到的服务端表格采集结构 / JSON 响应，零第三方服务端依赖。
 * 2. 优先识别 1.tongji.edu.cn 实测确认的四类页面表格结构（课表 weekGrid/selectedCourses、
 *    成绩 summary/termGroups、考试合并文本与非考试考核项、教室报表 1-11 节高亮格），
 *    同时兼容此前假设的 [UNVERIFIED] JSON 信封 `{ code, message, data }`。
 * 3. 对仍未抓包验证的 JSON 接口路径与字段名继续保留 [UNVERIFIED] 标注。
 */
export class Tongji1SystemParser extends BaseCampusParser {
  readonly id = 'tongji-1-parser';
  readonly name = '同济教务系统解析器 (1.tongji.edu.cn)';
  readonly version = '0.2.0';
  override readonly description =
    '面向 1.tongji.edu.cn 教务系统服务端表格与 JSON 响应的端侧解析器，支持课表/成绩/考试/教室报表解析与会话过期检测。';

  /**
   * 判断原始响应是否为 HTML 文档
   */
  private isHtmlDocument(rawData: unknown): rawData is string {
    if (typeof rawData !== 'string') return false;
    const trimmed = rawData.trim();
    return trimmed.startsWith('<') && (/<(html|body|table|select|form|div|title|!doctype)\b/i.test(trimmed));
  }

  /**
   * 检测 HTML 是否为 CAS 统一身份认证重定向登录页
   */
  private assertNotCasLoginHtml(html: string): void {
    if (
      html.includes('iam.tongji.edu.cn') ||
      html.includes('ids.tongji.edu.cn') ||
      html.includes('统一身份认证') ||
      html.includes('/nidp/app/login')
    ) {
      throw new Error('教务系统会话已失效，返回了 CAS 登录页，请重新登录后重试。');
    }
  }

  /**
   * 统一解包 1.tongji.edu.cn 响应，检测未登录/会话过期及非法载荷
   */
  private unwrapEnvelope(rawData: string | object | null | undefined): any {
    if (rawData === null || rawData === undefined) {
      return null;
    }

    if (typeof rawData === 'string') {
      const trimmed = rawData.trim();
      if (!trimmed) {
        return null;
      }

      // 检测是否被教务网关重定向回统一身份认证 HTML 登录页（调研确认新站 iam.tongji.edu.cn，同时兼容旧站 ids.tongji.edu.cn）
      if (trimmed.startsWith('<')) {
        this.assertNotCasLoginHtml(trimmed);
      }

      const parsed = this.safeJsonParse<any>(trimmed);
      if (parsed === null) {
        throw new Error('1.tongji.edu.cn 响应格式异常：无法解析为有效 JSON 数据。');
      }
      return this.inspectEnvelopeObject(parsed);
    }

    if (typeof rawData === 'object') {
      return this.inspectEnvelopeObject(rawData);
    }

    throw new Error('不支持的教务数据输入类型。');
  }

  /**
   * 检查 JSON 信封中的业务状态码与会话错误消息
   * [UNVERIFIED] 公开观察：1.tongji.edu.cn 未登录时常返回 {"message":"sessionid is not exist."} 或非 200 code
   */
  private inspectEnvelopeObject(obj: any): any {
    if (!obj || typeof obj !== 'object') {
      return null;
    }

    const msg = typeof obj.message === 'string'
      ? obj.message
      : typeof obj.msg === 'string'
        ? obj.msg
        : '';
    const lowerMsg = msg.toLowerCase();

    if (
      lowerMsg.includes('sessionid is not exist') ||
      lowerMsg.includes('session expired') ||
      lowerMsg.includes('unauthorized') ||
      msg.includes('未登录') ||
      msg.includes('会话过期') ||
      msg.includes('登录已过期')
    ) {
      throw new Error(`教务系统会话已过期或未登录（${msg || 'session invalid'}），请重新登录后同步。`);
    }

    if ('code' in obj && obj.code !== undefined && obj.code !== null) {
      const codeStr = String(obj.code);
      if (codeStr === '401' || codeStr === '403') {
        throw new Error(`教务接口拒绝访问 (HTTP/Biz ${codeStr})：${msg || '请检查登录状态'}`);
      }
      if (codeStr !== '200' && codeStr !== '0' && codeStr.toLowerCase() !== 'ok' && codeStr.toLowerCase() !== 'success') {
        throw new Error(`教务接口返回业务异常 (code=${codeStr})：${msg || '未知错误'}`);
      }
    }

    return 'data' in obj ? obj.data : obj;
  }

  /**
   * 从各种常见列表容器字段中提取数组
   */
  private extractArray(payload: any, candidateKeys: string[]): any[] {
    if (!payload) return [];
    if (Array.isArray(payload)) return payload;
    if (typeof payload !== 'object') return [];

    for (const key of candidateKeys) {
      if (Array.isArray(payload[key])) {
        return payload[key];
      }
    }
    return [];
  }

  /**
   * 限制节次到已确认的 1-11 节有效范围
   */
  private clampSection(sec: number): number {
    if (!Number.isFinite(sec)) return 1;
    return Math.min(TONGJI_MAX_SECTION, Math.max(1, Math.floor(sec)));
  }

  /**
   * 在括号外部按逗号/分号拆分字符串（避免把 "[1-4, 16]" 或 "[1,3,5,7,9]" 内部的逗号错误拆断）
   */
  private splitOutsideBrackets(raw: string): string[] {
    const parts: string[] = [];
    let current = '';
    let bracketDepth = 0;

    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '[' || ch === '【') {
        bracketDepth++;
        current += ch;
      } else if (ch === ']' || ch === '】') {
        bracketDepth = Math.max(0, bracketDepth - 1);
        current += ch;
      } else if ((ch === ',' || ch === '，' || ch === ';' || ch === '；') && bracketDepth === 0) {
        const trimmed = current.trim();
        if (trimmed) parts.push(trimmed);
        current = '';
      } else {
        current += ch;
      }
    }

    const tail = current.trim();
    if (tail) parts.push(tail);
    return parts;
  }

  /**
   * 解析节次范围文本，支持 "1-2节"、"3-4节"、"9-11节"、"11节" 等格式（1-11 节）
   */
  public parseSectionRange(raw: unknown): { startSection: number; endSection: number } | null {
    if (typeof raw !== 'string') return null;
    const text = this.cleanText(raw);
    if (!text) return null;

    const rangeMatch = text.match(/(\d+)\s*[-~至]\s*(\d+)/);
    if (rangeMatch) {
      const start = this.clampSection(parseInt(rangeMatch[1], 10));
      const end = Math.max(start, this.clampSection(parseInt(rangeMatch[2], 10)));
      return { startSection: start, endSection: end };
    }

    const singleMatch = text.match(/(\d+)/);
    if (singleMatch) {
      const sec = this.clampSection(parseInt(singleMatch[1], 10));
      return { startSection: sec, endSection: sec };
    }

    return null;
  }

  /**
   * 防御性解析周次字段：
   * 支持数字数组、"[1-8]"、"[2-16双]"、"[1-4,16]"、"[1-4, 16]"、"[1,3,5,7,9]"、"[16]"、
   * "1-8,10-16"、"1-15(单)"、"2-16(双)"、"第1-16周" 等格式；
   * 另兼容 2026-12-16 单双周问题排查时补的变体：位掩码串（"101010..."，
   * 第 i 位为 1 表示第 i+1 周上课，教务系统常见编码，旧逻辑解析失败后
   * 回退 1-16 全部周，单双周课因此每周都出现）、en/em dash 与全角数字、
   * 整体单/双后缀（"1-8,10-16(单)" 的单作用于全部段）、"单周1-16" 前缀。
   */
  public parseWeeksExpression(raw: unknown): number[] {
    if (Array.isArray(raw)) {
      const nums = raw
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 30);
      return Array.from(new Set(nums)).sort((a, b) => a - b);
    }

    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 30) {
      return [raw];
    }

    if (typeof raw !== 'string' || !raw.trim()) {
      return [];
    }

    // 位掩码串：纯 0/1 且长度 >= 8（如单周课 "1010101010101010"）。
    // 必须在通用解析前拦截，否则会被当成单个大数字丢弃并回退全部周。
    const compact = raw.replace(/[\s\[\]【】]/g, '');
    if (/^[01]{8,30}$/.test(compact) && compact.includes('1')) {
      const weeks: number[] = [];
      for (let i = 0; i < compact.length; i++) {
        if (compact[i] === '1') weeks.push(i + 1);
      }
      return weeks;
    }

    const cleaned = this.cleanText(raw)
      .replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10))
      .replace(/[\[\]【】]/g, '')
      .replace(/第/g, '')
      .replace(/周/g, '')
      .replace(/[，、；;]/g, ',')
      .replace(/[–—－]/g, '-');

    // 整体单/双标记：如 "1-8,10-16(单)"、"单1-16"、"(双)2-16"，
    // 且各段自身没有单/双标记时，作用于全部段。
    const segments = cleaned.split(',').map((s) => s.trim()).filter(Boolean);
    const segHasParity = segments.map(
      (s) => s.includes('单') || s.includes('双') || /\b(odd|even)\b/i.test(s)
    );
    const globalOdd =
      !segHasParity.every(Boolean) &&
      (/(^|[(（])单([)）]|$)/.test(cleaned) || /单\s*$/.test(cleaned) || /^单/.test(cleaned));
    const globalEven =
      !segHasParity.every(Boolean) &&
      (/(^|[(（])双([)）]|$)/.test(cleaned) || /双\s*$/.test(cleaned) || /^双/.test(cleaned));

    const result = new Set<number>();

    segments.forEach((seg, idx) => {
      let isOdd = seg.includes('单') || /\bodd\b/i.test(seg);
      let isEven = seg.includes('双') || /\beven\b/i.test(seg);
      if (!segHasParity[idx]) {
        if (globalOdd && !globalEven) isOdd = true;
        if (globalEven && !globalOdd) isEven = true;
      }
      // 同段同时含单和双（如 "1-16单/双"）视为每周都上，不做奇偶过滤
      if (isOdd && isEven) {
        isOdd = false;
        isEven = false;
      }
      const rangeMatch = seg.match(/(\d+)\s*[-~至]\s*(\d+)/);

      if (rangeMatch) {
        const start = Math.max(1, parseInt(rangeMatch[1], 10));
        const end = Math.min(30, parseInt(rangeMatch[2], 10));
        for (let w = start; w <= end; w++) {
          if (isOdd && w % 2 === 0) continue;
          if (isEven && w % 2 !== 0) continue;
          result.add(w);
        }
      } else {
        const singleMatch = seg.match(/(\d+)/);
        if (singleMatch) {
          const w = parseInt(singleMatch[1], 10);
          if (w >= 1 && w <= 30) result.add(w);
        }
      }
    });

    return Array.from(result).sort((a, b) => a - b);
  }

  /**
   * 独立单双周标记字段（部分教务接口 weeks 只给范围、单双另字段）：
   * 识别 slot/item 上的 weekType/oddEven/dsz/singleDouble/parity 等，
   * 值可为 单/双/odd/even/1（单）/2（双）。返回 'odd' | 'even' | null。
   */
  public parseParityFlag(...sources: Array<Record<string, unknown> | null | undefined>): 'odd' | 'even' | null {
    const keys = ['weekType', 'oddEven', 'dsz', 'singleDouble', 'parity', 'weekParity', 'isOddWeek'];
    for (const src of sources) {
      if (!src || typeof src !== 'object') continue;
      for (const key of keys) {
        const v = src[key];
        if (v === undefined || v === null || v === '') continue;
        const s = String(v).trim().toLowerCase();
        if (s.includes('单') || s === 'odd' || s === '1' || s === 'true') return 'odd';
        if (s.includes('双') || s === 'even' || s === '2' || s === 'false') return 'even';
      }
    }
    return null;
  }

  /**
   * 解析已选课程列表 `time` 字段中逗号分隔的多段上课时间
   * 例如："星期一 5-6节 [5-8],星期一 5-6节 [1-4, 16]"
   */
  public parseSelectedCourseTime(timeRaw: unknown): SelectedCourseTimeSlot[] {
    if (typeof timeRaw !== 'string' || !timeRaw.trim()) {
      return [];
    }

    const segments = this.splitOutsideBrackets(this.cleanText(timeRaw));
    const slots: SelectedCourseTimeSlot[] = [];

    for (const seg of segments) {
      const dayMatch = seg.match(/(星期[一二三四五六日天]|周[一二三四五六日天])/);
      const secMatch = seg.match(/(\d+(?:\s*[-~至]\s*\d+)?)\s*节/);
      const weekMatch = seg.match(/[\[【][^\]】]+[\]】]/);

      const dayOfWeek = dayMatch ? this.normalizeDayOfWeek(dayMatch[1]) : 1;
      const sec = secMatch
        ? this.parseSectionRange(secMatch[1]) ?? { startSection: 1, endSection: 2 }
        : { startSection: 1, endSection: 2 };
      const weeks = weekMatch ? this.parseWeeksExpression(weekMatch[0]) : [];

      slots.push({
        dayOfWeek,
        startSection: sec.startSection,
        endSection: sec.endSection,
        weeks,
        rawText: seg,
      });
    }

    return slots;
  }

  /**
   * 解析个人课表下方“已选课程”表格数据
   */
  public parseSelectedCourses(rawData: string | object): SelectedCourseEntry[] {
    const payload = this.unwrapEnvelope(rawData);
    if (!payload) return [];

    let rawRows: any[] = [];
    if (Array.isArray(payload)) {
      rawRows = payload;
    } else if (typeof payload === 'object') {
      const timetableObj =
        payload.timetable && typeof payload.timetable === 'object' ? payload.timetable : payload;
      if (Array.isArray(timetableObj.selectedCourses)) {
        rawRows = timetableObj.selectedCourses;
      }
    }

    const result: SelectedCourseEntry[] = [];
    for (const row of rawRows) {
      if (!row || typeof row !== 'object') continue;
      const location = this.cleanText(row.location ?? '') || '未定地点';
      const creditsNum = Number(row.credits ?? row.credit ?? 0);

      result.push({
        newCourseNumber: this.cleanText(row.newCourseNumber ?? '') || undefined,
        courseNumber: this.cleanText(row.courseNumber ?? row.courseCode ?? ''),
        courseName: this.cleanText(row.courseName ?? '') || '未命名课程',
        requiredOrElective: this.cleanText(row.requiredOrElective ?? '') || undefined,
        studyCategory: this.cleanText(row.studyCategory ?? '') || undefined,
        examOrCheck: this.cleanText(row.examOrCheck ?? '') || undefined,
        credits: Number.isFinite(creditsNum) ? creditsNum : 0,
        teacher: this.cleanText(row.teacher ?? '') || '待定教师',
        timeSlots: this.parseSelectedCourseTime(row.time),
        location,
        notes: this.cleanText(row.notes ?? '') || undefined,
        campus: this.normalizeCampus(row.campus, location),
      });
    }

    return result;
  }

  /**
   * 规范化同济校区名称
   */
  private normalizeCampus(campusRaw?: unknown, locationHint?: string): string {
    const raw = this.cleanText(String(campusRaw ?? ''));
    const combined = `${raw} ${locationHint || ''}`;
    if (combined.includes('嘉定')) return '嘉定校区';
    if (combined.includes('四平')) return '四平路校区';
    if (combined.includes('沪西')) return '沪西校区';
    if (combined.includes('沪北')) return '沪北校区';
    return raw || '四平路校区';
  }

  /**
   * 从地点候选字段里挑第一个像地点的文本：roomIdI18n 等字段偶发返回纯数字
   * 教室 id（如 50002150002），当作地点会显示成一串数字、进日历还会被
   * 解析成电话号码，跳过纯数字长串继续找下一个候选。
   */
  private pickLocationText(...candidates: unknown[]): string {
    for (const candidate of candidates) {
      const text = this.cleanText(candidate ?? '');
      if (!text) continue;
      const digits = text.replace(/\D/g, '');
      if (digits.length >= 6 && /^\+?[\d\s-]+$/.test(text)) continue;
      return text;
    }
    return '未定地点';
  }

  /**
   * 规范化开课学期字符串（例如 "2025-2026学年第一学期" / "2024-2025学年第2学期" -> "2025-2026-1"）
   */
  public normalizeTerm(termRaw: unknown): string {
    const text = this.cleanText(String(termRaw ?? ''));
    if (!text) return '未知学期';

    const standardMatch = text.match(/(\d{4})\s*-\s*(\d{4})\s*-\s*([123])/);
    if (standardMatch) {
      return `${standardMatch[1]}-${standardMatch[2]}-${standardMatch[3]}`;
    }

    const cnMatch = text.match(/(\d{4})\s*-\s*(\d{4}).*?第?([一二三123])学期/);
    if (cnMatch) {
      const termDigit =
        cnMatch[3] === '一' ? '1' : cnMatch[3] === '二' ? '2' : cnMatch[3] === '三' ? '3' : cnMatch[3];
      return `${cnMatch[1]}-${cnMatch[2]}-${termDigit}`;
    }

    // 季节学期表述：「2024-2025学年秋季学期」→ 第 1 学期，春季 → 第 2 学期，夏季 → 第 3 学期。
    const seasonMatch = text.match(/(\d{4})\s*-\s*(\d{4}).*?(秋|春|夏)(?:季)?学期/);
    if (seasonMatch) {
      const termDigit = seasonMatch[3] === '秋' ? '1' : seasonMatch[3] === '春' ? '2' : '3';
      return `${seasonMatch[1]}-${seasonMatch[2]}-${termDigit}`;
    }

    // 月份学期表述：「2024-2025年9月学期」→ 第 1 学期（9 月开学），2 月开学 → 第 2 学期，
    // 7-8 月暑期 → 第 3 学期。
    const monthMatch = text.match(/(\d{4})\s*-\s*(\d{4}).*?(\d{1,2})\s*月学期/);
    if (monthMatch) {
      const month = Number(monthMatch[3]);
      const termDigit = month === 7 || month === 8 ? '3' : month >= 9 || month === 1 ? '1' : '2';
      return `${monthMatch[1]}-${monthMatch[2]}-${termDigit}`;
    }

    return text;
  }

  /**
   * 解析成绩行的完整学期（学年 + 学期序数）。
   * getMyGrades 行内自带 term 字段只是学期序数（1/2），不含学年；若优先取它，
   * 不同学年的同学期会被合并成「1」「2」两组。完整学期在分组的 termName 里，
   * 故候选里优先取能归一化为 YYYY-YYYY-N 的值（分组继承值在最前），
   * 裸序数只作无完整信息时的兜底。
   */
  private resolveGradeTerm(item: any, inheritedTerm?: string): string {
    const candidates: unknown[] = [
      inheritedTerm,
      item?.calendarName,
      item?.termName,
      typeof item?.calendar === 'string' ? item.calendar : undefined,
      item?.xnxq,
      item?.semester,
      item?.term,
    ];
    let fallback = '';
    for (const candidate of candidates) {
      if (candidate == null || candidate === '') continue;
      const normalized = this.normalizeTerm(candidate);
      if (/^\d{4}-\d{4}-[123]$/.test(normalized)) return normalized;
      if (!fallback && normalized && normalized !== '未知学期') fallback = normalized;
    }
    return fallback || '未知学期';
  }

  /**
   * 将星期值（数字 1-7 或中文 "星期一"/"周一"）归一化为 1..7
   */
  private normalizeDayOfWeek(dayRaw: unknown): number {
    if (typeof dayRaw === 'number' && dayRaw >= 1 && dayRaw <= 7) {
      return Math.floor(dayRaw);
    }
    const text = this.cleanText(String(dayRaw ?? ''));
    const asNum = parseInt(text, 10);
    if (!isNaN(asNum) && asNum >= 1 && asNum <= 7) {
      return asNum;
    }
    const cnMap: Record<string, number> = {
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      日: 7,
      天: 7,
    };
    for (const [k, v] of Object.entries(cnMap)) {
      if (text.includes(k)) return v;
    }
    return 1;
  }

  /**
   * 解析教室报表星期字段（weekDayStr，如 "星期一" / "周一" / "1"）；
   * 无法识别返回 undefined（筛选时视为匹配，不误判为周一）。
   */
  private parseWeekDayValue(dayRaw: unknown): number | undefined {
    if (typeof dayRaw === 'number' && dayRaw >= 1 && dayRaw <= 7) {
      return Math.floor(dayRaw);
    }
    const text = this.cleanText(String(dayRaw ?? ''));
    if (!text) return undefined;
    const cnMap: Record<string, number> = {
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      日: 7,
      天: 7,
    };
    for (const [k, v] of Object.entries(cnMap)) {
      if (text.includes(k)) return v;
    }
    const asNum = parseInt(text, 10);
    if (!isNaN(asNum) && asNum >= 1 && asNum <= 7) {
      return asNum;
    }
    return undefined;
  }

  /**
   * 从 HTML <select> 提取学期选项列表
   */
  private extractTermOptionsFromHtml(html: string): {
    availableTerms: ScheduleTermOption[];
    currentTerm?: string;
  } {
    const selects = extractHtmlSelects(html);
    const termSelect =
      selects.find((s) => /(calendar|term|xnxq|semester)/i.test(`${s.id} ${s.name}`)) ||
      selects.find((s) => s.options.some((o) => /\d{4}\s*-\s*\d{4}/.test(o.label) || o.label.includes('学期')));

    if (!termSelect || termSelect.options.length === 0) {
      return { availableTerms: [] };
    }

    const availableTerms: ScheduleTermOption[] = [];
    const seen = new Set<string>();

    for (const opt of termSelect.options) {
      const term = this.normalizeTerm(opt.label || opt.value);
      if (!term || term === '未知学期' || seen.has(term)) continue;
      seen.add(term);
      availableTerms.push({
        term,
        label: opt.label || term,
        calendarId: opt.value || undefined,
        isCurrent: opt.selected,
      });
    }

    if (availableTerms.length > 0 && !availableTerms.some((t) => t.isCurrent)) {
      availableTerms[0].isCurrent = true;
    }

    const currentTerm = availableTerms.find((t) => t.isCurrent)?.term;
    return { availableTerms, currentTerm };
  }

  /**
   * 解析表头名称映射索引
   */
  private resolveHeaderIndexMap(headers: string[]): Record<string, number> {
    const map: Record<string, number> = {};
    headers.forEach((h, idx) => {
      const key = this.cleanText(h).replace(/\s+/g, '');
      if (key && map[key] === undefined) {
        map[key] = idx;
      }
    });
    return map;
  }

  private getCellTextByHeaders(
    row: { text: string }[],
    headerMap: Record<string, number>,
    candidates: string[]
  ): string {
    for (const key of candidates) {
      const idx = headerMap[key];
      if (idx !== undefined && row[idx]) {
        return this.cleanText(row[idx].text);
      }
    }
    return '';
  }

  /**
   * 解析 /GraduateStudentTimeTable 服务端渲染 HTML 页面
   */
  private parseTimetableHtml(html: string): ParsedScheduleResult {
    const { availableTerms, currentTerm } = this.extractTermOptionsFromHtml(html);
    const tables = extractHtmlTables(html);

    let selectedCourses: SelectedCourseEntry[] = [];
    const gridCourses: Course[] = [];

    // 1. 先解析下方“已选课程”表，便于后续补全学分/类别/校区/备注
    const selectedTable = tables.find((t) => {
      const headers = t.headers.length > 0 ? t.headers : t.rows[0]?.map((c) => c.text) || [];
      return headers.some((h) => h.includes('课程名称')) && headers.some((h) => h.includes('上课时间') || h.includes('课程序号'));
    });

    if (selectedTable && selectedTable.rows.length > 1) {
      const headers = selectedTable.headers.length > 0 ? selectedTable.headers : selectedTable.rows[0].map((c) => c.text);
      const headerMap = this.resolveHeaderIndexMap(headers);
      const dataRows = selectedTable.rows[0].every((c) => c.isHeader) || selectedTable.headers.length > 0
        ? selectedTable.rows.slice(1)
        : selectedTable.rows;

      for (const row of dataRows) {
        if (row.every((c) => c.isHeader)) continue;
        const courseName = this.getCellTextByHeaders(row, headerMap, ['课程名称']);
        if (!courseName) continue;
        const location = this.getCellTextByHeaders(row, headerMap, ['上课地点']) || '未定地点';
        const creditsNum = Number(this.getCellTextByHeaders(row, headerMap, ['学分']) || 0);
        const timeStr = this.getCellTextByHeaders(row, headerMap, ['上课时间']);

        selectedCourses.push({
          newCourseNumber: this.getCellTextByHeaders(row, headerMap, ['新课程序号']) || undefined,
          courseNumber: this.getCellTextByHeaders(row, headerMap, ['课程序号']),
          courseName,
          requiredOrElective: this.getCellTextByHeaders(row, headerMap, ['必/选修']) || undefined,
          studyCategory: this.getCellTextByHeaders(row, headerMap, ['修读类别']) || undefined,
          examOrCheck: this.getCellTextByHeaders(row, headerMap, ['考试/查']) || undefined,
          credits: Number.isFinite(creditsNum) ? creditsNum : 0,
          teacher: this.getCellTextByHeaders(row, headerMap, ['教师', '任课教师']) || '待定教师',
          timeSlots: this.parseSelectedCourseTime(timeStr),
          location,
          notes: this.getCellTextByHeaders(row, headerMap, ['备注']) || undefined,
          campus: this.normalizeCampus(this.getCellTextByHeaders(row, headerMap, ['校区']), location),
        });
      }
    }

    const metaByCode = new Map<string, SelectedCourseEntry>();
    const metaByName = new Map<string, SelectedCourseEntry>();
    for (const entry of selectedCourses) {
      if (entry.courseNumber) metaByCode.set(entry.courseNumber, entry);
      if (entry.courseName) metaByName.set(entry.courseName, entry);
    }

    // 2. 解析周课表网格表（列为周一至周日，行为第 1 至 11 节）
    const gridTable = tables.find((t) => {
      const headers = t.headers.length > 0 ? t.headers : t.rows[0]?.map((c) => c.text) || [];
      return headers.some((h) => /星期一|周一/.test(h)) && headers.some((h) => /星期五|周五/.test(h));
    });

    if (gridTable && gridTable.rows.length > 1) {
      const headerRow = gridTable.rows[0];
      const dayColMap = new Map<number, number>();
      headerRow.forEach((cell, colIdx) => {
        if (/(星期[一二三四五六日天]|周[一二三四五六日天])/.test(cell.text)) {
          dayColMap.set(colIdx, this.normalizeDayOfWeek(cell.text));
        }
      });

      const occupied: boolean[][] = [];
      const dataRows = gridTable.rows.slice(1);
      let seq = 0;

      for (let rIdx = 0; rIdx < dataRows.length; rIdx++) {
        const row = dataRows[rIdx];
        if (!occupied[rIdx]) occupied[rIdx] = [];

        let colCursor = 0;
        let rowSectionStart = rIdx + 1;

        for (let cIdx = 0; cIdx < row.length; cIdx++) {
          while (occupied[rIdx][colCursor]) colCursor++;
          const cell = row[cIdx];
          const rowspan = Math.max(1, parseInt(extractAttr(cell.attrs, 'rowspan') || '1', 10) || 1);
          const colspan = Math.max(1, parseInt(extractAttr(cell.attrs, 'colspan') || '1', 10) || 1);

          for (let dr = 0; dr < rowspan; dr++) {
            for (let dc = 0; dc < colspan; dc++) {
              if (!occupied[rIdx + dr]) occupied[rIdx + dr] = [];
              occupied[rIdx + dr][colCursor + dc] = true;
            }
          }

          if (colCursor === 0 && !dayColMap.has(0)) {
            const secMatch = cell.text.match(/(\d+)/);
            if (secMatch) {
              rowSectionStart = this.clampSection(parseInt(secMatch[1], 10));
            }
          }

          const dayOfWeek = dayColMap.get(colCursor);
          colCursor += colspan;

          if (!dayOfWeek) continue;
          const rawCellText = stripHtmlTags(
            cell.rawHtml.replace(/<hr\s*\/?>/gi, '\n---\n')
          );
          if (!rawCellText || rawCellText === '--') continue;

          const blocks = rawCellText
            .split(/\n---\n/)
            .map((b) => b.trim())
            .filter(Boolean);

          for (const block of blocks) {
            const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
            if (lines.length === 0) continue;

            const weekMatch = block.match(/[\[【][^\]】]+[\]】]/);
            const secRangeMatch = block.match(/(\d+(?:\s*[-~至]\s*\d+)?)\s*节/);
            const parsedSec = secRangeMatch ? this.parseSectionRange(secRangeMatch[1]) : null;
            const startSection = parsedSec ? parsedSec.startSection : this.clampSection(rowSectionStart);
            const endSection = parsedSec
              ? parsedSec.endSection
              : this.clampSection(startSection + rowspan - 1);

            const codeMatch = block.match(/\b([A-Z0-9]{4,12}(?:\.\d{1,3})?)\b/);
            const code = codeMatch?.[1];
            const firstLine = lines[0]
              .replace(/[\[【][^\]】]+[\]】]/g, '')
              .replace(/(\d+(?:\s*[-~至]\s*\d+)?)\s*节/g, '')
              .replace(/(星期[一二三四五六日天]|周[一二三四五六日天])/g, '')
              .trim();
            const name = firstLine || '未命名课程';
            const meta = (code && metaByCode.get(code)) || metaByName.get(name);

            const teacherLine = lines.find((l, i) => i > 0 && !l.includes('[') && !l.includes('节') && l.length <= 24);
            const locationLine = lines.find(
              (l, i) => i > 0 && l !== teacherLine && (l.includes('楼') || l.includes('馆') || l.includes('室') || l.includes('校区') || /\d{3}/.test(l))
            ) || lines[lines.length - 1];

            const parsedWeeks = weekMatch ? this.parseWeeksExpression(weekMatch[0]) : [];
            const weeks = parsedWeeks.length > 0 ? parsedWeeks : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
            const location = locationLine && locationLine !== name ? locationLine : meta?.location || '未定地点';
            const teacher = teacherLine || meta?.teacher || '待定教师';
            const campus = meta?.campus || this.normalizeCampus(undefined, location);

            seq++;
            gridCourses.push({
              id: `tj1-html-${currentTerm || 'cur'}-${code || seq}-d${dayOfWeek}-s${startSection}-${seq}`,
              name,
              code: code || meta?.courseNumber || undefined,
              location,
              campus,
              teacher,
              dayOfWeek,
              startSection,
              endSection,
              weeks,
              credits: meta && meta.credits > 0 ? meta.credits : undefined,
              category: meta?.requiredOrElective,
              color: this.generateCourseColor(name),
              remark: meta?.notes,
              startTime: TONGJI_SECTION_TIMES[startSection]?.start,
              endTime: TONGJI_SECTION_TIMES[endSection]?.end,
              term: currentTerm,
            });
          }
        }
      }
    }

    // 若网格表为空而“已选课程”表有排课时间段，回退展开 selectedCourses
    const courses =
      gridCourses.length > 0
        ? gridCourses
        : this.parseTimetableTable({ selectedCourses }, currentTerm);

    const coursesByTerm = currentTerm ? { [currentTerm]: courses } : undefined;
    return {
      term: currentTerm,
      availableTerms,
      courses,
      coursesByTerm,
      selectedCourses: selectedCourses.length > 0 ? selectedCourses : undefined,
    };
  }

  /**
   * 规范化可选学期选项列表（JSON/对象分支）
   */
  private extractTermOptionsFromPayload(payload: any, fallbackTerm?: string): ScheduleTermOption[] {
    const rawList = Array.isArray(payload?.availableTerms)
      ? payload.availableTerms
      : Array.isArray(payload?.terms)
        ? payload.terms
        : Array.isArray(payload?.calendars)
          ? payload.calendars
          : [];

    const options: ScheduleTermOption[] = [];
    const seen = new Set<string>();

    for (const item of rawList) {
      if (typeof item === 'string') {
        const term = this.normalizeTerm(item);
        if (term && term !== '未知学期' && !seen.has(term)) {
          seen.add(term);
          options.push({ term, label: item, isCurrent: term === fallbackTerm });
        }
      } else if (item && typeof item === 'object') {
        const rawLabel = this.cleanText(item.label ?? item.name ?? item.calendarName ?? item.termName ?? item.term ?? '');
        const term = this.normalizeTerm(item.term ?? rawLabel);
        if (term && term !== '未知学期' && !seen.has(term)) {
          seen.add(term);
          options.push({
            term,
            label: rawLabel || term,
            calendarId: this.cleanText(String(item.calendarId ?? item.value ?? item.id ?? '')) || undefined,
            isCurrent: Boolean(item.isCurrent ?? item.selected ?? (fallbackTerm && term === fallbackTerm)),
          });
        }
      }
    }

    if (fallbackTerm && fallbackTerm !== '未知学期' && !seen.has(fallbackTerm)) {
      options.unshift({ term: fallbackTerm, label: fallbackTerm, isCurrent: true });
    }

    return options;
  }

  /**
   * 解析 1.tongji.edu.cn 课表表格数据结构（weekGrid + selectedCourses）
   */
  private parseTimetableTable(timetableObj: any, term?: string): Course[] {
    const selectedEntries = Array.isArray(timetableObj.selectedCourses)
      ? this.parseSelectedCourses({ selectedCourses: timetableObj.selectedCourses })
      : [];

    const metaByCode = new Map<string, SelectedCourseEntry>();
    const metaByName = new Map<string, SelectedCourseEntry>();
    for (const entry of selectedEntries) {
      if (entry.courseNumber) metaByCode.set(entry.courseNumber, entry);
      if (entry.courseName) metaByName.set(entry.courseName, entry);
    }

    const courses: Course[] = [];

    if (Array.isArray(timetableObj.weekGrid)) {
      for (let idx = 0; idx < timetableObj.weekGrid.length; idx++) {
        const row = timetableObj.weekGrid[idx];
        if (!row || typeof row !== 'object') continue;

        const name = this.cleanText(row.courseName ?? '') || '未命名课程';
        const code = this.cleanText(row.courseCode ?? '') || undefined;
        const meta = (code && metaByCode.get(code)) || metaByName.get(name);

        const dayOfWeek = this.normalizeDayOfWeek(row.weekday ?? 1);
        const sec = this.parseSectionRange(row.sectionRange) ?? { startSection: 1, endSection: 2 };
        const parsedWeeks = this.parseWeeksExpression(row.weekRange);
        const parity = this.parseParityFlag(row);
        const parityWeeks = parity
          ? parsedWeeks.filter((w) => (parity === 'odd' ? w % 2 === 1 : w % 2 === 0))
          : parsedWeeks;
        const weeks = parityWeeks.length > 0 ? parityWeeks : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];

        const location = this.cleanText(row.location ?? '') || '未定地点';
        const campus = meta?.campus || this.normalizeCampus(row.campus, location);
        const teacher = this.cleanText(row.teacher ?? '') || '待定教师';

        courses.push({
          id: `tj1-grid-${term ? `${term}-` : ''}${code || idx + 1}-d${dayOfWeek}-s${sec.startSection}-${idx + 1}`,
          name,
          code,
          location,
          campus,
          teacher,
          dayOfWeek,
          startSection: sec.startSection,
          endSection: sec.endSection,
          weeks,
          credits: meta && meta.credits > 0 ? meta.credits : undefined,
          category: meta?.requiredOrElective,
          color: this.generateCourseColor(name),
          remark: meta?.notes,
          startTime: TONGJI_SECTION_TIMES[sec.startSection]?.start,
          endTime: TONGJI_SECTION_TIMES[sec.endSection]?.end,
          term,
        });
      }
      return courses;
    }

    // 若仅提供 selectedCourses，则逐段展开其 timeSlots
    let seq = 0;
    for (const entry of selectedEntries) {
      for (const slot of entry.timeSlots) {
        seq++;
        const weeks = slot.weeks.length > 0 ? slot.weeks : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
        courses.push({
          id: `tj1-sel-${term ? `${term}-` : ''}${entry.courseNumber || seq}-d${slot.dayOfWeek}-s${slot.startSection}-${seq}`,
          name: entry.courseName,
          code: entry.courseNumber || undefined,
          location: entry.location,
          campus: entry.campus,
          teacher: entry.teacher,
          dayOfWeek: slot.dayOfWeek,
          startSection: slot.startSection,
          endSection: slot.endSection,
          weeks,
          credits: entry.credits > 0 ? entry.credits : undefined,
          category: entry.requiredOrElective,
          color: this.generateCourseColor(entry.courseName),
          remark: entry.notes,
          startTime: TONGJI_SECTION_TIMES[slot.startSection]?.start,
          endTime: TONGJI_SECTION_TIMES[slot.endSection]?.end,
          term,
        });
      }
    }

    return courses;
  }

  /**
   * 从已解包的 JSON / 对象载荷解析单学期课表
   */
  private parseScheduleFromPayload(payload: any, term?: string): Course[] {
    if (!payload) return [];

    // 1.tongji.edu.cn 服务端表格结构识别
    if (typeof payload === 'object' && !Array.isArray(payload)) {
      const timetableObj =
        payload.timetable && typeof payload.timetable === 'object' ? payload.timetable : payload;
      if (Array.isArray(timetableObj.weekGrid) || Array.isArray(timetableObj.selectedCourses)) {
        return this.parseTimetableTable(timetableObj, term);
      }
    }

    // [UNVERIFIED] 以下 JSON 键名基于公开社区脚本与开放平台命名规范推断，仍待真实接口抓包核验
    // timeTables 优先于 list：研究生课表接口 findSchoolTimetab2 返回 {list, timeTables}，
    // 实际排课时间槽在 timeTables（每项含 weeks/courseCode/dayOfWeek/timeStart/timeEnd/value），list 仅为表格展示数据。
    const rawItems = this.extractArray(payload, [
      'timeTables',
      'list',
      'dataList',
      'records',
      'courses',
      'studentTimetable',
      'timetable',
      'timeTableList',
    ]);

    const courses: Course[] = [];
    let seq = 0;

    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;

      const baseName = this.cleanText(
        item.courseName ?? item.name ?? item.kcmc ?? item.courseNameI18n ?? '未命名课程'
      );
      const baseCode = this.cleanText(
        item.courseCode ?? item.code ?? item.teachingClassCode ?? item.kcdm ?? ''
      ) || undefined;
      // Look 回放代码匹配用（2026-12-12 实测字段：newCourseCode/classCode/
      // newClassCode/teachingClassId 均在课表条目与 timeTableList 槽位上）。
      const baseNewCourseCode = this.cleanText(item.newCourseCode ?? '') || undefined;
      const baseClassCode = this.cleanText(item.classCode ?? '') || undefined;
      const baseNewClassCode = this.cleanText(item.newClassCode ?? '') || undefined;
      const baseTeachingClassId =
        this.cleanText(item.teachingClassId ?? '') || undefined;
      const baseTeacher = this.cleanText(
        item.teacherName ?? item.teachers ?? item.teacher ?? item.jsxm ?? '待定教师'
      );
      const baseCredits = Number(item.credits ?? item.credit ?? item.xf);
      const baseCategory = this.cleanText(
        item.courseLabelName ?? item.courseCategoryName ?? item.category ?? item.type ?? ''
      ) || undefined;
      const baseCampusRaw = item.campusI18n ?? item.campusName ?? item.campus ?? item.xqmc;
      const itemTermRaw = item.term ?? item.semester ?? item.calendarName;
      const itemTerm = itemTermRaw ? this.normalizeTerm(itemTermRaw) : term;

      // [UNVERIFIED] 1.tongji.edu.cn 单门课程可能嵌套多个排课时间槽 (timeTableList / arrangeList)
      const nestedSlots = Array.isArray(item.timeTableList)
        ? item.timeTableList
        : Array.isArray(item.arrangeList)
          ? item.arrangeList
          : null;

      const slots = nestedSlots && nestedSlots.length > 0 ? nestedSlots : [item];

      for (const slot of slots) {
        if (!slot || typeof slot !== 'object') continue;
        seq++;

        const dayOfWeek = this.normalizeDayOfWeek(
          slot.dayOfWeek ?? slot.weekDay ?? slot.day ?? slot.xq ?? item.dayOfWeek ?? 1
        );

        const rawStart = Number(
          slot.timeStart ?? slot.startSection ?? slot.classStart ?? slot.ksjc ?? 1
        );
        const rawEnd = Number(
          slot.timeEnd ?? slot.endSection ?? slot.classEnd ?? slot.jsjc ?? rawStart
        );
        const startSection = Number.isFinite(rawStart) && rawStart >= 1 && rawStart <= TONGJI_MAX_SECTION
          ? Math.floor(rawStart)
          : this.clampSection(rawStart);
        const endSection = Number.isFinite(rawEnd) && rawEnd >= startSection && rawEnd <= TONGJI_MAX_SECTION
          ? Math.floor(rawEnd)
          : Math.max(startSection, this.clampSection(rawEnd));

        const rawWeeks =
          slot.weeks ??
          slot.weekList ??
          slot.weeksStr ??
          slot.weekStr ??
          slot.zc ??
          item.weeks ??
          item.weeksStr;
        const parsedWeeks = this.parseWeeksExpression(rawWeeks);
        const parity = this.parseParityFlag(slot, item);
        const parityWeeks = parity
          ? parsedWeeks.filter((w) => (parity === 'odd' ? w % 2 === 1 : w % 2 === 0))
          : parsedWeeks;
        const weeks = parityWeeks.length > 0 ? parityWeeks : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];

        const location = this.pickLocationText(
          slot.roomIdI18n,
          slot.roomLable, // [UNVERIFIED] 同济旧前端接口常见拼写 "roomLable"
          slot.roomLabel,
          slot.roomName,
          slot.classroomName,
          slot.classroom,
          slot.location,
          slot.jsmc,
          item.location
        );

        const campus = this.normalizeCampus(
          slot.campusI18n ?? slot.campusName ?? slot.campus ?? baseCampusRaw,
          location
        );

        const teacher = this.cleanText(
          slot.teacherName ?? slot.teacher ?? baseTeacher
        ) || '待定教师';

        const startTime =
          this.cleanText(slot.startTime ?? '') || TONGJI_SECTION_TIMES[startSection]?.start;
        const endTime =
          this.cleanText(slot.endTime ?? '') || TONGJI_SECTION_TIMES[endSection]?.end;

        const id =
          this.cleanText(String(slot.id ?? '')) ||
          `tj1-${itemTerm ? `${itemTerm}-` : ''}${baseCode || seq}-d${dayOfWeek}-s${startSection}-${seq}`;

        courses.push({
          id,
          name: baseName,
          code: baseCode,
          newCourseCode:
            this.cleanText(slot.newCourseCode ?? '') || baseNewCourseCode,
          classCode: this.cleanText(slot.classCode ?? '') || baseClassCode,
          newClassCode:
            this.cleanText(slot.newClassCode ?? '') || baseNewClassCode,
          teachingClassId:
            this.cleanText(slot.teachingClassId ?? '') || baseTeachingClassId,
          location,
          campus,
          teacher,
          dayOfWeek,
          startSection,
          endSection,
          weeks,
          credits: Number.isFinite(baseCredits) && baseCredits > 0 ? baseCredits : undefined,
          category: baseCategory,
          color: this.generateCourseColor(baseName),
          remark: this.cleanText(slot.remark ?? item.remark ?? '') || undefined,
          startTime,
          endTime,
          term: itemTerm,
        });
      }
    }

    return courses;
  }

  /**
   * 解析含学期信息（含历史学期）的课表结果
   */
  public async parseScheduleWithTerms(rawData: string | object): Promise<ParsedScheduleResult> {
    if (this.isHtmlDocument(rawData)) {
      this.assertNotCasLoginHtml(rawData);
      return this.parseTimetableHtml(rawData);
    }

    const payload = this.unwrapEnvelope(rawData);
    if (!payload) {
      return { availableTerms: [], courses: [] };
    }

    const timetableRoot =
      typeof payload === 'object' && !Array.isArray(payload) && payload.timetable && typeof payload.timetable === 'object'
        ? payload.timetable
        : payload;

    const rawCurrentTerm =
      typeof timetableRoot === 'object' && !Array.isArray(timetableRoot)
        ? timetableRoot.term ?? timetableRoot.currentTerm ?? timetableRoot.semester ?? timetableRoot.calendarName ?? payload.term
        : undefined;
    const normalizedCurrent = rawCurrentTerm ? this.normalizeTerm(rawCurrentTerm) : undefined;

    const availableTerms = this.extractTermOptionsFromPayload(
      typeof timetableRoot === 'object' && !Array.isArray(timetableRoot) ? timetableRoot : payload,
      normalizedCurrent
    );

    const coursesByTerm: Record<string, Course[]> = {};
    const rawTermMap =
      (timetableRoot && typeof timetableRoot === 'object' && (timetableRoot.coursesByTerm || timetableRoot.termTimetables)) ||
      (payload && typeof payload === 'object' && (payload.coursesByTerm || payload.termTimetables));

    if (rawTermMap && typeof rawTermMap === 'object' && !Array.isArray(rawTermMap)) {
      for (const [termKey, termData] of Object.entries(rawTermMap)) {
        const normTerm = this.normalizeTerm(termKey);
        const parsedTermCourses = this.parseScheduleFromPayload(termData, normTerm);
        coursesByTerm[normTerm] = parsedTermCourses;
        if (!availableTerms.some((t) => t.term === normTerm)) {
          availableTerms.push({
            term: normTerm,
            label: normTerm,
            isCurrent: normTerm === normalizedCurrent,
          });
        }
      }
    }

    const currentTerm =
      normalizedCurrent ||
      availableTerms.find((t) => t.isCurrent)?.term ||
      Object.keys(coursesByTerm)[0];

    let courses = this.parseScheduleFromPayload(timetableRoot, currentTerm);
    if (courses.length === 0 && currentTerm && coursesByTerm[currentTerm]) {
      courses = coursesByTerm[currentTerm];
    }
    if (currentTerm && courses.length > 0 && !coursesByTerm[currentTerm]) {
      coursesByTerm[currentTerm] = courses;
    }

    const selectedCourses =
      timetableRoot && typeof timetableRoot === 'object' && Array.isArray(timetableRoot.selectedCourses)
        ? this.parseSelectedCourses({ selectedCourses: timetableRoot.selectedCourses })
        : undefined;

    return {
      term: currentTerm,
      availableTerms: availableTerms.sort((a, b) => b.term.localeCompare(a.term)),
      courses,
      coursesByTerm: Object.keys(coursesByTerm).length > 0 ? coursesByTerm : undefined,
      selectedCourses,
    };
  }

  /**
   * 解析课表原始数据
   *
   * 1. 支持 `/GraduateStudentTimeTable` HTML 表格与服务端采集结构 (`weekGrid` + `selectedCourses`)；
   * 2. 保留对 [UNVERIFIED] JSON 键名（如 `timeTableList` / `roomLable` / `roomIdI18n` / `timeStart` / `timeEnd`）的兼容回退。
   */
  async parseSchedule(rawData: string | object): Promise<Course[]> {
    if (this.isHtmlDocument(rawData)) {
      this.assertNotCasLoginHtml(rawData);
      return this.parseTimetableHtml(rawData).courses;
    }

    const payload = this.unwrapEnvelope(rawData);
    if (!payload) return [];
    const rawTerm =
      typeof payload === 'object' && !Array.isArray(payload)
        ? payload.term ?? payload.semester ?? payload.calendarName ?? payload.timetable?.term
        : undefined;
    const term = rawTerm ? this.normalizeTerm(rawTerm) : undefined;
    return this.parseScheduleFromPayload(payload, term);
  }

  /**
   * 根据原始成绩与绩点字段做安全推算（支持百分制、五级制及通过/不通过制）
   */
  private resolveGradeMetrics(
    rawScore: unknown,
    rawPoint: unknown,
    rawPassed: unknown
  ): { score: number | string; point: number; isPassed: boolean; gradeLevel?: string } {
    const scoreStr = this.cleanText(String(rawScore ?? ''));
    const numericScore = scoreStr !== '' && !isNaN(Number(scoreStr)) ? Number(scoreStr) : null;
    const explicitPoint = rawPoint !== undefined && rawPoint !== null && rawPoint !== '' && !isNaN(Number(rawPoint))
      ? Number(rawPoint)
      : null;

    const score: number | string = numericScore !== null ? numericScore : scoreStr || '暂无';
    let point = explicitPoint ?? 0;
    let isPassed: boolean;
    let gradeLevel: string | undefined;

    if (numericScore !== null) {
      if (explicitPoint === null) {
        // 同济大学常见五分制近似换算回退（仅在未提供 gradePoint 时使用）
        if (numericScore >= 90) point = 5.0;
        else if (numericScore >= 80) point = 4.0;
        else if (numericScore >= 70) point = 3.0;
        else if (numericScore >= 60) point = 2.0;
        else point = 0;
      }
      isPassed = typeof rawPassed === 'boolean' ? rawPassed : numericScore >= 60;
    } else {
      const mapped = CHINESE_GRADE_POINT_MAP[scoreStr] || CHINESE_GRADE_POINT_MAP[scoreStr.toUpperCase()];
      if (mapped) {
        if (explicitPoint === null) point = mapped.point;
        isPassed = typeof rawPassed === 'boolean' ? rawPassed : mapped.passed;
        gradeLevel = scoreStr;
      } else {
        isPassed = typeof rawPassed === 'boolean' ? rawPassed : point > 0;
        if (scoreStr) gradeLevel = scoreStr;
      }
    }

    if (typeof rawPassed === 'number') {
      isPassed = rawPassed === 1;
    } else if (typeof rawPassed === 'string') {
      const pLower = rawPassed.trim().toLowerCase();
      if (pLower === '1' || pLower === 'true' || pLower === '是' || pLower === '通过') {
        isPassed = true;
      } else if (pLower === '0' || pLower === 'false' || pLower === '否' || pLower === '不通过') {
        isPassed = false;
      }
    }

    return { score, point: Number(point.toFixed(2)), isPassed, gradeLevel };
  }

  /**
   * 从 /oldStysteMyGrades HTML 提取页首汇总与各学期分组
   */
  private parseGradesHtml(html: string): {
    grades: Grade[];
    summary: GradesReportSummary;
  } {
    const fullText = stripHtmlTags(html);
    const totalGpaMatch = fullText.match(/总平均绩点\s*[:：]?\s*(\d+(?:\.\d+)?)/);
    const earnedMatch = fullText.match(/实修学分\s*[:：]?\s*(\d+(?:\.\d+)?)/);
    const failedCreditsMatch = fullText.match(/不及格学分\s*[:：]?\s*(\d+(?:\.\d+)?)/);
    const failedCountMatch = fullText.match(/不及格门数\s*[:：]?\s*(\d+)/);

    const tables = extractHtmlTables(html);
    const grades: Grade[] = [];
    const termSummaries: GradesTermSummary[] = [];

    let lastEndIdx = 0;
    let seq = 0;

    for (const table of tables) {
      const headers = table.headers.length > 0 ? table.headers : table.rows[0]?.map((c) => c.text) || [];
      if (!headers.some((h) => h.includes('课程名称')) || !headers.some((h) => h.includes('成绩'))) {
        lastEndIdx = table.startIndex;
        continue;
      }

      const precedingText = stripHtmlTags(html.slice(lastEndIdx, table.startIndex));
      lastEndIdx = table.startIndex;

      const termMatch =
        precedingText.match(/(\d{4}\s*-\s*\d{4}\s*学年\s*第?[一二三123]学期)/) ||
        precedingText.match(/(\d{4}\s*-\s*\d{4}\s*-\s*[123])/);
      const rawTerm = termMatch ? this.cleanText(termMatch[1]) : '未知学期';
      const term = this.normalizeTerm(rawTerm);
      const termGpaMatch =
        precedingText.match(/本学期平均绩点\s*[:：]?\s*(\d+(?:\.\d+)?)/) ||
        precedingText.match(/(?<!总)平均绩点\s*[:：]?\s*(\d+(?:\.\d+)?)/);
      const termGPA = termGpaMatch ? Number(termGpaMatch[1]) : 0;

      const headerMap = this.resolveHeaderIndexMap(headers);
      const dataRows =
        table.rows.length > 0 && (table.rows[0].every((c) => c.isHeader) || table.headers.length > 0)
          ? table.rows.slice(1)
          : table.rows;

      let groupCount = 0;
      for (const row of dataRows) {
        if (row.every((c) => c.isHeader)) continue;
        const name = this.getCellTextByHeaders(row, headerMap, ['课程名称']);
        if (!name) continue;

        seq++;
        groupCount++;
        const serialRaw = this.getCellTextByHeaders(row, headerMap, ['序号']);
        const serialNum = serialRaw && !isNaN(Number(serialRaw)) ? Number(serialRaw) : seq;
        const courseNumber = this.getCellTextByHeaders(row, headerMap, ['课程编码']) || undefined;
        const code = this.getCellTextByHeaders(row, headerMap, ['课程代码']) || undefined;
        const courseCategory = this.getCellTextByHeaders(row, headerMap, ['课程类别']) || undefined;
        const type = this.getCellTextByHeaders(row, headerMap, ['成绩性质', '课程性质', '必/选修']);
        const credits = Number(this.getCellTextByHeaders(row, headerMap, ['学分']) || 0);
        const pointRaw = this.getCellTextByHeaders(row, headerMap, ['绩点']);
        const scoreRaw = this.getCellTextByHeaders(row, headerMap, ['成绩']);
        const passedRaw = this.getCellTextByHeaders(row, headerMap, ['是否通过']);
        const updatedTime = this.getCellTextByHeaders(row, headerMap, ['更新时间']) || undefined;

        const metrics = this.resolveGradeMetrics(scoreRaw, pointRaw, passedRaw);
        grades.push({
          id: `tj1-html-grade-${courseNumber || code || seq}-${term}-${seq}`,
          name,
          courseNumber,
          code,
          credits: Number.isFinite(credits) ? credits : 0,
          score: metrics.score,
          point: metrics.point,
          term,
          type,
          examType: undefined,
          isPassed: metrics.isPassed,
          gradeLevel: metrics.gradeLevel,
          serial: serialNum,
          courseCategory,
          updatedTime,
        });
      }

      if (groupCount > 0) {
        termSummaries.push({
          term,
          rawTerm,
          termGPA: Number.isFinite(termGPA) ? termGPA : 0,
          courseCount: groupCount,
        });
      }
    }

    let overall: GradeSummary | undefined;
    if (totalGpaMatch || earnedMatch || failedCreditsMatch || failedCountMatch) {
      const gpa = totalGpaMatch ? Number(totalGpaMatch[1]) : 0;
      const earnedCredits = earnedMatch ? Number(earnedMatch[1]) : 0;
      const failedCredits = failedCreditsMatch ? Number(failedCreditsMatch[1]) : 0;
      const failedCourseCount = failedCountMatch ? Number(failedCountMatch[1]) : 0;
      overall = {
        gpa: Number.isFinite(gpa) ? gpa : 0,
        earnedCredits: Number.isFinite(earnedCredits) ? earnedCredits : 0,
        totalCredits: Number((earnedCredits + failedCredits).toFixed(2)),
        courseCount: grades.length,
        failedCredits: Number.isFinite(failedCredits) ? failedCredits : 0,
        failedCourseCount: Number.isFinite(failedCourseCount) ? failedCourseCount : 0,
      };
    }

    return {
      grades,
      summary: { overall, termSummaries },
    };
  }

  /**
   * 解析成绩页面汇总数据（页首 4 项总汇总 + 各学期 termGPA）
   */
  public parseGradesSummary(rawData: string | object): GradesReportSummary {
    if (this.isHtmlDocument(rawData)) {
      this.assertNotCasLoginHtml(rawData);
      return this.parseGradesHtml(rawData).summary;
    }

    const payload = this.unwrapEnvelope(rawData);
    if (!payload || typeof payload !== 'object') {
      return { termSummaries: [] };
    }

    const gradesObj =
      payload.grades && typeof payload.grades === 'object' ? payload.grades : payload;

    const termSummaries: GradesTermSummary[] = [];
    let totalCourseCount = 0;

    if (Array.isArray(gradesObj.termGroups)) {
      for (const group of gradesObj.termGroups) {
        if (!group || typeof group !== 'object') continue;
        const rawTerm = this.cleanText(group.term ?? '');
        const term = this.normalizeTerm(rawTerm);
        const termGpaNum = Number(group.termGPA ?? 0);
        const rows = Array.isArray(group.rows) ? group.rows : [];
        totalCourseCount += rows.length;
        termSummaries.push({
          term,
          rawTerm,
          termGPA: Number.isFinite(termGpaNum) ? termGpaNum : 0,
          courseCount: rows.length,
        });
      }
    }

    // 2026-12-09 getMyGrades 形状：{term:[{termName, averagePoint, creditInfo:[...]}],
    // totalGradePoint, actualCredit, failingCredits, failingCourseCount}。
    // 官方总 GPA 取 totalGradePoint，学期 GPA 取 term[].averagePoint；
    // countStudentScore 只含学分/门数、无绩点，不从这里取。
    if (Array.isArray(gradesObj.term)) {
      for (const group of gradesObj.term) {
        if (!group || typeof group !== 'object') continue;
        const rawTerm = this.cleanText(group.termName ?? group.calendarName ?? group.term ?? '');
        const term = this.normalizeTerm(rawTerm);
        const termGpaNum = Number(group.averagePoint ?? group.termGPA ?? 0);
        const rows = Array.isArray(group.creditInfo) ? group.creditInfo : [];
        totalCourseCount += rows.length;
        termSummaries.push({
          term,
          rawTerm,
          termGPA: Number.isFinite(termGpaNum) ? termGpaNum : 0,
          courseCount: rows.length,
        });
      }
    }

    let overall: GradeSummary | undefined;
    if (
      gradesObj.totalGradePoint !== undefined ||
      gradesObj.actualCredit !== undefined ||
      gradesObj.failingCredits !== undefined ||
      gradesObj.failingCourseCount !== undefined
    ) {
      const gpa = Number(gradesObj.totalGradePoint ?? 0);
      const earnedCredits = Number(gradesObj.actualCredit ?? 0);
      const failedCredits = Number(gradesObj.failingCredits ?? 0);
      const failedCourseCount = Number(gradesObj.failingCourseCount ?? 0);
      overall = {
        gpa: Number.isFinite(gpa) ? gpa : 0,
        earnedCredits: Number.isFinite(earnedCredits) ? earnedCredits : 0,
        totalCredits: Number(
          ((Number.isFinite(earnedCredits) ? earnedCredits : 0) +
            (Number.isFinite(failedCredits) ? failedCredits : 0)).toFixed(2)
        ),
        courseCount: totalCourseCount,
        failedCredits: Number.isFinite(failedCredits) ? failedCredits : 0,
        failedCourseCount: Number.isFinite(failedCourseCount) ? failedCourseCount : 0,
      };
    }
    if (gradesObj.summary && typeof gradesObj.summary === 'object') {
      const s = gradesObj.summary;
      const gpa = Number(s.totalGPA ?? s.gpa ?? 0);
      const earnedCredits = Number(s.earnedCredits ?? 0);
      const failedCredits = Number(s.failedCredits ?? 0);
      const failedCourseCount = Number(s.failedCourseCount ?? 0);

      overall = {
        gpa: Number.isFinite(gpa) ? gpa : 0,
        earnedCredits: Number.isFinite(earnedCredits) ? earnedCredits : 0,
        totalCredits: Number(
          ((Number.isFinite(earnedCredits) ? earnedCredits : 0) +
            (Number.isFinite(failedCredits) ? failedCredits : 0)).toFixed(2)
        ),
        courseCount: totalCourseCount,
        failedCredits: Number.isFinite(failedCredits) ? failedCredits : 0,
        failedCourseCount: Number.isFinite(failedCourseCount) ? failedCourseCount : 0,
      };
    }

    return { overall, termSummaries };
  }

  /**
   * 解析成绩原始数据
   *
   * 1. 优先解析 `/oldStysteMyGrades` 服务端表格结构 (`termGroups` 分组 + `summary` 或 HTML 表格)；
   * 2. 保留对 [UNVERIFIED] scoremanagementservice JSON 猜测格式（`term` / `creditInfo`）的兼容。
   */
  async parseGrades(
    rawData: string | object,
    courseTags?: Array<{ id?: unknown; shortName?: unknown }>
  ): Promise<Grade[]> {
    // 特殊分类字典：代码 id → shortName（官网 queryCourseTag 同法，见 courseTag 端点注释）
    const tagNameByCode = new Map<string, string>();
    for (const tag of courseTags ?? []) {
      const code = this.cleanText(String(tag?.id ?? ''));
      const shortName = this.cleanText(String(tag?.shortName ?? ''));
      if (code && shortName) tagNameByCode.set(code, shortName);
    }
    if (this.isHtmlDocument(rawData)) {
      this.assertNotCasLoginHtml(rawData);
      return this.parseGradesHtml(rawData).grades;
    }

    const payload = this.unwrapEnvelope(rawData);
    if (!payload) return [];

    const grades: Grade[] = [];
    let seq = 0;

    const pushGradeItem = (item: any, inheritedTerm?: string) => {
      if (!item || typeof item !== 'object') return;
      seq++;

      const name = this.cleanText(
        item.courseName ?? item.name ?? item.kcmc ?? '未知课程'
      );
      const courseNumber = this.cleanText(
        String(item.courseNumber ?? item.kcbm ?? item.newCourseCode ?? '')
      ) || undefined;
      const code = this.cleanText(
        String(item.courseCode ?? item.code ?? item.kcdm ?? '')
      ) || undefined;
      const credits = Number(item.credit ?? item.credits ?? item.xf ?? 0);
      const term = this.resolveGradeTerm(item, inheritedTerm);
      // 性质、特殊分类、选修子类型分开保留，互不遮挡（2026-12-16 上海探针实测字段形态）：
      // - publicCoursesType: 'bx'=必修（47 门），'01'..'04' 等代码=选修子类型（10 门），
      //   子类型名称在 publicCoursesName（动态取原文，不硬编码代码映射）；
      // - courseLabel: 特殊分类编号（实测 "1"），对应成绩页右下角图例
      //   ①精品类（长青）②精品类（核心）③精品类 ④精品类（交叉）⑤精品类（同济烙印）
      //   ⑥创新创业 ⑦艺术类通识 ⑧精品类（精品）⑨艺术类（美育实践）⑩大学美育
      //   ⑪艺术类（其它）⑫“四史”类课程；
      // - courseLabName 可能带 "[…]" 编号前缀，courseType 为类别代码（946/948/950/953，
      //   无名称字段，不猜映射、不展示代码）。
      const cleanCandidates = (values: unknown[]): string[] =>
        values
          .map((v) => this.cleanText(String(v ?? '')).replace(/^\[[^\]]*\]\s*/, ''))
          .filter((v) => v.length > 0);
      const publicTypeCode = this.cleanText(String(item.publicCoursesType ?? ''));
      const publicTypeName = this.cleanText(String(item.publicCoursesName ?? '')) || undefined;
      const natureTexts = cleanCandidates([
        item.courseNatureI18n,
        item.courseNatureName,
        item.requiredOrElective,
        item.coursePropertyName,
        item.natureName,
        item.studyCategory,
        item.kcxzName,
        item.kcxzmc,
      ]);
      const categoryTexts = cleanCandidates([
        item.courseCategory,
        item.courseCategoryName,
        item.courseLabName,
        item.courseLabelName,
        item.courseTypeI18n,
      ]);
      const allTexts = [...natureTexts, ...categoryTexts];
      // 性质原文：publicCoursesType 代码优先（bx=必修，其余=选修），
      // 其次含必/选字样的文本；都无则留空，不编造。
      const type =
        publicTypeCode === 'bx'
          ? '必修'
          : publicTypeCode
            ? '选修'
            : (allTexts.find((v) => /选修|限选|任选|公选|必修|必选/.test(v)) ??
              natureTexts[0] ??
              '');
      // 特殊分类：courseLabel 编号按图例映射；无编号时用类别文本（精品课等原文），
      // 纯性质表述不算类别。
      const SPECIAL_CATEGORY_LEGEND: Record<string, string> = {
        '1': '精品类（长青）',
        '2': '精品类（核心）',
        '3': '精品类',
        '4': '精品类（交叉）',
        '5': '精品类（同济烙印）',
        '6': '创新创业',
        '7': '艺术类通识',
        '8': '精品类（精品）',
        '9': '艺术类（美育实践）',
        '10': '大学美育',
        '11': '艺术类（其它）',
        '12': '“四史”类课程',
      };
      const labelCode = this.cleanText(String(item.courseLabel ?? ''));
      // 真实形态（2026-12-16 真机截图 + 前端 chunk 580 逆向）：courseLabName 为
      // 「方向名[代码,代码…]」，方括号内是特殊分类代码（实测 2/4/41/121/124/126 等），
      // 官网查 queryCourseTag 字典按 id→序号（下标+1）显示圈号、图例为 shortName。
      // 代码经字典映射为类型名；字典缺失/未命中时丢弃代码，绝不把代码串当类别展示。
      const CIRCLED_TO_CODE: Record<string, string> = {
        '①': '1', '②': '2', '③': '3', '④': '4', '⑤': '5', '⑥': '6',
        '⑦': '7', '⑧': '8', '⑨': '9', '⑩': '10', '⑪': '11', '⑫': '12',
      };
      const specialCategories: string[] = [];
      const pushSpecial = (name?: string) => {
        if (name && !specialCategories.includes(name)) specialCategories.push(name);
      };
      pushSpecial(SPECIAL_CATEGORY_LEGEND[labelCode]);
      const rawCategoryTexts = [
        publicTypeName ?? '',
        ...[item.courseCategory, item.courseCategoryName, item.courseLabName, item.courseLabelName, item.courseTypeI18n]
          .map((v) => this.cleanText(String(v ?? '')))
          .filter(Boolean),
      ];
      for (const text of rawCategoryTexts) {
        for (const bracket of text.matchAll(/\[([^\]]*)\]/g)) {
          for (const code of bracket[1].split(',')) {
            pushSpecial(tagNameByCode.get(code.trim()));
          }
        }
        for (const ch of text) {
          if (CIRCLED_TO_CODE[ch]) pushSpecial(SPECIAL_CATEGORY_LEGEND[CIRCLED_TO_CODE[ch]]);
        }
      }
      // 选修类型（通识选修四方向）：publicCoursesName 去掉括号后缀后的方向名优先，
      // 其次比「选修」更具体的性质文本。
      const directionName = (publicTypeName ?? '')
        .replace(/(\[[^\]]*\]|[（(][^）)]*[）)])\s*$/, '')
        .trim();
      // 类别原文去掉方括号代码串；方向名本身是选修类型、不是课程类别，不进类别选项。
      const strippedCategoryTexts = categoryTexts
        .map((v) => v.replace(/\[[^\]]*\]\s*$/, '').trim())
        .filter(Boolean);
      const courseCategory =
        specialCategories[0] ??
        strippedCategoryTexts.find(
          (v) =>
            v !== type &&
            v !== directionName &&
            !/^(专业|通识|公共)?(必修|选修|限选|任选|公选)$/.test(v)
        ) ??
        undefined;
      const electiveType =
        type === '选修'
          ? (directionName && directionName !== '选修' ? directionName : undefined) ??
            allTexts.find(
              (v) => v !== '选修' && /(选修|限选|任选|公选)/.test(v) && !/必修|必选/.test(v)
            ) ??
            undefined
          : undefined;
      // 考核方式仅在原始数据明确给出时才取值；实测成绩表无此列，不得用成绩性质（gradeNature）冒充，也不得默认“正常考试”。
      // 2026-12-09 getMyGrades 行字段：scoreEaxmTypeI18n（注意字段名拼写即如此）。
      const examType = this.cleanText(
        String(item.examModeName ?? item.scoreEaxmTypeI18n ?? item.examType ?? item.ksxz ?? '')
      ) || undefined;

      const metrics = this.resolveGradeMetrics(
        item.score ?? item.finalScore ?? item.totalMarkScore ?? item.grade ?? item.cj,
        item.gradePoint ?? item.point ?? item.jd,
        item.isPass ?? item.isPassed ?? item.isPassName ?? item.passed
      );

      const serialNum = typeof item.serial === 'number' ? item.serial : undefined;
      // 2026-12-09 getMyGrades 行字段：updateTime（原链只读 updatedTime 会丢）。
      const updatedTime = this.cleanText(String(item.updatedTime ?? item.updateTime ?? '')) || undefined;

      grades.push({
        id: this.cleanText(String(item.id ?? '')) || `tj1-grade-${courseNumber || code || seq}-${term}-${seq}`,
        name,
        courseNumber,
        code,
        credits: Number.isFinite(credits) ? credits : 0,
        score: metrics.score,
        point: metrics.point,
        term,
        type,
        examType,
        isPassed: metrics.isPassed,
        gradeLevel: this.cleanText(String(item.gradeLevel ?? item.scoreLevel ?? '')) || metrics.gradeLevel,
        serial: serialNum,
        courseCategory,
        electiveType,
        specialCategories: specialCategories.length > 0 ? specialCategories : undefined,
        updatedTime,
      });
    };

    // 1. 实测确认格式：{ grades?: { summary, termGroups: [{ term, termGPA, rows }] } }
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const gradesObj =
        payload.grades && typeof payload.grades === 'object' ? payload.grades : payload;
      if (Array.isArray(gradesObj.termGroups)) {
        for (const termGroup of gradesObj.termGroups) {
          if (!termGroup || typeof termGroup !== 'object') continue;
          const groupTerm = termGroup.term ?? termGroup.calendarName ?? termGroup.termName;
          const groupItems = this.extractArray(termGroup, [
            'rows',
            'creditInfo',
            'scoreList',
            'grades',
            'list',
            'records',
          ]);
          for (const item of groupItems) {
            pushGradeItem(item, groupTerm);
          }
        }
        return grades;
      }
    }

    // 2. [UNVERIFIED] 支持按学期嵌套分组猜测格式: { term: [{ calendarName / termName, creditInfo / scoreList / list: [...] }] }
    if (payload && typeof payload === 'object' && Array.isArray(payload.term)) {
      for (const termGroup of payload.term) {
        if (!termGroup || typeof termGroup !== 'object') continue;
        const groupTerm =
          termGroup.calendarName ?? termGroup.termName ?? termGroup.term ?? termGroup.name;
        const groupItems = this.extractArray(termGroup, [
          'creditInfo',
          'scoreList',
          'grades',
          'list',
          'records',
        ]);
        for (const item of groupItems) {
          pushGradeItem(item, groupTerm);
        }
      }
      return grades;
    }

    // 3. [UNVERIFIED] 平铺列表格式
    const rawItems = this.extractArray(payload, [
      'list',
      'dataList',
      'records',
      'scoreList',
      'grades',
      'creditInfo',
    ]);
    for (const item of rawItems) {
      pushGradeItem(item);
    }

    return grades;
  }

  /**
   * 从考试行取值中归一化出 YYYY-MM-DD 日期。
   * 覆盖：纯日期、斜杠/点分隔、中文年月日、完整 datetime（取日期部分）、
   * 毫秒/秒时间戳（数字或纯数字字符串，按本地时区换算）。
   * 无法解析时返回 ''（调用方再试下一来源）。绝不抛错。
   */
  private normalizeExamDateValue(value: unknown): string {
    if (value == null) return '';
    const toYmd = (d: Date): string => {
      if (isNaN(d.getTime())) return '';
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    if (typeof value === 'number' && Number.isFinite(value)) {
      return toYmd(new Date(value > 1e12 ? value : value * 1000));
    }
    const text = this.cleanText(typeof value === 'string' ? value : String(value));
    if (!text) return '';
    // 纯数字时间戳（毫秒 13 位 / 秒 10 位）
    if (/^\d{13}$/.test(text)) return toYmd(new Date(Number(text)));
    if (/^\d{10}$/.test(text)) return toYmd(new Date(Number(text) * 1000));
    // 中文日期：2026年12月21日
    const cn = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (cn) return `${cn[1]}-${cn[2].padStart(2, '0')}-${cn[3].padStart(2, '0')}`;
    // ISO/斜杠/点分隔日期：2026-12-28、2026/12/28、2026.12.28（datetime 前缀亦可）
    const iso = text.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    return '';
  }

  /**
   * 从考试行取值中归一化出 HH:MM 时间。
   * 覆盖：HH:MM、HH:MM:SS（取前 5 字符）、HHMM 四位数字、
   * 完整 datetime（取时间部分）、时间戳。无法解析时返回 ''。绝不抛错。
   */
  private normalizeExamTimeValue(value: unknown): string {
    if (value == null) return '';
    const toHm = (d: Date): string => {
      if (isNaN(d.getTime())) return '';
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };
    if (typeof value === 'number' && Number.isFinite(value)) {
      return toHm(new Date(value > 1e12 ? value : value * 1000));
    }
    const text = this.cleanText(typeof value === 'string' ? value : String(value));
    if (!text) return '';
    if (/^\d{13}$/.test(text)) return toHm(new Date(Number(text)));
    if (/^\d{10}$/.test(text)) return toHm(new Date(Number(text) * 1000));
    // HH:MM:SS → HH:MM；HH:MM 保持
    const hm = text.match(/(\d{1,2}):(\d{2})/);
    if (hm) return `${hm[1].padStart(2, '0')}:${hm[2]}`;
    // HHMM 四位数字（如 1830）
    const compact = text.match(/(?:^|\D)(\d{4})(?:\D|$)/);
    if (compact) {
      const h = parseInt(compact[1].slice(0, 2), 10);
      const m = parseInt(compact[1].slice(2, 4), 10);
      if (h <= 23 && m <= 59) {
        return `${compact[1].slice(0, 2)}:${compact[1].slice(2, 4)}`;
      }
    }
    return '';
  }

  /**
   * 拆分考试合并时间文本：
   * 支持实测格式 "2027年01月04日 第18周 星期一 08:30-10:30"、
   * 兼容格式 "2026-01-12 08:30-10:30" 或分离字段。
   *
   * 2026-12-09 修复（timed=0 根因）：JSON 行的 examDate/startTime 可能为
   * 完整 datetime 或带秒时间（"2026-12-28 18:30:00" / "18:30:00"），
   * 旧代码原样取值后 `buildExamEventWindow` 拼出非法 Date 而返回 null；
   * 另 startDate/endDate/weekNumber/weekDay 从未被读取。
   * 现全部字段先归一化为 YYYY-MM-DD / HH:MM 再使用；合并文本的时间段
   * 正则兼容带秒形式（"18:30:00-20:05:00" 不再错配为 "30:00"）。
   */
  private parseExamDateTime(item: any): {
    date: string;
    week?: number;
    dayOfWeek?: number;
    weekdayText?: string;
    startTime: string;
    endTime: string;
  } {
    // 日期：examDate / date / startDate / endDate 优先归一化；再从合并文本提取。
    let date =
      this.normalizeExamDateValue(item.examDate) ||
      this.normalizeExamDateValue(item.date) ||
      this.normalizeExamDateValue(item.startDate) ||
      this.normalizeExamDateValue(item.endDate) ||
      '';
    let startTime =
      this.normalizeExamTimeValue(item.startTime) ||
      this.normalizeExamTimeValue(item.beginTime) ||
      '';
    let endTime =
      this.normalizeExamTimeValue(item.endTime) ||
      this.normalizeExamTimeValue(item.finishTime) ||
      '';
    let week: number | undefined;
    let dayOfWeek: number | undefined;
    let weekdayText: string | undefined;

    // 周次/星期：优先用独立字段 weekNumber / weekDay（JSON 行实测有这两个键）
    const weekNumRaw = item.weekNumber;
    if (typeof weekNumRaw === 'number' && Number.isFinite(weekNumRaw) && weekNumRaw > 0) {
      week = Math.floor(weekNumRaw);
    } else {
      const wn = parseInt(this.cleanText(String(weekNumRaw ?? '')), 10);
      if (!isNaN(wn) && wn > 0) week = wn;
    }
    const weekDayRaw = item.weekDay;
    if (typeof weekDayRaw === 'number' && weekDayRaw >= 1 && weekDayRaw <= 7) {
      dayOfWeek = Math.floor(weekDayRaw);
    } else if (weekDayRaw != null) {
      const t = this.cleanText(String(weekDayRaw));
      const n = parseInt(t, 10);
      if (!isNaN(n) && n >= 1 && n <= 7) dayOfWeek = n;
      else if (/[一二三四五六日天]/.test(t)) dayOfWeek = this.normalizeDayOfWeek(t);
    }

    const combined = this.cleanText(item.examTime ?? item.timeRange ?? '');
    if (combined) {
      // 日期：合并文本中的中文/ISO/点分隔日期（仅当分离字段未给出时）
      if (!date) date = this.normalizeExamDateValue(combined);

      // 周次：第11周
      if (week === undefined) {
        const weekMatch = combined.match(/第\s*(\d+)\s*周/);
        if (weekMatch) week = parseInt(weekMatch[1], 10);
      }

      // 星期：星期一 / 周一
      if (dayOfWeek === undefined) {
        const weekdayMatch = combined.match(/(星期[一二三四五六日天]|周[一二三四五六日天])/);
        if (weekdayMatch) {
          weekdayText = weekdayMatch[1];
          dayOfWeek = this.normalizeDayOfWeek(weekdayMatch[1]);
        }
      }

      // 起止时间：10:00-12:00（兼容带秒 10:00:00-12:00:00；(?::\d{2})? 先吞掉秒，
      // 否则 "18:30:00-20:05:00" 会错配为 startTime="30:00"）
      const timeRangeMatch = combined.match(
        /(\d{1,2}:\d{2})(?::\d{2})?\s*[-~至]\s*(\d{1,2}:\d{2})(?::\d{2})?/
      );
      if (timeRangeMatch) {
        const padTime = (t: string) => {
          const [h, min] = t.split(':');
          return `${h.padStart(2, '0')}:${min}`;
        };
        startTime = startTime || padTime(timeRangeMatch[1]);
        endTime = endTime || padTime(timeRangeMatch[2]);
      }
    }

    return {
      date: date || '待定日期',
      week,
      dayOfWeek,
      weekdayText,
      startTime,
      endTime,
    };
  }

  /**
   * 从 /StuExamEnquiries HTML 页面提取排考数据并复用标准拆分逻辑
   */
  private parseExamsHtml(html: string): any {
    const { currentTerm } = this.extractTermOptionsFromHtml(html);
    const tables = extractHtmlTables(html);
    const examTable = tables.find((t) => {
      const headers = t.headers.length > 0 ? t.headers : t.rows[0]?.map((c) => c.text) || [];
      return headers.some((h) => h.includes('课程名称')) && (headers.some((h) => h.includes('考试时间')) || headers.some((h) => h.includes('考试地点')));
    });

    if (!examTable || examTable.rows.length <= 1) {
      return { filters: { term: currentTerm }, rows: [] };
    }

    const headers = examTable.headers.length > 0 ? examTable.headers : examTable.rows[0].map((c) => c.text);
    const headerMap = this.resolveHeaderIndexMap(headers);
    const dataRows =
      examTable.rows[0].every((c) => c.isHeader) || examTable.headers.length > 0
        ? examTable.rows.slice(1)
        : examTable.rows;

    const rows = dataRows
      .filter((row) => !row.every((c) => c.isHeader))
      .map((row) => {
        const courseName = this.getCellTextByHeaders(row, headerMap, ['课程名称']);
        if (!courseName) return null;
        const opIdx = headerMap['操作'];
        const opCell = opIdx !== undefined ? row[opIdx] : undefined;
        const hasDeferBtn = Boolean(opCell && opCell.text.includes('缓考'));
        const deferDisabled = opCell ? /\bdisabled\b/i.test(opCell.rawHtml) : true;
        return {
          courseNumber: this.getCellTextByHeaders(row, headerMap, ['新课程序号', '课程序号']),
          courseCode: this.getCellTextByHeaders(row, headerMap, ['课程序号', '课程代码']),
          courseName,
          examTime: this.getCellTextByHeaders(row, headerMap, ['考试时间']),
          examLocation: this.getCellTextByHeaders(row, headerMap, ['考试地点']),
          examStatus: this.getCellTextByHeaders(row, headerMap, ['考试情况']),
          remarks: this.getCellTextByHeaders(row, headerMap, ['考试备注', '审核说明']),
          deferExamButtonEnabled: hasDeferBtn && !deferDisabled,
          term: currentTerm,
        };
      })
      .filter(Boolean);

    return { filters: { term: currentTerm }, rows };
  }

  /**
   * 解析考试日程原始数据
   *
   * 实测修正（2026-11-25）：
   * - `/StuExamEnquiries` 页面无座位号列，解析器已移除 seatNo 提取，绝不编造座位号；
   * - `examTime` 为合并文本（如 "2027年01月04日 第18周 星期一 08:30-10:30"），需拆分为日期/周次/星期/起止时间；
   * - `examLocation` 为合并文本（校区+楼+教室）；
   * - `examTime` 与 `examLocation` 均为空的行属于非考试考核项（`remarks` 说明考核方式，`deferExamButtonEnabled=false`），
   *   按 `entryType: 'assessment'` 呈现，而非虚构考试时间地点。
   */
  override async parseExams(rawData: string | object): Promise<ExamSchedule[]> {
    const normalizedInput = this.isHtmlDocument(rawData)
      ? (() => {
          this.assertNotCasLoginHtml(rawData);
          return this.parseExamsHtml(rawData);
        })()
      : rawData;

    const payload = this.unwrapEnvelope(normalizedInput);
    if (!payload) return [];

    const examsObj =
      payload && typeof payload === 'object' && !Array.isArray(payload) && payload.exams && typeof payload.exams === 'object'
        ? payload.exams
        : payload;

    let rawItems = Array.isArray(examsObj?.rows)
      ? examsObj.rows
      : this.extractArray(examsObj, ['list', 'dataList', 'records', 'examList', 'exams']);
    // 实测信封（2026-12-09）：getStudentListPage 返回 {code:200, data:{data:{list, total_}, switchRrmark}}，
    // unwrapEnvelope 只剥一层 data，list 藏在第二层 data.list；无行时再向下探一层。
    if (
      rawItems.length === 0 &&
      examsObj &&
      typeof examsObj === 'object' &&
      !Array.isArray(examsObj) &&
      examsObj.data &&
      typeof examsObj.data === 'object'
    ) {
      rawItems = Array.isArray(examsObj.data.rows)
        ? examsObj.data.rows
        : this.extractArray(examsObj.data, ['list', 'dataList', 'records', 'examList', 'exams']);
    }

    const filterExamType = this.cleanText(examsObj?.filters?.examType ?? '');
    const filterTermRaw = this.cleanText(examsObj?.filters?.term ?? examsObj?.term ?? '');
    const filterTerm = filterTermRaw ? this.normalizeTerm(filterTermRaw) : undefined;
    const now = Date.now();
    const exams: ExamSchedule[] = [];

    for (let idx = 0; idx < rawItems.length; idx++) {
      const item = rawItems[idx];
      if (!item || typeof item !== 'object') continue;

      const courseName = this.cleanText(
        item.courseName ?? item.name ?? item.kcmc ?? '考试科目'
      );
      const courseCode = this.cleanText(
        item.courseNumber ?? item.courseCode ?? item.code ?? item.kcdm ??
          item.newTeachingClassCode ?? item.teachingClassCode ?? ''
      ) || undefined;
      const itemTermRaw = this.cleanText(
        item.term ?? item.semester ?? item.calendarIdI18n ?? ''
      );
      const itemTerm = itemTermRaw ? this.normalizeTerm(itemTermRaw) : filterTerm;

      // 2026-12-09：备用时间字段也计入“有排考信息”判定——JSON 行的日期可能只在
      // startDate/endDate，时间可能只在 startTime/endTime；地点字段须含 examSite
      //（真实行用 examSite，原回退链无此字段会导致有考场也被判为考核项）。
      const rawExamTime = this.cleanText(
        item.examTime ?? item.timeRange ?? item.examDate ?? item.date ??
          item.startDate ?? item.endDate ?? ''
      );
      const rawExamTimeAlt =
        this.normalizeExamTimeValue(item.startTime) ||
        this.normalizeExamTimeValue(item.endTime);
      const rawExamLocation = this.cleanText(
        item.examLocation ??
          item.examSite ??
          item.examRoom ??
          item.roomName ??
          item.classroomName ??
          item.classroom ??
          item.location ??
          ''
      );
      const remarks = this.cleanText(item.remarks ?? item.remark ?? '') || undefined;
      // 实测行字段（2026-12-09 chunk 519）：考试情况为数字 examSituation（1=正常，2=缓考，3=无资格，4=免试），
      // 考试类型为数字 examType（1=期末考试，2=重考）；无文本字段时按此映射，不编造其他值。
      const examStatus =
        this.cleanText(item.examStatus ?? '') ||
        ({ 1: '正常', 2: '缓考', 3: '无资格', 4: '免试' } as Record<number, string>)[
          item.examSituation
        ] ||
        undefined;
      const rawExamType = item.examMode ?? item.examType ?? filterExamType ?? '';
      const examTypeText =
        rawExamType === 1 || rawExamType === '1'
          ? '期末考试'
          : rawExamType === 2 || rawExamType === '2'
            ? '重考'
            : this.cleanText(rawExamType) || '考试';
      const deferExamButtonEnabled =
        typeof item.deferExamButtonEnabled === 'boolean' ? item.deferExamButtonEnabled : undefined;

      // 实测确认：examTime 与 examLocation 均为空时为非考试考核项
      //（备用时间字段 startTime/endTime 任一有值时也不判为考核项）
      if (!rawExamTime && !rawExamTimeAlt && !rawExamLocation) {
        exams.push({
          id: this.cleanText(String(item.id ?? '')) || `tj1-assess-${courseCode || idx + 1}-${idx + 1}`,
          entryType: 'assessment',
          courseName,
          courseCode,
          date: '',
          startTime: '',
          endTime: '',
          location: '',
          examType: remarks || '非考试考核',
          examStatus,
          remarks,
          deferExamButtonEnabled: deferExamButtonEnabled ?? false,
          term: itemTerm,
        });
        continue;
      }

      const { date, week, dayOfWeek, weekdayText, startTime, endTime } = this.parseExamDateTime(item);

      const combinedLocation = this.cleanText(item.examLocation ?? item.examSite ?? '');
      let location = combinedLocation;
      if (!location) {
        const campusPart = this.cleanText(item.campusI18n ?? item.campusName ?? item.campus ?? '');
        const roomPart = this.cleanText(
          item.examRoom ?? item.roomName ?? item.classroomName ?? item.classroom ?? item.location ?? ''
        );
        location =
          roomPart && campusPart && !roomPart.includes(campusPart)
            ? `${campusPart} ${roomPart}`
            : roomPart || campusPart || '待定考场';
      }

      let status: ExamSchedule['status'] = item.status;
      if (!status && /^\d{4}-\d{1,2}-\d{1,2}$/.test(date) && startTime && endTime) {
        const startTs = new Date(`${date}T${startTime}:00`).getTime();
        const endTs = new Date(`${date}T${endTime}:00`).getTime();
        if (!isNaN(startTs) && !isNaN(endTs)) {
          if (now > endTs) status = 'finished';
          else if (now >= startTs && now <= endTs) status = 'ongoing';
          else status = 'upcoming';
        }
      }

      exams.push({
        id: this.cleanText(String(item.id ?? '')) || `tj1-exam-${courseCode || idx + 1}-${idx + 1}`,
        entryType: 'exam',
        courseName,
        courseCode,
        date,
        week,
        dayOfWeek,
        weekdayText,
        startTime: startTime || '08:30',
        endTime: endTime || '10:30',
        location,
        examType: examTypeText,
        examStatus,
        remarks,
        deferExamButtonEnabled,
        status: status || 'upcoming',
        term: itemTerm,
      });
    }

    return exams;
  }

  /**
   * 从 /classroomUsageReport HTML 页面提取教室报表行（1-11 节，橙色=已占用）
   */
  private parseClassroomsHtml(html: string): any {
    const fullText = stripHtmlTags(html);
    const totalMatch = fullText.match(/共\s*(\d+)\s*条/);
    const total = totalMatch ? Number(totalMatch[1]) : undefined;

    const tables = extractHtmlTables(html);
    const reportTable = tables.find((t) => {
      const headers = t.headers.length > 0 ? t.headers : t.rows[0]?.map((c) => c.text) || [];
      return headers.some((h) => h.includes('教室')) && headers.some((h) => h.includes('1'));
    });

    if (!reportTable || reportTable.rows.length <= 1) {
      return { total, rows: [] };
    }

    const headers = reportTable.headers.length > 0 ? reportTable.headers : reportTable.rows[0].map((c) => c.text);
    const headerMap = this.resolveHeaderIndexMap(headers);
    const sectionColIndices = new Map<number, number>();
    headers.forEach((h, idx) => {
      const m = this.cleanText(h).match(/^第?(\d{1,2})节?$/);
      if (m) {
        const sec = Number(m[1]);
        if (sec >= 1 && sec <= TONGJI_MAX_SECTION) {
          sectionColIndices.set(sec, idx);
        }
      }
    });

    const dataRows =
      reportTable.rows[0].every((c) => c.isHeader) || reportTable.headers.length > 0
        ? reportTable.rows.slice(1)
        : reportTable.rows;

    const rows = dataRows
      .filter((row) => !row.every((c) => c.isHeader))
      .map((row) => {
        const classroomName = this.getCellTextByHeaders(row, headerMap, ['教室名称', '教室']);
        if (!classroomName) return null;
        const highlightedSectionsOrange: number[] = [];
        for (const [sec, colIdx] of sectionColIndices.entries()) {
          const cell = row[colIdx];
          if (!cell) continue;
          const marker = `${cell.attrs} ${cell.rawHtml}`.toLowerCase();
          if (
            marker.includes('orange') ||
            marker.includes('#ff') ||
            marker.includes('#f5') ||
            marker.includes('#fa') ||
            marker.includes('#e67') ||
            /rgb\(\s*255\s*,\s*1\d{2}/.test(marker) ||
            marker.includes('occupied') ||
            marker.includes('highlight') ||
            marker.includes('used') ||
            marker.includes('bg-warning')
          ) {
            highlightedSectionsOrange.push(sec);
          }
        }
        return {
          semester: this.getCellTextByHeaders(row, headerMap, ['学期']),
          classroomName,
          building: this.getCellTextByHeaders(row, headerMap, ['教学楼']),
          campus: this.getCellTextByHeaders(row, headerMap, ['校区']),
          week: this.getCellTextByHeaders(row, headerMap, ['周次']),
          weekday: this.getCellTextByHeaders(row, headerMap, ['星期']),
          highlightedSectionsOrange,
        };
      })
      .filter(Boolean);

    return { total, rows };
  }

  /**
   * 解析教室使用情况报表原始数据
   *
   * 真实接口（2026-12-12 前端 bundle 逆向）：POST classroomUsageReportCountQuery，
   * 行含 calendarName/classroomName/towerName/campusI18n/weekAt/weekDayStr/timeBit；
   * timeBit 为占用位图（bit sec-1 = 1 ⇔ 第 sec 节已占用，页面橙色高亮），
   * 空闲节次 = 1-11 节中除占用外的节次。
   * 历史兼容：HTML 表格橙色高亮行（2026-11-25 用户确认橙色 = 已占用）与
   * [UNVERIFIED] JSON 猜测格式（`freeSections` / `occupiedSections`），节次范围 1-11。
   */
  override async parseClassrooms(rawData: string | object): Promise<EmptyClassroom[]> {
    const normalizedInput = this.isHtmlDocument(rawData)
      ? (() => {
          this.assertNotCasLoginHtml(rawData);
          return this.parseClassroomsHtml(rawData);
        })()
      : rawData;

    const payload = this.unwrapEnvelope(normalizedInput);
    if (!payload) return [];

    const reportObj =
      payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      payload.classroomUsageReport &&
      typeof payload.classroomUsageReport === 'object'
        ? payload.classroomUsageReport
        : payload;

    const rawItems = Array.isArray(reportObj?.rows)
      ? reportObj.rows
      : this.extractArray(reportObj, [
          'list',
          'dataList',
          'records',
          'classrooms',
          'roomList',
          'rooms',
        ]);

    const pageTotal =
      typeof reportObj?.total_ === 'number'
        ? reportObj.total_
        : typeof reportObj?.total === 'number'
          ? reportObj.total
          : undefined;
    const classrooms: EmptyClassroom[] = [];

    for (let idx = 0; idx < rawItems.length; idx++) {
      const item = rawItems[idx];
      if (!item || typeof item !== 'object') continue;

      // 真实接口行：timeBit 占用位图（bit sec-1 = 1 ⇔ 第 sec 节已占用）
      if (item.timeBit !== undefined && item.classroomName !== undefined) {
        const building = this.cleanText(item.towerName ?? item.building ?? '教学楼');
        const roomName = this.cleanText(item.classroomName);
        const campus = this.normalizeCampus(
          item.campusI18n ?? item.campus,
          `${building} ${roomName}`
        );
        const timeBit = Number(item.timeBit);
        const highlightedSections = ALL_SECTIONS.filter(
          (sec) =>
            Number.isFinite(timeBit) &&
            Math.floor(timeBit / 2 ** (sec - 1)) % 2 === 1
        );
        const availableSections = ALL_SECTIONS.filter(
          (sec) => !highlightedSections.includes(sec)
        );
        const weekday = this.parseWeekDayValue(item.weekDayStr ?? item.weekDay);
        const weekNum = Number(item.weekAt ?? item.week);
        classrooms.push({
          id:
            this.cleanText(String(item.id ?? item.classroomId ?? '')) ||
            `tj1-room-${campus}-${building}-${roomName}-w${weekNum || 0}-d${weekday || 0}-${idx + 1}`,
          campus,
          building,
          roomName,
          capacity: undefined,
          availableSections,
          isAvailable: availableSections.length > 0,
          semester: item.calendarName
            ? this.normalizeTerm(item.calendarName)
            : item.semester
              ? this.normalizeTerm(item.semester)
              : undefined,
          week: Number.isFinite(weekNum) && weekNum > 0 ? weekNum : undefined,
          weekdays: weekday ? [weekday] : undefined,
          dayOfWeek: weekday,
          highlightedSections,
          meaningUnverified: false,
          pageTotal,
        });
        continue;
      }

      const isTableRow =
        Array.isArray(item.highlightedSectionsOrange) ||
        (item.sections && typeof item.sections === 'object') ||
        (item.classroomName !== undefined && item.semester !== undefined);

      if (isTableRow) {
        const building = this.cleanText(item.building ?? '教学楼');
        const roomName = this.cleanText(item.classroomName ?? item.roomName ?? `${building} ${idx + 101}`);
        const campus = this.normalizeCampus(item.campus, `${building} ${roomName}`);

        const rawHighlighted = Array.isArray(item.highlightedSectionsOrange)
          ? item.highlightedSectionsOrange
          : Array.isArray(item.highlightedSections)
            ? item.highlightedSections
            : [];
        const highlightedSections = Array.from(
          new Set<number>(
            rawHighlighted
              .map((n: any) => Number(n))
              .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= TONGJI_MAX_SECTION)
          )
        ).sort((a, b) => a - b);

        let weekdays: number[] | undefined;
        if (typeof item.weekday === 'string' && item.weekday.trim()) {
          weekdays = Array.from(
            new Set<number>(
              item.weekday
                .split(/[,，\s]+/)
                .map((s: string) => parseInt(s, 10))
                .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 7)
            )
          ).sort((a, b) => a - b);
        } else if (Array.isArray(item.weekday)) {
          weekdays = Array.from(
            new Set<number>(
              item.weekday
                .map((n: any) => Number(n))
                .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 7)
            )
          ).sort((a, b) => a - b);
        }

        const weekNum = Number(item.week);

        // 橙色高亮 = 已占用（用户 2026-11-25 确认）；空闲 = 1-11 节中除高亮外的节次。
        const availableSections = ALL_SECTIONS.filter((sec) => !highlightedSections.includes(sec));

        classrooms.push({
          id: this.cleanText(String(item.id ?? '')) || `tj1-room-${campus}-${building}-${roomName}-${idx + 1}`,
          campus,
          building,
          roomName,
          capacity: undefined,
          availableSections,
          isAvailable: availableSections.length > 0,
          semester: item.semester ? this.normalizeTerm(item.semester) : undefined,
          week: Number.isFinite(weekNum) && weekNum > 0 ? weekNum : undefined,
          weekdays,
          dayOfWeek: weekdays && weekdays.length === 1 ? weekdays[0] : undefined,
          highlightedSections,
          meaningUnverified: false,
          pageTotal,
        });
        continue;
      }

      // [UNVERIFIED] JSON API 兼容分支（1-11 节）
      const building = this.cleanText(
        item.towerName ?? item.buildingName ?? item.building ?? item.jxlmc ?? '教学楼'
      );
      const roomName = this.cleanText(
        item.roomName ?? item.classroomName ?? item.name ?? item.jsmc ?? `${building} ${idx + 101}`
      );
      const campus = this.normalizeCampus(
        item.campusI18n ?? item.campusName ?? item.campus ?? item.xqmc,
        `${building} ${roomName}`
      );

      let availableSections: number[] = [];
      const rawFree = item.availableSections ?? item.freeSections ?? item.idleSections;
      const rawOccupied = item.occupiedSections ?? item.busySections ?? item.usedSections;

      if (Array.isArray(rawFree)) {
        availableSections = rawFree
          .map((n: any) => Number(n))
          .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= TONGJI_MAX_SECTION)
          .sort((a: number, b: number) => a - b);
      } else if (Array.isArray(rawOccupied)) {
        const occupiedSet = new Set(
          rawOccupied.map((n: any) => Number(n)).filter((n: number) => Number.isInteger(n))
        );
        availableSections = ALL_SECTIONS.filter((sec) => !occupiedSet.has(sec));
      } else {
        availableSections = [...ALL_SECTIONS];
      }

      const capacityNum = Number(item.capacity ?? item.seatCount ?? item.rnrs);

      // [UNVERIFIED] JSON 分支若给出 occupiedSections，同步为 highlightedSections（已占用）。
      const highlightedSections = Array.isArray(rawOccupied)
        ? [...new Set(
            rawOccupied
              .map((n: any) => Number(n))
              .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= TONGJI_MAX_SECTION)
          )].sort((a: number, b: number) => a - b)
        : undefined;

      classrooms.push({
        id: this.cleanText(String(item.id ?? item.classroomId ?? '')) || `tj1-room-${idx + 1}`,
        campus,
        building,
        roomName,
        capacity: Number.isFinite(capacityNum) && capacityNum > 0 ? capacityNum : undefined,
        availableSections,
        date: this.cleanText(item.date ?? '') || undefined,
        dayOfWeek: item.dayOfWeek ? this.normalizeDayOfWeek(item.dayOfWeek) : undefined,
        isAvailable: item.isAvailable ?? availableSections.length > 0,
        highlightedSections,
      });
    }

    return classrooms;
  }
}
