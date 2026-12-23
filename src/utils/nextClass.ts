/**
 * 下一节课 + 倒计时（功能 2）。
 *
 * 由已同步课表与学期第 1 周周一（scheduleStore.termStartDate）推算
 * 下一节课（含进行中的课），全部为纯函数，可单测
 * （见 scripts/verify-features.ts）。
 */
import { TONGJI_SECTION_TIMES, expandCourseOccurrences } from './calendar';
import type { Course } from '@/types/campus';

export type NextClassStatus = 'ongoing' | 'upcoming';

/** 下一节课信息。 */
export interface NextClassInfo {
  course: Course;
  /** 该次课的日期（零点）。 */
  date: Date;
  /** 开始 / 结束时间。 */
  start: Date;
  end: Date;
  /** 所在周次。 */
  week: number;
  status: NextClassStatus;
  /** 距开始的分钟数（进行中为负数或 0，按距下课计见 minutesUntilEnd）。 */
  minutesUntilStart: number;
  /** 进行中时距下课的分钟数，否则为 null。 */
  minutesUntilEnd: number | null;
  /** 日期标签：'今天' / '明天' / '周X'。 */
  dayLabel: string;
}

/** 由学期第 1 周周一推算指定日期所在的周次（第 1 周周一之前返回 1）。 */
export function currentWeekNumber(termStartDate: string | Date, now: Date = new Date()): number {
  const start =
    typeof termStartDate === 'string'
      ? new Date(termStartDate + 'T00:00:00')
      : new Date(termStartDate);
  if (isNaN(start.getTime())) return 1;
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.floor((today.getTime() - startDay.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays < 0) return 1;
  return Math.floor(diffDays / 7) + 1;
}

/**
 * 打开课表时默认显示的周次：当前周推算后钳制到 [1, totalWeeks]。
 * 学期开始前为第 1 周（currentWeekNumber 已处理），学期结束后为最后一周；
 * termStartDate 缺失/无效时 currentWeekNumber 返回 1，保持第 1 周。
 */
export function defaultDisplayWeek(
  termStartDate: string | Date,
  totalWeeks: number,
  now: Date = new Date()
): number {
  const maxWeek = Math.max(1, Math.floor(totalWeeks) || 1);
  return Math.min(Math.max(1, currentWeekNumber(termStartDate, now)), maxWeek);
}

/**
 * “今日”标签是否应显示：仅当显示周就是今天所在的当前周、且列对应今天星期时。
 * 学期结束后 currentWeekNumber 超过可显示的最大周，任何显示周都不相等，标签隐藏；
 * 学期开始前 currentWeekNumber 为 1，查看第 1 周时显示（与默认周一致）。
 */
export function isTodayInDisplayedWeek(
  dayOfWeek: number,
  displayedWeek: number,
  termStartDate: string | Date,
  now: Date = new Date()
): boolean {
  if (displayedWeek !== currentWeekNumber(termStartDate, now)) return false;
  const today = now.getDay() === 0 ? 7 : now.getDay();
  return today === dayOfWeek;
}

/** 'HH:MM' 转当日分钟数，无法解析返回 null。 */
function timeTextToMinutes(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

/**
 * 当前时间红线在节次网格中的纵坐标（占网格总高的百分比 0–100）。
 *
 * 网格每行等高对应一节课，故按节次分段映射：上课时段内在该行内线性移动；
 * 课间（含午休）落在相邻两行的分界线上；第一节开始前 / 最后一节结束后返回
 * null（不显示）。与课程块按节次行定位的坐标系一致。
 */
export function currentTimeLineTopPercent(
  now: Date = new Date(),
  sectionTimes: Record<number, { start: string; end: string }> = TONGJI_SECTION_TIMES
): number | null {
  const sections = Object.keys(sectionTimes)
    .map((k) => parseInt(k, 10))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)
    .map((sec) => ({
      start: timeTextToMinutes(sectionTimes[sec].start),
      end: timeTextToMinutes(sectionTimes[sec].end),
    }))
    .filter(
      (s): s is { start: number; end: number } =>
        s.start !== null && s.end !== null && s.end > s.start
    );
  if (sections.length === 0) return null;

  const t = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  if (t < sections[0].start || t > sections[sections.length - 1].end) return null;

  const total = sections.length;
  for (let i = 0; i < total; i++) {
    const { start, end } = sections[i];
    if (t <= end) {
      // 上课时段内（含恰在开始/结束时刻）；t < start 只会发生在课间，
      // 上一轮已按分界线处理，故此处 t >= start 恒成立。
      const frac = (i + (t - start) / (end - start)) / total;
      return frac * 100;
    }
    const next = sections[i + 1];
    if (next && t < next.start) {
      // 课间：停在第 i 行与下一行的分界线。
      return ((i + 1) / total) * 100;
    }
  }
  return 100;
}

/**
 * 列表模式单日切换：按 delta 天移动显示的（周次， 星期）。
 * 跨周自动进/退一周；学期首周周一再退、末周周日再进时钳制不越界。
 */
export function shiftDisplayedDay(
  week: number,
  dayOfWeek: number,
  delta: number,
  totalWeeks: number
): { week: number; dayOfWeek: number } {
  const maxWeek = Math.max(1, Math.floor(totalWeeks) || 1);
  const clampedWeek = Math.min(Math.max(1, Math.floor(week) || 1), maxWeek);
  const clampedDay = Math.min(7, Math.max(1, Math.floor(dayOfWeek) || 1));
  const index = (clampedWeek - 1) * 7 + (clampedDay - 1) + Math.trunc(delta);
  const maxIndex = maxWeek * 7 - 1;
  const bounded = Math.min(Math.max(0, index), maxIndex);
  return { week: Math.floor(bounded / 7) + 1, dayOfWeek: (bounded % 7) + 1 };
}

/**
 * 列表模式默认显示的星期：查看当前周时为今天，其他周为周一
 * （与“打开默认当前周”一致）。
 */
export function defaultDisplayedDay(
  displayedWeek: number,
  termStartDate: string | Date,
  now: Date = new Date()
): number {
  if (displayedWeek !== currentWeekNumber(termStartDate, now)) return 1;
  return now.getDay() === 0 ? 7 : now.getDay();
}

/** “今天 / 明天 / 周X”日期标签。 */
export function dayLabelFor(date: Date, now: Date = new Date()): string {
  const d0 = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const n0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((d0.getTime() - n0.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '明天';
  const names = ['', '一', '二', '三', '四', '五', '六', '日'];
  const dow = date.getDay() === 0 ? 7 : date.getDay();
  return `周${names[dow] || ''}`;
}

/**
 * 找下一节课：取结束时间在 now 之后的最早一次课。
 * 进行中的课（start <= now < end）优先返回，status 为 'ongoing'。
 * 全学期无课返回 null。
 */
export function findNextClass(
  courses: Course[],
  termStartDate: string | Date,
  now: Date = new Date()
): NextClassInfo | null {
  if (!courses || courses.length === 0) return null;
  let occurrences;
  try {
    occurrences = expandCourseOccurrences(courses, termStartDate);
  } catch {
    return null;
  }
  const upcoming = occurrences
    .filter((occ) => occ.end.getTime() > now.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  if (upcoming.length === 0) return null;
  const first = upcoming[0];
  const ongoing = first.start.getTime() <= now.getTime();
  return {
    course: first.course,
    date: first.date,
    start: first.start,
    end: first.end,
    week: first.week,
    status: ongoing ? 'ongoing' : 'upcoming',
    minutesUntilStart: Math.max(
      0,
      Math.round((first.start.getTime() - now.getTime()) / 60000)
    ),
    minutesUntilEnd: ongoing
      ? Math.max(0, Math.round((first.end.getTime() - now.getTime()) / 60000))
      : null,
    dayLabel: dayLabelFor(first.date, now),
  };
}

/** 分钟数格式化为倒计时文本：<60 分钟 → 'X 分钟'；否则 'X 小时 Y 分钟'。 */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes >= 24 * 60) {
    const d = Math.floor(minutes / (24 * 60));
    const h = Math.floor((minutes % (24 * 60)) / 60);
    return h === 0 ? `${d} 天` : `${d} 天 ${h} 小时`;
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分钟`;
}

/** 下一节课卡片的主倒计时文本。 */
export function formatNextClassCountdown(info: NextClassInfo): string {
  if (info.status === 'ongoing') {
    return `${formatMinutes(info.minutesUntilEnd ?? 0)}后下课`;
  }
  return `还有 ${formatMinutes(info.minutesUntilStart)}`;
}

/** 下一节课开始时间文本（'今天 08:00' / '明天 13:30' / '周三 10:00'）。 */
export function formatNextClassStart(info: NextClassInfo): string {
  const hh = String(info.start.getHours()).padStart(2, '0');
  const mm = String(info.start.getMinutes()).padStart(2, '0');
  return `${info.dayLabel} ${hh}:${mm}`;
}

/**
 * 节次整体跨度的时间文本（'08:00–09:35'）：起始节次开始 → 结束节次结束。
 * 单节时 startSection === endSection。任一节次无记录时返回空串。
 */
export function sectionTimeRange(startSection: number, endSection: number = startSection): string {
  const start = TONGJI_SECTION_TIMES[startSection];
  const end = TONGJI_SECTION_TIMES[endSection];
  return start && end ? `${start.start}–${end.end}` : '';
}

/**
 * 课程整体跨度的时间文本：优先课程自带 startTime/endTime（与列表模式一致），
 * 缺失时按节次表推导起始节开始 → 结束节结束。
 */
export function courseTimeRange(
  course: Pick<Course, 'startSection' | 'endSection' | 'startTime' | 'endTime'>
): string {
  if (course.startTime && course.endTime) return `${course.startTime}–${course.endTime}`;
  return sectionTimeRange(course.startSection, course.endSection);
}

/** 所选周次某天的日期标签：学期第 1 周周一 + (week-1)*7 + (day-1) → 'M月D日'，无效返回 ''。 */
export function dateLabelOfTermWeekDay(
  termStartDate: string | Date,
  week: number,
  dayOfWeek: number,
): string {
  const start =
    typeof termStartDate === 'string'
      ? new Date(termStartDate + 'T00:00:00')
      : new Date(termStartDate);
  if (isNaN(start.getTime()) || week < 1 || dayOfWeek < 1 || dayOfWeek > 7) return '';
  const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + (week - 1) * 7 + (dayOfWeek - 1));
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 由日期文本（YYYY-MM-DD 开头）推算周几标签 '周一'…'周日'，无法解析返回 ''。 */
export function weekdayLabelOfDate(dateText: string | undefined | null): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec((dateText ?? '').trim());
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d.getTime())) return '';
  return '周' + '日一二三四五六'[d.getDay()];
}
