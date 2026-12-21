import { ref } from 'vue';
import { StorageService } from './storage';

/**
 * 外观主题（2026-12-21 Kou 拍板）：自动 / 浅色 / 深色三选项，默认自动。
 * 自动时跟随系统 prefers-color-scheme 并监听变化；手动时固定。
 * 生效方式：解析出实际深浅后在 <html> 上切换 tj-theme-dark 类
 * （src/theme/variables.css 的深色变量挂在此类下），同时给 <body>
 * 切换 Ionic 官方 dark.class 调色板的 ion-palette-dark 类，
 * 两处同开同关，全应用（含弹窗/选项卡）一致。
 * 持久化走 Preferences（theme_mode）；另镜像一份到 localStorage，
 * 供启动时同步读取、先于首帧应用，避免深色用户闪白。
 */

export type ThemeMode = 'auto' | 'light' | 'dark';
export type EffectiveTheme = 'light' | 'dark';

export const THEME_MODE_KEY = 'theme_mode';
const THEME_MODE_MIRROR_KEY = 'tjloader_theme_mode';

export const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

/** 归一化持久化值：只有显式 light/dark 才固定，其余（含缺失）按自动。 */
export function normalizeThemeMode(raw: unknown): ThemeMode {
  return raw === 'light' || raw === 'dark' ? raw : 'auto';
}

/** 由模式 + 系统深浅解析实际生效主题。 */
export function resolveEffectiveTheme(mode: ThemeMode, systemDark: boolean): EffectiveTheme {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

/** 全局响应式状态：设置页分段控件与实际生效主题共用同一份。 */
export const themeModeState = ref<ThemeMode>('auto');
export const effectiveThemeState = ref<EffectiveTheme>('light');

let mediaQuery: MediaQueryList | null = null;
let listening = false;

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}

/** 把实际主题应用到 DOM 与状态栏（无 DOM 环境时只更新状态）。 */
export function applyEffectiveTheme(effective: EffectiveTheme): void {
  effectiveThemeState.value = effective;
  if (typeof document === 'undefined') return;
  const dark = effective === 'dark';
  document.documentElement.classList.toggle('tj-theme-dark', dark);
  document.body?.classList.toggle('ion-palette-dark', dark);
  document.documentElement.style.colorScheme = effective;
  // 状态栏跟随实际主题（手动深色时系统浅色也不冲突）。
  void import('./native')
    .then(({ NativeService }) => NativeService.updateStatusBarStyle(dark))
    .catch(() => undefined);
}

function applyCurrentMode(): void {
  applyEffectiveTheme(resolveEffectiveTheme(themeModeState.value, systemPrefersDark()));
}

function ensureSystemListener(): void {
  if (listening || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return;
  }
  mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  mediaQuery.addEventListener('change', () => {
    // 仅自动模式跟随系统变化；手动模式不受影响。
    if (themeModeState.value === 'auto') applyCurrentMode();
  });
  listening = true;
}

function readMirror(): ThemeMode {
  try {
    return normalizeThemeMode(
      typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_MODE_MIRROR_KEY) : null,
    );
  } catch {
    return 'auto';
  }
}

function writeMirror(mode: ThemeMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_MODE_MIRROR_KEY, mode);
    }
  } catch {
    /* 镜像失败不阻断，Preferences 仍是数据源 */
  }
}

/**
 * 启动初始化（main.ts 挂载前调用）：先用 localStorage 镜像同步应用，
 * 再异步读 Preferences 校准（两处不一致时以 Preferences 为准并回写镜像）。
 */
export function initTheme(): void {
  themeModeState.value = readMirror();
  applyCurrentMode();
  ensureSystemListener();
  void StorageService.get<unknown>(THEME_MODE_KEY)
    .then((raw) => {
      const mode = normalizeThemeMode(raw);
      if (mode !== themeModeState.value) {
        themeModeState.value = mode;
        writeMirror(mode);
        applyCurrentMode();
      }
    })
    .catch(() => undefined);
}

/** 切换主题模式：即时生效并持久化，重启保持。 */
export async function setThemeMode(mode: ThemeMode): Promise<void> {
  themeModeState.value = normalizeThemeMode(mode);
  applyCurrentMode();
  ensureSystemListener();
  writeMirror(themeModeState.value);
  await StorageService.set(THEME_MODE_KEY, themeModeState.value).catch(() => undefined);
}

/** 当前偏好快照（退出登录保留界面偏好时用）。 */
export function themeModeSnapshot(): ThemeMode {
  return themeModeState.value;
}
