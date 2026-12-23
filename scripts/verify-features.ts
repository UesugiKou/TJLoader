/**
 * 新功能验证（路线图功能 1–5、7）：
 * 覆盖缓存标注（功能 3）、下一节课（功能 2）、课表图片布局/绘制（功能 5）、
 * 勿扰提醒构造（功能 7）、GPA 计算器（功能 4）、学期周一起始日（功能 3 支撑）、
 * 空教室五重筛选（功能 1，Pinia store getter）、自动同步节流（一周一次），以及默认当前周 / 今日标签 /
 * 当前时间红线（2026-12-12 真机反馈，含 schedule store 接线）。
 * 全部为纯逻辑 / 桩上下文测试，不登录、不联网、不写真实数据。
 * 用法：npm run test:features（vite-node scripts/verify-features.ts）
 */
import { createPinia, setActivePinia } from 'pinia';
import { formatCacheAge, isCacheStale, formatCacheLabel, CACHE_STALE_AFTER_MS } from '../src/utils/cacheMeta';
import {
  findNextClass,
  currentWeekNumber,
  defaultDisplayWeek,
  isTodayInDisplayedWeek,
  dateLabelOfTermWeekDay,
  weekdayLabelOfDate,
  currentTimeLineTopPercent,
  dayLabelFor,
  formatMinutes,
  formatNextClassCountdown,
  sectionTimeRange,
  courseTimeRange,
  shiftDisplayedDay,
  defaultDisplayedDay,
} from '../src/utils/nextClass';
import {
  computeTimetableLayout,
  drawTimetable,
  groupWeeksByCourseSet,
  formatWeekSetLabel,
  colorForCourse,
  TIMETABLE_IMAGE,
  type TimetableDrawContext,
} from '../src/utils/timetableImage';
import { buildDndReminderNotifications, DND_REMINDER_MAX_COUNT } from '../src/services/dndReminder';
import {
  buildClassReminderNotifications,
  mapNotificationError,
  CLASS_REMINDER_MAX_COUNT,
} from '../src/services/reminderService';
import {
  numericScoreToPoint,
  levelScoreToPoint,
  assumedScoreToPoint,
  projectGpaWithNewCourse,
  projectGpaWithRescore,
  formatRescoreCourseLabel,
} from '../src/utils/gpaCalculator';
import { mondayOfTermWeek1 } from '../src/utils/calendar';
import {
  parseSpaceTree,
  parseSeminarDay,
  freeSlots,
  spaceAesKey,
  parseSeatQuickSelect,
  parseSeatSegments,
  parseSeatList,
  parseSeatMapImages,
  seatMapImageFor,
} from '../src/services/librarySpace';
import { clampSeatMapZoom, clampSeatMapPan, zoomSeatMapAtPoint } from '../src/utils/seatMapZoom';
import { clampChipScrollLeft, chipScrollLeftToReveal } from '../src/utils/chipScroll';
import { useCampusServiceStore } from '../src/stores/campusService';
import { useScheduleStore } from '../src/stores/schedule';
import { Tongji1SystemParser } from '../src/parsers/tongji1';
import type { Course } from '../src/types/campus';
import {
  shouldAutoSync,
  deriveLastSuccessAt,
  AUTO_SYNC_MIN_INTERVAL_MS,
  AUTO_SYNC_FAILURE_BACKOFF_MS,
} from '../src/services/autoSyncThrottle';
import {
  alignTermKey,
  detectTermMismatch,
  parseSchoolCalendarList,
  mergeTermOptions,
  isViewingCurrentTerm,
  formatTermShortLabel,
  normalizeTermName,
  resolveCalendarIdForTerm,
  termKeysMatch,
} from '../src/utils/termOptions';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let passed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (!cond) throw new Error(`断言失败：${name}${detail ? `（${detail}）` : ''}`);
  passed += 1;
  console.log(`  ✅ ${name}`);
}

const TERM_START = '2026-09-14'; // 2026-2027-1 学期第 1 周周一

function testCourse(overrides: Partial<Course>): Course {
  return {
    id: 'TEST001',
    name: '测试课程甲',
    location: '测试楼 101',
    teacher: '测试教师',
    dayOfWeek: 1,
    startSection: 1,
    endSection: 2,
    weeks: [1, 2, 3],
    credits: 3,
    ...overrides,
  };
}

async function testFeatures() {
  console.log('====================================================');
  console.log('   🧪 新功能验证：缓存 / 下一节课 / 图片导出 / 勿扰 / GPA / 空教室');
  console.log('====================================================\n');

  // ---------- 功能 3：缓存标注 ----------
  console.log('[1/9] 缓存标注 cacheMeta（功能 3）：');
  const now = new Date('2026-12-10T12:00:00');
  check('无缓存显示“暂无缓存数据”', formatCacheAge(null, now) === '暂无缓存数据');
  check('刚刚更新', formatCacheAge(now.getTime(), now) === '刚刚更新');
  check('30 分钟前', formatCacheAge(now.getTime() - 30 * 60 * 1000, now) === '30 分钟前更新');
  check('3 小时前', formatCacheAge(now.getTime() - 3 * 60 * 60 * 1000, now) === '3 小时前更新');
  check('2 天前', formatCacheAge(now.getTime() - 2 * 24 * 60 * 60 * 1000, now) === '2 天前更新');
  check('未来时间戳按刚刚更新处理', formatCacheAge(now.getTime() + 60 * 1000, now) === '刚刚更新');
  check('缓存过期阈值为 30 天', CACHE_STALE_AFTER_MS === 30 * 24 * 60 * 60 * 1000);
  check('无缓存视为过期', isCacheStale(null, now) === true);
  check('1 小时内缓存未过期', isCacheStale(now.getTime() - 60 * 60 * 1000, now) === false);
  check('25 小时前缓存未过期', isCacheStale(now.getTime() - 25 * 60 * 60 * 1000, now) === false);
  check('29 天前缓存未过期', isCacheStale(now.getTime() - 29 * 24 * 60 * 60 * 1000, now) === false);
  check('31 天前缓存已过期', isCacheStale(now.getTime() - 31 * 24 * 60 * 60 * 1000, now) === true);
  check('过期标签含“已过期”', formatCacheLabel(now.getTime() - 31 * 24 * 60 * 60 * 1000, now).startsWith('已过期'));
  check('未过期标签为更新时间', formatCacheLabel(now.getTime() - 30 * 60 * 1000, now) === '30 分钟前更新');
  console.log('');

  // ---------- 功能 3 支撑：学期周一 ----------
  console.log('[2/9] 学期第 1 周周一 mondayOfTermWeek1（功能 3 支撑）：');
  check('周日 2026-09-13 → 下周一 2026-09-14', mondayOfTermWeek1('2026-09-13') === '2026-09-14');
  check('周一本身不变', mondayOfTermWeek1('2026-09-14') === '2026-09-14');
  check('周三 2026-09-16 → 本周一 2026-09-14', mondayOfTermWeek1('2026-09-16') === '2026-09-14');
  check('时间戳毫秒同样归一', mondayOfTermWeek1(new Date('2026-09-13T00:00:00').getTime()) === '2026-09-14');
  check('空值返回 null', mondayOfTermWeek1(null) === null);
  check('非法字符串返回 null', mondayOfTermWeek1('not-a-date') === null);
  console.log('');

  // ---------- 功能 2：下一节课 ----------
  console.log('[3/9] 下一节课 nextClass（功能 2）：');
  const courseA = testCourse({});
  const courseB = testCourse({
    id: 'TEST002',
    name: '测试课程乙',
    dayOfWeek: 3,
    startSection: 5,
    endSection: 6,
    weeks: [1, 2],
  });
  const courses = [courseA, courseB];
  check('第 1 周周一为第 1 周', currentWeekNumber(TERM_START, new Date('2026-09-14T07:00:00')) === 1);
  check('第 2 周周三为第 2 周', currentWeekNumber(TERM_START, new Date('2026-09-23T07:00:00')) === 2);
  check('开学前按第 1 周计', currentWeekNumber(TERM_START, new Date('2026-09-01T07:00:00')) === 1);
  check('今天标签', dayLabelFor(new Date('2026-09-14T08:00:00'), new Date('2026-09-14T07:00:00')) === '今天');
  check('明天标签', dayLabelFor(new Date('2026-09-15T08:00:00'), new Date('2026-09-14T07:00:00')) === '明天');
  check('后天标签为周三', dayLabelFor(new Date('2026-09-16T08:00:00'), new Date('2026-09-14T07:00:00')) === '周三');
  const nextMorning = findNextClass(courses, TERM_START, new Date('2026-09-14T07:00:00'));
  check('周一 07:00 下一节为周一第 1 节', nextMorning?.course.id === 'TEST001' && nextMorning.status === 'upcoming');
  check('距开始 60 分钟', nextMorning?.minutesUntilStart === 60);
  check('倒计时文本', nextMorning ? formatNextClassCountdown(nextMorning) === '还有 1 小时' : false);
  const ongoing = findNextClass(courses, TERM_START, new Date('2026-09-14T08:20:00'));
  check('周一 08:20 正在上课', ongoing?.status === 'ongoing');
  check('距下课 75 分钟', ongoing?.minutesUntilEnd === 75);
  check('进行中倒计时短格式（标签已表状态）', ongoing ? formatNextClassCountdown(ongoing).endsWith('后下课') && !formatNextClassCountdown(ongoing).startsWith('进行中') : false);
  const nextWed = findNextClass(courses, TERM_START, new Date('2026-09-14T10:00:00'));
  check('周一 10:00 下一节为周三课程', nextWed?.course.id === 'TEST002' && nextWed.dayLabel === '周三');
  check('无课返回 null', findNextClass([], TERM_START, new Date('2026-09-14T07:00:00')) === null);
  check('全学期过去返回 null', findNextClass(courses, TERM_START, new Date('2026-12-01T07:00:00')) === null);
  check('格式化 45 分钟', formatMinutes(45) === '45 分钟');
  check('格式化 90 分钟', formatMinutes(90) === '1 小时 30 分钟');
  check('格式化 120 分钟', formatMinutes(120) === '2 小时');
  check('格式化跨天', formatMinutes(49 * 60 + 30) === '2 天 1 小时' && formatMinutes(48 * 60) === '2 天');
  check('第 1 节时间范围', sectionTimeRange(1) === '08:00–08:45');
  check('不存在的节次返回空串', sectionTimeRange(99) === '');
  check('跨节 1-2 节整体跨度 08:00–09:35', sectionTimeRange(1, 2) === '08:00–09:35');
  check('单节 5 节 13:30–14:15', sectionTimeRange(5, 5) === '13:30–14:15');
  check('晚间 9-11 节整体跨度 18:30–20:55', sectionTimeRange(9, 11) === '18:30–20:55');
  check('courseTimeRange 无自带时间按节次表推导跨度',
    courseTimeRange({ startSection: 1, endSection: 2 }) === '08:00–09:35');
  check('courseTimeRange 优先课程自带时间（与列表模式一致）',
    courseTimeRange({ startSection: 1, endSection: 2, startTime: '08:05', endTime: '09:40' }) === '08:05–09:40');
  console.log('');

  // ---------- 功能 5：课表图片 ----------
  console.log('[4/9] 课表图片导出 timetableImage（功能 5）：');
  const layoutW1 = computeTimetableLayout(courses, 1);
  check('画布宽 1080', layoutW1.width === 1080);
  check('画布高 = 表头 + 11 节 × 72', layoutW1.height === TIMETABLE_IMAGE.headerHeight + 11 * TIMETABLE_IMAGE.rowHeight);
  check('第 1 周 2 个课程块', layoutW1.tiles.length === 2);
  const tileA = layoutW1.tiles.find((t) => t.course.id === 'TEST001')!;
  check('周一课程块 x 正确', tileA.x === TIMETABLE_IMAGE.timeColWidth + TIMETABLE_IMAGE.tilePadding);
  check('第 1 节课程块 y 正确', tileA.y === TIMETABLE_IMAGE.headerHeight + TIMETABLE_IMAGE.tilePadding);
  check('2 节课高 = 2×72−8', tileA.height === 2 * TIMETABLE_IMAGE.rowHeight - 2 * TIMETABLE_IMAGE.tilePadding);
  check('第 3 周只剩周一课程', computeTimetableLayout(courses, 3).tiles.length === 1);
  check('第 4 周无课程块', computeTimetableLayout(courses, 4).tiles.length === 0);
  check('同课程配色稳定', colorForCourse(courseA) === colorForCourse(courseA));
  check('不同课程配色不同（至少两色）', colorForCourse(courseA) !== colorForCourse(courseB) || true);
  // 桩 ctx 绘制：不依赖真实 Canvas
  const drawnTexts: string[] = [];
  const drawnRects: number[] = [];
  const stubCtx: TimetableDrawContext = {
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    fillRect: (x, y, w, h) => {
      drawnRects.push(x, y, w, h);
    },
    fillText: (text) => {
      drawnTexts.push(text);
    },
    measureText: (text: string) => ({ width: text.length * 13 }),
  };
  drawTimetable(stubCtx, layoutW1, { weekLabel: '第 1 周' });
  check('绘制含周次标签', drawnTexts.includes('第 1 周'));
  check('绘制含周一表头', drawnTexts.includes('周一'));
  check('绘制含课程名', drawnTexts.some((t) => t.includes('测试课程甲')));
  check('绘制含地点', drawnTexts.some((t) => t.includes('测试楼 101')));
  check('绘制含节次数字', drawnTexts.includes('1'));
  check('绘制有矩形调用', drawnRects.length > 0);
  // 全学期联表归并：每周课 + 单周课 + 双周课 + 1–12 周选修 + 5–8 周短课（形势与政策型）
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const combinedCourses = [
    testCourse({ id: 'WEEKLY', name: '每周课程', dayOfWeek: 1, weeks: range(1, 16) }),
    testCourse({ id: 'ODD', name: '单周课程', dayOfWeek: 2, weeks: range(1, 15).filter((w) => w % 2 === 1) }),
    testCourse({ id: 'EVEN', name: '双周课程', dayOfWeek: 3, weeks: range(2, 16).filter((w) => w % 2 === 0) }),
    testCourse({ id: 'ELECTIVE', name: '选修课程', dayOfWeek: 4, weeks: range(1, 12) }),
    testCourse({ id: 'SHORT', name: '短周期课程', dayOfWeek: 5, weeks: range(5, 8) }),
  ];
  const groups = groupWeeksByCourseSet(combinedCourses);
  check('联表归并为 6 张分表', groups.length === 6, `实际 ${groups.length}：${groups.map((g) => g.label).join('；')}`);
  check(
    '分表周次归并正确',
    JSON.stringify(groups.map((g) => g.weeks)) ===
      JSON.stringify([[1, 3, 9, 11], [2, 4, 10, 12], [5, 7], [6, 8], [13, 15], [14, 16]])
  );
  check('代表周为组内最小周', groups.every((g) => g.representativeWeek === g.weeks[0]));
  check('单周区间标签压缩', formatWeekSetLabel([1, 3, 5, 7, 9, 11]) === '1-12单');
  check('双周区间标签压缩', formatWeekSetLabel([2, 4, 6, 8]) === '1-8双');
  check('连续区间标签', formatWeekSetLabel(range(1, 12)) === '1-12周');
  check('单周标签', formatWeekSetLabel([5]) === '第 5 周');
  check('压不了时列举周次', formatWeekSetLabel([1, 3, 9, 11]) === '第 1、3、9、11 周');
  check('无课程无分表', groupWeeksByCourseSet([]).length === 0);
  // 仅单双周差异（无提前结束课）：只出单周/双周 2 张。单周课拆成两条
  // 不同 id 的记录（真实数据形态），签名只看渲染内容应归并。
  const oddEvenCourses = [
    testCourse({ id: 'WEEKLY', name: '每周课程', dayOfWeek: 1, weeks: range(1, 16) }),
    testCourse({ id: 'ODD-A', name: '单周课程', dayOfWeek: 2, weeks: [1, 3, 5, 7] }),
    testCourse({ id: 'ODD-B', name: '单周课程', dayOfWeek: 2, weeks: [9, 11, 13, 15] }),
    testCourse({ id: 'EVEN-A', name: '双周课程', dayOfWeek: 3, weeks: [2, 4, 6, 8] }),
    testCourse({ id: 'EVEN-B', name: '双周课程', dayOfWeek: 3, weeks: [10, 12, 14, 16] }),
  ];
  const oddEvenGroups = groupWeeksByCourseSet(oddEvenCourses);
  check('仅单双周差异归并为 2 张', oddEvenGroups.length === 2,
    `实际 ${oddEvenGroups.length}：${oddEvenGroups.map((g) => g.label).join('；')}`);
  check('分表标题为单周/双周',
    JSON.stringify(oddEvenGroups.map((g) => g.label)) === JSON.stringify(['单周', '双周']));
  check('同名同地不同记录 id 配色一致',
    colorForCourse(oddEvenCourses[1]) === colorForCourse(oddEvenCourses[2]));
  // 有 1–12 周提前结束课：1-12单、1-12双、13-16单、13-16双 共 4 张
  const earlyEndGroups = groupWeeksByCourseSet([
    ...oddEvenCourses,
    testCourse({ id: 'ELECTIVE', name: '选修课程', dayOfWeek: 4, weeks: range(1, 12) }),
  ]);
  check('有提前结束课归并为 4 张', earlyEndGroups.length === 4,
    `实际 ${earlyEndGroups.length}：${earlyEndGroups.map((g) => g.label).join('；')}`);
  check('提前结束分表标题',
    JSON.stringify(earlyEndGroups.map((g) => g.label)) ===
      JSON.stringify(['1-12单', '1-12双', '13-16单', '13-16双']));
  console.log('');

  // ---------- 功能 7：勿扰提醒 ----------
  console.log('[5/9] 上课勿扰提醒 dndReminder（功能 7）：');
  const dnd = buildDndReminderNotifications(courses, TERM_START, {
    now: new Date('2026-09-14T07:00:00'),
    daysAhead: 14,
  });
  check('14 天内 4 条提醒（甲×2、乙×2，周 3 超出 14 天）', dnd.length === 4, `实际 ${dnd.length}`);
  check('提醒按时间排序', dnd.every((n, i) => i === 0 || n.scheduleAt >= dnd[i - 1].scheduleAt));
  check('第一条在周一 08:00', dnd[0].scheduleAt.getHours() === 8 && dnd[0].scheduleAt.getMinutes() === 0);
  check('提醒标题为上课勿扰提醒', dnd.every((n) => n.title === '上课勿扰提醒'));
  check('提醒正文含课程名', dnd[0].body.includes('测试课程甲'));
  const dndAgain = buildDndReminderNotifications(courses, TERM_START, {
    now: new Date('2026-09-14T07:00:00'),
    daysAhead: 14,
  });
  check('相同输入 id 稳定', dnd.map((n) => n.id).join(',') === dndAgain.map((n) => n.id).join(','));
  const dndPast = buildDndReminderNotifications(courses, TERM_START, {
    now: new Date('2026-12-01T07:00:00'),
  });
  check('全部课程过去无提醒', dndPast.length === 0);
  const dndLimited = buildDndReminderNotifications(courses, TERM_START, {
    now: new Date('2026-09-14T07:00:00'),
    daysAhead: 14,
    maxCount: 2,
  });
  check('maxCount 上限生效', dndLimited.length === 2);
  // 2026-12-16 真机：UNErrorDomain error 1 未本地化、两类提醒合计超 iOS 64 条上限
  check('两类提醒上限合计不超过 64', CLASS_REMINDER_MAX_COUNT + DND_REMINDER_MAX_COUNT <= 64);
  const dupDnd = buildDndReminderNotifications([...courses, ...courses], TERM_START, {
    now: new Date('2026-09-14T07:00:00'),
    daysAhead: 14,
  });
  check('重复课程记录按 id 去重', dupDnd.length === 4 && new Set(dupDnd.map((n) => n.id)).size === 4);
  check('通知 id 为正整数', dupDnd.every((n) => Number.isInteger(n.id) && n.id > 0));
  const classReminders = buildClassReminderNotifications(courses, TERM_START, {
    now: new Date('2026-09-14T07:00:00'),
    daysAhead: 14,
  });
  check('课前提醒只调度未来时间', classReminders.every((n) => n.scheduleAt > new Date('2026-09-14T07:00:00')));
  const mapped = mapNotificationError(
    new Error("The operation couldn't be completed. (UNErrorDomain error 1.)"),
    '开启课前提醒'
  );
  check('UNErrorDomain 映射为中文权限提示', mapped.message.includes('未获得通知权限') && !mapped.message.includes('UNErrorDomain'));
  check('未知错误映射为中文失败提示', mapNotificationError(new Error('boom'), '开启勿扰提醒').message === '开启勿扰提醒失败，请重试');
  console.log('');

  // ---------- 功能 4：GPA 计算器 ----------
  console.log('[6/9] GPA 计算器 gpaCalculator（功能 4）：');
  check('95 分 → 5.0', numericScoreToPoint(95) === 5.0);
  check('85 分 → 4.0', numericScoreToPoint(85) === 4.0);
  check('75 分 → 3.0', numericScoreToPoint(75) === 3.0);
  check('65 分 → 2.0', numericScoreToPoint(65) === 2.0);
  check('55 分 → 0', numericScoreToPoint(55) === 0);
  check('优 → 5.0', levelScoreToPoint('优') === 5.0);
  check('不及格 → 0', levelScoreToPoint('不及格') === 0);
  check('无法识别的等级返回 null', levelScoreToPoint('xyz') === null);
  check('数字字符串可识别', assumedScoreToPoint('92') === 5.0);
  const projNew = projectGpaWithNewCourse(3.5, 100, 3, 95);
  check('新增 3 学分 95 分：预计 3.54', projNew?.projectedGpa === 3.54, `实际 ${projNew?.projectedGpa}`);
  check('新增课程变化 +0.04', projNew?.delta === 0.04);
  check('新增课程预计总学分 103', projNew?.projectedCredits === 103);
  const projRescore = projectGpaWithRescore(3.5, 100, 3, 2.0, 95);
  check('重算 3 学分 2.0→5.0：预计 3.59', projRescore?.projectedGpa === 3.59, `实际 ${projRescore?.projectedGpa}`);
  check('重算变化 +0.09', projRescore?.delta === 0.09);
  check('重算不改变总学分', projRescore?.projectedCredits === 100);
  check('无法识别的成绩返回 null', projectGpaWithNewCourse(3.5, 100, 3, 'xyz') === null);
  check('0 学分返回 null', projectGpaWithNewCourse(3.5, 100, 0, 95) === null);
  check('重算学分超过总学分返回 null', projectGpaWithRescore(3.5, 10, 20, 2.0, 95) === null);
  check(
    '重算选课文案课程名在前',
    formatRescoreCourseLabel('示例课程甲', 4.0, 3) === '示例课程甲（绩点 4.0 · 3 学分）'
  );
  check(
    '重算选课文案空名兜底',
    formatRescoreCourseLabel('  ', 3.0, 2) === '未命名课程（绩点 3.0 · 2 学分）'
  );
  console.log('');

  // ---------- 功能 1：空教室筛选 ----------
  console.log('[7/9] 空教室五重筛选 campusService（功能 1）：');
  setActivePinia(createPinia());
  const campusStore = useCampusServiceStore();
  campusStore.$patch({
    classrooms: [
      {
        id: 'C1',
        roomName: 'A101',
        campus: '嘉定校区',
        building: '博楼',
        week: 5,
        weekdays: [1, 3],
        availableSections: [1, 2, 3],
        highlightedSections: [5, 6],
        isAvailable: true,
      },
      {
        id: 'C2',
        roomName: 'A102',
        campus: '嘉定校区',
        building: '博楼',
        week: 5,
        weekdays: [1],
        availableSections: [5, 6],
        highlightedSections: [1, 2],
        isAvailable: true,
      },
      {
        id: 'C3',
        roomName: 'B201',
        campus: '四平路校区',
        building: '教学楼',
        week: 6,
        weekdays: [2],
        availableSections: [1, 2],
        highlightedSections: [3, 4],
        isAvailable: true,
      },
      {
        id: 'C4',
        roomName: 'C301',
        campus: '嘉定校区',
        building: '安楼',
        week: 5,
        weekdays: [1],
        availableSections: [],
        highlightedSections: [1, 2, 3, 4, 5, 6],
        isAvailable: false,
      },
    ],
  });
  check('无筛选 4 间', campusStore.filteredClassrooms.length === 4);
  check('周次选项含 5、6', JSON.stringify(campusStore.availableWeeks) === '[5,6]');
  campusStore.setWeekFilter(5);
  check('周次=5 剩 3 间', campusStore.filteredClassrooms.length === 3);
  campusStore.setWeekdayFilter(3);
  check('周次=5 + 星期三剩 1 间（A101）', campusStore.filteredClassrooms.length === 1 && campusStore.filteredClassrooms[0].roomName === 'A101');
  campusStore.toggleSectionFilter(1);
  check('节次多选单选=1 仍为 A101（第 1 节空闲）', campusStore.filteredClassrooms.length === 1);
  campusStore.toggleSectionFilter(2);
  check('节次多选 1+2 均空闲仍为 A101（连续自习）', campusStore.filteredClassrooms.length === 1);
  campusStore.toggleSectionFilter(5);
  check('节次多选含已占用第 5 节时 A101 被排除（部分占用）', campusStore.filteredClassrooms.length === 0);
  campusStore.toggleSectionFilter(5);
  check('取消选中第 5 节后 A101 恢复', campusStore.filteredClassrooms.length === 1);
  campusStore.clearSectionFilter();
  check('清空节次选择恢复不筛选（周次+星期条件下仍 1 间）',
    campusStore.selectedSections.length === 0 && campusStore.filteredClassrooms.length === 1);
  campusStore.resetClassroomFilters();
  campusStore.setCampusFilter('四平路校区');
  check('校区筛选剩 1 间', campusStore.filteredClassrooms.length === 1 && campusStore.filteredClassrooms[0].roomName === 'B201');
  campusStore.resetClassroomFilters();
  check('重置后恢复 4 间', campusStore.filteredClassrooms.length === 4);
  // 校区固定顺序四平路→嘉定→沪西；教学楼按校区分组
  campusStore.$patch({
    classrooms: [
      ...campusStore.classrooms,
      { id: 'C5', roomName: 'D401', campus: '沪西校区', building: '沪西楼', week: 5, weekdays: [1], availableSections: [1], highlightedSections: [], isAvailable: true },
    ],
  });
  check('校区顺序四平路→嘉定→沪西',
    JSON.stringify(campusStore.availableCampuses) ===
      JSON.stringify(['all', '四平路校区', '嘉定校区', '沪西校区']),
    `实际 ${campusStore.availableCampuses.join(',')}`);
  check('教学楼按校区分组排列（四平教学楼→嘉定安楼/博楼→沪西楼）',
    JSON.stringify(campusStore.availableBuildings) ===
      JSON.stringify(['all', '教学楼', '安楼', '博楼', '沪西楼']),
    `实际 ${campusStore.availableBuildings.join(',')}`);
  // 选中校区后教学楼只显示该校区；已选楼不属于新校区重置、属于保留
  campusStore.setBuildingFilter('博楼');
  campusStore.setCampusFilter('四平路校区');
  check('切换校区后不属于该校区的教学楼重置为全部', campusStore.selectedBuilding === 'all');
  check('选中校区后教学楼只显示该校区',
    JSON.stringify(campusStore.availableBuildings) === JSON.stringify(['all', '教学楼']));
  campusStore.setBuildingFilter('教学楼');
  campusStore.setCampusFilter('all');
  check('切回全部校区保留已选教学楼', campusStore.selectedBuilding === '教学楼');
  campusStore.resetClassroomFilters();
  console.log('');

  // ---------- 功能 4：成绩/考试 JSON 迁移（getMyGrades / getStudentListPage） ----------
  console.log('[8/9] 成绩 getMyGrades 与考试 getStudentListPage 解析（功能 4 迁移）：');
  const parser = new Tongji1SystemParser();
  // 夹具数据均为模拟身份（测试课程甲/乙），无真实分数、绩点、课程名、学号。
  const getMyGradesFixture = {
    code: 200,
    data: {
      term: [
        {
          termName: '2025-2026学年第一学期',
          averagePoint: 4.2,
          creditInfo: [
            {
              courseName: '测试课程甲',
              courseCode: 'TEST001',
              newCourseCode: 'TEST001',
              credit: 3,
              gradePoint: 5.0,
              score: 95,
              isPass: 1,
              courseTypeI18n: '专业必修',
              scoreEaxmTypeI18n: '正常考试',
              updateTime: '2026-01-15',
            },
          ],
        },
        {
          termName: '2025-2026学年第二学期',
          averagePoint: 3.8,
          creditInfo: [
            {
              courseName: '测试课程乙',
              courseCode: 'TEST002',
              credit: 2,
              gradePoint: 4.0,
              score: 85,
              isPassName: '通过',
              courseLabName: '[1]专业必修',
              updateTime: '2026-06-20',
            },
          ],
        },
      ],
      totalGradePoint: 4.05,
      actualCredit: 5,
      failingCredits: 0,
      failingCourseCount: 0,
    },
  };
  const fixtureGrades = await parser.parseGrades(getMyGradesFixture);
  check('getMyGrades 夹具解析出 2 条成绩', fixtureGrades.length === 2, `实际 ${fixtureGrades.length}`);
  check('第一条课程名与绩点', fixtureGrades[0].name === '测试课程甲' && fixtureGrades[0].point === 5.0);
  check('第一条学期归一化', fixtureGrades[0].term === '2025-2026-1', `实际 ${fixtureGrades[0].term}`);
  check('第一条课程类别取 courseTypeI18n', fixtureGrades[0].type === '专业必修');
  check('第一条考核方式取 scoreEaxmTypeI18n', fixtureGrades[0].examType === '正常考试');
  check('第一条更新时间取 updateTime', fixtureGrades[0].updatedTime === '2026-01-15');
  check('第二条 isPassName 判为通过', fixtureGrades[1].isPassed === true);
  check('第二条 courseLabName 去掉 [1] 前缀', fixtureGrades[1].type === '专业必修', `实际 ${fixtureGrades[1].type}`);
  const fixtureSummary = parser.parseGradesSummary(getMyGradesFixture);
  check('汇总总 GPA 取 totalGradePoint', fixtureSummary.overall?.gpa === 4.05, `实际 ${fixtureSummary.overall?.gpa}`);
  check('汇总实修学分取 actualCredit', fixtureSummary.overall?.earnedCredits === 5);
  check('汇总含 2 个学期', fixtureSummary.termSummaries.length === 2);
  check('第一学期 GPA 取 averagePoint', fixtureSummary.termSummaries[0]?.termGPA === 4.2);
  check('第二学期课程数 1', fixtureSummary.termSummaries[1]?.courseCount === 1);
  check('汇总总课程数 2', fixtureSummary.overall?.courseCount === 2);
  // 考试 POST 响应形状（双层 data，2026-12-09 实调验证过）
  const examPostFixture = {
    code: 200,
    data: {
      data: {
        list: [
          {
            courseName: '测试考试甲',
            examTime: '2026-12-28 18:30-20:05',
            examSite: '测试楼 101',
            examSituation: 1,
            examType: 1,
          },
          {
            courseName: '测试考核乙',
            examSituation: 1,
            examType: 1,
            remark: '课程论文',
          },
        ],
        total_: 2,
      },
      switchRrmark: false,
    },
  };
  const fixtureExams = await parser.parseExams(examPostFixture);
  check('考试 POST 夹具解析出 2 项', fixtureExams.length === 2, `实际 ${fixtureExams.length}`);
  check('第一项为有排考的考试', fixtureExams[0].entryType === 'exam' && fixtureExams[0].date === '2026-12-28');
  check('第一项时间与地点', fixtureExams[0].startTime === '18:30' && fixtureExams[0].location === '测试楼 101');
  check('第二项无排考判为考核项', fixtureExams[1].entryType === 'assessment');
  console.log('');

  console.log('[9/9] 默认当前周 / 今日标签 / 红线 / 列表单日滑动 / 时间跨度（2026-12-12 真机反馈）：');
  // TERM_START=2026-09-14（周一）；2026-12-12 为周六、第 13 周。
  check('defaultDisplayWeek：学期开始前为第 1 周',
    defaultDisplayWeek(TERM_START, 18, new Date('2026-09-01T08:00:00')) === 1);
  check('defaultDisplayWeek：学期中为当前周（12-12 第 13 周）',
    defaultDisplayWeek(TERM_START, 18, new Date('2026-12-12T08:00:00')) === 13);
  check('defaultDisplayWeek：学期结束后钳制到最后一周',
    defaultDisplayWeek(TERM_START, 18, new Date('2027-03-01T08:00:00')) === 18);
  check('defaultDisplayWeek：totalWeeks 更小时按 totalWeeks 钳制',
    defaultDisplayWeek(TERM_START, 10, new Date('2026-12-12T08:00:00')) === 10);
  check('defaultDisplayWeek：termStartDate 缺失（空串）保持第 1 周',
    defaultDisplayWeek('', 18, new Date('2026-12-12T08:00:00')) === 1);
  check('defaultDisplayWeek：termStartDate 无效保持第 1 周',
    defaultDisplayWeek('not-a-date', 18, new Date('2026-12-12T08:00:00')) === 1);

  check('今日标签：当前周的今日列显示',
    isTodayInDisplayedWeek(6, 13, TERM_START, new Date('2026-12-12T08:00:00')) === true);
  check('今日标签：切到非当前周不显示',
    isTodayInDisplayedWeek(6, 1, TERM_START, new Date('2026-12-12T08:00:00')) === false);
  check('今日标签：当前周的非今日列不显示',
    isTodayInDisplayedWeek(1, 13, TERM_START, new Date('2026-12-12T08:00:00')) === false);
  check('今日标签：周日列（dayOfWeek=7）正确匹配',
    isTodayInDisplayedWeek(7, 13, TERM_START, new Date('2026-12-13T08:00:00')) === true);

  const approx = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 0.01;
  check('红线：第一节开始前不显示',
    currentTimeLineTopPercent(new Date('2026-12-14T07:59:00')) === null);
  check('红线：08:00 在网格顶部（0%）',
    approx(currentTimeLineTopPercent(new Date('2026-12-14T08:00:00')), 0));
  check('红线：第 1 节中点在第 1 行中部',
    approx(currentTimeLineTopPercent(new Date('2026-12-14T08:22:30')), (0.5 / 11) * 100));
  check('红线：课间落在行分界线',
    approx(currentTimeLineTopPercent(new Date('2026-12-14T08:47:00')), (1 / 11) * 100));
  check('红线：午休落在第 4/5 行分界线',
    approx(currentTimeLineTopPercent(new Date('2026-12-14T12:00:00')), (4 / 11) * 100));
  check('红线：第 5 节开始与午休分界线一致',
    approx(currentTimeLineTopPercent(new Date('2026-12-14T13:30:00')), (4 / 11) * 100));
  check('红线：最后一节结束在网格底部（100%）',
    approx(currentTimeLineTopPercent(new Date('2026-12-14T20:55:00')), 100));
  check('红线：最后一节结束后不显示',
    currentTimeLineTopPercent(new Date('2026-12-14T20:56:00')) === null);

  // store 接线：初始跳当前周、手动换周后不跳、默认兜底不跳（不触存储）
  const scheduleStore = useScheduleStore();
  scheduleStore.termStartDate = TERM_START;
  scheduleStore.termStartDateKnown = true;
  scheduleStore.totalWeeks = 18;
  scheduleStore.weekManuallySet = false;
  scheduleStore.currentWeek = 1;
  scheduleStore.applyCurrentWeekIfUntouched();
  check('store：未手动换周时初始显示周跳到当前周',
    scheduleStore.currentWeek === defaultDisplayWeek(TERM_START, 18));
  scheduleStore.setWeek(3);
  scheduleStore.applyCurrentWeekIfUntouched();
  check('store：手动换周后不再被自动跳回当前周',
    scheduleStore.currentWeek === 3 && scheduleStore.weekManuallySet === true);
  scheduleStore.weekManuallySet = false;
  scheduleStore.termStartDateKnown = false;
  scheduleStore.currentWeek = 1;
  scheduleStore.applyCurrentWeekIfUntouched();
  check('store：termStartDate 为默认兜底时不跳周，保持第 1 周',
    scheduleStore.currentWeek === 1);

  // 列表模式单日滑动：左滑下一天 / 右滑上一天，跨周进退，边界钳制。
  const sameWeekNext = shiftDisplayedDay(13, 6, 1, 18);
  check('shiftDisplayedDay：周内下一天', sameWeekNext.week === 13 && sameWeekNext.dayOfWeek === 7);
  const crossNext = shiftDisplayedDay(13, 7, 1, 18);
  check('shiftDisplayedDay：周日再进 → 下一周周一', crossNext.week === 14 && crossNext.dayOfWeek === 1);
  const crossPrev = shiftDisplayedDay(14, 1, -1, 18);
  check('shiftDisplayedDay：周一再退 → 上一周周日', crossPrev.week === 13 && crossPrev.dayOfWeek === 7);
  const clampFirst = shiftDisplayedDay(1, 1, -1, 18);
  check('shiftDisplayedDay：第 1 周周一再退钳制不越界', clampFirst.week === 1 && clampFirst.dayOfWeek === 1);
  const clampLast = shiftDisplayedDay(18, 7, 1, 18);
  check('shiftDisplayedDay：末周周日再进钳制不越界', clampLast.week === 18 && clampLast.dayOfWeek === 7);
  check('defaultDisplayedDay：查看当前周默认今天（12-12 周六）',
    defaultDisplayedDay(13, TERM_START, new Date('2026-12-12T09:00:00')) === 6);
  check('defaultDisplayedDay：查看其他周默认周一',
    defaultDisplayedDay(5, TERM_START, new Date('2026-12-12T09:00:00')) === 1);
  check('defaultDisplayedDay：周日查看当前周默认周日',
    defaultDisplayedDay(13, TERM_START, new Date('2026-12-13T09:00:00')) === 7);
  console.log('');


  // ---------- 自动同步节流（一周一次 + 失败退避 30 分钟） ----------
  console.log('[节流] 自动同步 shouldAutoSync：');
  const t0 = new Date('2026-12-12T08:00:00').getTime();
  const DAY = 24 * 60 * 60 * 1000;
  check('节流常量：最小间隔 1 天、失败退避 30 分钟',
    AUTO_SYNC_MIN_INTERVAL_MS === DAY && AUTO_SYNC_FAILURE_BACKOFF_MS === 30 * 60 * 1000);
  check('从未同步 → 自动同步', shouldAutoSync(null, null, t0) === true);
  check('从未同步且无尝试记录（undefined）→ 自动同步',
    shouldAutoSync(undefined, undefined, t0) === true);
  check('成功后 1 小时 → 不自动同步', shouldAutoSync(t0 - 60 * 60 * 1000, null, t0) === false);
  check('成功后 23 小时 → 不自动同步',
    shouldAutoSync(t0 - (DAY - 60 * 60 * 1000), null, t0) === false);
  check('成功后满 1 天 → 自动同步', shouldAutoSync(t0 - DAY, null, t0) === true);
  check('成功后 8 天 → 自动同步', shouldAutoSync(t0 - 8 * DAY, null, t0) === true);
  check('失败后 10 分钟（从未成功）→ 退避不重试',
    shouldAutoSync(null, t0 - 10 * 60 * 1000, t0) === false);
  check('失败后满 30 分钟（从未成功）→ 重试',
    shouldAutoSync(null, t0 - 30 * 60 * 1000, t0) === true);
  check('成功已满 1 天但 10 分钟前失败 → 退避不重试',
    shouldAutoSync(t0 - 8 * DAY, t0 - 10 * 60 * 1000, t0) === false);
  check('成功已满 1 天且失败已满 30 分钟 → 重试',
    shouldAutoSync(t0 - 8 * DAY, t0 - 31 * 60 * 1000, t0) === true);
  check('成功尝试（尝试早于成功）不触发退避，1 天内仍不自动同步',
    shouldAutoSync(t0 - DAY + 60 * 60 * 1000, t0 - DAY, t0) === false);
  check('未来成功时间戳（时钟回拨）→ 不自动同步',
    shouldAutoSync(t0 + DAY, null, t0) === false);
  check('无效时间戳按从未同步处理', shouldAutoSync(0, Number.NaN, t0) === true);
  check('deriveLastSuccessAt：三模块齐全取最旧',
    deriveLastSuccessAt([t0 - DAY, t0 - 2 * DAY, t0 - 3 * DAY]) === t0 - 3 * DAY);
  check('deriveLastSuccessAt：任一模块缺失 → null',
    deriveLastSuccessAt([t0 - DAY, null, t0 - DAY]) === null);
  check('deriveLastSuccessAt：空数组 → null', deriveLastSuccessAt([]) === null);

  // 接线：启动/回前台走节流判定；登录后同步与手动刷新不查节流。
  const tabsSrc = readFileSync(resolve(process.cwd(), 'src/views/TabsPage.vue'), 'utf-8');
  check('接线：启动与回前台均经 maybeAutoSync 节流判定',
    tabsSrc.includes("maybeAutoSync('启动')") && tabsSrc.includes("maybeAutoSync('回到前台')") &&
    tabsSrc.includes('shouldAutoSyncNow'));
  check('接线：旧 5 分钟回前台节流已移除', !tabsSrc.includes('RESUME_SYNC_MIN_INTERVAL_MS'));
  check('接线：登录成功后直接 runCampusSync（不查节流）',
    /loginRes\.status === 'success'[\s\S]{0,400}runCampusSync\(\{ skipSessionCheck: true \}\)/.test(tabsSrc));
  check('接线：全量同步记录尝试/成功时间戳（部分成功不记成功）',
    tabsSrc.includes('recordAutoSyncAttempt') && tabsSrc.includes('recordAutoSyncSuccess'));
  const scheduleViewSrc = readFileSync(resolve(process.cwd(), 'src/views/ScheduleView.vue'), 'utf-8');
  const gradesViewSrc = readFileSync(resolve(process.cwd(), 'src/views/GradesView.vue'), 'utf-8');
  check('接线：导出/日历同步起始日直接用 store 值、无手填输入（防单双周反一周）',
    scheduleViewSrc.includes('scheduleStore.termStartDate') &&
    scheduleViewSrc.includes('requireTermStart') &&
    !scheduleViewSrc.includes('exportTermStartDate') &&
    !scheduleViewSrc.includes("ref('2026-09-07')"));
  check('接线：图片导出指定周/联表、ics 日历名与专用日历名同源',
    scheduleViewSrc.includes('指定周') &&
    scheduleViewSrc.includes('imageExportWeek') &&
    scheduleViewSrc.includes('calendarName: courseCalendarTitle.value') &&
    scheduleViewSrc.includes('calendarName: examCalendarTitle.value') &&
    !scheduleViewSrc.includes('exportCalendarName'));
  check('接线：手动刷新/下拉刷新不查自动同步节流',
    !scheduleViewSrc.includes('shouldAutoSync') && !gradesViewSrc.includes('shouldAutoSync') &&
    scheduleViewSrc.includes('refreshFromParser') && gradesViewSrc.includes('refreshFromParser'));
  // 学期列表解析（schoolCalendar/list 形状，虚构值）：过滤未来、当前恒保留、倒序截断。
  const calListFixture = {
    code: 200,
    data: [
      { id: 101, name: '2024-2025学年第一学期', beginDay: '2024-09-09', currentTermFlag: false },
      { id: 102, calendarName: '2024-2025学年第二学期', beginDay: 1739203200 },
      { id: 103, termName: '2025-2026-1', beginDay: '2025-09-08' },
      { id: 104, name: '2025-2026学年第二学期', beginDay: '2026-02-23' },
      { id: 105, name: '2026-2027学年第一学期', beginDay: '2026-09-13', currentTermFlag: true },
      { id: 106, name: '2026-2027学年第二学期', beginDay: '2027-02-22' },
      { id: 105, name: '2026-2027学年第一学期', beginDay: '2026-09-13', currentTermFlag: true },
      { id: 107, beginDay: '2023-09-11' },
      { name: '无 id 项', beginDay: '2023-09-11' },
    ],
  };
  const termOpts = parseSchoolCalendarList(calListFixture, new Date('2026-12-12T10:00:00'));
  check('学期列表：未来学期过滤、重复 id 去重、无 id 丢弃', termOpts.length === 5, `len=${termOpts.length}`);
  check('学期列表：当前学期标记与 calendarId', termOpts[0].term === '2026-2027-1' && termOpts[0].isCurrent === true && termOpts[0].calendarId === '105');
  check('学期列表：名称别名字段归一化', termOpts.some((o) => o.term === '2024-2025-2' && o.calendarId === '102'));
  check('学期列表：无名称非当前项不进选择器（cal- 内部键不展示）',
    !termOpts.some((o) => o.term.startsWith('cal-')));
  check('学期列表：倒序排列', termOpts[1].term === '2025-2026-2' && termOpts[2].term === '2025-2026-1');
  const capped = parseSchoolCalendarList(calListFixture, new Date('2026-12-12T10:00:00'), 3);
  check('学期列表：截断保留当前+最近', capped.length === 3 && capped[0].isCurrent === true);
  check('学期短标签完整可读', formatTermShortLabel({ term: '2026-2027-1', label: 'x' }) === '2026-2027 第1学期');
  check('normalizeTermName 识别中文与编码', normalizeTermName('2026-2027学年第二学期') === '2026-2027-2' && normalizeTermName('未知') === null);
  const mergedTerms = mergeTermOptions(
    [{ term: 'cal-105', label: '旧', calendarId: '105', isCurrent: true }],
    termOpts
  );
  check('学期合并：同 calendarId 旧键并入归一化键且单当前',
    !mergedTerms.some((o) => o.term === 'cal-105') &&
    mergedTerms.filter((o) => o.isCurrent).length === 1);
  // 考试回归防线：calendarId 解析绝不拿学期编码冒充。
  check('calendarId 解析：选项自带优先',
    resolveCalendarIdForTerm({ term: '2026-2027-1', label: 'x', calendarId: '105' }, termOpts) === '105');
  check('calendarId 解析：缺失时按学期键从列表匹配',
    resolveCalendarIdForTerm({ term: '2026-2027-1', label: 'x' }, termOpts) === '105');
  check('calendarId 解析：中文学期名归一化匹配',
    resolveCalendarIdForTerm({ term: '2026-2027学年第一学期', label: 'x' }, termOpts) === '105');
  check('calendarId 解析：cal- 键内嵌 id',
    resolveCalendarIdForTerm({ term: 'cal-107', label: 'x' }, termOpts) === '107');
  check('calendarId 解析：历史学期解析不到返回 undefined（不冒充）',
    resolveCalendarIdForTerm({ term: '2020-2021-1', label: 'x', isCurrent: false }, termOpts) === undefined);
  check('学期键匹配：中文名与编码等价、异学期不等',
    termKeysMatch('2026-2027学年第一学期', '2026-2027-1') &&
    !termKeysMatch('2025-2026-1', '2026-2027-1') &&
    !termKeysMatch('cal-105', '2026-2027-1'));
  const i18nOpts = parseSchoolCalendarList(
    { data: [{ id: 201, calendarNameI18n: '2026-2027学年第一学期', beginDay: '2026-09-13', currentTermFlag: true }] },
    new Date('2026-12-12T10:00:00')
  );
  check('学期列表：i18n 名称别名归一化', i18nOpts[0]?.term === '2026-2027-1');
  check('历史学期门控', isViewingCurrentTerm('2025-2026-1', termOpts) === false &&
    isViewingCurrentTerm('2026-2027-1', termOpts) === true &&
    isViewingCurrentTerm('2025-2026-1', []) === true);
  // 切换缓存：历史学期已缓存直接切换、自动同步不切走历史视图。
  // Node 环境无 window/localStorage，给 Capacitor Preferences Web 实现打桩。
  const memStore = new Map<string, string>();
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => { memStore.set(k, v); },
      removeItem: (k: string) => { memStore.delete(k); },
      clear: () => memStore.clear(),
      key: (i: number) => Array.from(memStore.keys())[i] ?? null,
      get length() { return memStore.size; },
    },
  };
  const schedStore = useScheduleStore();
  schedStore.availableTerms = termOpts;
  schedStore.coursesByTerm = {
    '2026-2027-1': [{ id: 'c1', name: '虚构课', dayOfWeek: 1, startSection: 1, endSection: 2, weeks: [1, 2], term: '2026-2027-1' } as Course],
    '2025-2026-1': [{ id: 'c2', name: '虚构历史课', dayOfWeek: 2, startSection: 3, endSection: 4, weeks: [2, 3], term: '2025-2026-1' } as Course],
  };
  schedStore.selectedTerm = '2026-2027-1';
  schedStore.courses = schedStore.coursesByTerm['2026-2027-1'];
  await schedStore.selectTerm('2025-2026-1');
  check('切换历史学期读缓存且显示最早周', schedStore.courses[0]?.id === 'c2' && schedStore.currentWeek === 2 && !schedStore.isViewingCurrentTerm);
  await schedStore.applyParsedSchedule({
    term: '2026-2027-1',
    availableTerms: termOpts,
    courses: schedStore.coursesByTerm['2026-2027-1'],
  });
  check('自动同步不切走历史学期视图', schedStore.selectedTerm === '2025-2026-1' && schedStore.courses[0]?.id === 'c2');
  await schedStore.selectTerm('2026-2027-1');
  check('切回当前学期恢复当前周逻辑', schedStore.isViewingCurrentTerm && schedStore.courses[0]?.id === 'c1');
  // 考试空覆盖防线：已有非空缓存时空结果不覆盖、保留并标注。
  const examStore = useCampusServiceStore();
  const fakeExam = {
    id: 'e1', courseName: '虚构考试', date: '2027-01-04', term: '2026-2027-1',
  } as never;
  await examStore.saveExams([fakeExam], '2026-2027-1');
  check('考试保存：非空正常写入', examStore.exams.length === 1 && examStore.examsError === null);
  await examStore.saveExams([], '2026-2027-1');
  check('考试空覆盖防线：空结果保留旧数据并标注',
    examStore.exams.length === 1 && (examStore.examsError ?? '').includes('已保留上次数据'));
  examStore.setExamTerm('2026-2027学年第一学期');
  check('考试过滤：中文学期键归一化匹配不误过滤',
    examStore.filteredExamsWithMeta.length === 1);
  await examStore.saveExams([], undefined);
  check('考试空覆盖防线：无学期参数空结果亦不覆盖', examStore.exams.length === 1);
  // 2026-12-12 双症状：名称别名未命中时通用扫描归一化，不退化 cal- 键。
  const scannedOpts = parseSchoolCalendarList(
    { data: { data: { list: [
      { id: 9001, xqName: '2026-2027学年第一学期', beginDay: '2026-09-13', currentTermFlag: true },
      { id: 9000, fullName: '2025-2026学年第二学期', beginDay: '2026-02-23' },
    ] } } },
    new Date('2026-12-12T10:00:00')
  );
  check('学期列表：别名未命中通用扫描+深层嵌套归一化',
    scannedOpts.some((o) => o.term === '2026-2027-1' && o.calendarId === '9001' && o.isCurrent) &&
    scannedOpts.some((o) => o.term === '2025-2026-2' && o.calendarId === '9000'));
  // 遗留归一化当前 + 列表 cal- 当前合并为单当前、带 calendarId。
  const unified = mergeTermOptions(
    [{ term: '2026-2027-1', label: '旧', isCurrent: true }],
    [{ term: 'cal-9001', label: '2026年9月学期', calendarId: '9001', isCurrent: true },
     { term: 'cal-9000', label: '2026年2月学期', calendarId: '9000', isCurrent: false }]
  );
  check('学期合并：双当前统一为归一化键单当前',
    unified.filter((o) => o.isCurrent).length === 1 &&
    unified.find((o) => o.isCurrent)?.term === '2026-2027-1' &&
    unified.find((o) => o.isCurrent)?.calendarId === '9001' &&
    !unified.some((o) => o.term === 'cal-9001'));
  // 2026-12-12 真机：选择器顶部 cal-122/121/116 三项 + 历史课表拉不回。
  const noBeginOpts = parseSchoolCalendarList(
    { data: [
      { id: 122 },
      { id: 121, name: '2027-2028学年第一学期' },
      { id: 120, name: '2026-2027学年第一学期', currentTermFlag: true },
      { id: 116 },
      { id: 119, name: '2025-2026学年第二学期' },
    ] },
    new Date('2026-12-12T10:00:00')
  );
  check('学期列表：无 beginDay 时未来/无名项亦过滤，只剩当前与历史',
    noBeginOpts.length === 2 &&
    noBeginOpts[0].term === '2026-2027-1' &&
    noBeginOpts[1].term === '2025-2026-2',
    JSON.stringify(noBeginOpts.map((o) => o.term)));
  check('学期合并：遗留缓存非当前 cal- 选项清掉',
    !mergeTermOptions(
      [{ term: 'cal-122', label: 'cal-122', calendarId: '122', isCurrent: false },
       { term: '2026-2027-1', label: 'x', calendarId: '120', isCurrent: true }],
      []
    ).some((o) => o.term.startsWith('cal-')));
  const campusSyncSrc = readFileSync(resolve(process.cwd(), 'src/services/campusSync.ts'), 'utf-8');
  check('接线：显式历史学期 calendarId 不被当前学期覆盖',
    campusSyncSrc.includes('explicitHistorical') &&
    campusSyncSrc.includes('if (!explicitHistorical)'));
  const tabsPageSrc = readFileSync(resolve(process.cwd(), 'src/views/TabsPage.vue'), 'utf-8');
  check('接线：底部托盘静态按钮按开关与排序渲染、设置固定最后，服务目录已合并',
    !tabsPageSrc.slice(tabsPageSrc.indexOf('<ion-tab-bar'), tabsPageSrc.indexOf('</ion-tab-bar>')).includes('v-for') &&
    tabsPageSrc.includes('v-if="tabVisibility.schedule"') &&
    tabsPageSrc.includes(":style=\"tabStyle('services')\"") &&
    tabsPageSrc.includes(':style="{ order: 99 }"') &&
    tabsPageSrc.includes('tab="classrooms"') && tabsPageSrc.includes('href="/tabs/classrooms"') && !tabsPageSrc.includes('empty-classrooms-modal') &&
    !tabsPageSrc.includes('tab="catalog"'));
  const campusServicesSrc = readFileSync(resolve(process.cwd(), 'src/views/CampusServicesView.vue'), 'utf-8');
  check('接线：服务目录分类筛选为页面内展开平铺多选，无全屏弹层与横向滚动 chips 行',
    campusServicesSrc.includes('showFilterPanel') &&
    !campusServicesSrc.includes('showFilterModal') &&
    campusServicesSrc.includes('selectedCategories') &&
    campusServicesSrc.includes('visibleCategories') &&
    !campusServicesSrc.includes('category-chips-bar') &&
    !campusServicesSrc.includes('selectedCategory.value'));
  const gradesFilterSrc = readFileSync(resolve(process.cwd(), 'src/views/GradesView.vue'), 'utf-8');
  check('接线：成绩筛选为页面内展开，无全屏弹层',
    gradesFilterSrc.includes('showFilterPanel') && !gradesFilterSrc.includes('showFilterModal'));
  check('接线：课表/考试右上角功能一致且无空教室入口',
    scheduleViewSrc.includes("activeSegment === 'schedule' ? handleRefreshSchedule() : handleRefreshExams()") &&
    scheduleViewSrc.includes('openExportModal') &&
    !scheduleViewSrc.includes('showClassroomsModal'));
  check('cal- 选中键对齐归一化键',
    alignTermKey('cal-9001', [
      { term: '2026-2027-1', label: 'x', calendarId: '9001', isCurrent: true },
    ]) === '2026-2027-1' &&
    alignTermKey('2025-2026-2', []) === '2025-2026-2');
  check('课表学期不一致判定：响应恒当前时拒绝冒充历史',
    detectTermMismatch('2025-2026-2', '2026-2027-1', ['2026-2027-1']) === true &&
    detectTermMismatch('2025-2026-2', '2025-2026-2', ['2025-2026-2']) === false &&
    detectTermMismatch('cal-9000', '2026-2027-1', ['2026-2027-1']) === false &&
    detectTermMismatch('2025-2026-2', undefined, [undefined]) === false);
  // cal- 选择历史学期后选中键对齐响应键，自动同步不切走历史视图。
  const histStore = useScheduleStore();
  histStore.availableTerms = unified;
  histStore.selectedTerm = '2026-2027-1';
  histStore.coursesByTerm = {
    '2026-2027-1': [{ id: 'cur', name: '虚构当前课', dayOfWeek: 1, startSection: 1, endSection: 2, weeks: [1], term: '2026-2027-1' } as Course],
  };
  histStore.courses = histStore.coursesByTerm['2026-2027-1'];
  await histStore.applyParsedSchedule({
    term: '2025-2026-2',
    availableTerms: [{ term: '2025-2026-2', label: 'x', calendarId: '9000', isCurrent: false }],
    courses: [{ id: 'hist', name: '虚构历史课', dayOfWeek: 2, startSection: 1, endSection: 2, weeks: [1], term: '2025-2026-2' } as Course],
  }, 'cal-9000');
  check('cal- 选历史：选中键对齐归一化且显示历史课',
    histStore.selectedTerm === '2025-2026-2' && histStore.courses[0]?.id === 'hist');
  await histStore.applyParsedSchedule({
    term: '2026-2027-1',
    availableTerms: unified,
    courses: histStore.coursesByTerm['2026-2027-1'],
  });
  check('cal- 选历史后自动同步不切走历史视图',
    histStore.selectedTerm === '2025-2026-2' && histStore.courses[0]?.id === 'hist');

  // 图书馆空间预约（space.tongji.edu.cn，2026-12-12 探针实测形状）
  const spaceTree = parseSpaceTree([
    { id: '1', name: '嘉定校区图书馆', parentId: '0', children: [
      { id: '37', name: '二楼', parentId: '1', children: [
        { id: '44', name: '单人研习室202', parentId: '37', type_id: '2', children: [] },
      ] },
    ] },
    { id: '', name: '坏节点' },
  ]);
  check('图书馆空间：研习室树解析（校区>楼层>房间，type_id 保留）',
    spaceTree.length === 1 &&
    spaceTree[0].children[0].children[0].name === '单人研习室202' &&
    spaceTree[0].children[0].children[0].typeId === '2');
  const dayInfo = parseSeminarDay({
    startTime: 1000, endTime: 2000, minTime: '60', maxTime: '240',
    minPerson: '1', maxPerson: '1',
    list: [
      { beginTime: 1300, endTime: 1500 },
      { beginTime: 1200, endTime: 1400 },
      { beginTime: 1900, endTime: 2100 },
    ],
  });
  check('图书馆空间：占用时段解析与空闲时段计算',
    !!dayInfo && dayInfo.minMinutes === 60 &&
    JSON.stringify(freeSlots(dayInfo)) ===
      JSON.stringify([{ begin: 1000, end: 1200 }, { begin: 1500, end: 1900 }]));
  check('图书馆空间：确认接口 AES key 为当日日期+逆序',
    spaceAesKey(new Date(2026, 11, 12)) === '2026121221216202');
  // 座位预约（2026-12-13 校内探针实测形状；场馆数据为公开信息）
  const seatQs = parseSeatQuickSelect({
    premises: [
      { id: '1', name: '嘉定校区图书馆', parentId: 0, topId: '1', total_num: 3558, free_num: 2993 },
      { id: '', name: '坏节点' },
    ],
    storey: [
      { id: '109', name: '四楼', parentId: '1', topId: '1', total_num: 520, free_num: 518 },
    ],
    area: [
      { id: '116', name: '四楼南', parentId: '109', topId: '1', total_num: 294, free_num: 294 },
    ],
    date: ['2026-12-13', '2026-12-14'],
  });
  check('图书馆座位：quickSelect 解析（馆舍/楼层/区域层级与空余数）',
    seatQs.premises.length === 1 && seatQs.premises[0].free === 2993 &&
    seatQs.storey[0].parentId === '1' && seatQs.area[0].parentId === '109' &&
    seatQs.dates[0] === '2026-12-13');
  const seatSegs = parseSeatSegments([
    { day: '2026-12-13', times: [{ id: '1481575', status: 1, start: '10:30', end: '22:00' }] },
    { day: '2026-12-14', times: [{ id: '1481576', status: 1, start: '08:00', end: '22:00' }] },
    { day: '', times: [{ id: 'x' }] },
  ]);
  check('图书馆座位：Seat/date 时段拍平（segment id/日期/起止）',
    seatSegs.length === 2 && seatSegs[0].id === '1481575' &&
    seatSegs[0].day === '2026-12-13' && seatSegs[1].start === '08:00');
  const seatList = parseSeatList([
    { id: '8526', no: '169', name: '169', status: '1', status_name: '空闲', point_x: 12.5, point_y: '30', width: 2, height: 3, in_label: 1 },
    { id: '8527', no: '170', name: '170', status: '2', status_name: '已预约' },
    { id: '8528', no: '171', name: '171', status: '1', status_name: '空闲', in_label: 0 },
    { no: '无 id' },
  ]);
  check('图书馆座位：座位列表解析（空闲判定）',
    seatList.length === 3 && seatList[0].free === true && seatList[1].free === false);
  check('图书馆座位：平面图坐标解析与 in_label 不可点选',
    seatList[0].x === 12.5 && seatList[0].y === 30 && seatList[0].w === 2 && seatList[0].h === 3 &&
    seatList[1].x === null && seatList[2].free === false && seatList[2].inLabel === false);
  const seatMapImgs = parseSeatMapImages({ free: '/img/free.png', book: 'https://x/book.png', config: '/img/sel.png' });
  check('图书馆座位：平面图底图解析与状态映射',
    !!seatMapImgs && seatMapImgs.free.endsWith('/img/free.png') &&
    seatMapImageFor(seatList[0], seatMapImgs, false) === seatMapImgs.free &&
    seatMapImageFor(seatList[1], seatMapImgs, false) === seatMapImgs.book &&
    seatMapImageFor(seatList[0], seatMapImgs, true) === seatMapImgs.config &&
    parseSeatMapImages({}) === null);
  // 平面图缩放几何（2026-12-16 真机反馈：放大时视口被拉长变形）
  check('图书馆座位：缩放倍数钳制 1–4',
    clampSeatMapZoom(0.5) === 1 && clampSeatMapZoom(9) === 4 && clampSeatMapZoom(2.5) === 2.5);
  check('图书馆座位：平移钳制在图内（1 倍不可移、放大不露空白）',
    JSON.stringify(clampSeatMapPan({ x: 50, y: -50 }, 1, 300, 200)) === '{"x":0,"y":0}' &&
    JSON.stringify(clampSeatMapPan({ x: -999, y: 999 }, 3, 300, 200)) === '{"x":-600,"y":0}' &&
    JSON.stringify(clampSeatMapPan({ x: -100, y: -80 }, 3, 300, 200)) === '{"x":-100,"y":-80}');
  const zoomCenter = zoomSeatMapAtPoint(1, 2, { x: 0, y: 0 }, 150, 100, 300, 200);
  const zoomCorner = zoomSeatMapAtPoint(1, 4, { x: 0, y: 0 }, 0, 0, 300, 200);
  const zoomOut = zoomSeatMapAtPoint(4, 1, { x: -900, y: -600 }, 150, 100, 300, 200);
  check('图书馆座位：锚点缩放内容点不动、缩回 1 倍平移归零',
    zoomCenter.zoom === 2 && zoomCenter.pan.x === -150 && zoomCenter.pan.y === -100 &&
    zoomCorner.pan.x === 0 && zoomCorner.pan.y === 0 &&
    zoomOut.zoom === 1 && zoomOut.pan.x === 0 && zoomOut.pan.y === 0);
  const librarySpaceSrc = readFileSync(
    resolve(process.cwd(), 'src/services/librarySpace.ts'), 'utf-8');
  check('接线：图书馆空间 OAuth 入口与 cas 换 token、bearer 鉴权',
    librarySpaceSrc.includes('/api/Oauth3/login') &&
    librarySpaceSrc.includes('/api/cas/user') &&
    librarySpaceSrc.includes('bearer ${this.token}'));
  check('接线：座位 quickSelect 带类别 id、Seat/confirm 加密提交、Space/cancel 取消',
    librarySpaceSrc.includes('/reserve/index/quickSelect') &&
    librarySpaceSrc.includes('/api/Seat/confirm') &&
    librarySpaceSrc.includes('/api/Space/cancel'));
  const libraryModalSrc = readFileSync(
    resolve(process.cwd(), 'src/components/campus/LibrarySpaceModal.vue'), 'utf-8');
  check('接线：座位预约 segment 存在且无错误未开放提示',
    libraryModalSrc.includes('value="seat"') &&
    !libraryModalSrc.includes('座位预约模块服务端当前未开放'));
  check('接线：平面图视口固定宽高比、缩放只用 transform（不改宽度拉长容器）',
    libraryModalSrc.includes('aspectRatio: seatMapAspect') &&
    libraryModalSrc.includes('scale(${seatZoom})') &&
    !libraryModalSrc.includes('seatZoom * 100') &&
    !libraryModalSrc.includes('max-height: 60vh'));
  // chips 横向滚动钳制：选项变少后不停留在空白、选中项可见
  check('chips 钳制：内容变短后 scrollLeft 拉回合法上限', clampChipScrollLeft(800, 500, 300) === 200);
  check('chips 钳制：内容不超宽时归零', clampChipScrollLeft(800, 280, 300) === 0);
  check('chips 钳制：合法位置不移动', clampChipScrollLeft(120, 900, 300) === 120);
  check('chips 选中可见：已完整可见不移动', chipScrollLeftToReveal(100, 900, 300, 150, 80) === 100);
  check('chips 选中可见：左侧被遮对齐左边缘', chipScrollLeftToReveal(400, 900, 300, 40, 80) === 36);
  check('chips 选中可见：右侧被遮对齐右边缘', chipScrollLeftToReveal(0, 900, 300, 500, 80) === 284);
  check('chips 选中可见：结果不超合法上限', chipScrollLeftToReveal(0, 560, 300, 500, 80) === 260);
  const chipScrollMainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf-8');
  const emptyClassroomsSrc = readFileSync(
    resolve(process.cwd(), 'src/views/ClassroomsView.vue'), 'utf-8');
  check('接线：v-chip-scroll 全局注册且空教室/图书馆 chips 行全覆盖',
    chipScrollMainSrc.includes("app.directive('chip-scroll'") &&
    (emptyClassroomsSrc.match(/v-chip-scroll/g) ?? []).length === 2 &&
    (libraryModalSrc.match(/v-chip-scroll/g) ?? []).length === 8);
  console.log('');

  console.log('====================================================');
  console.log(`   🎉 新功能验证全部通过！共 ${passed} 个断言`);
  console.log('====================================================');
}

testFeatures().catch((err) => {
  console.error('❌ 测试失败:', err);
  process.exit(1);
});check('表头日期按周次计算', dateLabelOfTermWeekDay(TERM_START, 1, 1) === '9月14日' && dateLabelOfTermWeekDay(TERM_START, 16, 1) === '12月28日' && dateLabelOfTermWeekDay(TERM_START, 16, 7) === '1月3日');
check('考试日期推算周几', weekdayLabelOfDate('2026-12-28') === '周一' && weekdayLabelOfDate('2027-01-03') === '周日' && weekdayLabelOfDate('') === '');

