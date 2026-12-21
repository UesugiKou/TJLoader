/**
 * 自定义日程 + 班车叠加/置顶验证（2026-12-21）。离线纯逻辑，模拟数据。
 * 用法：npm run test:events
 */
import {
  newCustomEvent,
  expandCustomEvents,
  buildCustomScheduleEventReminders,
  CUSTOM_EVENT_REMINDER_MAX_COUNT,
} from '../src/services/customEvents';
import { departuresForDate, isPinnedExpired, shuttlePinToEvent, shuttlePinEventId, type PinnedShuttle } from '../src/services/shuttle';
import { CLASS_REMINDER_MAX_COUNT } from '../src/services/reminderService';
import { DND_REMINDER_MAX_COUNT } from '../src/services/dndReminder';
import { CANVAS_REMINDER_MAX_COUNT } from '../src/services/canvas';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let passed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (!cond) throw new Error(`断言失败：${name}${detail ? `（${detail}）` : ''}`);
  passed += 1;
  console.log(`  ✅ ${name}`);
}

// 2026-09-14 周一为第 1 周（学期起点）
const TERM_START = '2026-09-14';

const once = newCustomEvent({ title: '组会', startDate: '2026-09-16', repeat: 'none' });
check('不重复只发生一次',
  expandCustomEvents([once], '2026-09-14', '2026-09-27', TERM_START).length === 1);
check('节次式默认 1-2 节时间 08:00-09:35',
  expandCustomEvents([once], '2026-09-16', '2026-09-16')[0].startMinutes === 480 &&
  expandCustomEvents([once], '2026-09-16', '2026-09-16')[0].endMinutes === 575);

const daily = newCustomEvent({ title: '晨跑', startDate: '2026-09-14', repeat: 'daily', endDate: '2026-09-20' });
check('每天重复含起止日共 7 次',
  expandCustomEvents([daily], '2026-09-14', '2026-09-27', TERM_START).length === 7);

const every3 = newCustomEvent({ title: '换水', startDate: '2026-09-14', repeat: 'custom', interval: 3 });
check('自定义每 3 天',
  expandCustomEvents([every3], '2026-09-14', '2026-09-23', TERM_START)
    .map((o) => o.date).join(',') === '2026-09-14,2026-09-17,2026-09-20,2026-09-23');

const weekly = newCustomEvent({
  title: '社团', startDate: '2026-09-14', repeat: 'weekly', weekdays: [1, 3], interval: 2,
});
check('每周一三、每 2 周',
  expandCustomEvents([weekly], '2026-09-14', '2026-10-11', TERM_START)
    .map((o) => o.date).join(',') === '2026-09-14,2026-09-16,2026-09-28,2026-09-30');

const oddOnly = newCustomEvent({
  title: '单周实验', startDate: '2026-09-14', repeat: 'weekly', weekdays: [2], parity: 'odd',
});
check('单周过滤',
  expandCustomEvents([oddOnly], '2026-09-14', '2026-10-11', TERM_START)
    .map((o) => o.date).join(',') === '2026-09-15,2026-09-29');
const evenOnly = { ...oddOnly, parity: 'even' as const };
check('双周过滤',
  expandCustomEvents([evenOnly], '2026-09-14', '2026-10-11', TERM_START)
    .map((o) => o.date).join(',') === '2026-09-22,2026-10-06');

const timed = newCustomEvent({
  title: '讲座', startDate: '2026-09-18', mode: 'time', startTime: '19:00', endTime: '20:30',
});
const timedOcc = expandCustomEvents([timed], '2026-09-18', '2026-09-18')[0];
check('时间式起止', timedOcc.startMinutes === 1140 && timedOcc.endMinutes === 1230);

const remind = newCustomEvent({
  title: '组会', startDate: '2026-12-22', repeat: 'daily', remindMinutes: 10,
});
const reminders = buildCustomScheduleEventReminders([remind], { now: new Date(2026, 11, 21, 12, 0) });
check('提醒生成且不超过配额',
  reminders.length > 0 && reminders.length <= CUSTOM_EVENT_REMINDER_MAX_COUNT);
check('四类提醒配额合计不超过 iOS 64',
  CLASS_REMINDER_MAX_COUNT + DND_REMINDER_MAX_COUNT + CANVAS_REMINDER_MAX_COUNT +
    CUSTOM_EVENT_REMINDER_MAX_COUNT <= 64,
  `${CLASS_REMINDER_MAX_COUNT}+${DND_REMINDER_MAX_COUNT}+${CANVAS_REMINDER_MAX_COUNT}+${CUSTOM_EVENT_REMINDER_MAX_COUNT}`);

// 班车叠加：2026-12-21 周一
const deps = departuresForDate(new Date(2026, 11, 21));
check('班车当日班次非空且按时间排序',
  deps.length > 50 && deps.every((d, i) => i === 0 || deps[i - 1].minutes <= d.minutes));
check('含 DZ1 学校→封浜 6:50',
  deps.some((d) => d.lineId === 'dz1' && d.time === '6:50'));
check('已删除的大润发线不在叠加数据中', !deps.some((d) => d.lineName.includes('大润发')));

const pin: PinnedShuttle = {
  lineId: 'dz1', lineName: '嘉定 DZ1（封浜短驳）', directionLabel: '学校 → 封浜',
  from: '7 号楼候车点', time: '16:10', minutes: 970, date: '2026-12-21',
};
check('置顶未到时不过期', !isPinnedExpired(pin, new Date(2026, 11, 21, 15, 0)));
check('置顶到时过期自动取消', isPinnedExpired(pin, new Date(2026, 11, 21, 16, 10)));
const pinEvent = shuttlePinToEvent(pin);
check('置顶同步日程发车前15分钟', pinEvent.startTime === '15:55' && pinEvent.endTime === '16:10' && pinEvent.mode === 'time' && pinEvent.repeat === 'none');
check('置顶日程标题含线路方向', pinEvent.title.includes('嘉定 DZ1') && pinEvent.title.includes('学校 → 封浜'));
check('置顶日程 id 稳定可删', pinEvent.id === shuttlePinEventId(pin) && pinEvent.id.startsWith('shuttle-pin-'));

/* ---------- 接线 ---------- */
const schedule = readFileSync(resolve('src/views/ScheduleView.vue'), 'utf8');
check('课表页有添加日程入口与编辑器', schedule.includes('添加日程') && schedule.includes('custom-event-editor-modal'));
check('课表页无班车叠加开关/班次列表', !schedule.includes('叠加班车班次') && !schedule.includes('upcomingDepartures'));
const shuttleModal = readFileSync(resolve('src/components/campus/ShuttleModal.vue'), 'utf8');
check('独立班车页可选班置顶', shuttleModal.includes('pinShuttle') && shuttleModal.includes('置顶到课表'));
check('置顶卡片倒计时', schedule.includes('pinnedCountdown'));
const shuttle = readFileSync(resolve('src/services/shuttle.ts'), 'utf8');
check('班车服务无叠加开关残留', !shuttle.includes('OVERLAY_KEY'));
check('多置顶存储', shuttle.includes('shuttle_pinned_departures') && shuttle.includes('loadPinnedShuttles'));
check('课表页查看班车按钮', schedule.includes('查看班车'));

console.log(`\n自定义日程/班车置顶验证通过：${passed} 条断言`);
