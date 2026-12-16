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

export function colorForCourse(course: Course): string {
  if (course.color) return course.color;
  // 配色只由课程名决定：同一门课在不同周以不同记录（id 不同）出现时
  // 颜色必须一致，否则内容相同的周渲染出来仍有差别、联表无法归并。
  let hash = 0;
  const key = course.name;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
  }
  const idx = ((hash % TIMETABLE_TILE_COLORS.length) + TIMETABLE_TILE_COLORS.length) % TIMETABLE_TILE_COLORS.length;
  return TIMETABLE_TILE_COLORS[idx];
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
 * 课程块的渲染内容键：只含图片上实际显示的元素（星期/节次/课程名/地点，
 * 配色由课程名决定）。联表归并签名与重复记录去重都以此为准——记录 id、
 * weeks 原始数组、教师、课程代码等不进签名，否则同一门课在不同周以不同
 * 记录出现时，内容相同的周会被拆成多张分表。
 */
export function renderedCourseKey(course: Course): string {
  return `${course.dayOfWeek}|${course.startSection}-${course.endSection}|${course.name}|${course.location ?? ''}`;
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

  // 同一渲染内容（星期/节次/课程名/地点）的重复记录只画一份
  const seen = new Set<string>();
  const tiles: TimetableTile[] = [];
  for (const course of weekCourses) {
    const key = renderedCourseKey(course);
    if (seen.has(key)) continue;
    seen.add(key);
    const span = Math.max(1, course.endSection - course.startSection + 1);
    tiles.push({
      course,
      day: course.dayOfWeek,
      x: dayX[course.dayOfWeek - 1] + tilePadding,
      y: headerHeight + (course.startSection - 1) * rowHeight + tilePadding,
      width: colWidth - tilePadding * 2,
      height: span * rowHeight - tilePadding * 2,
      color: colorForCourse(course),
    });
  }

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
  /** 纵向偏移（联表拼接时每张分表的起始 y）。 */
  offsetY?: number;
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
  const oy = options.offsetY ?? 0;

  // 背景
  ctx.fillStyle = options.background ?? '#ffffff';
  ctx.fillRect(0, oy, width, height);

  // 表头
  ctx.fillStyle = '#f2f4f7';
  ctx.fillRect(0, oy, width, headerHeight);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#333333';
  ctx.font = '600 24px sans-serif';
  ctx.fillText(options.weekLabel ?? '', timeColWidth / 2 + 8, oy + headerHeight / 2);
  ctx.font = '600 22px sans-serif';
  for (let d = 0; d < 7; d++) {
    ctx.fillText(`周${dayNames[d]}`, dayX[d] + colWidth / 2, oy + headerHeight / 2);
  }

  // 网格线
  ctx.fillStyle = '#e3e6ea';
  for (let sec = 0; sec <= sectionCount; sec++) {
    ctx.fillRect(0, oy + headerHeight + sec * rowHeight, width, 1);
  }
  for (let d = 0; d <= 7; d++) {
    ctx.fillRect(timeColWidth + d * colWidth, oy, 1, height);
  }

  // 左侧节次列
  ctx.textAlign = 'center';
  for (let sec = 1; sec <= sectionCount; sec++) {
    const y = oy + headerHeight + (sec - 1) * rowHeight + rowHeight / 2;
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
    drawRoundRect(ctx, x, oy + y, w, h, tileRadius);
    ctx.fillStyle = color;
    ctx.fillRect(x, oy + y, 5, h);
    ctx.fillStyle = '#222222';
    ctx.font = '700 19px sans-serif';
    const nameLines = wrapText(ctx, course.name, w - 18, 3);
    nameLines.forEach((line, i) => {
      ctx.fillText(line, x + 12, oy + y + 10 + i * 24);
    });
    const metaY = y + 10 + nameLines.length * 24 + 2;
    ctx.fillStyle = '#555555';
    ctx.font = '16px sans-serif';
    if (course.location) {
      const locLines = wrapText(ctx, course.location, w - 18, 2);
      locLines.forEach((line, i) => {
        ctx.fillText(line, x + 12, oy + metaY + i * 20);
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

  const name = fileName || `TJLoader_Week${week}_Timetable.png`;
  await shareOrDownloadPng(canvas, name);
  return true;
}

async function shareOrDownloadPng(canvas: HTMLCanvasElement, name: string): Promise<void> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('生成 PNG 图片失败');
  if (Capacitor.isNativePlatform()) {
    const base64 = await blobToBase64(blob);
    const saved = await Filesystem.writeFile({
      path: name,
      data: base64,
      directory: Directory.Cache,
    });
    await Share.share({
      title: '课表图片',
      url: saved.uri,
      dialogTitle: '分享课表图片',
    });
    return;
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
}

/** 一张分表：课程集合相同的若干周归并。 */
export interface TimetableWeekGroup {
  /** 适用周次（升序）。 */
  weeks: number[];
  /** 标题标签，如「单周」「1-12单」。 */
  label: string;
  /** 代表周（取最小周次，渲染该周课表即代表全组）。 */
  representativeWeek: number;
}

/**
 * 把周次集合压缩成标题表达，尽量简洁：
 * - 覆盖全学期单/双周 →「单周」/「双周」
 * - 单/双周区间 →「1-12单」「13-16双」（区间为周次范围，含无课的对侧周）
 * - 连续区间 →「1-12周」；压不了才列举「第 1、3、9、11 周」
 * semesterMaxWeek 为学期最大周次，用于判断是否覆盖全学期。
 */
export function formatWeekSetLabel(weeks: number[], semesterMaxWeek?: number): string {
  const ws = [...new Set(weeks)].sort((a, b) => a - b);
  if (ws.length === 0) return '';
  if (ws.length === 1) return `第 ${ws[0]} 周`;

  // 同奇偶且步长 2 完整覆盖 [lo, hi] 时的单/双表达；不完整返回 null
  const parityLabel = (list: number[]): string | null => {
    if (list.length < 2) return null;
    const parity = list[0] % 2;
    if (!list.every((w, i) => w % 2 === parity && (i === 0 || w === list[i - 1] + 2))) return null;
    const lo = parity === 1 ? list[0] : list[0] - 1;
    const hi = parity === 1 ? list[list.length - 1] + 1 : list[list.length - 1];
    const name = parity === 1 ? '单' : '双';
    if (semesterMaxWeek && lo <= 1 && hi >= semesterMaxWeek) return `${name}周`;
    return `${lo}-${hi}${name}`;
  };

  const candidates: string[] = [`第 ${ws.join('、')} 周`];
  // 连续区间（可多段）
  const runs: Array<[number, number]> = [];
  let start = ws[0];
  let prev = ws[0];
  for (let i = 1; i < ws.length; i++) {
    if (ws[i] === prev + 1) {
      prev = ws[i];
    } else {
      runs.push([start, prev]);
      start = prev = ws[i];
    }
  }
  runs.push([start, prev]);
  candidates.push(runs.map(([a, b]) => (a === b ? `第 ${a} 周` : `${a}-${b}周`)).join('、'));
  // 整体单/双
  const whole = parityLabel(ws);
  if (whole) candidates.push(whole);
  // 单双拆分
  const oddPart = parityLabel(ws.filter((w) => w % 2 === 1));
  const evenPart = parityLabel(ws.filter((w) => w % 2 === 0));
  if (oddPart && evenPart) candidates.push(`${oddPart}、${evenPart}`);
  return candidates.sort((a, b) => a.length - b.length)[0];
}

/**
 * 全学期按「每周课程集合相同」归并分表。
 * 以每门课 weeks 数组为准：单双周交替、短周期课（1–12 周选修、四周形势与政策等）
 * 开始/结束都会使集合变化，从而自然分表；集合完全一致的周共用一张表。
 * 无课周不生成分表。结果按最小周次升序。
 */
export function groupWeeksByCourseSet(courses: Course[]): TimetableWeekGroup[] {
  const valid = courses.filter(
    (c) => c.weeks && c.weeks.length > 0 && c.dayOfWeek >= 1 && c.dayOfWeek <= 7
  );
  if (valid.length === 0) return [];
  const maxWeek = Math.max(...valid.flatMap((c) => c.weeks));
  const bySignature = new Map<string, number[]>();
  for (let week = 1; week <= maxWeek; week++) {
    const keys = [
      ...new Set(
        valid.filter((c) => c.weeks.includes(week)).map((c) => renderedCourseKey(c))
      ),
    ].sort();
    if (keys.length === 0) continue;
    const signature = keys.join(';');
    const list = bySignature.get(signature) ?? [];
    list.push(week);
    bySignature.set(signature, list);
  }
  return [...bySignature.values()]
    .map((weeks) => ({
      weeks,
      label: formatWeekSetLabel(weeks, maxWeek),
      representativeWeek: weeks[0],
    }))
    .sort((a, b) => a.representativeWeek - b.representativeWeek);
}

/** 联表单张图高度上限（iOS Canvas 安全值以内）；超限分图导出。 */
export const COMBINED_IMAGE_MAX_HEIGHT = 16000;
const COMBINED_TITLE_HEIGHT = 64;
const COMBINED_GAP = 24;

/**
 * 导出全学期联表图片：各分表纵向拼接为一张长图，每张带适用周次标题。
 * 总高度超 Canvas 上限时按分表切成多张依次导出。返回导出的图片张数（0 = 无课程）。
 */
export async function exportCombinedTimetablePng(courses: Course[]): Promise<number> {
  const groups = groupWeeksByCourseSet(courses);
  if (groups.length === 0) return 0;
  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持 Canvas 图片导出');
  }
  const tableHeight = TIMETABLE_IMAGE.headerHeight + TIMETABLE_IMAGE.sectionCount * TIMETABLE_IMAGE.rowHeight;
  const blockHeight = COMBINED_TITLE_HEIGHT + tableHeight + COMBINED_GAP;

  // 按高度上限切分
  const chunks: TimetableWeekGroup[][] = [];
  let current: TimetableWeekGroup[] = [];
  for (const group of groups) {
    if (current.length > 0 && (current.length + 1) * blockHeight > COMBINED_IMAGE_MAX_HEIGHT) {
      chunks.push(current);
      current = [];
    }
    current.push(group);
  }
  if (current.length > 0) chunks.push(current);

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const canvas = document.createElement('canvas');
    canvas.width = TIMETABLE_IMAGE.width;
    canvas.height = chunk.length * blockHeight - COMBINED_GAP;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 上下文不可用');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    chunk.forEach((group, idx) => {
      const top = idx * blockHeight;
      ctx.fillStyle = '#005bac';
      ctx.fillRect(0, top, canvas.width, COMBINED_TITLE_HEIGHT);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 30px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(group.label, 24, top + COMBINED_TITLE_HEIGHT / 2);
      const layout = computeTimetableLayout(courses, group.representativeWeek);
      drawTimetable(ctx, layout, { offsetY: top + COMBINED_TITLE_HEIGHT });
    });
    const suffix = chunks.length > 1 ? `_${i + 1}of${chunks.length}` : '';
    await shareOrDownloadPng(canvas, `TJLoader_Timetable_AllWeeks${suffix}.png`);
  }
  return chunks.length;
}
