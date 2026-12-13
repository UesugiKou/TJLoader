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

  /** 在日历列表中按标题查找专用日历（纯函数，可单测） */
  static findCalendarByTitle(
    calendars: Array<{ id: string; title: string }>,
    title: string
  ): string | null {
    const found = calendars.find((c) => c.title === title);
    return found ? found.id : null;
  }

  /**
   * 查找或创建专用日历，返回其 id；失败返回 null（调用方回退到默认日历）。
   * 注意：列出/创建日历需要完整日历权限（读+写），iOS 上会从“仅写入”升级申请；
   * 用户拒绝则返回 null，不阻塞同步。
   */
  private static async getOrCreateDedicatedCalendar(
    title: string,
    color: string
  ): Promise<string | null> {
    try {
      const { result } = await CapacitorCalendar.requestFullCalendarAccess();
      if (result !== 'granted') return null;
      const { result: calendars } = await CapacitorCalendar.listCalendars();
      const existing = this.findCalendarByTitle(calendars, title);
      if (existing) return existing;
      const { result: id } = await CapacitorCalendar.createCalendar({ title, color });
      return id || null;
    } catch {
      return null;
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
      location: occ.course.location || undefined,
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
      location: exam.location || undefined,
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
    options: { useDedicatedCalendar?: boolean; courseAlertMinutes?: number } = {}
  ): Promise<{ created: number; failed: number }> {
    if (!this.isNativeSyncSupported()) {
      throw new Error('系统日历同步仅在 App 内可用，当前环境请使用 .ics 导出');
    }
    await this.ensureWritePermission();

    const record = (await this.getSyncRecord()) ?? emptyRecord();
    await this.deleteEventsByIds(record.courseEventIds);

    const calendarId = options.useDedicatedCalendar
      ? await this.getOrCreateDedicatedCalendar(
          DEDICATED_COURSE_CALENDAR_TITLE,
          DEDICATED_COURSE_CALENDAR_COLOR
        )
      : null;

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
    options: { useDedicatedCalendar?: boolean } = {}
  ): Promise<{ created: number; skipped: number; failed: number }> {
    if (!this.isNativeSyncSupported()) {
      throw new Error('系统日历同步仅在 App 内可用，当前环境请使用 .ics 导出');
    }
    await this.ensureWritePermission();

    const record = (await this.getSyncRecord()) ?? emptyRecord();
    await this.deleteEventsByIds(record.examEventIds);

    const calendarId = options.useDedicatedCalendar
      ? await this.getOrCreateDedicatedCalendar(
          DEDICATED_EXAM_CALENDAR_TITLE,
          DEDICATED_EXAM_CALENDAR_COLOR
        )
      : null;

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

  /** 清除本次 App 已同步到系统日历的全部课程与考试日程（按记录的事件 ID 删除） */
  static async clearSyncedEvents(): Promise<{ deleted: number }> {
    const record = await this.getSyncRecord();
    if (!record) return { deleted: 0 };
    const ids = [...record.courseEventIds, ...record.examEventIds];
    if (this.isNativeSyncSupported()) {
      await this.deleteEventsByIds(ids);
    }
    await StorageService.remove(SYNC_RECORD_KEY);
    return { deleted: ids.length };
  }

  /** 打开系统日历应用查看（仅原生 App） */
  static async openSystemCalendar(): Promise<void> {
    if (!this.isNativeSyncSupported()) return;
    await CapacitorCalendar.openCalendar({ date: Date.now() });
  }
}
