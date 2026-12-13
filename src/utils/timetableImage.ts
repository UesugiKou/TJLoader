/**
 * 周课表图片导出（功能 5）。
 *
 * 把指定周次的课表渲染为 PNG 图片（Canvas 2D），可保存/分享。
 * 布局计算（computeTimetableLayout）与绘制（drawTimetable）均为
 * 纯函数/鸭子类型 ctx，可在 Node 下用桩 ctx 单测
 * （见 scripts/verify-features.ts）；仅 exportTimetablePng
 * 需要真实浏览器/Capacitor 环境（创建 canvas、toBlob、文件分享）。
 */
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { TONGJI_SECTION_TIMES } from './calendar';
import type { Course } from '@/types/campus';

/** 图片布局常量（与课表页 7×11 网格一致）。 */
export const TIMETABLE_IMAGE = {
  width: 1080,
  headerHeight: 56,
  timeColWidth: 72,
  rowHeight: 72,
  sectionCount: 11,
  dayCount: 7,
  tilePadding: 4,
  tileRadius: 10,
} as const;

/** 课程配色（无指定颜色时按课程 id 哈希轮换）。 */
export const TIMETABLE_TILE_COLORS = [
  '#005bac',
  '#0f7b5e',
  '#8a5a00',
  '#7a3fa0',
  '#b03a2e',
  '#1668b4',
  '#4a6b2a',
  '#935116',
] as const;

export function colorForCourse(course: Course, index = 0): string {
  if (course.color) return course.color;
  let hash = 0;
  const key = course.id || course.name;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
  }
  const idx = ((hash % TIMETABLE_TILE_COLORS.length) + TIMETABLE_TILE_COLORS.length) % TIMETABLE_TILE_COLORS.length;
  return TIMETABLE_TILE_COLORS[(idx + index) % TIMETABLE_TILE_COLORS.length];
}

/** 单个课程块在图片中的位置（像素）。 */
export interface TimetableTile {
  course: Course;
  day: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
}

export interface TimetableLayout {
  width: number;
  height: number;
  colWidth: number;
  tiles: TimetableTile[];
  /** 周一至周日的列 x 坐标（供表头绘制）。 */
  dayX: number[];
}

/**
 * 计算指定周次的课表图片布局（纯函数）。
 * 只含该周次（course.weeks 包含 week）的课程；同天同节重叠时后者覆盖前者（与网格视图一致）。
 */
export function computeTimetableLayout(
  courses: Course[],
  week: number
): TimetableLayout {
  const { width, headerHeight, timeColWidth, rowHeight, sectionCount, dayCount, tilePadding } =
    TIMETABLE_IMAGE;
  const colWidth = (width - timeColWidth) / dayCount;
  const height = headerHeight + sectionCount * rowHeight;
  const dayX: number[] = [];
  for (let d = 0; d < dayCount; d++) {
    dayX.push(timeColWidth + d * colWidth);
  }

  const weekCourses = courses
    .filter((c) => c.weeks && c.weeks.includes(week) && c.dayOfWeek >= 1 && c.dayOfWeek <= 7)
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startSection - b.startSection);

  const tiles: TimetableTile[] = weekCourses.map((course, index) => {
    const span = Math.max(1, course.endSection - course.startSection + 1);
    return {
      course,
      day: course.dayOfWeek,
      x: dayX[course.dayOfWeek - 1] + tilePadding,
      y: headerHeight + (course.startSection - 1) * rowHeight + tilePadding,
      width: colWidth - tilePadding * 2,
      height: span * rowHeight - tilePadding * 2,
      color: colorForCourse(course, index),
    };
  });

  return { width, height, colWidth, tiles, dayX };
}

/** drawTimetable 接受的最小 Canvas 2D 上下文（鸭子类型，便于桩测试）。 */
export interface TimetableDrawContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textAlign: string;
  textBaseline: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  strokeRect?(x: number, y: number, w: number, h: number): void;
  beginPath?(): void;
  roundRect?(x: number, y: number, w: number, h: number, r: number | number[]): void;
  fill?(): void;
  measureText?(text: string): { width: number };
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** 按字符宽截断文本（桩 ctx 无 measureText 时按字数估算）。 */
function wrapText(
  ctx: TimetableDrawContext,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const trial = current + ch;
    let w: number;
    if (ctx.measureText) {
      w = ctx.measureText(trial).width;
    } else {
      w = trial.length * 13;
    }
    if (w > maxWidth && current) {
      lines.push(current);
      current = ch;
      if (lines.length >= maxLines) break;
    } else {
      current = trial;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && current.length > 0 && lines[lines.length - 1] !== current) {
    // 超出部分截断（不伪造省略号以外的文本）
    lines[lines.length - 1] = `${lines[lines.length - 1]}…`;
  }
  return lines;
}

function drawRoundRect(
  ctx: TimetableDrawContext,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  if (ctx.roundRect && ctx.beginPath && ctx.fill) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  } else {
    ctx.fillRect(x, y, w, h);
  }
}

export interface DrawTimetableOptions {
  /** 周次标签（如 '第 5 周'），写在左上角。 */
  weekLabel?: string;
  /** 背景色（默认白）。 */
  background?: string;
}

/**
 * 在给定 ctx 上绘制周课表（纯绘制逻辑，不创建 canvas）。
 * 表头：周一～周日；左侧：节次 + 开始时间；课程块：浅色底 + 彩色左框 + 课程名/地点。
 */
export function drawTimetable(
  ctx: TimetableDrawContext,
  layout: TimetableLayout,
  options: DrawTimetableOptions = {}
): void {
  const { width, height, colWidth, tiles, dayX } = layout;
  const { headerHeight, timeColWidth, rowHeight, sectionCount, tileRadius } = TIMETABLE_IMAGE;
  const dayNames = ['一', '二', '三', '四', '五', '六', '日'];

  // 背景
  ctx.fillStyle = options.background ?? '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // 表头
  ctx.fillStyle = '#f2f4f7';
  ctx.fillRect(0, 0, width, headerHeight);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#333333';
  ctx.font = '600 24px sans-serif';
  ctx.fillText(options.weekLabel ?? '', timeColWidth / 2 + 8, headerHeight / 2);
  ctx.font = '600 22px sans-serif';
  for (let d = 0; d < 7; d++) {
    ctx.fillText(`周${dayNames[d]}`, dayX[d] + colWidth / 2, headerHeight / 2);
  }

  // 网格线
  ctx.fillStyle = '#e3e6ea';
  for (let sec = 0; sec <= sectionCount; sec++) {
    ctx.fillRect(0, headerHeight + sec * rowHeight, width, 1);
  }
  for (let d = 0; d <= 7; d++) {
    ctx.fillRect(timeColWidth + d * colWidth, 0, 1, height);
  }

  // 左侧节次列
  ctx.textAlign = 'center';
  for (let sec = 1; sec <= sectionCount; sec++) {
    const y = headerHeight + (sec - 1) * rowHeight + rowHeight / 2;
    ctx.fillStyle = '#333333';
    ctx.font = '700 20px sans-serif';
    ctx.fillText(String(sec), timeColWidth / 2, y - 10);
    const t = TONGJI_SECTION_TIMES[sec];
    if (t) {
      ctx.fillStyle = '#888888';
      ctx.font = '16px sans-serif';
      ctx.fillText(t.start, timeColWidth / 2, y + 14);
    }
  }

  // 课程块
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (const tile of tiles) {
    const { course, x, y, width: w, height: h, color } = tile;
    ctx.fillStyle = hexToRgba(color, 0.16);
    drawRoundRect(ctx, x, y, w, h, tileRadius);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, 5, h);
    ctx.fillStyle = '#222222';
    ctx.font = '700 19px sans-serif';
    const nameLines = wrapText(ctx, course.name, w - 18, 3);
    nameLines.forEach((line, i) => {
      ctx.fillText(line, x + 12, y + 10 + i * 24);
    });
    const metaY = y + 10 + nameLines.length * 24 + 2;
    ctx.fillStyle = '#555555';
    ctx.font = '16px sans-serif';
    if (course.location) {
      const locLines = wrapText(ctx, course.location, w - 18, 2);
      locLines.forEach((line, i) => {
        ctx.fillText(line, x + 12, metaY + i * 20);
      });
    }
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.onerror = () => reject(new Error('读取图片数据失败'));
    reader.readAsDataURL(blob);
  });
}

/**
 * 导出指定周次的课表图片（PNG）。
 * - 原生（iOS/Android）：写缓存目录后用系统分享面板分享；
 * - Web / Electron：浏览器直接下载。
 * 无课程时返回 false（不生成空图）。
 */
export async function exportTimetablePng(
  courses: Course[],
  week: number,
  fileName?: string
): Promise<boolean> {
  const layout = computeTimetableLayout(courses, week);
  if (layout.tiles.length === 0) return false;
  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持 Canvas 图片导出');
  }
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D 上下文不可用');
  drawTimetable(ctx, layout, { weekLabel: `第 ${week} 周` });

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('生成 PNG 图片失败');
  const name = fileName || `TJLoader_Week${week}_Timetable.png`;

  if (Capacitor.isNativePlatform()) {
    const base64 = await blobToBase64(blob);
    const saved = await Filesystem.writeFile({
      path: name,
      data: base64,
      directory: Directory.Cache,
    });
    await Share.share({
      title: '周课表图片',
      url: saved.uri,
      dialogTitle: '分享课表图片',
    });
    return true;
  }

  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    URL.revokeObjectURL(url);
  }
  return true;
}
