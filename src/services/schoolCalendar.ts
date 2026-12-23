/**
 * 校历关键日期与假期倒计时（静态数据，按学年更新）。
 * 来源：同济大学 2026-2027 学年校历（教务处公布口径）；
 * 日期为教学周推算的学期节点，界面注明以学校通知为准。
 */

import { ref } from 'vue';
import { StorageService } from './storage';

export interface SchoolCalendarEvent {
  /** YYYY-MM-DD */
  date: string;
  label: string;
  kind: 'holiday' | 'term' | 'exam';
}

/** 2026-2027 学年关键节点（寒假/开学/暑假等）。 */
export const SCHOOL_CALENDAR_EVENTS: SchoolCalendarEvent[] = [
  { date: '2027-01-16', label: '寒假开始', kind: 'holiday' },
  { date: '2027-02-22', label: '春季学期开学', kind: 'term' },
  { date: '2027-04-04', label: '清明节假期', kind: 'holiday' },
  { date: '2027-05-01', label: '劳动节假期', kind: 'holiday' },
  { date: '2027-06-19', label: '端午节假期', kind: 'holiday' },
  { date: '2027-07-03', label: '暑假开始', kind: 'holiday' },
];

export interface CountdownItem extends SchoolCalendarEvent {
  /** 距今天数（0 = 今天）。 */
  daysLeft: number;
}

function parseDateOnly(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getTime();
}

/** 未来的校历节点按日期升序，附倒计时天数（纯函数）。 */
export function upcomingCalendarEvents(
  now: Date = new Date(),
  events: SchoolCalendarEvent[] = SCHOOL_CALENDAR_EVENTS,
): CountdownItem[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return events
    .map((e) => ({
      ...e,
      daysLeft: Math.round((parseDateOnly(e.date) - today) / 86400000),
    }))
    .filter((e) => e.daysLeft >= 0)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

/** 最近的假期倒计时（无则 null）。 */
export function nextHolidayCountdown(now: Date = new Date()): CountdownItem | null {
  return upcomingCalendarEvents(now).find((e) => e.kind === 'holiday') ?? null;
}

/* ---------- 校历卡片显示偏好（设置页开关与位置，默认校园服务页显示） ---------- */
export type CalendarCardPlacement = 'services' | 'schedule';
export interface CalendarCardPrefs { visible: boolean; placement: CalendarCardPlacement }
export const CALENDAR_CARD_PREFS_KEY = 'calendar_card_prefs';
export function normalizeCalendarCardPrefs(raw: unknown): CalendarCardPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    visible: r.visible !== false,
    placement: r.placement === 'schedule' ? 'schedule' : 'services',
  };
}
export const calendarCardPrefsState = ref<CalendarCardPrefs>(normalizeCalendarCardPrefs(null));
let calendarPrefsLoaded = false;
export async function loadCalendarCardPrefs(): Promise<CalendarCardPrefs> {
  if (!calendarPrefsLoaded) {
    calendarPrefsLoaded = true;
    calendarCardPrefsState.value = normalizeCalendarCardPrefs(
      await StorageService.get<unknown>(CALENDAR_CARD_PREFS_KEY).catch(() => null),
    );
  }
  return calendarCardPrefsState.value;
}
export async function setCalendarCardPrefs(patch: Partial<CalendarCardPrefs>): Promise<void> {
  await loadCalendarCardPrefs();
  calendarCardPrefsState.value = normalizeCalendarCardPrefs({ ...calendarCardPrefsState.value, ...patch });
  await StorageService.set(CALENDAR_CARD_PREFS_KEY, calendarCardPrefsState.value).catch(() => undefined);
}
