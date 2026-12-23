import { ref } from 'vue';
import { StorageService } from './storage';

/**
 * 底部选项卡自定义开关与排序（2026-12-21 Kou 要求）。
 * 除「设置」外每项可单独开关并调整顺序，默认全部开启、默认顺序；
 * 设置固定最后不可移动/不可关，全部关掉也只剩设置可用。
 * 仅控制底部入口显隐与顺序：隐藏 Canvas 不影响其后台同步与截止提醒。
 */

export type ToggleableTabId = 'schedule' | 'grades' | 'canvas' | 'classrooms' | 'services';

export interface TabDefinition {
  id: ToggleableTabId;
  label: string;
  /** 路由页路径。 */
  path: string;
}

export const TOGGLEABLE_TABS: TabDefinition[] = [
  { id: 'schedule', label: '课表', path: '/tabs/schedule' },
  { id: 'grades', label: '成绩', path: '/tabs/grades' },
  { id: 'canvas', label: 'Canvas', path: '/tabs/canvas' },
  { id: 'classrooms', label: '空教室', path: '/tabs/classrooms' },
  { id: 'services', label: '校园服务', path: '/tabs/services' },
];

export const SETTINGS_TAB_PATH = '/tabs/settings';

export type TabVisibility = Record<ToggleableTabId, boolean>;
export type TabOrder = ToggleableTabId[];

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

export function defaultTabOrder(): TabOrder {
  return TOGGLEABLE_TABS.map((t) => t.id);
}

function isToggleableTabId(value: unknown): value is ToggleableTabId {
  return TOGGLEABLE_TABS.some((t) => t.id === value);
}

/**
 * 归一化持久化值：兼容旧格式（扁平开关对象，无顺序）
 * 与新格式 { visibility, order }。缺失/类型不对按开启，
 * 只有显式 false 才隐藏。
 */
export function normalizeTabVisibility(raw: unknown): TabVisibility {
  const result = defaultTabVisibility();
  if (raw && typeof raw === 'object') {
    const nested = (raw as Record<string, unknown>).visibility;
    const source =
      nested && typeof nested === 'object'
        ? (nested as Record<string, unknown>)
        : (raw as Record<string, unknown>);
    for (const tab of TOGGLEABLE_TABS) {
      if (source[tab.id] === false) {
        result[tab.id] = false;
      }
    }
  }
  return result;
}

/**
 * 归一化顺序：只保留合法且不重复的 id，缺失项按默认顺序补在末尾；
 * 无顺序（旧数据）即默认顺序。
 */
export function normalizeTabOrder(raw: unknown): TabOrder {
  const order: TabOrder = [];
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>).order
      : raw;
  if (Array.isArray(source)) {
    for (const item of source) {
      if (isToggleableTabId(item) && !order.includes(item)) {
        order.push(item);
      }
    }
  }
  for (const id of defaultTabOrder()) {
    if (!order.includes(id)) order.push(id);
  }
  return order;
}

/** 按顺序排列的选项卡定义（设置不在内，固定最后单独渲染）。 */
export function orderedTabs(order: TabOrder): TabDefinition[] {
  return normalizeTabOrder(order).map(
    (id) => TOGGLEABLE_TABS.find((t) => t.id === id) as TabDefinition,
  );
}

/** 上移/下移一位；已在端点或 id 不合法时原样返回（新数组）。 */
export function moveTabInOrder(
  order: TabOrder,
  id: ToggleableTabId,
  direction: -1 | 1,
): TabOrder {
  const next = normalizeTabOrder(order);
  const index = next.indexOf(id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function isTabVisible(visibility: TabVisibility, id: ToggleableTabId): boolean {
  return visibility[id] !== false;
}

/** 第一个仍可见的路由选项卡路径（按排序）；全部隐藏时回退到设置。 */
export function firstVisibleTabPath(
  visibility: TabVisibility,
  order: TabOrder = defaultTabOrder(),
): string {
  for (const tab of orderedTabs(order)) {
    if (tab.path && isTabVisible(visibility, tab.id)) return tab.path;
  }
  return SETTINGS_TAB_PATH;
}

/**
 * 当前路径对应的选项卡被隐藏时应回退到的路径；
 * 路径可见、是设置页或不属于选项卡时返回 null（不干预）。
 */
export function resolveTabFallback(
  path: string,
  visibility: TabVisibility,
  order: TabOrder = defaultTabOrder(),
): string | null {
  const tab = TOGGLEABLE_TABS.find((t) => t.path === path);
  if (!tab || isTabVisible(visibility, tab.id)) return null;
  // 校园服务承载教务查询/班车等子页：选项卡隐藏时仍允许从设置页入口直达，
  // 避免入口丢失导致整页打不开（2026-12-21 Kou 真机）。
  if (tab.id === 'services') return null;
  return firstVisibleTabPath(visibility, order);
}

/** 全局响应式状态：TabsPage 渲染与设置页开关/排序共用同一份。 */
export const tabVisibilityState = ref<TabVisibility>(defaultTabVisibility());
export const tabOrderState = ref<TabOrder>(defaultTabOrder());

let loadPromise: Promise<TabVisibility> | null = null;

/** 从持久化恢复开关与顺序（只读一次，后续走内存状态）。 */
export function loadTabVisibility(): Promise<TabVisibility> {
  if (!loadPromise) {
    loadPromise = StorageService.get<unknown>(TAB_VISIBILITY_KEY)
      .then((raw) => {
        tabVisibilityState.value = normalizeTabVisibility(raw);
        tabOrderState.value = normalizeTabOrder(raw);
      })
      .catch(() => undefined);
  }
  // 必须返回当前内存状态：setTabVisible 会替换状态对象，
  // 若返回首次加载的旧对象，关→开后路由守卫仍按旧值回退（2026-12-23 真机）。
  return loadPromise.then(() => tabVisibilityState.value);
}

/** 当前偏好的持久化形态（退出登录保留时也用它）。 */
export function tabPreferencesSnapshot(): { visibility: TabVisibility; order: TabOrder } {
  return { visibility: tabVisibilityState.value, order: tabOrderState.value };
}

async function persistTabPreferences(): Promise<void> {
  await StorageService.set(TAB_VISIBILITY_KEY, tabPreferencesSnapshot()).catch(
    () => undefined,
  );
}

export async function setTabVisible(id: ToggleableTabId, visible: boolean): Promise<void> {
  await loadTabVisibility();
  tabVisibilityState.value = { ...tabVisibilityState.value, [id]: visible };
  await persistTabPreferences();
}

export async function moveTab(id: ToggleableTabId, direction: -1 | 1): Promise<void> {
  await loadTabVisibility();
  tabOrderState.value = moveTabInOrder(tabOrderState.value, id, direction);
  await persistTabPreferences();
}
