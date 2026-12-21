import { ref } from 'vue';
import { StorageService } from './storage';

/**
 * 底部选项卡自定义开关（2026-12-21 Kou 要求）。
 * 除「设置」外每项可单独开关，默认全部开启，持久化保存、重启生效；
 * 设置常驻不可关，全部关掉也只剩设置可用。
 * 仅控制底部入口显隐：隐藏 Canvas 不影响其后台同步与截止提醒。
 */

export type ToggleableTabId = 'schedule' | 'grades' | 'canvas' | 'classrooms' | 'services';

export interface TabDefinition {
  id: ToggleableTabId;
  label: string;
  /** 路由页路径；空教室是弹窗动作，无路由。 */
  path: string | null;
}

export const TOGGLEABLE_TABS: TabDefinition[] = [
  { id: 'schedule', label: '课表', path: '/tabs/schedule' },
  { id: 'grades', label: '成绩', path: '/tabs/grades' },
  { id: 'canvas', label: 'Canvas', path: '/tabs/canvas' },
  { id: 'classrooms', label: '空教室', path: null },
  { id: 'services', label: '校园服务', path: '/tabs/services' },
];

export const SETTINGS_TAB_PATH = '/tabs/settings';

export type TabVisibility = Record<ToggleableTabId, boolean>;

export const TAB_VISIBILITY_KEY = 'tab_visibility';

export function defaultTabVisibility(): TabVisibility {
  return {
    schedule: true,
    grades: true,
    canvas: true,
    classrooms: true,
    services: true,
  };
}

/** 归一化持久化值：缺失/类型不对一律按开启，只有显式 false 才隐藏。 */
export function normalizeTabVisibility(raw: unknown): TabVisibility {
  const result = defaultTabVisibility();
  if (raw && typeof raw === 'object') {
    for (const tab of TOGGLEABLE_TABS) {
      if ((raw as Record<string, unknown>)[tab.id] === false) {
        result[tab.id] = false;
      }
    }
  }
  return result;
}

export function isTabVisible(visibility: TabVisibility, id: ToggleableTabId): boolean {
  return visibility[id] !== false;
}

/** 第一个仍可见的路由选项卡路径；全部隐藏时回退到设置。 */
export function firstVisibleTabPath(visibility: TabVisibility): string {
  for (const tab of TOGGLEABLE_TABS) {
    if (tab.path && isTabVisible(visibility, tab.id)) return tab.path;
  }
  return SETTINGS_TAB_PATH;
}

/**
 * 当前路径对应的选项卡被隐藏时应回退到的路径；
 * 路径可见、是设置页或不属于选项卡时返回 null（不干预）。
 */
export function resolveTabFallback(path: string, visibility: TabVisibility): string | null {
  const tab = TOGGLEABLE_TABS.find((t) => t.path === path);
  if (!tab || isTabVisible(visibility, tab.id)) return null;
  return firstVisibleTabPath(visibility);
}

/** 全局响应式状态：TabsPage 渲染与设置页开关共用同一份。 */
export const tabVisibilityState = ref<TabVisibility>(defaultTabVisibility());

let loadPromise: Promise<TabVisibility> | null = null;

/** 从持久化恢复（只读一次，后续走内存状态）。 */
export function loadTabVisibility(): Promise<TabVisibility> {
  if (!loadPromise) {
    loadPromise = StorageService.get<unknown>(TAB_VISIBILITY_KEY)
      .then((raw) => {
        tabVisibilityState.value = normalizeTabVisibility(raw);
        return tabVisibilityState.value;
      })
      .catch(() => tabVisibilityState.value);
  }
  return loadPromise;
}

export async function setTabVisible(id: ToggleableTabId, visible: boolean): Promise<void> {
  await loadTabVisibility();
  tabVisibilityState.value = { ...tabVisibilityState.value, [id]: visible };
  await StorageService.set(TAB_VISIBILITY_KEY, tabVisibilityState.value).catch(() => undefined);
}
