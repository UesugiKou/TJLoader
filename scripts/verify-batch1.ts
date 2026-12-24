/**
 * 功能大批第一批验证（2026-12-21）：日级同步、成绩新出、更新渠道、
 * 偏好备份、收藏置顶、校历倒计时。纯逻辑离线测试。
 * 用法：npm run test:batch1
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AUTO_SYNC_MIN_INTERVAL_MS } from '../src/services/autoSyncThrottle';
import { CANVAS_AUTO_SYNC_MIN_INTERVAL_MS } from '../src/services/canvas';
import { diffGrades, gradeChangeMessage } from '../src/services/gradeChange';
import {
  buildPrefsBackup,
  parsePrefsBackup,
  PREFS_BACKUP_KEYS,
} from '../src/services/prefsBackup';
import { sortFavoritesFirst } from '../src/services/favorites';
import { upcomingCalendarEvents, nextHolidayCountdown } from '../src/services/schoolCalendar';
import type { Grade } from '../src/types/campus';

let passed = 0;
function check(name: string, cond: boolean) {
  if (!cond) throw new Error(`断言失败：${name}`);
  passed += 1;
  console.log(`  ✅ ${name}`);
}
const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

check('全量自动同步日级', AUTO_SYNC_MIN_INTERVAL_MS === 24 * 60 * 60 * 1000);
check('Canvas 自动同步日级', CANVAS_AUTO_SYNC_MIN_INTERVAL_MS === 24 * 60 * 60 * 1000);

const g = (name: string, score: number | string, code = name): Grade =>
  ({
    id: code,
    name,
    code,
    credits: 2,
    score,
    point: 4,
    term: '2026-2027-1',
    type: '专业必修',
  }) as Grade;
check('首次同步不报', diffGrades([], [g('材料物理', 90)]).length === 0);
check('无变化不报', diffGrades([g('材料物理', 90)], [g('材料物理', 90)]).length === 0);
const changes = diffGrades(
  [g('材料物理', 90), g('材料化学', 80)],
  [g('材料物理', 92), g('材料化学', 80), g('太阳能材料', '优')],
);
check('新增+变更各一', changes.length === 2 && changes[0].kind === 'changed' && changes[1].kind === 'new');
check(
  '合并一条文案',
  gradeChangeMessage(changes).body.includes('材料物理 92') &&
    gradeChangeMessage(changes).title === '成绩更新',
);
check(
  '多门只列三门计数',
  gradeChangeMessage([1, 2, 3, 4, 5].map((i) => ({ name: `课${i}`, score: 90, kind: 'new' as const }))).body.includes('等 5 门'),
);

const backup = buildPrefsBackup({
  tab_visibility: { order: ['grades'] },
  theme_mode: 'dark',
  auth_login_credentials: 'secret',
  cached_grades: [1],
});
check('备份只含白名单', !('auth_login_credentials' in backup.prefs) && !('cached_grades' in backup.prefs));
check('备份含偏好', backup.prefs.theme_mode === 'dark');
const parsed = parsePrefsBackup(JSON.stringify(backup));
check('备份可解析往返', parsed?.theme_mode === 'dark');
check('非法备份拒绝', parsePrefsBackup('{"app":"x"}') === null && parsePrefsBackup('nope') === null);
check(
  '备份白名单不含凭据键',
  !PREFS_BACKUP_KEYS.some((k) => /credential|session|token|password/.test(k)),
);

check(
  '收藏排最前',
  sortFavoritesFirst(['a', 'b', 'c'], ['c'], (x) => x).join('') === 'cab',
);
check('无收藏顺序不变', sortFavoritesFirst(['a', 'b'], [], (x) => x).join('') === 'ab');

const items = upcomingCalendarEvents(new Date('2026-12-21T10:00:00'));
check('校历首项寒假', items[0].label === '寒假开始' && items[0].daysLeft === 26);
check('假期倒计时', nextHolidayCountdown(new Date('2026-12-21T10:00:00'))?.label === '寒假开始');
check('过期节点过滤', upcomingCalendarEvents(new Date('2027-08-01T10:00:00')).length === 0);

/* 接线 */
const tabs = read('src/views/TabsPage.vue');
check('同步成功不弹 toast', !tabs.includes('已同步 ${res.scheduleCount}'));
const settings = read('src/views/SettingsView.vue');
check('设置含成绩新出开关', settings.includes('成绩新出提醒'));
check('设置含更新渠道分段', settings.includes('updateChannelPref'));
check('设置含偏好备份', settings.includes('exportPrefs') && settings.includes('importPrefs'));
const gradesStore = read('src/stores/grades.ts');
check('成绩写入前比对通知', gradesStore.includes('notifyGradeChanges'));
const update = read('src/services/updateCheck.ts');
check('更新检查按偏好渠道', update.includes('getUpdateChannelPref()'));
const classrooms = read('src/views/ClassroomsView.vue');
check('空教室收藏接线', classrooms.includes('toggleFavoriteBuilding'));
/* 成绩页其他工具折叠 + 空教室缓存优先（2026-12-24） */
const gradesView = read('src/views/GradesView.vue');
check('成绩页其他工具默认折叠', gradesView.includes('其他工具') && gradesView.includes('const showOtherTools = ref(false)') && !gradesView.includes('academic-entry-card') && !gradesView.includes('gpa-collapse-card'));
check('其他工具含教务查询与 GPA 入口', gradesView.includes('showAcademic = true') && gradesView.includes('showGpaCalculator = !showGpaCalculator'));
const campusStore = read('src/stores/campusService.ts');
check('空教室任意年龄缓存秒开', campusStore.includes('任意年龄的按周缓存都先上屏') && !campusStore.includes('sameDay(hit.updatedAt'));
check('空教室预取下一周', campusStore.includes('prefetchNextWeek') && campusStore.includes('cacheOnly'));
const campusSync = read('src/services/campusSync.ts');
check('空教室分页并行', campusSync.includes('其余页并行（并发 4）') && campusSync.includes('const pageSize = 500'));
const library = read('src/components/campus/LibrarySpaceModal.vue');
check('图书馆置顶接线', library.includes('togglePinnedLibraryArea'));
const campus = read('src/views/CampusServicesView.vue');
check('校园服务校历卡', campus.includes('SchoolCalendarCard') && read('src/components/SchoolCalendarCard.vue').includes('upcomingCalendarEvents'));

/* toast 锚定 tab bar 上方，不挡底部选项卡（2026-12-24 真机） */
check('tab bar 有锚点 id', tabs.includes('<ion-tab-bar id="tj-tab-bar"'));
for (const rel of [
  'src/views/TabsPage.vue',
  'src/views/ScheduleView.vue',
  'src/views/CanvasView.vue',
  'src/views/SettingsView.vue',
  'src/views/CampusServicesView.vue',
  'src/components/campus/LibrarySpaceModal.vue',
  'src/components/campus/ShuttleModal.vue',
]) {
  const src = read(rel);
  const toasts = (src.match(/<ion-toast/g) ?? []).length;
  const anchored = (src.match(/position-anchor="tj-tab-bar"/g) ?? []).length;
  check(`toast 锚定 tab bar：${rel}`, toasts > 0 && anchored === toasts);
}

console.log(`\nbatch1 全部 ${passed} 条断言通过`);
