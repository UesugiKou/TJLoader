/**
 * 构建类型配置（debug / release）。
 *
 * 构建时由 Vite 环境变量 VITE_APP_BUILD_TYPE 决定：
 * - debug：详细日志（统一日志，不按模块分），运行时日志级别 info 及以上，允许调试性设置。
 * - release（默认）：仅运行功能，不输出调试日志，不提供调试性设置。
 *
 * CI 中 APK 与 IPA 各构建两个版本：debug 版与无后缀的 release 版。
 * 本地 `npm run build` 不设该变量时按 release 处理。
 */
export type AppBuildType = 'debug' | 'release';

export const APP_BUILD_TYPE: AppBuildType =
  import.meta.env.VITE_APP_BUILD_TYPE === 'debug' ? 'debug' : 'release';

/** 是否为 debug 构建（详细日志 + 调试性设置）。 */
export const isDebugBuild: boolean = APP_BUILD_TYPE === 'debug';

/** 运行时最低日志级别：debug 构建为 info，release 构建为 warn。 */
export const MIN_LOG_LEVEL: 'info' | 'warn' = isDebugBuild ? 'info' : 'warn';
