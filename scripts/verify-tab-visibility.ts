/**
 * 底部选项卡自定义开关与排序验证（2026-12-21）。
 * 纯逻辑离线测试：开关/顺序归一化、旧数据兼容、回退路由 + 接线检查。
 * 用法：npm run test:tabs
 */
import {
  TOGGLEABLE_TABS,
  SETTINGS_TAB_PATH,
  defaultTabVisibility,
  normalizeTabVisibility,
  defaultTabOrder,
  normalizeTabOrder,
  orderedTabs,
  moveTabInOrder,
  isTabVisible,
  firstVisibleTabPath,
  resolveTabFallback,
  loadTabVisibility,
  setTabVisible,
} from '../src/services/tabVisibility';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let passed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (!cond) throw new Error(`断言失败：${name}${detail ? `（${detail}）` : ''}`);
  passed += 1;
  console.log(`  ✅ ${name}`);
}

/* ---------- 定义 ---------- */
check('可开关项为 5 个', TOGGLEABLE_TABS.length === 5);
check(
  '顺序为课表/成绩/Canvas/空教室/校园服务',
  TOGGLEABLE_TABS.map((t) => t.id).join(',') === 'schedule,grades,canvas,classrooms,services'
);
check('设置不在可开关列表', !TOGGLEABLE_TABS.some((t) => t.path === SETTINGS_TAB_PATH));
check('空教室是路由页', TOGGLEABLE_TABS.find((t) => t.id === 'classrooms')?.path === '/tabs/classrooms');

/* ---------- 默认与归一化 ---------- */
const defaults = defaultTabVisibility();
check('默认全部开启', TOGGLEABLE_TABS.every((t) => defaults[t.id] === true));
check('无持久化值按全部开启', TOGGLEABLE_TABS.every((t) => normalizeTabVisibility(null)[t.id]));
check('非对象持久化值按全部开启', TOGGLEABLE_TABS.every((t) => normalizeTabVisibility('x')[t.id]));
const partial = normalizeTabVisibility({ canvas: false, grades: 'no', unknown: false });
check('显式 false 才隐藏', partial.canvas === false && isTabVisible(partial, 'canvas') === false);
check('非布尔值不隐藏', partial.grades === true);
check('未知键忽略', !('unknown' in partial));
check('未记录项保持开启', partial.schedule && partial.classrooms && partial.services);

/* ---------- 排序 ---------- */
check('默认顺序', defaultTabOrder().join(',') === 'schedule,grades,canvas,classrooms,services');
check('旧数据无顺序按默认', normalizeTabOrder({ canvas: false }).join(',') === defaultTabOrder().join(','));
check('无持久化顺序按默认', normalizeTabOrder(null).join(',') === defaultTabOrder().join(','));
check(
  '新格式顺序归一化',
  normalizeTabOrder({ visibility: {}, order: ['canvas', 'schedule'] }).join(',') ===
    'canvas,schedule,grades,classrooms,services'
);
check(
  '顺序去重与非法项剔除',
  normalizeTabOrder(['grades', 'grades', 'settings', 42, 'canvas']).join(',') ===
    'grades,canvas,schedule,classrooms,services'
);
check(
  'orderedTabs 按序',
  orderedTabs(['services', 'canvas', 'schedule', 'grades', 'classrooms'])
    .map((t) => t.id).join(',') === 'services,canvas,schedule,grades,classrooms'
);
check(
  '上移一位',
  moveTabInOrder(defaultTabOrder(), 'canvas', -1).join(',') ===
    'schedule,canvas,grades,classrooms,services'
);
check(
  '下移一位',
  moveTabInOrder(defaultTabOrder(), 'schedule', 1).join(',') ===
    'grades,schedule,canvas,classrooms,services'
);
check('首项上移不动', moveTabInOrder(defaultTabOrder(), 'schedule', -1).join(',') === defaultTabOrder().join(','));
check('末项下移不动', moveTabInOrder(defaultTabOrder(), 'services', 1).join(',') === defaultTabOrder().join(','));
check(
  '新格式开关归一化',
  normalizeTabVisibility({ visibility: { grades: false }, order: ['grades'] }).grades === false
);
check(
  '排序后第一个可见项',
  firstVisibleTabPath(defaults, ['canvas', 'schedule', 'grades', 'classrooms', 'services']) ===
    '/tabs/canvas'
);
check(
  '排序后首项隐藏落到次项',
  firstVisibleTabPath({ ...defaults, canvas: false }, ['canvas', 'services', 'schedule', 'grades', 'classrooms']) ===
    '/tabs/services'
);
check(
  '回退按排序',
  resolveTabFallback('/tabs/schedule', { ...defaults, schedule: false }, ['schedule', 'canvas', 'grades', 'classrooms', 'services']) ===
    '/tabs/canvas'
);

/* ---------- 第一个可见项 ---------- */
check('全部开启落到课表', firstVisibleTabPath(defaults) === '/tabs/schedule');
check(
  '关课表落到成绩',
  firstVisibleTabPath({ ...defaults, schedule: false }) === '/tabs/grades'
);
check(
  '只剩空教室与校园服务按顺序落到空教室',
  firstVisibleTabPath({
    schedule: false, grades: false, canvas: false, classrooms: true, services: true,
  }) === '/tabs/classrooms'
);
check(
  '全部关掉回退设置',
  firstVisibleTabPath({
    schedule: false, grades: false, canvas: false, classrooms: false, services: false,
  }) === SETTINGS_TAB_PATH
);
check(
  '只剩空教室落到空教室',
  firstVisibleTabPath({
    schedule: false, grades: false, canvas: false, classrooms: true, services: false,
  }) === '/tabs/classrooms'
);

/* ---------- 回退路由 ---------- */
check('可见路径不回退', resolveTabFallback('/tabs/canvas', defaults) === null);
check(
  '隐藏路径回退第一个可见项',
  resolveTabFallback('/tabs/schedule', { ...defaults, schedule: false }) === '/tabs/grades'
);
check(
  '全部隐藏时回退设置',
  resolveTabFallback('/tabs/grades', {
    schedule: false, grades: false, canvas: false, classrooms: false, services: false,
  }) === SETTINGS_TAB_PATH
);
check('设置页永不回退', resolveTabFallback(SETTINGS_TAB_PATH, {
  schedule: false, grades: false, canvas: false, classrooms: false, services: false,
}) === null);
check('校园服务隐藏时仍可直达（设置页入口）', resolveTabFallback('/tabs/services', { ...defaults, services: false }) === null);
check('非选项卡路径不干预', resolveTabFallback('/guest', defaults) === null);
check('旧 catalog 路径不干预（由重定向处理）', resolveTabFallback('/tabs/catalog', defaults) === null);

/* ---------- 接线 ---------- */
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const tabsPage = read('src/views/TabsPage.vue');
// 回归（2026-12-21 真机）：tab-button 必须是 ion-tab-bar 静态直接子节点。
// IonTabBar.getTabs 只递归 children>1 的 vnode，<template v-for> 的单子
// Fragment 内的 tab-button 不会被注入 _getTabState，点击无响应
// （当时只有静态按钮能点）。
const tabBar = tabsPage.slice(
  tabsPage.indexOf('<ion-tab-bar'),
  tabsPage.indexOf('</ion-tab-bar>')
);
check('TabsPage 托盘内无 v-for（防 IonTabBar 注册不到按钮）', !tabBar.includes('v-for'));
for (const id of ['schedule', 'grades', 'canvas', 'classrooms', 'services', 'settings']) {
  check(`TabsPage 静态 tab-button ${id}`, tabBar.includes(`tab="${id}"`));
}
check(
  'TabsPage 开关用 v-if',
  ['schedule', 'grades', 'canvas', 'classrooms', 'services'].every((id) =>
    tabBar.includes(`v-if="tabVisibility.${id}"`)
  )
);
check(
  'TabsPage 排序用 flex order',
  tabBar.includes(":style=\"tabStyle('schedule')\"") &&
    tabBar.includes(':style="{ order: 99 }"') &&
    tabsPage.includes('tabOrderIndex')
);
check('TabsPage 当前项被关自动切换', tabsPage.includes('resolveTabFallback(route.path'));
check(
  '隐藏 Canvas 不停后台同步',
  tabsPage.includes('maybeCanvasAutoSync') && !tabsPage.includes('isTabVisible(tabVisibility.value, \'canvas\') &&')
);
const settings = read('src/views/SettingsView.vue');
check('设置页有自定义区', settings.includes('>外观与自定义</ion-card-title>'));
check('设置页按序逐项开关', settings.includes('v-for="(tab, index) in orderedTabList"'));
check('设置页上移下移', settings.includes("onTabMove(tab.id, -1)") && settings.includes("onTabMove(tab.id, 1)"));
check('设置页排序持久化', settings.includes('moveTab(id, direction)'));
check('设置页开关持久化', settings.includes('setTabVisible(id, visible)'));
const router = read('src/router/index.ts');
check('路由守卫回退隐藏项', router.includes('resolveTabFallback(to.path'));
check('入口按排序落到第一个可见项', router.includes('firstVisibleTabPath(tabVisibility, tabOrderState.value)'));
const auth = read('src/stores/auth.ts');
check('退出登录保留选项卡偏好', auth.includes('TAB_VISIBILITY_KEY'));

/* ---------- 关→开后守卫读新状态（2026-12-23 真机回归） ---------- */
await setTabVisible('grades', false);
check('关后守卫回退成绩页', resolveTabFallback('/tabs/grades', await loadTabVisibility()) !== null);
await setTabVisible('grades', true);
check('重开后守卫放行成绩页', resolveTabFallback('/tabs/grades', await loadTabVisibility()) === null);
await setTabVisible('classrooms', false);
await setTabVisible('classrooms', true);
check('重开后守卫放行空教室页', resolveTabFallback('/tabs/classrooms', await loadTabVisibility()) === null);
check('守卫读当前内存状态', router.includes('const tabVisibility = tabVisibilityState.value'));

console.log(`\n全部 ${passed} 条断言通过`);
