/**
 * Canvas（canvas.tongji.edu.cn）作业截止追踪。
 *
 * 已确认事实（2026-12-21 调研 + Kou 批准的上海只读探针）：
 * - 标准 Canvas LMS，校外可达；默认登录链 OIDC：/login/openid_connect
 *   → IAM OAuth2 authorize（client_id SYS20230086）→ AuthnEngine，
 *   与 1-system/space/Look 同一 IAM。已有 IAM 会话时 GET 首页 302
 *   静默 SSO 自动建 Canvas 会话（cookie _normandy_session 等 HttpOnly），
 *   无需再输密码；不硬编码 client_id，直接跟随跳转链。
 * - 只读 API：planner/items 一次给跨课程作业截止 + 提交状态布尔组
 *   （submitted/late/missing/graded/excused），courses 给课程名映射。
 *   API GET 只带 cookie；未登录 401。个人 access token 疑似被管理员
 *   禁用（tokens 接口 404），不走 token 路线。
 * - 只读：不提交作业、不写 planner override、不显示分数、不做公告
 *   （Kou 2026-12-21 首版决策；同日全面化后公告/模块/文件/讨论只读展示）。
 */
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { HttpClient, LOGIN_TIMEOUT_MS } from './http';
import { SessionCookieJar, CasLoginService } from './casLogin';
import { CookieStorageService } from './cookieStorage';
import { StorageService } from './storage';
import { ReminderService, mapNotificationError, type ElectronPlannedReminder } from './reminderService';
import { electronShowNotification, isElectron } from '@/utils/electron';
import { logger } from './logger';

export const CANVAS_BASE_URL = 'https://canvas.tongji.edu.cn';

/* ================= 类型与纯逻辑 ================= */

export type CanvasItemStatus =
  | 'unsubmitted'
  | 'submitted'
  | 'late'
  | 'missing'
  | 'graded'
  | 'excused';

export interface CanvasItem {
  /** `${plannableType}-${plannableId}` */
  id: string;
  courseId: number | null;
  courseName: string;
  /** plannable_type：assignment / quiz / discussion_topic */
  type: string;
  title: string;
  /** ISO 时间，无截止为 null */
  dueAt: string | null;
  status: CanvasItemStatus;
  htmlUrl: string;
}

export interface CanvasSnapshot {
  fetchedAt: number;
  items: CanvasItem[];
  /** 在修课程（全面展示；旧缓存无此字段时为空）。 */
  courses?: CanvasCourse[];
  /** 跨课程公告汇总（旧缓存无此字段时为空）。 */
  announcements?: CanvasAnnouncement[];
  /** 近期日历事件汇总（旧缓存无此字段时为空）。 */
  events?: CanvasCalendarEvent[];
}

export const CANVAS_STATUS_LABELS: Record<CanvasItemStatus, string> = {
  unsubmitted: '未交',
  submitted: '已交',
  late: '迟交',
  missing: '缺交',
  graded: '已批',
  excused: '免交',
};

/** 已交类状态（进「已提交」分组、不再提醒）。 */
export function isCanvasSubmittedStatus(status: CanvasItemStatus): boolean {
  return status !== 'unsubmitted' && status !== 'missing';
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * 由 planner submissions 布尔组推导状态。
 * 优先级：excused > missing > graded > late > submitted > unsubmitted
 * （已批是终态，压过迟交标记；missing 与 late 互斥出现）。
 * submissions 可能为 false（无提交记录）或缺失，按未交处理。
 */
export function deriveCanvasStatus(submissions: unknown): CanvasItemStatus {
  const s = asRecord(submissions);
  if (!s) return 'unsubmitted';
  if (s.excused === true) return 'excused';
  if (s.missing === true) return 'missing';
  if (s.graded === true) return 'graded';
  if (s.late === true) return 'late';
  if (s.submitted === true) return 'submitted';
  return 'unsubmitted';
}

/** 追踪的 plannable 类型（公告/日历事件/个人笔记不纳入）。 */
const TRACKED_PLANNABLE_TYPES = new Set(['assignment', 'quiz', 'discussion_topic']);

function normalizeCanvasUrl(raw: string): string {
  if (!raw) return CANVAS_BASE_URL;
  if (/^https?:\/\//i.test(raw)) return raw;
  return `${CANVAS_BASE_URL}${raw.startsWith('/') ? '' : '/'}${raw}`;
}

/**
 * 解析 planner/items 响应为追踪条目（纯函数）。
 * courseNames 为 courses 接口的 id→名称映射，context_name 缺失时兜底。
 * 同 id 去重（分页重叠时保留先到者）。
 */
export function parseCanvasPlannerItems(
  payload: unknown,
  courseNames: ReadonlyMap<number, string> = new Map()
): CanvasItem[] {
  if (!Array.isArray(payload)) return [];
  const items: CanvasItem[] = [];
  const seen = new Set<string>();
  for (const row of payload) {
    const r = asRecord(row);
    if (!r) continue;
    const type = str(r.plannable_type);
    if (!TRACKED_PLANNABLE_TYPES.has(type)) continue;
    const plannable = asRecord(r.plannable);
    const plannableId = num(r.plannable_id) ?? num(plannable?.id);
    if (plannableId === null) continue;
    const id = `${type}-${plannableId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const courseId = num(r.course_id);
    const dueRaw = str(plannable?.due_at) || str(r.plannable_date);
    const dueDate = dueRaw ? new Date(dueRaw) : null;
    items.push({
      id,
      courseId,
      courseName:
        str(r.context_name) ||
        (courseId !== null ? courseNames.get(courseId) ?? '' : ''),
      type,
      title: str(plannable?.title) || '未命名作业',
      dueAt: dueDate && !Number.isNaN(dueDate.getTime()) ? dueDate.toISOString() : null,
      status: deriveCanvasStatus(r.submissions),
      htmlUrl: normalizeCanvasUrl(str(r.html_url)),
    });
  }
  return items;
}

/** 解析 courses 响应为 id→课程名映射（纯函数）。 */
export function parseCanvasCourseNames(payload: unknown): Map<number, string> {
  const map = new Map<number, string>();
  if (!Array.isArray(payload)) return map;
  for (const row of payload) {
    const r = asRecord(row);
    if (!r) continue;
    const id = num(r.id);
    const name = str(r.name) || str(r.course_code);
    if (id !== null && name) map.set(id, name);
  }
  return map;
}

/** 解析 Canvas Link 分页头，取 rel="next" 的 URL（纯函数）。 */
export function parseCanvasNextLink(linkHeader: string | undefined | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (m) return m[1];
  }
  return null;
}

/**
 * 展示用有效状态：缓存可能过期，未交且已过截止按缺交显示
 * （planner 的 missing 布尔在同步时点已反映，本地推导补时滞）。
 */
export function effectiveCanvasStatus(item: CanvasItem, now: Date): CanvasItemStatus {
  if (item.status === 'unsubmitted' && item.dueAt) {
    if (new Date(item.dueAt).getTime() < now.getTime()) return 'missing';
  }
  return item.status;
}

export type CanvasGroupKey = 'overdue' | 'today' | 'thisWeek' | 'later' | 'submitted';

export interface CanvasItemGroup {
  key: CanvasGroupKey;
  label: string;
  items: CanvasItem[];
}

const CANVAS_GROUP_LABELS: Record<CanvasGroupKey, string> = {
  overdue: '已逾期',
  today: '今天',
  thisWeek: '本周',
  later: '更晚',
  submitted: '已提交',
};

/**
 * 按截止分组（纯函数）：已逾期 / 今天 / 本周（至周日 23:59）/ 更晚 / 已提交。
 * 未交类按截止升序（无截止排最后、归更晚）；已提交按截止降序（最近的在前）。
 * 空分组不返回。
 */
export function groupCanvasItems(items: CanvasItem[], now: Date): CanvasItemGroup[] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfToday = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000);
  // 本周至周日结束（周一为一周之始）
  const daysUntilSunday = (7 - startOfToday.getDay()) % 7;
  const endOfWeek = new Date(
    startOfToday.getTime() + (daysUntilSunday + 1) * 24 * 60 * 60 * 1000
  );

  const buckets: Record<CanvasGroupKey, CanvasItem[]> = {
    overdue: [],
    today: [],
    thisWeek: [],
    later: [],
    submitted: [],
  };
  for (const item of items) {
    const status = effectiveCanvasStatus(item, now);
    if (isCanvasSubmittedStatus(status)) {
      buckets.submitted.push(item);
      continue;
    }
    if (!item.dueAt) {
      buckets.later.push(item);
      continue;
    }
    const due = new Date(item.dueAt).getTime();
    if (due < now.getTime()) buckets.overdue.push(item);
    else if (due < endOfToday.getTime()) buckets.today.push(item);
    else if (due < endOfWeek.getTime()) buckets.thisWeek.push(item);
    else buckets.later.push(item);
  }

  const dueTime = (item: CanvasItem) =>
    item.dueAt ? new Date(item.dueAt).getTime() : Number.POSITIVE_INFINITY;
  for (const key of ['overdue', 'today', 'thisWeek', 'later'] as const) {
    buckets[key].sort((a, b) => dueTime(a) - dueTime(b));
  }
  buckets.submitted.sort((a, b) => dueTime(b) - dueTime(a));

  return (Object.keys(buckets) as CanvasGroupKey[])
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, label: CANVAS_GROUP_LABELS[key], items: buckets[key] }));
}

/** 截止时间展示文案（纯函数）：今天/明天/周X + HH:mm，跨年带年份。 */
export function formatCanvasDue(dueAt: string | null, now: Date): string {
  if (!dueAt) return '无截止时间';
  const due = new Date(dueAt);
  if (Number.isNaN(due.getTime())) return '无截止时间';
  const hh = String(due.getHours()).padStart(2, '0');
  const mm = String(due.getMinutes()).padStart(2, '0');
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOf(due) - startOf(now)) / (24 * 60 * 60 * 1000));
  if (dayDiff === 0) return `今天 ${hh}:${mm}`;
  if (dayDiff === 1) return `明天 ${hh}:${mm}`;
  if (dayDiff === -1) return `昨天 ${hh}:${mm}`;
  const weekday = '日一二三四五六'[due.getDay()];
  const datePart =
    due.getFullYear() === now.getFullYear()
      ? `${due.getMonth() + 1}月${due.getDate()}日`
      : `${due.getFullYear()}年${due.getMonth() + 1}月${due.getDate()}日`;
  return `${datePart} 周${weekday} ${hh}:${mm}`;
}


/* ================= 全面展示：课程 / 作业 / 公告 / 模块 / 文件 / 讨论 / 日历 ================= */

export interface CanvasCourse {
  id: number;
  name: string;
  courseCode: string;
  termName: string;
  teachers: string[];
  workflowState: string;
  startAt: string | null;
  endAt: string | null;
  htmlUrl: string;
}

export interface CanvasAssignment {
  id: number;
  courseId: number;
  name: string;
  descriptionHtml: string;
  dueAt: string | null;
  unlockAt: string | null;
  lockAt: string | null;
  pointsPossible: number | null;
  submissionTypes: string[];
  htmlUrl: string;
  published: boolean;
  lockedForUser: boolean;
  status: CanvasItemStatus;
  /** 已批改分数（submission.score），未批为 null。 */
  score: number | null;
  grade: string;
  submittedAt: string | null;
  late: boolean;
  missing: boolean;
  attempt: number | null;
}

export interface CanvasAnnouncement {
  id: number;
  courseId: number | null;
  courseName: string;
  title: string;
  messageHtml: string;
  postedAt: string | null;
  readState: string;
  unreadCount: number;
  authorName: string;
  htmlUrl: string;
}

export interface CanvasModuleItem {
  id: number;
  title: string;
  type: string;
  contentId: number | null;
  htmlUrl: string;
  indent: number;
  completed: boolean | null;
}

export interface CanvasModule {
  id: number;
  name: string;
  position: number;
  state: string;
  items: CanvasModuleItem[];
}

export interface CanvasFile {
  id: number;
  displayName: string;
  filename: string;
  contentType: string;
  size: number | null;
  url: string;
  createdAt: string | null;
  updatedAt: string | null;
  locked: boolean;
}

export interface CanvasDiscussion {
  id: number;
  courseId: number;
  title: string;
  messageHtml: string;
  postedAt: string | null;
  lastReplyAt: string | null;
  readState: string;
  unreadCount: number;
  authorName: string;
  pinned: boolean;
  locked: boolean;
  htmlUrl: string;
}

export interface CanvasCalendarEvent {
  id: number;
  title: string;
  startAt: string | null;
  endAt: string | null;
  courseId: number | null;
  courseName: string;
  locationName: string;
  descriptionHtml: string;
  htmlUrl: string;
}

/** 课程详情聚合（各分区独立降级，errors 记不可用分区名）。 */
export interface CanvasCourseDetail {
  courseId: number;
  fetchedAt: number;
  assignments: CanvasAssignment[];
  announcements: CanvasAnnouncement[];
  modules: CanvasModule[];
  files: CanvasFile[];
  discussions: CanvasDiscussion[];
  /** 接口不可用/无权限的分区（files/modules/discussions 等），界面降级提示。 */
  unavailable: string[];
}

function isoOrNull(v: unknown): string | null {
  const raw = str(v);
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function boolOr(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

/** 解析 courses 响应（include[]=term&include[]=teachers）为课程列表（纯函数）。 */
export function parseCanvasCourses(payload: unknown): CanvasCourse[] {
  if (!Array.isArray(payload)) return [];
  const courses: CanvasCourse[] = [];
  for (const row of payload) {
    const r = asRecord(row);
    if (!r) continue;
    const id = num(r.id);
    if (id === null) continue;
    const term = asRecord(r.term);
    const teachers = Array.isArray(r.teachers)
      ? r.teachers
          .map((t) => str(asRecord(t)?.display_name) || str(asRecord(t)?.name))
          .filter(Boolean)
      : [];
    courses.push({
      id,
      name: str(r.name) || str(r.course_code) || `课程 ${id}`,
      courseCode: str(r.course_code),
      termName: str(term?.name),
      teachers,
      workflowState: str(r.workflow_state),
      startAt: isoOrNull(r.start_at),
      endAt: isoOrNull(r.end_at),
      htmlUrl: normalizeCanvasUrl(str(r.html_url) || `/courses/${id}`),
    });
  }
  return courses;
}

/** 由 submission 对象推导作业状态（纯函数）。 */
export function deriveAssignmentStatus(submission: unknown): CanvasItemStatus {
  const s = asRecord(submission);
  if (!s) return 'unsubmitted';
  if (s.excused === true) return 'excused';
  const state = str(s.workflow_state);
  if (state === 'graded') return 'graded';
  if (s.missing === true) return 'missing';
  if (state === 'submitted' || state === 'pending_review') {
    return s.late === true ? 'late' : 'submitted';
  }
  return 'unsubmitted';
}

function parseOneAssignment(r: Record<string, unknown>, courseId: number): CanvasAssignment | null {
  const id = num(r.id);
  if (id === null) return null;
  const sub = asRecord(r.submission);
  return {
    id,
    courseId: num(r.course_id) ?? courseId,
    name: str(r.name) || '未命名作业',
    descriptionHtml: typeof r.description === 'string' ? r.description : '',
    dueAt: isoOrNull(r.due_at),
    unlockAt: isoOrNull(r.unlock_at),
    lockAt: isoOrNull(r.lock_at),
    pointsPossible: num(r.points_possible),
    submissionTypes: Array.isArray(r.submission_types)
      ? r.submission_types.filter((t): t is string => typeof t === 'string')
      : [],
    htmlUrl: normalizeCanvasUrl(str(r.html_url)),
    published: boolOr(r.published, true),
    lockedForUser: boolOr(r.locked_for_user),
    status: deriveAssignmentStatus(sub),
    score: num(sub?.score),
    grade: str(sub?.grade),
    submittedAt: isoOrNull(sub?.submitted_at),
    late: boolOr(sub?.late),
    missing: boolOr(sub?.missing),
    attempt: num(sub?.attempt),
  };
}

/** 解析单课 assignments（include[]=submission）列表，按截止升序（无截止最后）。 */
export function parseCanvasAssignments(payload: unknown, courseId: number): CanvasAssignment[] {
  if (!Array.isArray(payload)) return [];
  const list = payload
    .map((row) => {
      const r = asRecord(row);
      return r ? parseOneAssignment(r, courseId) : null;
    })
    .filter((a): a is CanvasAssignment => a !== null);
  const t = (a: CanvasAssignment) =>
    a.dueAt ? new Date(a.dueAt).getTime() : Number.POSITIVE_INFINITY;
  return list.sort((a, b) => t(a) - t(b));
}

/** 解析单个 assignment 详情（纯函数）。 */
export function parseCanvasAssignment(payload: unknown, courseId: number): CanvasAssignment | null {
  const r = asRecord(payload);
  return r ? parseOneAssignment(r, courseId) : null;
}

function courseIdFromContextCode(code: string): number | null {
  const m = code.match(/^course_(\d+)$/);
  return m ? Number(m[1]) : null;
}

/**
 * 解析公告（纯函数）：兼容 discussion_topics?only_announcements=true
 * 与 /announcements?context_codes[] 两种形态，按发布时间降序。
 */
export function parseCanvasAnnouncements(
  payload: unknown,
  courseNames: ReadonlyMap<number, string> = new Map(),
  fallbackCourseId: number | null = null
): CanvasAnnouncement[] {
  if (!Array.isArray(payload)) return [];
  const list: CanvasAnnouncement[] = [];
  for (const row of payload) {
    const r = asRecord(row);
    if (!r) continue;
    const id = num(r.id);
    if (id === null) continue;
    const courseId =
      courseIdFromContextCode(str(r.context_code)) ?? num(r.course_id) ?? fallbackCourseId;
    list.push({
      id,
      courseId,
      courseName: courseId !== null ? courseNames.get(courseId) ?? '' : '',
      title: str(r.title) || '未命名公告',
      messageHtml: typeof r.message === 'string' ? r.message : '',
      postedAt: isoOrNull(r.posted_at) || isoOrNull(r.created_at),
      readState: str(r.read_state),
      unreadCount: num(r.unread_count) ?? 0,
      authorName: str(asRecord(r.author)?.display_name) || str(asRecord(r.author)?.name),
      htmlUrl: normalizeCanvasUrl(str(r.html_url)),
    });
  }
  const t = (a: CanvasAnnouncement) =>
    a.postedAt ? new Date(a.postedAt).getTime() : 0;
  return list.sort((a, b) => t(b) - t(a));
}

/** 解析 modules（include[]=items）结构（纯函数）。 */
export function parseCanvasModules(payload: unknown): CanvasModule[] {
  if (!Array.isArray(payload)) return [];
  const modules: CanvasModule[] = [];
  for (const row of payload) {
    const r = asRecord(row);
    if (!r) continue;
    const id = num(r.id);
    if (id === null) continue;
    const items: CanvasModuleItem[] = [];
    if (Array.isArray(r.items)) {
      for (const itemRow of r.items) {
        const it = asRecord(itemRow);
        if (!it) continue;
        const itemId = num(it.id);
        if (itemId === null) continue;
        const req = asRecord(it.completion_requirement);
        items.push({
          id: itemId,
          title: str(it.title) || '未命名条目',
          type: str(it.type),
          contentId: num(it.content_id),
          htmlUrl: normalizeCanvasUrl(str(it.html_url) || str(it.url)),
          indent: num(it.indent) ?? 0,
          completed: req ? boolOr(req.completed) : null,
        });
      }
    }
    modules.push({
      id,
      name: str(r.name) || `模块 ${id}`,
      position: num(r.position) ?? 0,
      state: str(r.state),
      items,
    });
  }
  return modules.sort((a, b) => a.position - b.position);
}

/** 解析课程 files 列表，按更新时间降序（纯函数）。 */
export function parseCanvasFiles(payload: unknown): CanvasFile[] {
  if (!Array.isArray(payload)) return [];
  const files: CanvasFile[] = [];
  for (const row of payload) {
    const r = asRecord(row);
    if (!r) continue;
    const id = num(r.id);
    if (id === null) continue;
    files.push({
      id,
      displayName: str(r.display_name) || str(r.filename) || `文件 ${id}`,
      filename: str(r.filename),
      contentType: str(r['content-type']) || str(r.content_type),
      size: num(r.size),
      url: normalizeCanvasUrl(str(r.url)),
      createdAt: isoOrNull(r.created_at),
      updatedAt: isoOrNull(r.updated_at),
      locked: boolOr(r.locked) || boolOr(r.hidden),
    });
  }
  const t = (f: CanvasFile) => (f.updatedAt ? new Date(f.updatedAt).getTime() : 0);
  return files.sort((a, b) => t(b) - t(a));
}

/** 解析讨论区列表（自动排除公告条目），按最后回复降序（纯函数）。 */
export function parseCanvasDiscussions(payload: unknown, courseId: number): CanvasDiscussion[] {
  if (!Array.isArray(payload)) return [];
  const list: CanvasDiscussion[] = [];
  for (const row of payload) {
    const r = asRecord(row);
    if (!r || r.is_announcement === true) continue;
    const id = num(r.id);
    if (id === null) continue;
    list.push({
      id,
      courseId,
      title: str(r.title) || '未命名讨论',
      messageHtml: typeof r.message === 'string' ? r.message : '',
      postedAt: isoOrNull(r.posted_at) || isoOrNull(r.created_at),
      lastReplyAt: isoOrNull(r.last_reply_at),
      readState: str(r.read_state),
      unreadCount: num(r.unread_count) ?? 0,
      authorName: str(asRecord(r.author)?.display_name) || str(asRecord(r.author)?.name),
      pinned: boolOr(r.pinned),
      locked: boolOr(r.locked),
      htmlUrl: normalizeCanvasUrl(str(r.html_url)),
    });
  }
  const t = (d: CanvasDiscussion) =>
    d.lastReplyAt ? new Date(d.lastReplyAt).getTime() : d.postedAt ? new Date(d.postedAt).getTime() : 0;
  return list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || t(b) - t(a));
}

/** 解析 users/self/upcoming_events 日历事件汇总，按开始时间升序（纯函数）。 */
export function parseCanvasUpcomingEvents(
  payload: unknown,
  courseNames: ReadonlyMap<number, string> = new Map()
): CanvasCalendarEvent[] {
  if (!Array.isArray(payload)) return [];
  const events: CanvasCalendarEvent[] = [];
  for (const row of payload) {
    const r = asRecord(row);
    if (!r) continue;
    const id = num(r.id);
    if (id === null) continue;
    const assignment = asRecord(r.assignment);
    const courseId =
      courseIdFromContextCode(str(r.context_code)) ?? num(assignment?.course_id);
    events.push({
      id,
      title: str(r.title) || '未命名事件',
      startAt: isoOrNull(r.start_at) || isoOrNull(assignment?.due_at),
      endAt: isoOrNull(r.end_at),
      courseId,
      courseName: courseId !== null ? courseNames.get(courseId) ?? '' : '',
      locationName: str(r.location_name),
      descriptionHtml: typeof r.description === 'string' ? r.description : '',
      htmlUrl: normalizeCanvasUrl(str(r.html_url)),
    });
  }
  const t = (e: CanvasCalendarEvent) =>
    e.startAt ? new Date(e.startAt).getTime() : Number.POSITIVE_INFINITY;
  return events.sort((a, b) => t(a) - t(b));
}

/**
 * 作业说明/公告正文 HTML 安全渲染清洗（纯函数）：
 * 去脚本/样式/嵌入/表单元素、事件属性与 javascript: 链接，
 * 相对 href/src 补全为 Canvas 绝对地址。只读展示用。
 */
export function sanitizeCanvasHtml(html: string): string {
  if (!html) return '';
  let out = html;
  out = out.replace(
    /<(script|style|iframe|object|embed|form|link|meta|title|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    ''
  );
  out = out.replace(/<(script|style|iframe|object|embed|form|link|meta|input|button)\b[^>]*\/?>/gi, '');
  // 事件属性与 srcdoc
  out = out.replace(/\s+on\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+srcdoc\s*=\s*("[^"]*"|'[^']*')/gi, '');
  // href/src：javascript:/data:text/html 去掉，相对路径补全
  out = out.replace(
    /\s(href|src)\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (_m, attr: string, _q: string, dq?: string, sq?: string) => {
      const url = (dq ?? sq ?? '').trim();
      if (/^(javascript|vbscript|data\s*:\s*text\/html)/i.test(url)) return '';
      if (/^https?:\/\//i.test(url) || url.startsWith('data:image/') || url.startsWith('#')) {
        return ` ${attr}="${url.replace(/"/g, '&quot;')}"`;
      }
      const abs = `${CANVAS_BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;
      return ` ${attr}="${abs.replace(/"/g, '&quot;')}"`;
    }
  );
  return out;
}

/** 文件大小展示（纯函数）。 */
export function formatCanvasFileSize(size: number | null): string {
  if (size === null || size < 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/* ================= 同步节流（纯判定） ================= */

/** 自动同步最小间隔：距上次成功满 1 天（与全量同步统一日级，Kou 2026-12-21）。 */
export const CANVAS_AUTO_SYNC_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** 自动同步失败退避：失败尝试后 30 分钟内不自动重试。 */
export const CANVAS_AUTO_SYNC_FAILURE_BACKOFF_MS = 30 * 60 * 1000;

function validTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** 现在是否应自动同步 Canvas（与课表 autoSyncThrottle 同语义，间隔 1 天）。 */
export function shouldCanvasAutoSync(
  lastSuccessAt: number | null | undefined,
  lastAttemptAt: number | null | undefined,
  now: number = Date.now()
): boolean {
  const success = validTimestamp(lastSuccessAt);
  const attempt = validTimestamp(lastAttemptAt);
  const failedAttempt = attempt !== null && (success === null || attempt > success);
  if (failedAttempt && now - attempt < CANVAS_AUTO_SYNC_FAILURE_BACKOFF_MS) {
    return false;
  }
  if (success === null) return true;
  return now - success >= CANVAS_AUTO_SYNC_MIN_INTERVAL_MS;
}

/* ================= 截止提醒（纯构造） ================= */

/** 提醒档位：截止前 1 天、截止前 3 小时（未提交才提醒）。 */
export const CANVAS_REMINDER_TIERS_MS = [24 * 60 * 60 * 1000, 3 * 60 * 60 * 1000] as const;
/**
 * 最多调度条数。iOS 待触发本地通知上限 64 条，配额再分配：
 * 课前 20 + 勿扰 20 + Canvas 截止 16 + 自定义日程 8 = 64。
 */
export const CANVAS_REMINDER_MAX_COUNT = 16;

export interface CanvasReminderNotification {
  id: number;
  title: string;
  body: string;
  scheduleAt: Date;
}

function canvasReminderIdFor(itemId: string, tierMs: number): number {
  const key = `canvas|${itemId}|${tierMs}`;
  let hash = 5381;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
  }
  return ((hash >>> 0) % 2147483646) + 1;
}

/**
 * 由追踪条目构造截止提醒（纯函数，可单测）。
 * 仅未交（有效状态 unsubmitted）且截止在未来的条目，每档一条，
 * 只保留触发时间在未来的，按触发时间排序截取上限。
 */
export function buildCanvasReminderNotifications(
  items: CanvasItem[],
  options: { now?: Date; maxCount?: number } = {}
): CanvasReminderNotification[] {
  const now = options.now ?? new Date();
  const maxCount = options.maxCount ?? CANVAS_REMINDER_MAX_COUNT;
  const notifications: CanvasReminderNotification[] = [];
  for (const item of items) {
    if (!item.dueAt) continue;
    if (effectiveCanvasStatus(item, now) !== 'unsubmitted') continue;
    const due = new Date(item.dueAt);
    for (const tierMs of CANVAS_REMINDER_TIERS_MS) {
      const scheduleAt = new Date(due.getTime() - tierMs);
      if (scheduleAt <= now) continue;
      const tierLabel = tierMs >= 24 * 60 * 60 * 1000 ? '1 天后' : '3 小时后';
      notifications.push({
        id: canvasReminderIdFor(item.id, tierMs),
        title: '作业截止提醒',
        body:
          `${item.title} 将于 ${tierLabel}截止（${formatCanvasDue(item.dueAt, scheduleAt)}）` +
          (item.courseName ? ` · ${item.courseName}` : ''),
        scheduleAt,
      });
    }
  }
  notifications.sort((a, b) => a.scheduleAt.getTime() - b.scheduleAt.getTime());
  const seen = new Set<number>();
  return notifications.filter((n) => !seen.has(n.id) && seen.add(n.id)).slice(0, maxCount);
}

/* ================= 服务：会话 / 同步 / 缓存 / 提醒调度 ================= */

const SNAPSHOT_KEY = 'canvas_snapshot';
const LAST_SUCCESS_KEY = 'canvas_sync_last_success_at';
const LAST_ATTEMPT_KEY = 'canvas_sync_last_attempt_at';
/** 截止提醒开关（默认开，Kou 2026-12-21 决策；设置里可关）。 */
const REMINDER_ENABLED_KEY = 'canvas_reminder_enabled';
/** 课程详情缓存键前缀与索引（登出/清缓存时一并清）。 */
const COURSE_CACHE_INDEX_KEY = 'canvas_course_cache_ids';
function courseDetailKey(courseId: number): string {
  return `canvas_course_detail_${courseId}`;
}
const REMINDER_SCHEDULED_IDS_KEY = 'canvas_reminder_scheduled_ids';
const REMINDER_ELECTRON_PLANNED_KEY = 'canvas_reminder_electron_planned';
const REMINDER_ELECTRON_FIRED_IDS_KEY = 'canvas_reminder_electron_fired_ids';

/** planner 同步窗口：过去 14 天至未来 60 天。 */
const PLANNER_PAST_DAYS = 14;
const PLANNER_FUTURE_DAYS = 60;

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export class CanvasService {
  private static jar: SessionCookieJar | null = null;
  private static sessionReady = false;
  private static inflightSession: Promise<void> | null = null;
  private static inflightSync: Promise<CanvasSnapshot> | null = null;

  /** 登出/清凭证时清掉内存会话。 */
  static resetSession(): void {
    this.jar = null;
    this.sessionReady = false;
  }

  /** 登出时清本地快照/同步时间戳并取消截止提醒。 */
  static async clearLocalData(): Promise<void> {
    this.resetSession();
    await this.cancelReminders().catch(() => undefined);
    const courseCacheIds =
      (await StorageService.get<number[]>(COURSE_CACHE_INDEX_KEY).catch(() => null)) ?? [];
    await Promise.all([
      StorageService.remove(SNAPSHOT_KEY),
      StorageService.remove(LAST_SUCCESS_KEY),
      StorageService.remove(LAST_ATTEMPT_KEY),
      StorageService.remove(COURSE_CACHE_INDEX_KEY),
      ...courseCacheIds.map((id) => StorageService.remove(courseDetailKey(id))),
    ]);
  }

  private static async seedJarFromStoredSessions(): Promise<SessionCookieJar> {
    const jar = new SessionCookieJar();
    try {
      const sessions = await CookieStorageService.getAllDomainSessions();
      for (const session of Object.values(sessions)) {
        for (const [name, value] of Object.entries(session.cookies || {})) {
          jar.put({
            name,
            value,
            domain: session.domain,
            hostOnly: false,
            path: '/',
            httpOnly: false,
            secure: true,
            isExpired: false,
          });
        }
      }
    } catch {
      /* 无已存会话时靠原生容器 Cookie 与重登流程 */
    }
    return jar;
  }

  /**
   * 静默换取 Canvas 会话：GET 首页跟随 OIDC 跳转链（IAM 已有会话时
   * 无凭证提交）。落到 IAM 登录页说明 IAM 会话失效 → 先走现有
   * ensureValidSession，仍落登录页则强制完整登录（1 系统会话有效时
   * ensureValidSession 不会刷新 IAM 会话）后重试。
   *
   * 关键（2026-12-21 真机 401 + 上海探针复现）：跳转链每跳必须带
   * 浏览器式 Accept: text/html。Canvas 对无 text/html 的请求（原生
   * URLSession / Node fetch 的默认 Accept）直接回 401 JSON 不跳转，
   * 会话永远建不起来，API 随之始终 401；带 text/html 才 302 走
   * /login → OIDC → IAM 静默 SSO → callback 建 _normandy_session。
   */
  private static async exchangeSession(stage: 0 | 1 | 2 = 0): Promise<void> {
    const jar = await this.seedJarFromStoredSessions();
    let url = `${CANVAS_BASE_URL}/`;
    let landedOnLogin = false;
    for (let hop = 0; hop < 15; hop++) {
      if (url.startsWith('http://') && url.includes('.tongji.edu.cn')) {
        url = `https://${url.slice('http://'.length)}`;
      }
      const cookie = jar.getCookieHeaderForUrl(url);
      const headers: Record<string, string> = {
        Accept: 'text/html,application/xhtml+xml',
      };
      if (cookie) headers.Cookie = cookie;
      const res = await HttpClient.request<unknown>(url, {
        method: 'GET',
        headers,
        disableRedirects: true,
        skipStoredCookies: true,
        skipApiSession: true,
        timeout: LOGIN_TIMEOUT_MS,
      });
      const effectiveUrl = res.url || url;
      jar.ingestHeaders(res.headers, res.rawHeaders, effectiveUrl);
      const loc = res.headers.location ? String(res.headers.location) : '';
      if (res.status >= 300 && res.status < 400 && loc) {
        url = new URL(loc, url).toString();
        continue;
      }
      const body = typeof res.data === 'string' ? res.data : '';
      // Electron 直连桥不回传 Set-Cookie，jar 里查不到 _normandy_session
      // 属正常（会话在主进程 jar），该判据只在非 Electron 下用。
      const hasCanvasSession =
        isElectron() ||
        Object.entries(jar.getDomainCookieMaps()).some(
          ([domain, map]) => domain.endsWith('canvas.tongji.edu.cn') && !!map._normandy_session
        );
      landedOnLogin =
        url.includes('ActionAuthChain') ||
        effectiveUrl.includes('ActionAuthChain') ||
        body.includes('authen1Form') ||
        !hasCanvasSession;
      break;
    }
    if (landedOnLogin) {
      if (stage === 0) {
        logger.info('[Canvas] 未建起 Canvas 会话，走现有重登流程后重试换取');
        const authRes = await CasLoginService.ensureValidSession();
        if (authRes.status !== 'success') {
          throw new Error(authRes.message);
        }
        return this.exchangeSession(1);
      }
      if (stage === 1) {
        logger.info('[Canvas] IAM 会话仍失效，强制完整登录后重试换取');
        const authRes = await CasLoginService.login({ syncAfterLogin: false });
        if (authRes.status !== 'success') {
          throw new Error(authRes.message);
        }
        return this.exchangeSession(2);
      }
      throw new Error('统一身份认证会话已失效，请先重新登录后再查看 Canvas。');
    }
    this.jar = jar;
    this.sessionReady = true;
    logger.info('[Canvas] 会话换取完成');
  }

  private static async ensureSession(): Promise<void> {
    if (this.sessionReady) return;
    if (!this.inflightSession) {
      this.inflightSession = this.exchangeSession().finally(() => {
        this.inflightSession = null;
      });
    }
    await this.inflightSession;
  }

  /**
   * Canvas API GET（只读）：401/403/3xx 按鉴权失败处理，
   * 重新静默换取会话再试一次。返回 JSON 与响应头（分页 Link 用）。
   */
  private static async canvasGet(
    url: string
  ): Promise<{ data: unknown; headers: Record<string, string> }> {
    await this.ensureSession();
    for (let round = 0; round < 2; round++) {
      const headers: Record<string, string> = { Accept: 'application/json' };
      const cookie = this.jar?.getCookieHeaderForUrl(url);
      if (cookie) headers.Cookie = cookie;
      const res = await HttpClient.request<unknown>(url, {
        method: 'GET',
        headers,
        disableRedirects: true,
        skipStoredCookies: true,
        skipApiSession: true,
        timeout: LOGIN_TIMEOUT_MS,
      });
      this.jar?.ingestHeaders(res.headers, res.rawHeaders, url);
      if (res.status === 200) {
        return {
          data: typeof res.data === 'string' ? safeJsonParse(res.data) : res.data,
          headers: res.headers,
        };
      }
      const authFailed =
        res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400);
      if (!authFailed) {
        throw new Error(`Canvas 接口返回异常状态码 (${res.status})`);
      }
      if (round === 0) {
        logger.info(`[Canvas] 接口鉴权失败 (${res.status})，重新静默换取会话`);
        this.sessionReady = false;
        await this.ensureSession();
      } else {
        throw new Error(`Canvas 接口鉴权失败 (${res.status})，请稍后重试。`);
      }
    }
    throw new Error('Canvas 接口请求失败');
  }

  /** 分页拉取 planner/items（跟 Link 头，上限 10 页防失控）。 */
  private static async fetchPlannerItems(
    courseNames: ReadonlyMap<number, string>
  ): Promise<CanvasItem[]> {
    const now = Date.now();
    const start = isoDate(new Date(now - PLANNER_PAST_DAYS * 24 * 60 * 60 * 1000));
    const end = isoDate(new Date(now + PLANNER_FUTURE_DAYS * 24 * 60 * 60 * 1000));
    let url: string | null =
      `${CANVAS_BASE_URL}/api/v1/planner/items` +
      `?start_date=${start}&end_date=${end}&per_page=100`;
    const items: CanvasItem[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < 10 && url; page++) {
      const { data, headers } = await this.canvasGet(url);
      for (const item of parseCanvasPlannerItems(data, courseNames)) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
        }
      }
      url = parseCanvasNextLink(headers.link);
    }
    return items;
  }

  /** 分页拉取列表接口（跟 Link 头，上限 5 页），返回合并数组。 */
  private static async canvasGetAll(url: string): Promise<unknown[]> {
    const rows: unknown[] = [];
    let next: string | null = url;
    for (let page = 0; page < 5 && next; page++) {
      const { data, headers } = await this.canvasGet(next);
      if (Array.isArray(data)) rows.push(...data);
      next = parseCanvasNextLink(headers.link);
    }
    return rows;
  }

  /** 单分区拉取降级：失败记入 unavailable 并返回空，不阻断其他分区。 */
  private static async fetchSection<T>(
    name: string,
    unavailable: string[],
    fn: () => Promise<T>,
    empty: T
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      unavailable.push(name);
      logger.info(
        `[Canvas] 分区 ${name} 不可用，降级为空：${err instanceof Error ? err.message : String(err)}`
      );
      return empty;
    }
  }

  /** 读取课程详情缓存（离线可看）。 */
  static async loadCourseDetailCache(courseId: number): Promise<CanvasCourseDetail | null> {
    const cached = await StorageService.get<CanvasCourseDetail>(courseDetailKey(courseId));
    if (!cached || cached.courseId !== courseId || typeof cached.fetchedAt !== 'number') {
      return null;
    }
    return cached;
  }

  /**
   * 拉取课程详情全部分区（作业/公告/模块/文件/讨论），各分区独立降级：
   * 接口不可用（文件/模块/讨论常因课程未开放对应页签而 403/404）记入
   * unavailable，界面显示降级提示，不整页报错。结果写本地缓存。
   */
  static async fetchCourseDetail(courseId: number): Promise<CanvasCourseDetail> {
    const unavailable: string[] = [];
    const base = `${CANVAS_BASE_URL}/api/v1/courses/${courseId}`;
    const [assignments, announcements, modules, files, discussions] = await Promise.all([
      this.fetchSection('assignments', unavailable, async () =>
        parseCanvasAssignments(
          await this.canvasGetAll(`${base}/assignments?include[]=submission&per_page=100`),
          courseId
        ), [] as CanvasAssignment[]),
      this.fetchSection('announcements', unavailable, async () =>
        parseCanvasAnnouncements(
          await this.canvasGetAll(
            `${base}/discussion_topics?only_announcements=true&per_page=50`
          ),
          new Map(),
          courseId
        ), [] as CanvasAnnouncement[]),
      this.fetchSection('modules', unavailable, async () =>
        parseCanvasModules(
          await this.canvasGetAll(`${base}/modules?include[]=items&per_page=100`)
        ), [] as CanvasModule[]),
      this.fetchSection('files', unavailable, async () =>
        parseCanvasFiles(await this.canvasGetAll(`${base}/files?per_page=100`)),
        [] as CanvasFile[]),
      this.fetchSection('discussions', unavailable, async () =>
        parseCanvasDiscussions(
          await this.canvasGetAll(`${base}/discussion_topics?per_page=50`),
          courseId
        ), [] as CanvasDiscussion[]),
    ]);
    const detail: CanvasCourseDetail = {
      courseId,
      fetchedAt: Date.now(),
      assignments,
      announcements,
      modules,
      files,
      discussions,
      unavailable,
    };
    const index =
      (await StorageService.get<number[]>(COURSE_CACHE_INDEX_KEY).catch(() => null)) ?? [];
    await Promise.all([
      StorageService.set(courseDetailKey(courseId), detail),
      StorageService.set(
        COURSE_CACHE_INDEX_KEY,
        Array.from(new Set([...index, courseId]))
      ),
    ]).catch(() => undefined);
    logger.info(
      `[Canvas] 课程详情 course=${courseId} 作业=${assignments.length} 公告=${announcements.length} ` +
        `模块=${modules.length} 文件=${files.length} 讨论=${discussions.length} 不可用=${unavailable.join(',') || '无'}`
    );
    return detail;
  }

  /** 作业详情（说明正文/分数/提交状态），只读。 */
  static async fetchAssignmentDetail(
    courseId: number,
    assignmentId: number
  ): Promise<CanvasAssignment> {
    const { data } = await this.canvasGet(
      `${CANVAS_BASE_URL}/api/v1/courses/${courseId}/assignments/${assignmentId}?include[]=submission`
    );
    const parsed = parseCanvasAssignment(data, courseId);
    if (!parsed) throw new Error('作业详情解析失败');
    return parsed;
  }

  /** 公告/讨论主题详情（正文），只读。 */
  static async fetchTopicDetail(
    courseId: number,
    topicId: number
  ): Promise<CanvasAnnouncement> {
    const { data } = await this.canvasGet(
      `${CANVAS_BASE_URL}/api/v1/courses/${courseId}/discussion_topics/${topicId}`
    );
    const parsed = parseCanvasAnnouncements([data], new Map(), courseId)[0];
    if (!parsed) throw new Error('主题详情解析失败');
    return parsed;
  }

  /** 读取本地缓存快照（离线可看）。 */
  static async loadSnapshot(): Promise<CanvasSnapshot | null> {
    const snap = await StorageService.get<CanvasSnapshot>(SNAPSHOT_KEY);
    if (!snap || typeof snap.fetchedAt !== 'number' || !Array.isArray(snap.items)) {
      return null;
    }
    return snap;
  }

  /**
   * 同步 Canvas 追踪数据：courses 名称映射（失败不阻断）+ planner/items。
   * 成功写缓存并按开关重排截止提醒；并发调用合并为一次。
   */
  static async sync(): Promise<CanvasSnapshot> {
    if (!this.inflightSync) {
      this.inflightSync = this.doSync().finally(() => {
        this.inflightSync = null;
      });
    }
    return this.inflightSync;
  }

  private static async doSync(): Promise<CanvasSnapshot> {
    await StorageService.set(LAST_ATTEMPT_KEY, Date.now()).catch(() => undefined);
    let courses: CanvasCourse[] = [];
    try {
      const rows = await this.canvasGetAll(
        `${CANVAS_BASE_URL}/api/v1/courses?enrollment_state=active&per_page=100` +
          `&include[]=term&include[]=teachers`
      );
      courses = parseCanvasCourses(rows);
    } catch (err) {
      logger.info(
        `[Canvas] courses 拉取失败，课程列表降级为空：${err instanceof Error ? err.message : String(err)}`
      );
    }
    const courseNames = new Map(courses.map((c) => [c.id, c.name]));
    const items = await this.fetchPlannerItems(courseNames);
    // 全局公告/日历事件汇总：独立降级，失败不阻断待办主数据。
    const unavailable: string[] = [];
    const announcements = courses.length
      ? await this.fetchSection('announcements', unavailable, async () => {
          const codes = courses.map((c) => `context_codes[]=course_${c.id}`).join('&');
          return parseCanvasAnnouncements(
            await this.canvasGetAll(`${CANVAS_BASE_URL}/api/v1/announcements?${codes}&per_page=50`),
            courseNames
          );
        }, [] as CanvasAnnouncement[])
      : [];
    const events = await this.fetchSection('events', unavailable, async () =>
      parseCanvasUpcomingEvents(
        await this.canvasGetAll(`${CANVAS_BASE_URL}/api/v1/users/self/upcoming_events?per_page=50`),
        courseNames
      ), [] as CanvasCalendarEvent[]);
    const snapshot: CanvasSnapshot = {
      fetchedAt: Date.now(),
      items,
      courses,
      announcements,
      events,
    };
    await Promise.all([
      StorageService.set(SNAPSHOT_KEY, snapshot),
      StorageService.set(LAST_SUCCESS_KEY, snapshot.fetchedAt),
    ]);
    const unsubmitted = items.filter(
      (i) => effectiveCanvasStatus(i, new Date()) === 'unsubmitted'
    ).length;
    logger.info(`[Canvas] 同步完成 条目=${items.length} 未交=${unsubmitted} 课程=${courses.length} 公告=${announcements.length} 事件=${events.length}`);
    await this.refreshRemindersIfEnabled(items).catch((err) => {
      logger.info(
        `[Canvas] 截止提醒重排失败：${err instanceof Error ? err.message : String(err)}`
      );
    });
    return snapshot;
  }

  /** 节流判定通过才自动同步（打开选项卡/启动/回前台调用）；失败静默。 */
  static async maybeAutoSync(trigger: string): Promise<CanvasSnapshot | null> {
    const [success, attempt] = await Promise.all([
      StorageService.get<number>(LAST_SUCCESS_KEY),
      StorageService.get<number>(LAST_ATTEMPT_KEY),
    ]);
    if (!shouldCanvasAutoSync(success, attempt)) {
      logger.info(`[Canvas] ${trigger}：距上次成功同步未满 1 天或失败退避中，跳过`);
      return null;
    }
    logger.info(`[Canvas] ${trigger}：自动同步`);
    try {
      return await this.sync();
    } catch (err) {
      logger.info(
        `[Canvas] 自动同步失败：${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  }

  /* ---------- 截止提醒调度（复用 ReminderService 权限与错误映射） ---------- */

  /** 截止提醒开关，默认开。 */
  static async getReminderEnabled(): Promise<boolean> {
    const v = await StorageService.get<boolean>(REMINDER_ENABLED_KEY);
    return v !== false;
  }

  static async setReminderEnabled(enabled: boolean): Promise<void> {
    await StorageService.set(REMINDER_ENABLED_KEY, enabled);
  }

  private static async getScheduledIds(): Promise<number[]> {
    const ids = await StorageService.get<number[]>(REMINDER_SCHEDULED_IDS_KEY);
    return Array.isArray(ids) ? ids : [];
  }

  /**
   * 调度截止提醒：先取消上次调度的，再按当前条目调度。
   * requestPermission=false 时仅在已授权时调度（后台同步不弹窗），
   * 未授权返回 scheduled=0 且不抛错；true 时未授权抛中文提示。
   */
  static async scheduleReminders(
    items: CanvasItem[],
    options: { requestPermission?: boolean; now?: Date } = {}
  ): Promise<{ scheduled: number }> {
    if (!ReminderService.isSupported()) {
      if (options.requestPermission) throw new Error('截止提醒仅在 App 内可用');
      return { scheduled: 0 };
    }
    const granted = options.requestPermission
      ? await ReminderService.ensurePermission()
      : await ReminderService.checkPermissionGranted();
    if (!granted) {
      if (options.requestPermission) {
        throw new Error('未获得通知权限，请在 iOS 设置中允许 TJLoader（侧载时为容器 App）发送通知后重试');
      }
      return { scheduled: 0 };
    }
    const notifications = buildCanvasReminderNotifications(items, { now: options.now });

    if (isElectron()) {
      await Promise.all([
        StorageService.set(
          REMINDER_SCHEDULED_IDS_KEY,
          notifications.map((n) => n.id)
        ),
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
      await this.fireDueElectronReminders(options.now ?? new Date());
      return { scheduled: notifications.length };
    }

    const oldIds = await this.getScheduledIds();
    if (Capacitor.isNativePlatform() && oldIds.length > 0) {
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
        throw mapNotificationError(err, '开启截止提醒');
      }
    }
    await StorageService.set(
      REMINDER_SCHEDULED_IDS_KEY,
      notifications.map((n) => n.id)
    );
    return { scheduled: notifications.length };
  }

  /** 取消全部已调度的截止提醒（关闭开关时调用）。 */
  static async cancelReminders(): Promise<void> {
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
    await StorageService.set(REMINDER_SCHEDULED_IDS_KEY, []);
  }

  /** 开关开启时按当前条目重排提醒（不弹窗要权限）；关闭时什么都不做。 */
  static async refreshRemindersIfEnabled(
    items: CanvasItem[]
  ): Promise<{ scheduled: number } | null> {
    if (!(await this.getReminderEnabled())) return null;
    return this.scheduleReminders(items);
  }

  /** Electron：弹出清单里已到时间的截止提醒（与课前提醒同机制）。 */
  static async fireDueElectronReminders(
    now: Date = new Date()
  ): Promise<{ fired: number }> {
    if (!isElectron()) return { fired: 0 };
    const planned =
      (await StorageService.get<ElectronPlannedReminder[]>(REMINDER_ELECTRON_PLANNED_KEY)) ?? [];
    const firedIds = new Set(
      (await StorageService.get<number[]>(REMINDER_ELECTRON_FIRED_IDS_KEY)) ?? []
    );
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
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
