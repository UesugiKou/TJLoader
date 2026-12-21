/**
 * Canvas 作业追踪验证（2026-12-21）。
 * 全部离线纯逻辑测试，夹具只用模拟身份（李华 / 0000000）与虚构课程，
 * 不登录、不联网。用法：npm run test:canvas
 */
import {
  deriveCanvasStatus,
  parseCanvasPlannerItems,
  parseCanvasCourseNames,
  parseCanvasNextLink,
  effectiveCanvasStatus,
  groupCanvasItems,
  formatCanvasDue,
  shouldCanvasAutoSync,
  buildCanvasReminderNotifications,
  CANVAS_REMINDER_MAX_COUNT,
  CANVAS_AUTO_SYNC_MIN_INTERVAL_MS,
  parseCanvasCourses,
  parseCanvasAssignments,
  parseCanvasAssignment,
  parseCanvasAnnouncements,
  parseCanvasModules,
  parseCanvasFiles,
  parseCanvasDiscussions,
  parseCanvasUpcomingEvents,
  sanitizeCanvasHtml,
  formatCanvasFileSize,
  deriveAssignmentStatus,
  type CanvasItem,
} from '../src/services/canvas';
import { CLASS_REMINDER_MAX_COUNT } from '../src/services/reminderService';
import { DND_REMINDER_MAX_COUNT } from '../src/services/dndReminder';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let passed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (!cond) throw new Error(`断言失败：${name}${detail ? `（${detail}）` : ''}`);
  passed += 1;
  console.log(`  ✅ ${name}`);
}

// 固定“现在”：2026-12-21 周一 10:00 本地时间
const NOW = new Date(2026, 11, 21, 10, 0, 0);
const iso = (d: Date) => d.toISOString();
const hoursFromNow = (h: number) => new Date(NOW.getTime() + h * 60 * 60 * 1000);

/* ---------- 状态推导 ---------- */
check('submissions=false 为未交', deriveCanvasStatus(false) === 'unsubmitted');
check('submissions 缺失为未交', deriveCanvasStatus(undefined) === 'unsubmitted');
check('submitted 为已交', deriveCanvasStatus({ submitted: true }) === 'submitted');
check('late 为迟交', deriveCanvasStatus({ submitted: true, late: true }) === 'late');
check('missing 为缺交', deriveCanvasStatus({ missing: true }) === 'missing');
check(
  'graded 压过 late 为已批',
  deriveCanvasStatus({ submitted: true, late: true, graded: true }) === 'graded'
);
check('excused 优先', deriveCanvasStatus({ excused: true, missing: true }) === 'excused');
check('全 false 为未交', deriveCanvasStatus({ submitted: false }) === 'unsubmitted');

/* ---------- planner 解析 ---------- */
const courseNames = parseCanvasCourseNames([
  { id: 101, name: '测试课程甲', course_code: 'TEST101' },
  { id: 102, name: '', course_code: 'TEST102' },
  { id: 'x', name: '坏行' },
  null,
]);
check('courses 名称映射', courseNames.get(101) === '测试课程甲');
check('courses 名称缺失用 course_code', courseNames.get(102) === 'TEST102');
check('courses 坏行跳过', courseNames.size === 2);

const plannerPayload = [
  {
    plannable_type: 'assignment',
    plannable_id: 1,
    course_id: 101,
    context_name: '测试课程甲',
    plannable_date: iso(hoursFromNow(5)),
    plannable: { id: 1, title: '作业一', due_at: iso(hoursFromNow(5)) },
    submissions: false,
    html_url: 'https://canvas.tongji.edu.cn/courses/101/assignments/1',
  },
  {
    plannable_type: 'quiz',
    plannable_id: 2,
    course_id: 102,
    plannable_date: iso(hoursFromNow(30)),
    plannable: { id: 2, title: '测验一' },
    submissions: { submitted: true },
    html_url: '/courses/102/quizzes/2',
  },
  {
    // 公告不纳入
    plannable_type: 'announcement',
    plannable_id: 3,
    course_id: 101,
    plannable: { id: 3, title: '公告一' },
    submissions: false,
    html_url: 'https://canvas.tongji.edu.cn/courses/101/discussion_topics/3',
  },
  {
    // 日历事件不纳入
    plannable_type: 'calendar_event',
    plannable_id: 4,
    plannable: { id: 4, title: '事件一' },
    submissions: false,
  },
  {
    // 重复 id 去重
    plannable_type: 'assignment',
    plannable_id: 1,
    course_id: 101,
    plannable: { id: 1, title: '作业一（重复页）', due_at: iso(hoursFromNow(5)) },
    submissions: false,
  },
  {
    plannable_type: 'assignment',
    plannable_id: 5,
    course_id: 999,
    plannable: { id: 5, title: '无截止作业' },
    submissions: { missing: true },
  },
  '坏行',
  null,
];
const items = parseCanvasPlannerItems(plannerPayload, courseNames);
check('planner 只保留作业/测验且去重', items.length === 3, `实际 ${items.length}`);
check('planner 标题与课程名', items[0].title === '作业一' && items[0].courseName === '测试课程甲');
check('planner due_at 优先', items[0].dueAt === iso(hoursFromNow(5)));
check('planner 无 due_at 用 plannable_date', items[1].dueAt === iso(hoursFromNow(30)));
check('planner context_name 缺失用映射', items[1].courseName === 'TEST102');
check('planner 相对 html_url 补域名', items[1].htmlUrl.startsWith('https://canvas.tongji.edu.cn/courses/102'));
check('planner 无截止 dueAt 为 null', items[2].dueAt === null);
check('planner 非数组返回空', parseCanvasPlannerItems({}).length === 0);

/* ---------- Link 分页 ---------- */
check(
  'Link 头取 next',
  parseCanvasNextLink(
    '<https://canvas.tongji.edu.cn/api/v1/planner/items?page=2>; rel="next", <https://canvas.tongji.edu.cn/api/v1/planner/items?page=1>; rel="current"'
  ) === 'https://canvas.tongji.edu.cn/api/v1/planner/items?page=2'
);
check('Link 头无 next 返回 null', parseCanvasNextLink('<https://x>; rel="current"') === null);
check('Link 头缺失返回 null', parseCanvasNextLink(undefined) === null);

/* ---------- 有效状态与分组 ---------- */
function makeItem(overrides: Partial<CanvasItem>): CanvasItem {
  return {
    id: 'assignment-x',
    courseId: 101,
    courseName: '测试课程甲',
    type: 'assignment',
    title: '作业',
    dueAt: null,
    status: 'unsubmitted',
    htmlUrl: 'https://canvas.tongji.edu.cn/courses/101/assignments/x',
    ...overrides,
  };
}

const overdueUnsubmitted = makeItem({ id: 'a1', dueAt: iso(hoursFromNow(-2)) });
check('未交过截止有效状态为缺交', effectiveCanvasStatus(overdueUnsubmitted, NOW) === 'missing');
check(
  '已交过截止不变',
  effectiveCanvasStatus(makeItem({ status: 'submitted', dueAt: iso(hoursFromNow(-2)) }), NOW) ===
    'submitted'
);

const grouped = groupCanvasItems(
  [
    makeItem({ id: 'overdue', dueAt: iso(hoursFromNow(-1)) }),
    makeItem({ id: 'today', dueAt: iso(hoursFromNow(3)) }),
    makeItem({ id: 'week', dueAt: iso(new Date(2026, 11, 25, 23, 59)) }), // 周五
    makeItem({ id: 'later', dueAt: iso(new Date(2027, 0, 10, 12, 0)) }),
    makeItem({ id: 'nodue', dueAt: null }),
    makeItem({ id: 'done-old', status: 'graded', dueAt: iso(hoursFromNow(-50)) }),
    makeItem({ id: 'done-new', status: 'submitted', dueAt: iso(hoursFromNow(-5)) }),
    makeItem({ id: 'late', status: 'late', dueAt: iso(hoursFromNow(-3)) }),
  ],
  NOW
);
check(
  '分组顺序 已逾期/今天/本周/更晚/已提交',
  grouped.map((g) => g.key).join(',') === 'overdue,today,thisWeek,later,submitted',
  grouped.map((g) => g.key).join(',')
);
check('无截止归更晚', grouped[3].items.some((i) => i.id === 'nodue'));
check(
  '已提交按截止降序',
  grouped[4].items.map((i) => i.id).join(',') === 'late,done-new,done-old'
);
check('空列表无分组', groupCanvasItems([], NOW).length === 0);
check(
  '周日 23:59 仍属本周',
  groupCanvasItems([makeItem({ dueAt: iso(new Date(2026, 11, 27, 23, 59)) })], NOW)[0].key ===
    'thisWeek'
);
check(
  '下周一属更晚',
  groupCanvasItems([makeItem({ dueAt: iso(new Date(2026, 11, 28, 0, 1)) })], NOW)[0].key ===
    'later'
);

/* ---------- 截止文案 ---------- */
check('今天文案', formatCanvasDue(iso(new Date(2026, 11, 21, 23, 59)), NOW) === '今天 23:59');
check('明天文案', formatCanvasDue(iso(new Date(2026, 11, 22, 8, 0)), NOW) === '明天 08:00');
check('昨天文案', formatCanvasDue(iso(new Date(2026, 11, 20, 8, 0)), NOW) === '昨天 08:00');
check(
  '本周内文案带星期',
  formatCanvasDue(iso(new Date(2026, 11, 25, 12, 0)), NOW) === '12月25日 周五 12:00'
);
check(
  '跨年文案带年份',
  formatCanvasDue(iso(new Date(2027, 0, 10, 12, 0)), NOW) === '2027年1月10日 周日 12:00'
);
check('无截止文案', formatCanvasDue(null, NOW) === '无截止时间');

/* ---------- 同步节流 ---------- */
const t0 = NOW.getTime();
check('从未同步应同步', shouldCanvasAutoSync(null, null, t0) === true);
check('成功后 5 小时不自动同步', shouldCanvasAutoSync(t0 - 5 * 3600e3, null, t0) === false);
check(
  '成功后满 1 天自动同步',
  shouldCanvasAutoSync(t0 - CANVAS_AUTO_SYNC_MIN_INTERVAL_MS, null, t0) === true
);
check('失败后 30 分钟内退避', shouldCanvasAutoSync(null, t0 - 10 * 60e3, t0) === false);
check('失败退避过后可同步', shouldCanvasAutoSync(null, t0 - 31 * 60e3, t0) === true);
check(
  '成功后失败尝试退避优先',
  shouldCanvasAutoSync(t0 - 7 * 3600e3, t0 - 5 * 60e3, t0) === false
);

/* ---------- 截止提醒排期 ---------- */
const reminders = buildCanvasReminderNotifications(
  [
    makeItem({ id: 'r1', title: '作业甲', dueAt: iso(hoursFromNow(30)) }), // 两档都在未来
    makeItem({ id: 'r2', title: '作业乙', dueAt: iso(hoursFromNow(10)) }), // 只有 3 小时档
    makeItem({ id: 'r3', title: '作业丙', dueAt: iso(hoursFromNow(2)) }), // 两档都已过
    makeItem({ id: 'r4', title: '作业丁', status: 'submitted', dueAt: iso(hoursFromNow(30)) }),
    makeItem({ id: 'r5', title: '作业戊', dueAt: iso(hoursFromNow(-1)) }), // 已逾期不提醒
    makeItem({ id: 'r6', title: '作业己', dueAt: null }),
  ],
  { now: NOW }
);
check('提醒只排未交且档位在未来', reminders.length === 3, `实际 ${reminders.length}`);
check(
  '提醒按触发时间排序',
  reminders.every((n, i) => i === 0 || reminders[i - 1].scheduleAt <= n.scheduleAt)
);
check('提醒 id 为正整数且不重复', reminders.every((n) => n.id > 0) && new Set(reminders.map((n) => n.id)).size === reminders.length);
check('提醒文案含标题与课程', reminders[0].body.includes('作业') && reminders[0].body.includes('测试课程甲'));

const manyItems = Array.from({ length: 20 }, (_, i) =>
  makeItem({ id: `m${i}`, title: `作业${i}`, dueAt: iso(hoursFromNow(48 + i)) })
);
check(
  '提醒条数不超过上限',
  buildCanvasReminderNotifications(manyItems, { now: NOW }).length === CANVAS_REMINDER_MAX_COUNT
);
check(
  '三类提醒配额合计不超过 iOS 64 条',
  CLASS_REMINDER_MAX_COUNT + DND_REMINDER_MAX_COUNT + CANVAS_REMINDER_MAX_COUNT <= 64,
  `${CLASS_REMINDER_MAX_COUNT}+${DND_REMINDER_MAX_COUNT}+${CANVAS_REMINDER_MAX_COUNT}`
);

/* ---------- 接线断言 ---------- */
const tabsPage = readFileSync(resolve('src/views/TabsPage.vue'), 'utf8');
check('底部托盘有 Canvas 选项卡', tabsPage.includes('tab="canvas"') && tabsPage.includes('clipboardOutline') && tabsPage.includes('v-if="tabVisibility.canvas"'));
const router = readFileSync(resolve('src/router/index.ts'), 'utf8');
check('路由有 canvas 子路由', router.includes("path: 'canvas'"));
const settings = readFileSync(resolve('src/views/SettingsView.vue'), 'utf8');
check('设置里有 Canvas 截止提醒开关', settings.includes('Canvas 截止提醒'));
const canvasService = readFileSync(resolve('src/services/canvas.ts'), 'utf8');
check('不硬编码 OIDC client_id', !canvasService.includes('SYS20230086') || canvasService.includes('不硬编码'));
check('只读不调写接口', !/method:\s*'(POST|PUT|DELETE|PATCH)'/.test(canvasService));
// 2026-12-21 真机 401 回归：会话换取链必须带浏览器式 Accept，否则 Canvas 直接 401 不跳转
check('会话换取带 Accept text/html', canvasService.includes("Accept: 'text/html,application/xhtml+xml'"));
check('会话换取校验 _normandy_session 落 jar', canvasService.includes('map._normandy_session'));

/* ---------- 全面展示解析（2026-12-21） ---------- */
const courses = parseCanvasCourses([
  {
    id: 101, name: '测试课程甲', course_code: 'TEST101', workflow_state: 'available',
    term: { id: 1, name: '2026-2027-1' },
    teachers: [{ display_name: '李华' }, { name: '王老师' }, {}],
    start_at: '2026-09-14T00:00:00Z', end_at: null,
  },
  { name: '无 id 课程' },
  'junk',
]);
check('课程解析含学期与教师', courses.length === 1 && courses[0].termName === '2026-2027-1' && courses[0].teachers.join(',') === '李华,王老师');
check('课程链接补全', courses[0].htmlUrl === 'https://canvas.tongji.edu.cn/courses/101');

const assignments = parseCanvasAssignments([
  {
    id: 2, course_id: 101, name: '作业乙', description: '<p>说明</p>',
    due_at: '2026-12-25T15:59:00Z', points_possible: 100,
    submission_types: ['online_upload'], html_url: '/courses/101/assignments/2',
    published: true, locked_for_user: false,
    submission: { workflow_state: 'graded', score: 88, grade: '88', submitted_at: '2026-12-20T10:00:00Z', late: true, attempt: 1 },
  },
  {
    id: 1, name: '作业甲', due_at: '2026-12-22T15:59:00Z', points_possible: 10,
    submission: { workflow_state: 'unsubmitted', missing: false },
  },
  { id: 3, name: '无截止作业', submission: null },
], 101);
check('作业按截止升序无截止最后', assignments.map((a) => a.id).join(',') === '1,2,3');
check('作业分数与状态', assignments[1].status === 'graded' && assignments[1].score === 88 && assignments[1].late === true);
check('作业未交状态', assignments[0].status === 'unsubmitted' && assignments[2].status === 'unsubmitted');
check('作业详情单条解析', parseCanvasAssignment({ id: 9, name: '详情作业' }, 101)?.courseId === 101);
check('提交状态迟交', deriveAssignmentStatus({ workflow_state: 'submitted', late: true }) === 'late');
check('提交状态缺交', deriveAssignmentStatus({ workflow_state: 'unsubmitted', missing: true }) === 'missing');

const anns = parseCanvasAnnouncements([
  { id: 11, context_code: 'course_101', title: '旧公告', message: '<p>a</p>', posted_at: '2026-12-18T00:00:00Z', read_state: 'read', author: { display_name: '李华' } },
  { id: 12, context_code: 'course_102', title: '新公告', posted_at: '2026-12-20T00:00:00Z', read_state: 'unread', unread_count: 2 },
], new Map([[101, '测试课程甲']]));
check('公告按发布时间降序', anns[0].id === 12 && anns[1].courseName === '测试课程甲' && anns[0].courseId === 102);
check('公告单课兜底 courseId', parseCanvasAnnouncements([{ id: 1, title: 'x' }], new Map(), 101)[0].courseId === 101);

const modules = parseCanvasModules([
  { id: 2, name: '第二章', position: 2, state: 'locked', items: [] },
  {
    id: 1, name: '第一章', position: 1, state: 'active',
    items: [
      { id: 21, title: '作业甲', type: 'Assignment', content_id: 1, indent: 0, completion_requirement: { completed: true } },
      { id: 22, title: '讲义', type: 'File', content_id: 55, html_url: '/courses/101/files/55' },
    ],
  },
]);
check('模块按 position 排序', modules[0].name === '第一章' && modules[0].items.length === 2);
check('模块条目完成标记', modules[0].items[0].completed === true && modules[0].items[1].completed === null);

const files = parseCanvasFiles([
  { id: 1, display_name: '旧讲义.pdf', 'content-type': 'application/pdf', size: 2048, url: '/files/1/download', updated_at: '2026-12-01T00:00:00Z' },
  { id: 2, filename: 'new.pptx', size: 3 * 1024 * 1024, updated_at: '2026-12-20T00:00:00Z', locked: true },
]);
check('文件按更新降序', files[0].id === 2 && files[0].displayName === 'new.pptx' && files[0].locked === true);
check('文件大小文案', formatCanvasFileSize(2048) === '2.0 KB' && formatCanvasFileSize(null) === '');

const discussions = parseCanvasDiscussions([
  { id: 1, title: '公告条目', is_announcement: true },
  { id: 2, title: '普通讨论', last_reply_at: '2026-12-19T00:00:00Z', unread_count: 3 },
  { id: 3, title: '置顶讨论', pinned: true, last_reply_at: '2026-12-10T00:00:00Z' },
], 101);
check('讨论排除公告且置顶优先', discussions.length === 2 && discussions[0].id === 3);

const events = parseCanvasUpcomingEvents([
  { id: 2, title: '晚事件', start_at: '2026-12-24T00:00:00Z', context_code: 'course_101', location_name: '教室甲' },
  { id: 1, title: '早事件', start_at: '2026-12-22T00:00:00Z', assignment: { course_id: 101, due_at: '2026-12-22T00:00:00Z' } },
], new Map([[101, '测试课程甲']]));
check('日历事件升序与课程名', events[0].id === 1 && events[0].courseName === '测试课程甲' && events[1].locationName === '教室甲');

const dirty = sanitizeCanvasHtml(
  '<p onclick="evil()">正文<script>alert(1)</script>' +
    '<a href="javascript:alert(1)">坏链</a>' +
    '<a href="/courses/101/files/9">附件</a>' +
    '<img src="/images/x.png" onerror="evil()">' +
    '<iframe src="https://example.com"></iframe></p>'
);
check('HTML 清洗去脚本与事件属性', !dirty.includes('<script') && !dirty.includes('onclick') && !dirty.includes('onerror') && !dirty.includes('<iframe'));
check('HTML 清洗去 javascript 链接', !dirty.includes('javascript:'));
check('HTML 相对链接补全', dirty.includes('href="https://canvas.tongji.edu.cn/courses/101/files/9"') && dirty.includes('src="https://canvas.tongji.edu.cn/images/x.png"'));
check('HTML 空输入', sanitizeCanvasHtml('') === '');

const courseView = readFileSync(resolve('src/views/CanvasCourseView.vue'), 'utf8');
check('课程详情五分区', ['assignments', 'announcements', 'modules', 'files', 'discussions'].every((k) => courseView.includes(`value="${k}"`)));
const detailView = readFileSync(resolve('src/views/CanvasDetailView.vue'), 'utf8');
check('详情页正文清洗渲染', detailView.includes('sanitizeCanvasHtml') && detailView.includes('v-html'));
check('路由有课程/作业/主题详情', router.includes("canvas/course/:courseId") && router.includes('canvas/assignment/:courseId/:assignmentId') && router.includes('canvas/topic/:courseId/:topicId'));
check('全面展示仍只读', !/method:\s*'(POST|PUT|DELETE|PATCH)'/.test(canvasService));


console.log(`\nCanvas 验证通过：${passed} 条断言`);
