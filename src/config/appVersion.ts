/**
 * 应用版本信息（构建时注入，见 vite.config.ts 的 define）。
 *
 * - APP_VERSION：package.json 的 version（发版时由 scripts/bump-version.mjs 统一递增）。
 *   注入失效时兜底为明显占位 '0.0.0-dev'，避免冒充某个正式版。
 * - APP_COMMIT_SHA：构建时的 git 提交 SHA（CI 由 VITE_APP_COMMIT_SHA 传入；本地构建为 'dev'）。
 * - APP_BUILD_TIME_MS：构建时刻（毫秒时间戳），用于预览通道的更新比较
 *   （以构建时间而非 SHA 比较，避免清单文件滞后造成误报）。
 * - APP_CHANNEL：更新通道，由分发来源决定、与 debug/release 功能开关解耦：
 *   构建时注入 VITE_UPDATE_CHANNEL（CI：main 的 nightly 构建含 release 变体一律
 *   preview，v* 标签构建一律 stable）。未注入时回退到旧映射（debug→preview、
 *   release→stable），本地构建行为不变。见 docs/release-channels.md。
 */
import { APP_BUILD_TYPE, type AppBuildType } from './buildConfig';

declare const __APP_VERSION__: string;
declare const __APP_COMMIT_SHA__: string;
declare const __APP_BUILD_TIME__: string;

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '0.0.0-dev';

export const APP_COMMIT_SHA: string =
  typeof __APP_COMMIT_SHA__ !== 'undefined' && __APP_COMMIT_SHA__ ? __APP_COMMIT_SHA__ : 'dev';

export const APP_COMMIT_SHORT: string =
  APP_COMMIT_SHA === 'dev' ? 'dev' : APP_COMMIT_SHA.slice(0, 7);

export const APP_BUILD_TIME_MS: number =
  typeof __APP_BUILD_TIME__ !== 'undefined' && __APP_BUILD_TIME__
    ? Date.parse(__APP_BUILD_TIME__)
    : 0;

export type ReleaseChannel = 'preview' | 'stable';

/**
 * 解析更新通道：显式注入的 VITE_UPDATE_CHANNEL（'preview' / 'stable'）优先；
 * 未注入或取值无效时回退到构建类型映射（debug→preview，release→stable），
 * 与解耦前的行为一致，本地构建不受影响。
 */
export function resolveUpdateChannel(
  injected: string | undefined,
  buildType: AppBuildType
): ReleaseChannel {
  if (injected === 'preview' || injected === 'stable') return injected;
  return buildType === 'debug' ? 'preview' : 'stable';
}

/** 更新通道：由分发来源注入（VITE_UPDATE_CHANNEL），与构建类型解耦。 */
export const APP_CHANNEL: ReleaseChannel = resolveUpdateChannel(
  import.meta.env.VITE_UPDATE_CHANNEL as string | undefined,
  APP_BUILD_TYPE
);

export const APP_BUILD_TYPE_LABEL: Record<AppBuildType, string> = {
  debug: '预览版（Debug）',
  release: '正式版（Release）',
};

/** 设置页展示用，例如 "v0.1.0（51a5216）· 预览版"。 */
export const APP_DISPLAY_VERSION: string =
  `v${APP_VERSION}（${APP_COMMIT_SHORT}）· ${APP_BUILD_TYPE_LABEL[APP_BUILD_TYPE]}`;
