import type { Course, ExamSchedule } from '@/types/campus';
import { electronSaveTextFile, isElectron } from './electron';

/**
 * 同济大学标准作息时间表（节次起止时间映射）
 *
 * 修正说明（2026-11-25）：经 1.tongji.edu.cn 个人课表与教室使用情况报表实测核对，
 * 1 系统实际节次范围为第 1 至 11 节（原假设的 1-12 节中第 12 节已移除）。
 */
export const TONGJI_MAX_SECTION = 11;

export const TONGJI_ALL_SECTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;

/**
 * 同济大学 1-11 节作息时间（45 分钟/节），已按 2026-2027 学年校历作息时间表核对
 * （第一学期 2026-09-14 开学，2027-01-15 结束；第 1-16 周教学，第 17-18 周考试）。
 * 大课间 25 分钟（第 2-3 节、第 6-7 节之间），其余课间 5 分钟；晚课自第 9 节 18:30 开始。
 */
export const TONGJI_SECTION_TIMES: Record<number, { start: string; end: string }> = {
  1: { start: '08:00', end: '08:45' },
  2: { start: '08:50', end: '09:35' },
  3: { start: '10:00', end: '10:45' },
  4: { start: '10:50', end: '11:35' },
  5: { start: '13:30', end: '14:15' },
  6: { start: '14:20', end: '15:05' },
  7: { start: '15:30', end: '16:15' },
  8: { start: '16:20', end: '17:05' },
  9: { start: '18:30', end: '19:15' },
  10: { start: '19:20', end: '20:05' },
  11: { start: '20:10', end: '20:55' },
};

/**
 * 格式化日期为 iCalendar 紧凑格式 (YYYYMMDDTHHMMSS)
 */
function formatIcsDateTime(date: Date, timeStr: string): string {
  const [hours, minutes] = timeStr.split(':').map((n) => parseInt(n, 10));
  const d = new Date(date);
  d.setHours(hours, minutes, 0, 0);

  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');

  return `${year}${month}${day}T${h}${m}${s}`;
}

/**
 * 格式化完整 Date 对象为 iCalendar 紧凑格式 (YYYYMMDDTHHMMSS，本地墙钟时间)
 */
function formatIcsDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  return `${year}${month}${day}T${h}${m}${s}`;
}

/**
 * 格式化生成当前 UTC 时间戳 (DTSTAMP)
 */
function getUtcTimestamp(): string {
  const now = new Date();
  return now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
}

/**
 * 转义 iCalendar 文本特殊字符
 */
function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

export interface IcsExportOptions {
  /** 第一周周一的日期 (格式如: '2026-02-23' 或 Date 对象) */
  termStartDate: string | Date;
  /** 日历名称 */
  calendarName?: string;
  /** 学期描述 */
  termDescription?: string;
}

/**
 * 根据课程列表和学期开学日期生成 RFC 5545 标准的 iCalendar (.ics) 内容
 */
export function generateScheduleIcs(courses: Course[], options: IcsExportOptions): string {
  const startDate = typeof options.termStartDate === 'string'
    ? new Date(options.termStartDate + 'T00:00:00')
    : new Date(options.termStartDate);

  // 校验有效性
  if (isNaN(startDate.getTime())) {
    throw new Error('开学起始日期格式无效，无法生成日历');
  }

  const calName = options.calendarName || '同济大学课程表';
  const timestamp = getUtcTimestamp();

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//TJLoader//Campus Schedule//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'TZURL:http://tzurl.org/zoneinfo-outlook/Asia/Shanghai',
    'X-LIC-LOCATION:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  const seenIcs = new Set<string>();
  for (const course of courses) {
    if (!course.weeks || course.weeks.length === 0) continue;
    const dayOfWeek = course.dayOfWeek; // 1 (Mon) .. 7 (Sun)
    if (dayOfWeek < 1 || dayOfWeek > 7) continue;

    const startTimeStr = course.startTime || TONGJI_SECTION_TIMES[course.startSection]?.start || '08:00';
    const endTimeStr = course.endTime || TONGJI_SECTION_TIMES[course.endSection]?.end || '09:40';

    for (const week of course.weeks) {
      const dedupeKey = `${course.name}|${week}|${dayOfWeek}|${startTimeStr}|${endTimeStr}|${course.location || ''}`;
      if (seenIcs.has(dedupeKey)) continue;
      seenIcs.add(dedupeKey);
      // 计算该周对应这天相对开学周一的天数偏移
      // 开学第 1 周周一偏移量为 0 天
      const daysOffset = (week - 1) * 7 + (dayOfWeek - 1);
      const eventDate = new Date(startDate.getTime());
      eventDate.setDate(eventDate.getDate() + daysOffset);

      const dtStart = formatIcsDateTime(eventDate, startTimeStr);
      const dtEnd = formatIcsDateTime(eventDate, endTimeStr);
      const uid = `${course.id || 'course'}-w${week}-d${dayOfWeek}-${daysOffset}@tjloader.org`;

      let description = '';
      if (course.teacher) description += `教师: ${course.teacher}\n`;
      if (course.code) description += `课号: ${course.code}\n`;
      if (course.campus) description += `校区: ${course.campus}\n`;
      description += `节次: 第 ${course.startSection}-${course.endSection} 节\n`;
      description += `周次: 第 ${week} 周\n`;
      if (course.credits) description += `学分: ${course.credits}\n`;
      if (course.category) description += `类别: ${course.category}\n`;
      if (course.remark) description += `备注: ${course.remark}\n`;

      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${uid}`);
      lines.push(`DTSTAMP:${timestamp}`);
      lines.push(`DTSTART;TZID=Asia/Shanghai:${dtStart}`);
      lines.push(`DTEND;TZID=Asia/Shanghai:${dtEnd}`);
      lines.push(`SUMMARY:${escapeIcsText(course.name)}`);
      if (course.location) {
        lines.push(`LOCATION:${escapeIcsText(course.location)}`);
      }
      lines.push(`DESCRIPTION:${escapeIcsText(description.trim())}`);
      lines.push('STATUS:CONFIRMED');
      lines.push('TRANSP:OPAQUE');
      lines.push('END:VEVENT');
    }
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export interface ExamIcsExportOptions {
  /** 日历名称 */
  calendarName?: string;
  /** 考试开始前提醒分钟数（默认 60；设为 0 则不加 VALARM 提醒） */
  alarmMinutesBefore?: number;
}

/**
 * 根据考试列表生成 RFC 5545 标准的 iCalendar (.ics) 内容。
 * 仅包含有排考时间地点的考试；非考试考核项（entryType 为 assessment）与无有效
 * 时间窗口的考试跳过（与系统日历同步的过滤规则一致，见 buildExamEventWindow）。
 * 每个考试事件默认带一个考前提醒（VALARM，默认提前 60 分钟）。
 * 返回生成的 .ics 文本与导出/跳过数量。
 */
export function generateExamIcs(
  exams: ExamSchedule[],
  options: ExamIcsExportOptions = {}
): { ics: string; exported: number; skipped: number } {
  const calName = options.calendarName || '同济大学考试安排';
  const alarmMinutes = options.alarmMinutesBefore ?? 60;
  const timestamp = getUtcTimestamp();

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//TJLoader//Campus Exams//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'TZURL:http://tzurl.org/zoneinfo-outlook/Asia/Shanghai',
    'X-LIC-LOCATION:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  let exported = 0;
  let skipped = 0;
  for (const exam of exams) {
    const window = buildExamEventWindow(exam);
    if (!window) {
      skipped++;
      continue;
    }
    exported++;

    const uid = `${exam.id}@tjloader.org`;
    let description = '';
    if (exam.courseCode) description += `课程代码: ${exam.courseCode}\n`;
    if (exam.examType) description += `考试形式: ${exam.examType}\n`;
    if (exam.week) description += `周次: 第 ${exam.week} 周\n`;
    if (exam.remarks) description += `备注: ${exam.remarks}\n`;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${timestamp}`);
    lines.push(`DTSTART;TZID=Asia/Shanghai:${formatIcsDate(window.start)}`);
    lines.push(`DTEND;TZID=Asia/Shanghai:${formatIcsDate(window.end)}`);
    lines.push(`SUMMARY:${escapeIcsText(`${exam.courseName}（考试）`)}`);
    if (exam.location) {
      lines.push(`LOCATION:${escapeIcsText(exam.location)}`);
    }
    lines.push(`DESCRIPTION:${escapeIcsText(description.trim())}`);
    lines.push('STATUS:CONFIRMED');
    lines.push('TRANSP:OPAQUE');
    if (alarmMinutes > 0) {
      lines.push('BEGIN:VALARM');
      lines.push(`TRIGGER:-PT${alarmMinutes}M`);
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(`${exam.courseName}（考试）`)}`);
      lines.push('END:VALARM');
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return { ics: lines.join('\r\n'), exported, skipped };
}

/**
 * 将 currentTermCalendar 的 beginDay 归一化为学期第 1 周周一（YYYY-MM-DD）。
 * beginDay 可能是 YYYY-MM-DD 字符串或毫秒/秒时间戳；实测 2026-2027-1 的
 * beginDay 为周日 2026-09-13，对应第 1 周周一为 2026-09-14（与已核对的
 * 开学日一致）。规则：周一直接用；周日取次日周一；其余取当周周一。
 * 无法解析时返回 null（调用方用默认起始日）。
 */
export function mondayOfTermWeek1(beginDay: string | number | null | undefined): string | null {
  if (beginDay === null || beginDay === undefined || beginDay === '') return null;
  let d: Date;
  if (typeof beginDay === 'number') {
    d = new Date(beginDay > 1e12 ? beginDay : beginDay * 1000);
  } else if (/^\d{4}-\d{2}-\d{2}/.test(beginDay)) {
    d = new Date(beginDay.slice(0, 10) + 'T00:00:00');
  } else {
    return null;
  }
  if (isNaN(d.getTime())) return null;
  const day = d.getDay(); // 0=周日 … 6=周六
  if (day === 1) {
    // 已是周一
  } else if (day === 0) {
    d.setDate(d.getDate() + 1);
  } else {
    d.setDate(d.getDate() - (day - 1));
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

/** 单次课程日程（课程 × 周次展开，与 generateScheduleIcs 使用相同的日期推算） */
export interface CourseOccurrence {
  course: Course;
  week: number;
  /** 该次课的日期（零点） */
  date: Date;
  /** 开始时间 */
  start: Date;
  /** 结束时间 */
  end: Date;
}

/**
 * 将课程按周次展开为单次日程（供系统日历同步使用）。
 * 与 generateScheduleIcs 相同的推算：第 1 周周一为基准，偏移 (week-1)*7 + (dayOfWeek-1) 天。
 */
export function expandCourseOccurrences(
  courses: Course[],
  termStartDate: string | Date
): CourseOccurrence[] {
  const startDate =
    typeof termStartDate === 'string'
      ? new Date(termStartDate + 'T00:00:00')
      : new Date(termStartDate);
  if (isNaN(startDate.getTime())) {
    throw new Error('开学起始日期格式无效，无法生成日历');
  }

  const occurrences: CourseOccurrence[] = [];
  // 同名同日同时段同地点的重复课程记录（接口重复槽位/缓存合并残留）
  // 只展开一份，避免系统日历里每节课出现两条完全相同的事件。
  const seen = new Set<string>();
  for (const course of courses) {
    if (!course.weeks || course.weeks.length === 0) continue;
    const dayOfWeek = course.dayOfWeek;
    if (dayOfWeek < 1 || dayOfWeek > 7) continue;

    const startTimeStr =
      course.startTime || TONGJI_SECTION_TIMES[course.startSection]?.start || '08:00';
    const endTimeStr =
      course.endTime || TONGJI_SECTION_TIMES[course.endSection]?.end || '09:35';

    for (const week of course.weeks) {
      const dedupeKey = `${course.name}|${week}|${dayOfWeek}|${startTimeStr}|${endTimeStr}|${course.location || ''}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const daysOffset = (week - 1) * 7 + (dayOfWeek - 1);
      const eventDate = new Date(startDate.getTime());
      eventDate.setDate(eventDate.getDate() + daysOffset);

      const [sh, sm] = startTimeStr.split(':').map((n) => parseInt(n, 10));
      const start = new Date(eventDate.getTime());
      start.setHours(sh, sm, 0, 0);
      const [eh, em] = endTimeStr.split(':').map((n) => parseInt(n, 10));
      const end = new Date(eventDate.getTime());
      end.setHours(eh, em, 0, 0);

      occurrences.push({ course, week, date: eventDate, start, end });
    }
  }
  return occurrences;
}

/** 从日期取值中提取 YYYY-MM-DD（兼容完整 datetime、斜杠/点分隔、中文年月日）。 */
function extractExamDate(value: string): string {
  if (!value) return '';
  const cn = value.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (cn) return `${cn[1]}-${cn[2].padStart(2, '0')}-${cn[3].padStart(2, '0')}`;
  const iso = value.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  return '';
}

/** 从时间取值中提取 HH:MM（兼容 HH:MM:SS、完整 datetime）。 */
function extractExamTime(value: string): string {
  if (!value) return '';
  const hm = value.match(/(\d{1,2}):(\d{2})/);
  if (!hm) return '';
  return `${hm[1].padStart(2, '0')}:${hm[2]}`;
}

/**
 * 考试日程窗口：仅有排考时间地点的考试行可同步；
 * 非考试考核项（entryType 为 assessment，或无日期/时间）返回 null，应跳过。
 *
 * 2026-12-09 加固：date/startTime/endTime 先归一化再拼 Date——
 * 若上游传入完整 datetime（"2026-12-28 18:30:00"）或带秒时间（"18:30:00"），
 * 直接拼接会得到非法 Date 而误判为无时间窗口。
 */
export function buildExamEventWindow(exam: ExamSchedule): { start: Date; end: Date } | null {
  if (exam.entryType === 'assessment') return null;
  const date = extractExamDate(exam.date);
  const startTime = extractExamTime(exam.startTime);
  const endTime = extractExamTime(exam.endTime);
  if (!date || !startTime || !endTime) return null;
  const start = new Date(`${date}T${startTime}:00`);
  const end = new Date(`${date}T${endTime}:00`);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) return null;
  return { start, end };
}

/**
 * 触发 .ics 文件下载或系统分享。
 * Electron 桌面端：走主进程保存对话框 + Node fs 写文件；用户取消或
 * 对话框调不起来（无桌面环境）时抛明确错误，不静默返回 false。
 */
export async function downloadOrShareIcs(filename: string, content: string): Promise<boolean> {
  if (isElectron()) {
    const result = await electronSaveTextFile(filename, content);
    if (!result.saved) {
      if (result.error) throw new Error(`保存文件失败：${result.error}`);
      throw new Error('已取消保存');
    }
    return true;
  }
  try {
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });

    // 优先尝试 Web Share API（如果支持文件共享）
    if (typeof navigator !== 'undefined' && 'share' in navigator && navigator.canShare) {
      try {
        const file = new File([blob], filename, { type: 'text/calendar' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: filename,
            files: [file],
          });
          return true;
        }
      } catch {
        // 忽略分享被用户取消或不支持文件分享，回退至链接下载
      }
    }

    // 浏览器环境标准下载
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
  } catch (err) {
    console.error('[Calendar Export Error]', err);
    return false;
  }
}
