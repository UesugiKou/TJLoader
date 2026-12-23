/**
 * 设置页落地验证（2026-12-21 Kou 拍板四项）。
 * 纯逻辑离线测试：主题归一化/解析、缓存清除白名单范围 + 双处接线检查。
 * 用法：npm run test:settings
 */
import {
  THEME_OPTIONS,
  normalizeThemeMode,
  resolveEffectiveTheme,
} from '../src/services/theme';
import { CACHE_MODULES, CACHE_THROTTLE_KEYS, allCacheKeys } from '../src/services/dataCache';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let passed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (!cond) throw new Error(`断言失败：${name}${detail ? `（${detail}）` : ''}`);
  passed += 1;
  console.log(`  ✅ ${name}`);
}
const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

/* ---------- 主题 ---------- */
check('三选项自动/浅色/深色', THEME_OPTIONS.map((o) => o.value).join(',') === 'auto,light,dark');
check('默认自动（缺失）', normalizeThemeMode(null) === 'auto');
check('非法值归一自动', normalizeThemeMode('blue') === 'auto' && normalizeThemeMode(1) === 'auto');
check('显式浅/深保留', normalizeThemeMode('light') === 'light' && normalizeThemeMode('dark') === 'dark');
check('自动跟随系统深', resolveEffectiveTheme('auto', true) === 'dark');
check('自动跟随系统浅', resolveEffectiveTheme('auto', false) === 'light');
check('手动深色不随系统浅', resolveEffectiveTheme('dark', false) === 'dark');
check('手动浅色不随系统深', resolveEffectiveTheme('light', true) === 'light');

/* ---------- 缓存清除白名单 ---------- */
const keys = allCacheKeys();
check('缓存模块齐全', CACHE_MODULES.map((m) => m.id).join(',') === 'schedule,exams,grades,classrooms,election,canvas');
for (const k of [
  'cached_courses', 'cached_exams', 'cached_grades', 'cached_classrooms', 'canvas_snapshot',
  'cached_courses_updated_at', 'canvas_sync_last_success_at', ...CACHE_THROTTLE_KEYS,
]) {
  check(`清除含 ${k}`, keys.includes(k));
}
for (const k of [
  // 凭据/会话/资料
  'auth_login_credentials', 'auth_cookies', 'auth_token', 'user_profile',
  // 偏好
  'tab_visibility', 'theme_mode', 'canvas_reminder_enabled',
  'calendar_sync_use_dedicated', 'calendar_sync_course_calendar_title',
  'calendar_sync_exam_calendar_title', 'calendar_sync_excluded_course_keys',
  'calendar_sync_record', 'tjloader_log_recording_enabled',
]) {
  check(`清除不含 ${k}`, !keys.includes(k));
}
check('白名单无重复键', new Set(keys).size === keys.length);

/* ---------- 接线 ---------- */
const settings = read('src/views/SettingsView.vue');
const schedule = read('src/views/ScheduleView.vue');
const main = read('src/main.ts');
const variables = read('src/theme/variables.css');
const auth = read('src/stores/auth.ts');

check('设置页通知与提醒组三开关', ['课前提醒', '上课勿扰提醒', 'Canvas 截止提醒'].every((t) => settings.includes(t)));
check('设置页同步与数据组（日历偏好+清除缓存）',
  settings.includes('写入专用日历') && settings.includes('课程日历名称') && settings.includes('清除缓存'));
check('清除缓存二次确认', settings.includes('alertController.create') && settings.includes('confirmClearCache'));
check('设置页外观三选项分段', settings.includes('THEME_OPTIONS') && settings.includes('onThemeModeChange'));
check('两处共用 reminderControl',
  settings.includes("from '@/services/reminderControl'") &&
  schedule.includes("from '@/services/reminderControl'"));
check('导出弹窗保留提醒快捷入口', schedule.includes('课前提醒（本地通知）') && schedule.includes('上课勿扰提醒'));
check('导出弹窗保留日历偏好', schedule.includes('写入专用日历') && schedule.includes('课程日历名称'));
check('两处同一状态源（服务层读写）',
  settings.includes('CalendarSyncService.getCalendarTitles') &&
  schedule.includes('CalendarSyncService.getCalendarTitles') &&
  settings.includes('ReminderService.getEnabled'));
check('设置页进入时重读偏好', settings.includes('onIonViewWillEnter'));
check('main 用 dark.class 并先于挂载初始化主题',
  main.includes('dark.class.css') && !main.includes('dark.system.css') &&
  main.indexOf('initTheme()') < main.indexOf('createApp(App)'));
check('深色变量挂 tj-theme-dark 类', variables.includes(':root.tj-theme-dark'));
check('深色变量不再直接跟随媒体查询', !variables.includes('@media (prefers-color-scheme: dark)'));
check('登出保留主题偏好', auth.includes('themeModeSnapshot'));

/* ---------- 特别鸣谢 / 开源与版本位置（2026-12-23） ---------- */
check('特别鸣谢分组含包子曰二级菜单与二维码',
  settings.includes('特别鸣谢') && settings.includes('baoziMenuOpen') &&
  settings.includes('baoziyue-qr') && settings.includes('重新开启关注提示'));
check('包子曰开关只在特别鸣谢出现一次',
  settings.split('onBaoziHintToggle').length - 1 === 2);
check('开源与版本为同款折叠卡片且在检查更新/特别鸣谢之后',
  settings.includes('<ion-card-title>开源与版本</ion-card-title>') &&
  settings.indexOf('开源与版本') > settings.indexOf('特别鸣谢') &&
  settings.indexOf('特别鸣谢') > settings.indexOf('检查更新'));

check('设置校历开关与位置', settings.includes('显示校历') && settings.includes('校历位置') && settings.includes('setCalendarCardPrefs'));

console.log(`\n设置页落地验证通过：${passed} 条断言`);
