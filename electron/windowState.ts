/**
 * 窗口尺寸/位置记忆（纯函数校验，主进程负责读写 userData/window-state.json）。
 * 状态文件非敏感（只有窗口几何），明文 JSON 即可；损坏/越界一律回退默认。
 */

export interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}

export const DEFAULT_WINDOW_STATE: WindowState = { width: 1280, height: 800 };

const MIN_WIDTH = 960;
const MIN_HEIGHT = 600;
const MAX_DIMENSION = 10000;

/** 校验持久化的窗口状态：尺寸钳制到合理范围，位置须为有限数。 */
export function sanitizeWindowState(raw: unknown): WindowState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_WINDOW_STATE };
  }
  const obj = raw as Record<string, unknown>;
  const width =
    typeof obj.width === 'number' && Number.isFinite(obj.width)
      ? Math.min(MAX_DIMENSION, Math.max(MIN_WIDTH, Math.round(obj.width)))
      : DEFAULT_WINDOW_STATE.width;
  const height =
    typeof obj.height === 'number' && Number.isFinite(obj.height)
      ? Math.min(MAX_DIMENSION, Math.max(MIN_HEIGHT, Math.round(obj.height)))
      : DEFAULT_WINDOW_STATE.height;
  const state: WindowState = { width, height };
  if (typeof obj.x === 'number' && Number.isFinite(obj.x)) state.x = Math.round(obj.x);
  if (typeof obj.y === 'number' && Number.isFinite(obj.y)) state.y = Math.round(obj.y);
  if (obj.maximized === true) state.maximized = true;
  return state;
}
