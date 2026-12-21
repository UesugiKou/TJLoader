/**
 * 课表内自定义日程（Kou 2026-12-21）：本地持久化，显示在课表网格/列表。
 * 时间默认节次式（1-2 节），可切换起止时间；循环：不重复/每天/每周/
 * 自定义间隔天数；单双周过滤；起止日期范围。提醒并入 iOS 64 条配额：
 * 课前 20 + 勿扰 20 + Canvas 16 + 自定义日程 8 = 64。
 */
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { StorageService } from './storage';
import { ReminderService, mapNotificationError } from './reminderService';
import { TONGJI_SECTION_TIMES } from '@/utils/calendar';
import { logger } from './logger';

export type CustomScheduleEventRepeat = 'none' | 'daily' | 'weekly' | 'custom';
export type CustomScheduleEventParity = 'all' | 'odd' | 'even';

export interface CustomScheduleEvent {
  id: string;
  title: string;
  location: string;
  note: string;
  /** section=节次式（默认），time=起止时间 */
  mode: 'section' | 'time';
  startSection: number;
  endSection: number;
  /** HH:mm */
  startTime: string;
  endTime: string;
  repeat: CustomScheduleEventRepeat;
  /** custom：每 N 天；weekly：每 N 周 */
  interval: number;
  /** weekly 生效星期（1=周一…7=周日） */
  weekdays: number[];
  parity: CustomScheduleEventParity;
  /** YYYY-MM-DD */
  startDate: string;
  /** YYYY-MM-DD，null=不限 */
  endDate: string | null;
  /** 提前提醒分钟数，null=不提醒 */
  remindMinutes: number | null;
}

export interface CustomScheduleEventOccurrence {
  event: CustomScheduleEvent;
  /** YYYY-MM-DD */
  date: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
}

export const CUSTOM_EVENT_REMINDER_MAX_COUNT = 8;

const EVENTS_KEY = 'custom_events';
const SCHEDULED_IDS_KEY = 'custom_event_reminder_ids';

export function newCustomEvent(partial: Partial<CustomScheduleEvent> = {}): CustomScheduleEvent {
  const today = toDateKey(new Date());
  return {
    id: `ce-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: '',
    location: '',
    note: '',
    mode: 'section',
    startSection: 1,
    endSection: 2,
    startTime: '08:00',
    endTime: '09:35',
    repeat: 'none',
    interval: 1,
    weekdays: [dayOfWeekOf(new Date())],
    parity: 'all',
    startDate: today,
    endDate: null,
    remindMinutes: null,
    ...partial,
  };
}

export function toDateKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function parseDateKey(key: string): Date | null {
  const m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function dayOfWeekOf(d: Date): number {
  const day = d.getDay();
  return day === 0 ? 7 : day;
}

function timeToMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function eventStartMinutes(e: CustomScheduleEvent): number {
  if (e.mode === 'time') return timeToMinutes(e.startTime);
  return timeToMinutes(TONGJI_SECTION_TIMES[e.startSection]?.start ?? '08:00');
}

export function eventEndMinutes(e: CustomScheduleEvent): number {
  if (e.mode === 'time') return Math.max(timeToMinutes(e.endTime), eventStartMinutes(e) + 5);
  return timeToMinutes(TONGJI_SECTION_TIMES[e.endSection]?.end ?? '09:35');
}

/** 教学周序号（termStartDate 为第 1 周周一）；无学期起点返回 null。 */
export function teachingWeekOf(date: Date, termStartDate?: string | null): number | null {
  if (!termStartDate) return null;
  const start = parseDateKey(termStartDate.slice(0, 10));
  if (!start) return null;
  const diffDays = Math.floor(
    (new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - start.getTime()) /
      86400000
  );
  return Math.floor(diffDays / 7) + 1;
}

/**
 * 展开日程在 [rangeStart, rangeEnd]（含，YYYY-MM-DD）内的发生实例（纯函数）。
 * 单双周按教学周过滤；termStartDate 缺失时单双周不滤（无法判定不误杀）。
 */
export function expandCustomEvents(
  events: CustomScheduleEvent[],
  rangeStart: string,
  rangeEnd: string,
  termStartDate?: string | null
): CustomScheduleEventOccurrence[] {
  const rs = parseDateKey(rangeStart);
  const re = parseDateKey(rangeEnd);
  if (!rs || !re || re < rs) return [];
  const out: CustomScheduleEventOccurrence[] = [];
  for (const e of events) {
    const start = parseDateKey(e.startDate);
    if (!start) continue;
    const end = e.endDate ? parseDateKey(e.endDate) : null;
    const interval = Math.max(1, Math.floor(e.interval) || 1);
    for (let d = new Date(rs); d <= re; d.setDate(d.getDate() + 1)) {
      if (d < start) continue;
      if (end && d > end) continue;
      const diffDays = Math.round((d.getTime() - start.getTime()) / 86400000);
      let hit = false;
      switch (e.repeat) {
        case 'none':
          hit = diffDays === 0;
          break;
        case 'daily':
          hit = diffDays % interval === 0;
          break;
        case 'custom':
          hit = diffDays % interval === 0;
          break;
        case 'weekly': {
          const weekdays = e.weekdays?.length ? e.weekdays : [dayOfWeekOf(start)];
          if (!weekdays.includes(dayOfWeekOf(d))) break;
          const startMonday = new Date(start);
          startMonday.setDate(start.getDate() - (dayOfWeekOf(start) - 1));
          const diffWeeks = Math.floor(
            (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
              startMonday.getTime()) /
              (7 * 86400000)
          );
          hit = diffWeeks % interval === 0;
          break;
        }
      }
      if (!hit) continue;
      if (e.parity !== 'all') {
        const week = teachingWeekOf(d, termStartDate);
        if (week !== null && (week % 2 === 1) !== (e.parity === 'odd')) continue;
      }
      out.push({
        event: e,
        date: toDateKey(d),
        dayOfWeek: dayOfWeekOf(d),
        startMinutes: eventStartMinutes(e),
        endMinutes: eventEndMinutes(e),
      });
    }
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.startMinutes - b.startMinutes);
  return out;
}

/* ---------- 持久化与提醒 ---------- */

export async function loadCustomEvents(): Promise<CustomScheduleEvent[]> {
  const raw = await StorageService.get<CustomScheduleEvent[]>(EVENTS_KEY);
  return Array.isArray(raw) ? raw.filter((e) => e && e.id && e.title) : [];
}

export async function saveCustomEvents(events: CustomScheduleEvent[]): Promise<void> {
  await StorageService.set(EVENTS_KEY, events);
  await refreshCustomScheduleEventReminders(events).catch((err) =>
    logger.info(`[自定义日程] 提醒重排失败：${err instanceof Error ? err.message : String(err)}`)
  );
}

function reminderIdFor(eventId: string, date: string): number {
  const key = `custom|${eventId}|${date}`;
  let hash = 5381;
  for (let i = 0; i < key.length; i++) hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
  return ((hash >>> 0) % 2147483646) + 1;
}

export interface CustomScheduleEventReminder {
  id: number;
  title: string;
  body: string;
  scheduleAt: Date;
}

/** 未来 21 天内带提醒的发生实例 → 通知（纯函数，上限 8 条）。 */
export function buildCustomScheduleEventReminders(
  events: CustomScheduleEvent[],
  options: { now?: Date; termStartDate?: string | null } = {}
): CustomScheduleEventReminder[] {
  const now = options.now ?? new Date();
  const rangeEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 21);
  const occurrences = expandCustomEvents(
    events.filter((e) => e.remindMinutes !== null),
    toDateKey(now),
    toDateKey(rangeEnd),
    options.termStartDate
  );
  const out: CustomScheduleEventReminder[] = [];
  for (const occ of occurrences) {
    const day = parseDateKey(occ.date);
    if (!day) continue;
    const startAt = new Date(day.getTime() + occ.startMinutes * 60000);
    const scheduleAt = new Date(startAt.getTime() - (occ.event.remindMinutes ?? 0) * 60000);
    if (scheduleAt <= now) continue;
    out.push({
      id: reminderIdFor(occ.event.id, occ.date),
      title: '日程提醒',
      body: `${occ.event.title}${occ.event.location ? ` · ${occ.event.location}` : ''}`,
      scheduleAt,
    });
  }
  out.sort((a, b) => a.scheduleAt.getTime() - b.scheduleAt.getTime());
  return out.slice(0, CUSTOM_EVENT_REMINDER_MAX_COUNT);
}

export async function refreshCustomScheduleEventReminders(
  events?: CustomScheduleEvent[],
  termStartDate?: string | null
): Promise<{ scheduled: number }> {
  const list = events ?? (await loadCustomEvents());
  const reminders = buildCustomScheduleEventReminders(list, { termStartDate });
  if (!Capacitor.isNativePlatform()) return { scheduled: 0 };
  const oldIds = (await StorageService.get<number[]>(SCHEDULED_IDS_KEY)) ?? [];
  if (oldIds.length) {
    await LocalNotifications.cancel({ notifications: oldIds.map((id) => ({ id })) }).catch(
      () => undefined
    );
  }
  if (!reminders.length) {
    await StorageService.set(SCHEDULED_IDS_KEY, []);
    return { scheduled: 0 };
  }
  if (!(await ReminderService.checkPermissionGranted())) {
    await StorageService.set(SCHEDULED_IDS_KEY, []);
    return { scheduled: 0 };
  }
  try {
    await LocalNotifications.schedule({
      notifications: reminders.map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        schedule: { at: n.scheduleAt },
      })),
    });
  } catch (err) {
    throw mapNotificationError(err, '开启日程提醒');
  }
  await StorageService.set(
    SCHEDULED_IDS_KEY,
    reminders.map((n) => n.id)
  );
  return { scheduled: reminders.length };
}
