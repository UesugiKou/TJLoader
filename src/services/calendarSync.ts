import { Capacitor } from '@capacitor/core';
import { CapacitorCalendar } from '@ebarooni/capacitor-calendar';
import { StorageService } from './storage';
import type { Course, ExamSchedule } from '@/types/campus';
import {
  expandCourseOccurrences,
  buildExamEventWindow,
  type CourseOccurrence,
} from '@/utils/calendar';

/** 课程日程提醒：开始前 15 分钟（系统日历事件自带提醒，不依赖 App 在后台运行） */
export const COURSE_ALERT_MINUTES_BEFORE = 15;
/** 考试日程提醒：开始前 60 分钟（与考试 .ics 导出的 VALARM 一致） */
export const EXAM_ALERT_MINUTES_BEFORE = 60;

/** 专用日历名称（learnX 式：课程与考试各写一个专用日历，便于在系统日历中开关） */
export const DEDICATED_COURSE_CALENDAR_TITLE = 'TJLoader 课表';
export const DEDICATED_EXAM_CALENDAR_TITLE = 'TJLoader 考试';
const DEDICATED_COURSE_CALENDAR_COLOR = '#0A84FF';
const DEDICATED_EXAM_CALENDAR_COLOR = '#FF9F0A';

/** 是否使用专用日历的偏好（默认关闭，保持现有默认日历与仅写入权限模型） */
const USE_DEDICATED_CALENDAR_KEY = 'calendar_sync_use_dedicated';

/** 自定义专用日历名称的偏好键（课程/考试分别可改，默认现名） */
const COURSE_CALENDAR_TITLE_KEY = 'calendar_sync_course_calendar_title';
const EXAM_CALENDAR_TITLE_KEY = 'calendar_sync_exam_calendar_title';

/**
 * 导入课程勾选的偏好键：存“被取消勾选的课程标识”集合（排除集）。
 * 用排除集而非选中集，新出现的课程不在集合里、默认勾选；
 * 退课等场景取消勾选后，下次导入沿用。
 */
const EXCLUDED_COURSE_KEYS_KEY = 'calendar_sync_excluded_course_keys';

/**
 * 清洗事件地点（纯函数，可单测）：纯数字长串是教室/课程代码混入 location
 * （如 roomIdI18n 返回数字 id），写进日历会被 iOS 解析成电话号码，直接丢弃；
 * 「未定地点」同样不写。
 */
export function sanitizeEventLocation(location?: string | null): string | undefined {
  const text = (location || '').trim();
  if (!text || text === '未定地点') return undefined;
  const digits = text.replace(/\D/g, '');
  if (digits.length >= 6 && /^\+?[\d\s-]+$/.test(text)) return undefined;
  return text;
}

/** 归一化自定义日历名：去空白，空值回退默认名（纯函数，可单测） */
export function normalizeCalendarTitle(
  title: string | null | undefined,
  fallback: string
): string {
  const t = (title || '').trim();
  return t || fallback;
}

/**
 * 导入勾选的课程稳定标识（纯函数，可单测）。
 * 按课程聚合：同一门课多个时段（不同星期/节次）共用一个标识，
 * 勾选/取消一次作用于全部时段（退课场景）。优先课程代码，
 * 无代码时用课程名。
 */
export function courseImportKey(course: Course): string {
  const code = (course.code || course.newCourseCode || '').trim();
  return code ? `code:${code}` : `name:${course.name.trim()}`;
}

/** 导入勾选列表的一项：一门课（聚合其全部时段） */
export interface CourseImportGroup {
  key: string;
  name: string;
  code?: string;
  /** 时段摘要，如「周一 第1-2节 · 周三 第3-4节」 */
  slotsText: string;
  slotCount: number;
}

const WEEKDAY_LABELS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 把课程记录按课程聚合为勾选列表（保持首次出现顺序，纯函数，可单测） */
export function groupCoursesForImport(courses: Course[]): CourseImportGroup[] {
  const groups = new Map<string, CourseImportGroup & { slots: string[] }>();
  for (const course of courses) {
    const key = courseImportKey(course);
    const slot = `${WEEKDAY_LABELS[course.dayOfWeek] || `周${course.dayOfWeek}`} 第${course.startSection}-${course.endSection}节`;
    const existing = groups.get(key);
    if (existing) {
      if (!existing.slots.includes(slot)) existing.slots.push(slot);
      existing.slotCount++;
    } else {
      groups.set(key, {
        key,
        name: course.name,
        code: course.code || course.newCourseCode,
        slotsText: '',
        slotCount: 1,
        slots: [slot],
      });
    }
  }
  return Array.from(groups.values()).map(({ slots, ...g }) => ({
    ...g,
    slotsText: slots.join(' · '),
  }));
}

/** 按排除集过滤待导入课程（被取消勾选的整门课全部时段都不导入，纯函数，可单测） */
export function filterCoursesForImport(
  courses: Course[],
  excludedKeys: Iterable<string>
): Course[] {
  const excluded = new Set(excludedKeys);
  if (excluded.size === 0) return courses;
  return courses.filter((c) => !excluded.has(courseImportKey(c)));
}

/**
 * 系统日历同步服务：把课程与考试写进手机系统日历（iOS 日历 / Android 日历）。
 *
 * 权限模型（无需任何开发者平台申请、不用 OAuth）：
 * - 仅使用设备原生日历接口（iOS EventKit / Android Calendar Provider）；
 * - 运行时由系统弹窗授权：iOS 申请“仅写入”，Android 申请读+写（创建事件所需）；
 * - 本服务从不读取用户原有日程，只创建/删除自己写入的日程。
 * 当前浏览器环境无法调用原生接口，此时请使用 .ics 导出导入。
 */

export interface CalendarSyncRecord {
  /** 已写入系统日历的课程日程事件 ID */
  courseEventIds: string[];
  /** 已写入系统日历的考试日程事件 ID */
  examEventIds: string[];
  /** 上次同步时间戳（毫秒） */
  syncedAt: number;
  /** 同步时使用的学期第 1 周周一日期 */
  termStartDate: string;
  /** 课程日程数量 */
  courseCount: number;
  /** 考试日程数量 */
  examCount: number;
}

const SYNC_RECORD_KEY = 'calendar_sync_record';

const emptyRecord = (): CalendarSyncRecord => ({
  courseEventIds: [],
  examEventIds: [],
  syncedAt: 0,
  termStartDate: '',
  courseCount: 0,
  examCount: 0,
});

export class CalendarSyncService {
  /** 系统日历同步仅在原生 App 内可用（网页无原生日历接口） */
  static isNativeSyncSupported(): boolean {
    return Capacitor.isNativePlatform();
  }

  /** 读取“使用专用日历”偏好（默认 false：写默认日历，仅需写入权限） */
  static async getUseDedicatedCalendar(): Promise<boolean> {
    const v = await StorageService.get<boolean>(USE_DEDICATED_CALENDAR_KEY);
    return v === true;
  }

  /** 保存“使用专用日历”偏好 */
  static async setUseDedicatedCalendar(enabled: boolean): Promise<void> {
    await StorageService.set(USE_DEDICATED_CALENDAR_KEY, enabled);
  }

  /** 读取自定义专用日历名称（未设置/为空时为默认名） */
  static async getCalendarTitles(): Promise<{ courseTitle: string; examTitle: string }> {
    const [course, exam] = await Promise.all([
      StorageService.get<string>(COURSE_CALENDAR_TITLE_KEY),
      StorageService.get<string>(EXAM_CALENDAR_TITLE_KEY),
    ]);
    return {
      courseTitle: normalizeCalendarTitle(course, DEDICATED_COURSE_CALENDAR_TITLE),
      examTitle: normalizeCalendarTitle(exam, DEDICATED_EXAM_CALENDAR_TITLE),
    };
  }

  /** 保存自定义专用日历名称（空值存默认名） */
  static async setCalendarTitles(titles: {
    courseTitle?: string;
    examTitle?: string;
  }): Promise<void> {
    if (titles.courseTitle !== undefined) {
      await StorageService.set(
        COURSE_CALENDAR_TITLE_KEY,
        normalizeCalendarTitle(titles.courseTitle, DEDICATED_COURSE_CALENDAR_TITLE)
      );
    }
    if (titles.examTitle !== undefined) {
      await StorageService.set(
        EXAM_CALENDAR_TITLE_KEY,
        normalizeCalendarTitle(titles.examTitle, DEDICATED_EXAM_CALENDAR_TITLE)
      );
    }
  }

  /** 读取被取消勾选的课程标识集合（默认空集 = 全部导入） */
  static async getExcludedCourseKeys(): Promise<string[]> {
    const v = await StorageService.get<string[]>(EXCLUDED_COURSE_KEYS_KEY);
    return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : [];
  }

  /** 保存被取消勾选的课程标识集合 */
  static async setExcludedCourseKeys(keys: string[]): Promise<void> {
    await StorageService.set(EXCLUDED_COURSE_KEYS_KEY, Array.from(new Set(keys)));
  }

  /** 在日历列表中按标题查找专用日历（纯函数，可单测） */
  static findCalendarByTitle(
    calendars: Array<{ id: string; title: string }>,
    title: string
  ): string | null {
    const found = calendars.find((c) => c.title === title);
    return found ? found.id : null;
  }

  /**
   * 查找或创建专用日历，返回其 id；失败时带 error 原因。
   * 注意：列出/创建日历需要完整日历权限（读+写）。iOS 上若此前只授予了
   * 「仅写入」或拒绝过完整权限，requestFullCalendarAccess 会直接返回 denied
   * 不再弹窗——旧逻辑把失败静默吞掉回退默认日历，用户开着「写入专用日历」
   * 事件却落在默认「日历」里且无任何提示。现由调用方把 error 明确抛出。
   */
  private static async getOrCreateDedicatedCalendar(
    title: string,
    color: string,
    alsoCleanupTitles: string[] = []
  ): Promise<{ writeId: string | null; cleanupIds: string[]; error?: string }> {
    try {
      const { result } = await CapacitorCalendar.requestFullCalendarAccess();
      if (result !== 'granted') {
        return {
          writeId: null,
          cleanupIds: [],
          error: `未获得完整日历权限，无法写入专用日历「${title}」。请在系统设置中允许 TJLoader 访问日历（完整访问）后重试，或关闭「写入专用日历」同步到默认日历`,
        };
      }
      const { result: calendars } = await CapacitorCalendar.listCalendars();
      // 清理范围同时认新名与旧名（改名前写入旧日历的事件也要清掉；
      // 备注标记不变本已覆盖，这里再按日历归属兜底）。旧日历本身不删除。
      const cleanupIds = Array.from(
        new Set(
          [title, ...alsoCleanupTitles]
            .map((t) => this.findCalendarByTitle(calendars, t))
            .filter((id): id is string => !!id)
        )
      );
      const existingCal = calendars.find((c) => c.title === title);
      if (existingCal) {
        if ((existingCal as any).allowsContentModifications === false) {
          return {
            writeId: null,
            cleanupIds,
            error: `专用日历「${title}」不允许修改（可能是订阅/只读日历），请改一个日历名称后重试`,
          };
        }
        return { writeId: existingCal.id, cleanupIds };
      }
      const { result: id } = await CapacitorCalendar.createCalendar({ title, color });
      if (!id) {
        return {
          writeId: null,
          cleanupIds,
          error: `创建专用日历「${title}」失败，请重试或关闭「写入专用日历」同步到默认日历`,
        };
      }
      // 创建后回读确认：插件在 calendarId 查不到时会静默写默认日历，
      // 先确认新日历确实存在于列表中再拿它写入。
      const { result: after } = await CapacitorCalendar.listCalendars();
      if (!after.some((c) => c.id === id)) {
        return {
          writeId: null,
          cleanupIds,
          error: `创建专用日历「${title}」后未能确认其存在，已中止同步以免写入默认日历，请重试`,
        };
      }
      cleanupIds.push(id);
      return { writeId: id, cleanupIds };
    } catch (err: any) {
      return {
        writeId: null,
        cleanupIds: [],
        error: `专用日历「${title}」不可用：${err?.message || err || '未知错误'}。请重试，或关闭「写入专用日历」同步到默认日历`,
      };
    }
  }

  /** 按标题查找已存在的日历 id 集合（不创建；权限被拒返回空集） */
  private static async findExistingCalendarIds(titles: string[]): Promise<string[]> {
    try {
      const { result } = await CapacitorCalendar.requestFullCalendarAccess();
      if (result !== 'granted') return [];
      const { result: calendars } = await CapacitorCalendar.listCalendars();
      return Array.from(
        new Set(
          titles
            .map((t) => this.findCalendarByTitle(calendars, t))
            .filter((id): id is string => !!id)
        )
      );
    } catch {
      return [];
    }
  }

  static async getSyncRecord(): Promise<CalendarSyncRecord | null> {
    const record = await StorageService.get<CalendarSyncRecord>(SYNC_RECORD_KEY);
    return record && (record.courseEventIds.length > 0 || record.examEventIds.length > 0)
      ? record
      : null;
  }

  private static async saveRecord(record: CalendarSyncRecord): Promise<void> {
    await StorageService.set(SYNC_RECORD_KEY, record);
  }

  /**
   * 确保拥有写入权限。
   * iOS：先申请“仅写入”；Android：创建事件需同时申请读+写。
   */
  private static async ensureWritePermission(): Promise<void> {
    if (Capacitor.getPlatform() === 'android') {
      const { result } = await CapacitorCalendar.requestFullCalendarAccess();
      if (result !== 'granted') {
        throw new Error('未获得系统日历权限，请在系统设置中允许 TJLoader 访问日历后重试');
      }
      return;
    }
    const { result } = await CapacitorCalendar.requestWriteOnlyCalendarAccess();
    if (result !== 'granted') {
      throw new Error('未获得系统日历写入权限，请在系统设置中允许后重试');
    }
  }

  private static async deleteEventsByIds(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    try {
      await CapacitorCalendar.deleteEventsById({ ids });
    } catch {
      // 已删或不存在的日程忽略
    }
  }

  /**
   * 从日历事件列表中挑出本应用此前写入的旧事件（纯函数，可单测）。
   * 判定：事件备注以本应用标记开头（课程 "TJLoader 课程" / 考试
   * "TJLoader 考试"），或事件位于本应用专用日历内。用户手动建的事件
   * 备注不带标记、也不在专用日历里，不会被选中。
   */
  static selectStaleEventIds(
    events: Array<{ id: string; description?: string; calendarId?: string }>,
    marker: string,
    dedicatedCalendarId?: string | string[] | null
  ): string[] {
    const calendarIds = new Set(
      (Array.isArray(dedicatedCalendarId)
        ? dedicatedCalendarId
        : dedicatedCalendarId
          ? [dedicatedCalendarId]
          : []
      ).filter(Boolean)
    );
    const ids: string[] = [];
    for (const ev of events) {
      if (!ev.id) continue;
      const byMarker = (ev.description || '').startsWith(marker);
      const byCalendar = !!ev.calendarId && calendarIds.has(ev.calendarId);
      if (byMarker || byCalendar) ids.push(ev.id);
    }
    return Array.from(new Set(ids));
  }

  /**
   * 重导入前清理旧事件：不依赖本地保存的事件 ID（重装/换包后 ID 记录
   * 丢失时旧事件仍在日历里，旧逻辑删不掉导致每节课重复两份）。
   * 申请完整日历权限后扫描时间窗内事件，按标记/专用日历挑出本应用
   * 旧事件删除；权限被拒或扫描失败时回退到仅删本地记录的 ID。
   */
  private static async cleanupStaleEvents(
    marker: string,
    recordedIds: string[],
    rangeStart: number,
    rangeEnd: number,
    dedicatedCalendarId?: string | string[] | null
  ): Promise<void> {
    const ids = new Set<string>(recordedIds);
    try {
      const { result } = await CapacitorCalendar.requestFullCalendarAccess();
      if (result === 'granted') {
        const { result: events } = await CapacitorCalendar.listEventsInRange({
          startDate: rangeStart,
          endDate: rangeEnd,
        });
        for (const id of this.selectStaleEventIds(events, marker, dedicatedCalendarId)) {
          ids.add(id);
        }
      }
    } catch {
      // 扫描失败不阻塞同步，至少删本地记录的 ID
    }
    await this.deleteEventsByIds(Array.from(ids));
  }

  /**
   * 创建单个日程；iOS 上若“仅写入”权限仍被系统拒绝，升级申请完整权限后重试一次。
   */
  private static async createEventWithEscalation(
    options: Parameters<typeof CapacitorCalendar.createEvent>[0],
    escalated: { value: boolean }
  ): Promise<string> {
    try {
      const { result } = await CapacitorCalendar.createEvent(options);
      return result;
    } catch (err) {
      if (!escalated.value && Capacitor.getPlatform() === 'ios') {
        escalated.value = true;
        const { result } = await CapacitorCalendar.requestFullCalendarAccess();
        if (result === 'granted') {
          const retry = await CapacitorCalendar.createEvent(options);
          return retry.result;
        }
      }
      throw err;
    }
  }

  /**
   * 构造单次课程的 createEvent 参数（纯函数，可单测）。
   * 含开始前提醒（alertOffsetInMinutes，默认 15 分钟），提醒由系统日历触发，
   * 不依赖 App 在后台运行；calendarId 为空时写默认日历。
   * alertMinutesBefore 为 0 时不加提醒——课前提醒（本地通知）开启时用此值，
   * 避免同一节课同时收到日历提醒和本地通知提醒。
   */
  static buildCourseCreateEventOptions(
    occ: CourseOccurrence,
    calendarId?: string | null,
    alertMinutesBefore: number = COURSE_ALERT_MINUTES_BEFORE
  ): Parameters<typeof CapacitorCalendar.createEvent>[0] {
    return {
      title: occ.course.name,
      ...(calendarId ? { calendarId } : {}),
      location: sanitizeEventLocation(occ.course.location),
      startDate: occ.start.getTime(),
      endDate: occ.end.getTime(),
      ...(alertMinutesBefore > 0
        ? { alertOffsetInMinutes: alertMinutesBefore }
        : {}),
      notes: [
        `TJLoader 课程 · 第 ${occ.week} 周`,
        occ.course.teacher ? `教师：${occ.course.teacher}` : '',
        occ.course.code ? `课号：${occ.course.code}` : '',
        `节次：第 ${occ.course.startSection}-${occ.course.endSection} 节`,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  /**
   * 构造单场考试的 createEvent 参数（纯函数，可单测）。
   * 含开始前 60 分钟提醒（与考试 .ics 的 VALARM 一致）。
   */
  static buildExamCreateEventOptions(
    exam: ExamSchedule,
    window: { start: Date; end: Date },
    calendarId?: string | null
  ): Parameters<typeof CapacitorCalendar.createEvent>[0] {
    return {
      title: `${exam.courseName}（考试）`,
      ...(calendarId ? { calendarId } : {}),
      location: sanitizeEventLocation(exam.location),
      startDate: window.start.getTime(),
      endDate: window.end.getTime(),
      alertOffsetInMinutes: EXAM_ALERT_MINUTES_BEFORE,
      notes: [
        'TJLoader 考试',
        exam.courseCode ? `课程代码：${exam.courseCode}` : '',
        exam.examType ? `考试形式：${exam.examType}` : '',
        exam.remarks ? `备注：${exam.remarks}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  /**
   * 同步课程日程到系统日历：先删除上次同步的课程日程，再按周次逐条写入。
   * 返回实际写入与失败的数量（单条失败不中断整体同步）。
   */
  static async syncCourses(
    courses: Course[],
    termStartDate: string,
    options: {
      useDedicatedCalendar?: boolean;
      courseAlertMinutes?: number;
      calendarTitle?: string;
    } = {}
  ): Promise<{ created: number; failed: number }> {
    if (!this.isNativeSyncSupported()) {
      throw new Error('系统日历同步仅在 App 内可用，当前环境请使用 .ics 导出');
    }
    // 专用日历需要完整权限，必须先于「仅写入」申请：iOS 先授仅写入后，
    // 完整权限申请可能不再弹窗直接 denied，专用日历就永远建不了。
    if (!options.useDedicatedCalendar) {
      await this.ensureWritePermission();
    }

    const record = (await this.getSyncRecord()) ?? emptyRecord();

    const courseTitle = normalizeCalendarTitle(
      options.calendarTitle ?? (await this.getCalendarTitles()).courseTitle,
      DEDICATED_COURSE_CALENDAR_TITLE
    );
    const dedicated = options.useDedicatedCalendar
      ? await this.getOrCreateDedicatedCalendar(
          courseTitle,
          DEDICATED_COURSE_CALENDAR_COLOR,
          [DEDICATED_COURSE_CALENDAR_TITLE]
        )
      : { writeId: null, cleanupIds: [] as string[] };
    if (options.useDedicatedCalendar && !dedicated.writeId) {
      // 不静默回退默认日历：明确报错且不清理/不写入，用户处理后重同步。
      throw new Error(dedicated.error || `专用日历「${courseTitle}」不可用`);
    }
    const calendarId = dedicated.writeId;

    // 清理旧课程事件：本地记录 ID + 扫描标记/专用日历（防重装后重复；
    // 改名后旧日历事件靠备注标记 + 旧名日历归属一并清掉，被取消勾选
    // 课程的旧事件同理清除）。旧日历本身不删除，由用户在系统日历管理。
    const termStartMs = new Date(termStartDate + 'T00:00:00').getTime();
    const anchor = Number.isFinite(termStartMs) ? termStartMs : Date.now();
    await this.cleanupStaleEvents(
      'TJLoader 课程',
      record.courseEventIds,
      anchor - 370 * 24 * 3600 * 1000,
      anchor + 370 * 24 * 3600 * 1000,
      dedicated.cleanupIds
    );

    const occurrences = expandCourseOccurrences(courses, termStartDate);
    const createdIds: string[] = [];
    let failed = 0;
    const escalated = { value: false };
    // courseAlertMinutes 未指定时默认 15 分钟；传 0 表示不加日历提醒
    //（课前提醒开启时由本地通知负责提醒，避免同一节课提醒两次）。
    const courseAlertMinutes =
      options.courseAlertMinutes ?? COURSE_ALERT_MINUTES_BEFORE;
    for (const occ of occurrences) {
      try {
        const id = await this.createEventWithEscalation(
          this.buildCourseCreateEventOptions(occ, calendarId, courseAlertMinutes),
          escalated
        );
        createdIds.push(id);
      } catch {
        failed++;
      }
    }

    await this.saveRecord({
      ...record,
      courseEventIds: createdIds,
      courseCount: createdIds.length,
      termStartDate,
      syncedAt: Date.now(),
    });
    return { created: createdIds.length, failed };
  }

  /**
   * 同步考试日程到系统日历：仅有排考时间地点的考试行可同步，非考试考核项跳过。
   * 同样先删除上次同步的考试日程，再逐条写入。
   */
  static async syncExams(
    exams: ExamSchedule[],
    options: { useDedicatedCalendar?: boolean; calendarTitle?: string } = {}
  ): Promise<{ created: number; skipped: number; failed: number }> {
    if (!this.isNativeSyncSupported()) {
      throw new Error('系统日历同步仅在 App 内可用，当前环境请使用 .ics 导出');
    }
    // 同 syncCourses：专用日历的完整权限先于「仅写入」申请。
    if (!options.useDedicatedCalendar) {
      await this.ensureWritePermission();
    }

    const record = (await this.getSyncRecord()) ?? emptyRecord();

    const examTitle = normalizeCalendarTitle(
      options.calendarTitle ?? (await this.getCalendarTitles()).examTitle,
      DEDICATED_EXAM_CALENDAR_TITLE
    );
    const dedicated = options.useDedicatedCalendar
      ? await this.getOrCreateDedicatedCalendar(
          examTitle,
          DEDICATED_EXAM_CALENDAR_COLOR,
          [DEDICATED_EXAM_CALENDAR_TITLE]
        )
      : { writeId: null, cleanupIds: [] as string[] };
    if (options.useDedicatedCalendar && !dedicated.writeId) {
      throw new Error(dedicated.error || `专用日历「${examTitle}」不可用`);
    }
    const calendarId = dedicated.writeId;

    await this.cleanupStaleEvents(
      'TJLoader 考试',
      record.examEventIds,
      Date.now() - 370 * 24 * 3600 * 1000,
      Date.now() + 370 * 24 * 3600 * 1000,
      dedicated.cleanupIds
    );

    const createdIds: string[] = [];
    let skipped = 0;
    let failed = 0;
    const escalated = { value: false };
    for (const exam of exams) {
      const window = buildExamEventWindow(exam);
      if (!window) {
        skipped++;
        continue;
      }
      try {
        const id = await this.createEventWithEscalation(
          this.buildExamCreateEventOptions(exam, window, calendarId),
          escalated
        );
        createdIds.push(id);
      } catch {
        failed++;
      }
    }

    await this.saveRecord({
      ...record,
      examEventIds: createdIds,
      examCount: createdIds.length,
      syncedAt: Date.now(),
    });
    return { created: createdIds.length, skipped, failed };
  }

  /** 清除本应用已同步到系统日历的全部课程与考试日程（记录 ID + 标记扫描） */
  static async clearSyncedEvents(): Promise<{ deleted: number }> {
    const record = await this.getSyncRecord();
    const ids = record ? [...record.courseEventIds, ...record.examEventIds] : [];
    if (this.isNativeSyncSupported()) {
      const now = Date.now();
      const titles = await this.getCalendarTitles();
      const [courseCalIds, examCalIds] = await Promise.all([
        this.findExistingCalendarIds([titles.courseTitle, DEDICATED_COURSE_CALENDAR_TITLE]),
        this.findExistingCalendarIds([titles.examTitle, DEDICATED_EXAM_CALENDAR_TITLE]),
      ]);
      await this.cleanupStaleEvents('TJLoader 课程', ids, now - 370 * 24 * 3600 * 1000, now + 370 * 24 * 3600 * 1000, courseCalIds);
      await this.cleanupStaleEvents('TJLoader 考试', [], now - 370 * 24 * 3600 * 1000, now + 370 * 24 * 3600 * 1000, examCalIds);
    }
    await StorageService.remove(SYNC_RECORD_KEY);
    return { deleted: ids.length };
  }
}
