import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { StorageService } from './storage';
import { electronShowNotification, isElectron } from '@/utils/electron';
import type { Course } from '@/types/campus';
import { expandCourseOccurrences, type CourseOccurrence } from '@/utils/calendar';

/**
 * 课前提醒服务：用本地通知在上课前提醒（@capacitor/local-notifications）。
 *
 * 提醒由系统在指定时间触发，App 被杀掉后仍会触发，不依赖 App 在后台运行。
 * iOS 每个 App 最多 64 条待触发本地通知，因此只调度未来 14 天内的课程，
 * 并在 App 回到前台时滚动续期（见 TabsPage 的 resume 监听）。
 *
 * Electron 桌面端：主进程 Notification 没有定时调度能力，改为保存待触发
 * 清单，在调度时与回到前台续期时补触发已到时间的提醒；应用关闭期间的
 * 提醒无法弹出（见 fireDueElectronReminders）。
 */

export interface ClassReminderNotification {
  id: number;
  title: string;
  body: string;
  /** 提醒触发时间 */
  scheduleAt: Date;
}

export interface BuildClassReminderOptions {
  /** 上课前多少分钟提醒（默认 15） */
  minutesBefore?: number;
  /** 只调度未来多少天内的课程（默认 14，受 iOS 64 条上限约束） */
  daysAhead?: number;
  /** 最多调度条数（默认 20；配额：课前 20 + 勿扰 20 + Canvas 截止 16 + 自定义日程 8 = iOS 64 条上限） */
  maxCount?: number;
  /** 当前时间（仅测试注入） */
  now?: Date;
}

export const CLASS_REMINDER_MINUTES_BEFORE = 15;
export const CLASS_REMINDER_DAYS_AHEAD = 14;
export const CLASS_REMINDER_MAX_COUNT = 20;

/** 原生通知错误映射为中文提示（不把 UNErrorDomain 等原文抛给用户）。 */
export function mapNotificationError(err: unknown, action: string): Error {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/UNErrorDomain|not allowed|notificationsNotAllowed|permission|denied/i.test(msg)) {
    return new Error('未获得通知权限，请在 iOS 设置中允许 TJLoader（侧载时为容器 App）发送通知后重试');
  }
  return new Error(`${action}失败，请重试`);
}

const REMINDER_ENABLED_KEY = 'class_reminder_enabled';
const REMINDER_TERM_START_KEY = 'class_reminder_term_start';
const REMINDER_SCHEDULED_IDS_KEY = 'class_reminder_scheduled_ids';
/**
 * Electron 桌面端待触发提醒清单（主进程 Notification 没有定时调度能力，
 * 只能在应用运行时按清单弹出）。scheduleAt 存 ISO 字符串。
 */
const REMINDER_ELECTRON_PLANNED_KEY = 'class_reminder_electron_planned';
/** Electron 下已弹出过的提醒 id（避免回到前台重复弹出）。 */
const REMINDER_ELECTRON_FIRED_IDS_KEY = 'class_reminder_electron_fired_ids';

export interface ElectronPlannedReminder {
  id: number;
  title: string;
  body: string;
  /** 提醒触发时间（ISO 字符串）。 */
  scheduleAt: string;
}

/** 由课程+周次+日期+节次生成稳定的通知 id（重调度时可按 id 先取消旧的） */
function reminderIdFor(occ: CourseOccurrence): number {
  const key = `${occ.course.id || occ.course.name}|${occ.week}|${occ.date.toISOString().slice(0, 10)}|${occ.course.startSection}`;
  let hash = 5381;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
  }
  return ((hash >>> 0) % 2147483646) + 1;
}

/**
 * 由课程表构造待调度的课前提醒（纯函数，可单测）。
 * 只保留提醒时间在未来、且上课时间在 daysAhead 天内的课程，按提醒时间排序后截取 maxCount 条。
 */
export function buildClassReminderNotifications(
  courses: Course[],
  termStartDate: string | Date,
  options: BuildClassReminderOptions = {}
): ClassReminderNotification[] {
  const minutesBefore = options.minutesBefore ?? CLASS_REMINDER_MINUTES_BEFORE;
  const daysAhead = options.daysAhead ?? CLASS_REMINDER_DAYS_AHEAD;
  const maxCount = options.maxCount ?? CLASS_REMINDER_MAX_COUNT;
  const now = options.now ?? new Date();
  const horizon = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);

  const occurrences = expandCourseOccurrences(courses, termStartDate);
  const notifications: ClassReminderNotification[] = [];
  for (const occ of occurrences) {
    if (occ.start > horizon) continue;
    const scheduleAt = new Date(occ.start.getTime() - minutesBefore * 60 * 1000);
    if (scheduleAt <= now) continue;
    const startTime = `${String(occ.start.getHours()).padStart(2, '0')}:${String(occ.start.getMinutes()).padStart(2, '0')}`;
    notifications.push({
      id: reminderIdFor(occ),
      title: '上课提醒',
      body: `${occ.course.name} 将于 ${minutesBefore} 分钟后开始（${startTime}）· ${occ.course.location || '地点未定'} · 第 ${occ.week} 周`,
      scheduleAt,
    });
  }
  notifications.sort((a, b) => a.scheduleAt.getTime() - b.scheduleAt.getTime());
  const seen = new Set<number>();
  return notifications.filter((n) => !seen.has(n.id) && seen.add(n.id)).slice(0, maxCount);
}

export class ReminderService {
  /** 本地通知在原生 App 与 Electron 桌面端可用（Web 浏览器无此能力） */
  static isSupported(): boolean {
    return Capacitor.isNativePlatform() || isElectron();
  }

  /** 读取“课前提醒”开关偏好（默认关闭） */
  static async getEnabled(): Promise<boolean> {
    const v = await StorageService.get<boolean>(REMINDER_ENABLED_KEY);
    return v === true;
  }

  static async setEnabled(enabled: boolean): Promise<void> {
    await StorageService.set(REMINDER_ENABLED_KEY, enabled);
  }

  /** 上次调度提醒时使用的学期第 1 周周一日期（供回到前台续期使用） */
  static async getStoredTermStart(): Promise<string | null> {
    return StorageService.get<string>(REMINDER_TERM_START_KEY);
  }

  private static async getScheduledIds(): Promise<number[]> {
    const ids = await StorageService.get<number[]>(REMINDER_SCHEDULED_IDS_KEY);
    return Array.isArray(ids) ? ids : [];
  }

  /** 仅检查通知权限是否已授权（不弹窗，用于回到前台续期时避免重复打扰） */
  static async checkPermissionGranted(): Promise<boolean> {
    // Electron：主进程 Notification 由系统在首次弹出时授权，渲染层无需申请。
    if (isElectron()) return true;
    try {
      const check = await LocalNotifications.checkPermissions();
      return check.display === 'granted';
    } catch {
      return false;
    }
  }

  /** 确保有通知权限（未授权时弹出系统授权框），返回是否已授权 */
  static async ensurePermission(): Promise<boolean> {
    // Electron：主进程 Notification 由系统在首次弹出时授权，渲染层无需申请。
    if (isElectron()) return true;
    try {
      const check = await LocalNotifications.checkPermissions();
      if (check.display === 'granted') return true;
      const req = await LocalNotifications.requestPermissions();
      return req.display === 'granted';
    } catch {
      // 侧载容器等环境下 requestAuthorization 可能直接抛 UNErrorDomain error 1
      return false;
    }
  }

  /** Electron 下已弹出过的提醒 id */
  private static async getElectronFiredIds(): Promise<number[]> {
    const ids = await StorageService.get<number[]>(REMINDER_ELECTRON_FIRED_IDS_KEY);
    return Array.isArray(ids) ? ids : [];
  }

  /**
   * Electron：弹出清单里已到时间的提醒（仅应用运行时有效；应用关闭后
   * 主进程 Notification 无法定时触发，这是与移动端本地通知的本质区别，
   * 由回到前台续期（refreshRemindersIfEnabled）与每次调度时补触发）。
   * 无论主进程是否实际弹出（无桌面环境时 shown=false），已到时间的条目
   * 都记为已触发，避免每次回到前台重复尝试。
   */
  static async fireDueElectronReminders(
    now: Date = new Date()
  ): Promise<{ fired: number }> {
    if (!isElectron()) return { fired: 0 };
    const planned =
      (await StorageService.get<ElectronPlannedReminder[]>(REMINDER_ELECTRON_PLANNED_KEY)) ?? [];
    const firedIds = new Set(await this.getElectronFiredIds());
    let fired = 0;
    for (const n of planned) {
      if (firedIds.has(n.id)) continue;
      if (new Date(n.scheduleAt).getTime() > now.getTime()) continue;
      if (await electronShowNotification(n.title, n.body)) fired++;
      firedIds.add(n.id);
    }
    await StorageService.set(REMINDER_ELECTRON_FIRED_IDS_KEY, [...firedIds]);
    return { fired };
  }

  /**
   * 调度课前提醒：先取消上次调度的，再按当前课表调度未来 14 天内的。
   * 返回实际调度条数。未授权时抛出错误，由调用方提示用户去系统设置开启。
   * Electron 分支：只保存待触发清单并立即补触发已到时间的条目
   * （fired 计数一并返回），不经过 @capacitor/local-notifications。
   */
  static async scheduleClassReminders(
    courses: Course[],
    termStartDate: string | Date,
    options: BuildClassReminderOptions = {}
  ): Promise<{ scheduled: number; fired?: number }> {
    if (!this.isSupported()) {
      throw new Error('课前提醒仅在 App 内可用');
    }
    if (!(await this.ensurePermission())) {
      throw new Error('未获得通知权限，请在 iOS 设置中允许 TJLoader（侧载时为容器 App）发送通知后重试');
    }
    const termStart =
      typeof termStartDate === 'string' ? termStartDate : termStartDate.toISOString().slice(0, 10);
    const notifications = buildClassReminderNotifications(courses, termStartDate, options);

    if (isElectron()) {
      await Promise.all([
        StorageService.set(
          REMINDER_SCHEDULED_IDS_KEY,
          notifications.map((n) => n.id)
        ),
        StorageService.set(REMINDER_TERM_START_KEY, termStart),
        StorageService.set(
          REMINDER_ELECTRON_PLANNED_KEY,
          notifications.map((n) => ({
            id: n.id,
            title: n.title,
            body: n.body,
            scheduleAt: n.scheduleAt.toISOString(),
          }))
        ),
        StorageService.set(REMINDER_ELECTRON_FIRED_IDS_KEY, []),
      ]);
      const { fired } = await this.fireDueElectronReminders(options.now ?? new Date());
      return { scheduled: notifications.length, fired };
    }

    const oldIds = await this.getScheduledIds();
    if (oldIds.length > 0) {
      await LocalNotifications.cancel({ notifications: oldIds.map((id) => ({ id })) }).catch(
        () => undefined
      );
    }
    if (notifications.length > 0) {
      try {
        await LocalNotifications.schedule({
          notifications: notifications.map((n) => ({
            id: n.id,
            title: n.title,
            body: n.body,
            schedule: { at: n.scheduleAt },
          })),
        });
      } catch (err) {
        throw mapNotificationError(err, '开启课前提醒');
      }
    }
    await Promise.all([
      StorageService.set(
        REMINDER_SCHEDULED_IDS_KEY,
        notifications.map((n) => n.id)
      ),
      StorageService.set(REMINDER_TERM_START_KEY, termStart),
    ]);
    return { scheduled: notifications.length };
  }

  /** 取消全部已调度的课前提醒（关闭开关时调用） */
  static async cancelAllReminders(): Promise<void> {
    const ids = await this.getScheduledIds();
    if (Capacitor.isNativePlatform() && ids.length > 0) {
      await LocalNotifications.cancel({ notifications: ids.map((id) => ({ id })) }).catch(
        () => undefined
      );
    }
    if (isElectron()) {
      await Promise.all([
        StorageService.remove(REMINDER_ELECTRON_PLANNED_KEY),
        StorageService.remove(REMINDER_ELECTRON_FIRED_IDS_KEY),
      ]);
    }
    await Promise.all([
      StorageService.set(REMINDER_SCHEDULED_IDS_KEY, []),
      StorageService.remove(REMINDER_TERM_START_KEY),
    ]);
  }

  /** 开关开启时按当前课表刷新提醒；开关关闭时什么都不做 */
  static async refreshRemindersIfEnabled(
    courses: Course[],
    termStartDate: string | Date
  ): Promise<{ scheduled: number } | null> {
    if (!(await this.getEnabled())) return null;
    if (!courses || courses.length === 0) return null;
    return this.scheduleClassReminders(courses, termStartDate);
  }
}
