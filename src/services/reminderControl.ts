import { ReminderService } from './reminderService';
import { DndReminderService } from './dndReminder';
import { CalendarSyncService } from './calendarSync';
import type { Course } from '@/types/campus';

/**
 * 课前提醒 / 上课勿扰开关的共享控制逻辑（2026-12-21）。
 * 设置页「通知与提醒」与课表页导出弹窗快捷入口共用同一份：
 * 同一持久化状态源（ReminderService / DndReminderService 的 enabled 键），
 * 两处开关一致；失败抛错由调用方回滚开关并提示，成功返回调度节数。
 */

export interface ReminderToggleContext {
  /** 全部课程（调度提醒用）。 */
  courses: Course[];
  /** 学期第 1 周周一（服务端读取）；未知时传空串，开启将报错。 */
  termStartDate: string;
  termStartKnown: boolean;
  /** 导入勾选后的课程（重写已同步日历事件提醒用）。 */
  coursesForImport: Course[];
  useDedicatedCalendar: boolean;
}

/**
 * 按课前提醒开关重写已同步的课程日历事件提醒（仅已有同步记录时执行，
 * 静默失败不阻塞开关操作；下次同步课程时也会按开关重新决定）。
 */
async function rewriteSyncedCourseAlerts(
  ctx: ReminderToggleContext,
  courseAlertMinutes?: number,
): Promise<void> {
  try {
    const record = await CalendarSyncService.getSyncRecord();
    if (!record || record.courseCount === 0 || ctx.courses.length === 0) return;
    await CalendarSyncService.syncCourses(ctx.coursesForImport, ctx.termStartDate, {
      useDedicatedCalendar: ctx.useDedicatedCalendar,
      courseAlertMinutes,
    });
  } catch {
    // 重写提醒失败不阻塞，待下次同步时再按开关决定
  }
}

/** 开/关课前提醒。开启成功返回未来 14 天调度节数；失败抛错（状态不落盘）。 */
export async function setClassReminderEnabled(
  enabled: boolean,
  ctx: ReminderToggleContext,
): Promise<number> {
  if (enabled) {
    if (!ctx.termStartKnown) throw new Error('请先同步课表');
    if (!ReminderService.isSupported()) throw new Error('课前提醒仅在 App 内可用');
    const { scheduled } = await ReminderService.scheduleClassReminders(
      ctx.courses,
      ctx.termStartDate,
    );
    await ReminderService.setEnabled(true);
    // 提醒接管后，已同步的课程日历事件去掉系统日历提醒，避免同一节课提醒两次
    await rewriteSyncedCourseAlerts(ctx, 0);
    return scheduled;
  }
  await ReminderService.cancelAllReminders();
  await ReminderService.setEnabled(false);
  // 提醒关闭后，已同步的课程日历事件恢复 15 分钟系统日历提醒
  await rewriteSyncedCourseAlerts(ctx, undefined);
  return 0;
}

/** 开/关上课勿扰提醒。开启成功返回未来 14 天调度节数；失败抛错（状态不落盘）。 */
export async function setDndReminderEnabled(
  enabled: boolean,
  ctx: ReminderToggleContext,
): Promise<number> {
  if (enabled) {
    if (!ctx.termStartKnown) throw new Error('请先同步课表');
    if (!DndReminderService.isSupported()) throw new Error('上课勿扰提醒仅在 App 内可用');
    const { scheduled } = await DndReminderService.scheduleDndReminders(
      ctx.courses,
      ctx.termStartDate,
    );
    await DndReminderService.setEnabled(true);
    return scheduled;
  }
  await DndReminderService.cancelDndReminders();
  await DndReminderService.setEnabled(false);
  return 0;
}
