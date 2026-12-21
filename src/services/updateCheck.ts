/**
 * 应用内更新检查（E 块）。
 *
 * 仓库是私有的，应用内不能直接调 GitHub Releases API（需要鉴权 token，不能放进客户端）。
 * 因此更新信息走公开渠道：官网 https://tjloader.uesugikou.uk/version.json
 *（静态清单文件，由 CI 生成并部署到自托管站点，见 docs/version-deploy.md；
 * 仓库内不再保留副本，避免 Web 部署覆盖线上清单）。
 * 清单只含版本号/提交/发布时间与下载链接，不含任何凭证；请求不带 Cookie（HttpClient
 * 仅对 *.tongji.edu.cn 注入会话 Cookie），不做任何追踪。
 *
 * 通道由分发来源注入（VITE_UPDATE_CHANNEL，与 debug/release 功能开关解耦，
 * 见 src/config/appVersion.ts）：
 * - 预览通道（nightly，含其 release 变体）：比较构建时间（清单 preview.builtAt
 *   为该提交的提交时间；晚于本机构建时间即有更新，提交 SHA 相同则直接视为最新）。
 *   用构建时间而非 SHA 比较，避免清单滞后造成误报。
 * - 稳定通道（v* 标签版）：比较 semver（清单 stable.version 高于当前版本即有更新）。
 *   尚无稳定版发布时返回 no-stable，不报错、不打扰。
 *   清单可带 minVersion / mandatory 预留字段：低于 minVersion 时提示更醒目，
 *   但不阻断使用（现阶段无强制更新）。
 *
 * 检查失败（无网络、清单 404/格式错误、超时）一律返回 unavailable，静默处理，不弹窗报错。
 */
import { Preferences } from '@capacitor/preferences';
import { HttpClient } from './http';
import {
  APP_BUILD_TIME_MS,
  APP_CHANNEL,
  APP_COMMIT_SHA,
  APP_VERSION,
} from '@/config/appVersion';
import { logger } from './logger';

export const UPDATE_MANIFEST_URL = 'https://tjloader.uesugikou.uk/version.json';

/** 清单中稳定通道的记录。 */
export interface StableReleaseInfo {
  version: string;
  tag: string;
  publishedAt: string;
  url: string;
  notes?: string;
  /** 预留：建议的最低可用版本。低于它时提示更醒目，但不阻断使用。 */
  minVersion?: string;
  /** 预留：是否强制更新。现阶段恒为 false / 缺省，App 不据此阻断。 */
  mandatory?: boolean;
}

/** 清单中预览通道（nightly）的记录。 */
export interface PreviewReleaseInfo {
  commit: string;
  shortCommit: string;
  builtAt: string;
  url: string;
}

export interface UpdateManifest {
  stable?: StableReleaseInfo | null;
  preview?: PreviewReleaseInfo | null;
}

export type UpdateCheckStatus = 'available' | 'up-to-date' | 'unavailable' | 'no-stable';

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  /** 当前构建所属通道。 */
  channel: 'preview' | 'stable';
  /** 当前版本（稳定通道）或当前构建提交（预览通道），展示用。 */
  current: string;
  /** 有更新时为最新版本/提交，展示用。 */
  latest?: string;
  /** 有更新时为下载页链接（自托管 downloads 目录，用外部浏览器打开）。 */
  url?: string;
  /** 有更新时为发布说明（稳定通道）。 */
  notes?: string;
  /** 稳定通道：当前版本低于清单 minVersion（提示更醒目，不阻断使用）。 */
  belowMinVersion?: boolean;
  /** 稳定通道：清单 mandatory 预留字段透传（现阶段不阻断使用）。 */
  mandatory?: boolean;
}

const LAST_AUTO_CHECK_KEY = 'tjloader_update_last_auto_check';
export const UPDATE_CHANNEL_PREF_KEY = 'update_channel_pref';

export type UpdateChannelPref = 'stable' | 'preview';

/** 用户选择的更新渠道；未选时跟随构建通道。 */
export async function getUpdateChannelPref(): Promise<UpdateChannelPref> {
  try {
    const { value } = await Preferences.get({ key: UPDATE_CHANNEL_PREF_KEY });
    if (value === 'stable' || value === 'preview') return value;
  } catch { /* 忽略 */ }
  return APP_CHANNEL;
}

export async function setUpdateChannelPref(channel: UpdateChannelPref): Promise<void> {
  await Preferences.set({ key: UPDATE_CHANNEL_PREF_KEY, value: channel });
}
const AUTO_CHECK_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** 预览通道比较容差：清单构建时间晚于本机构建时间超过 60 秒才算有更新。 */
const PREVIEW_UPDATE_TOLERANCE_MS = 60 * 1000;

/**
 * 比较两个 semver（仅比较数字段，如 0.1.0、1.2.3；非数字段按 0 处理）。
 * 返回 1（a > b）、0（相等）、-1（a < b）。
 */
export function compareSemver(a: string, b: string): number {
  const pa = a
    .trim()
    .replace(/^v/, '')
    .split('.')
    .map((x) => parseInt(x, 10) || 0);
  const pb = b
    .trim()
    .replace(/^v/, '')
    .split('.')
    .map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** 校验并规整清单原始数据；格式不对返回 null。 */
export function parseUpdateManifest(raw: unknown): UpdateManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const manifest: UpdateManifest = {};

  const stable = obj.stable as Record<string, unknown> | null | undefined;
  if (stable && typeof stable === 'object') {
    if (typeof stable.version === 'string' && typeof stable.url === 'string') {
      manifest.stable = {
        version: stable.version,
        tag: typeof stable.tag === 'string' ? stable.tag : `v${stable.version}`,
        publishedAt: typeof stable.publishedAt === 'string' ? stable.publishedAt : '',
        url: stable.url,
        notes: typeof stable.notes === 'string' ? stable.notes : undefined,
        minVersion: typeof stable.minVersion === 'string' ? stable.minVersion : undefined,
        mandatory: typeof stable.mandatory === 'boolean' ? stable.mandatory : undefined,
      };
    }
  }

  const preview = obj.preview as Record<string, unknown> | null | undefined;
  if (preview && typeof preview === 'object') {
    if (typeof preview.commit === 'string' && typeof preview.builtAt === 'string') {
      manifest.preview = {
        commit: preview.commit,
        shortCommit:
          typeof preview.shortCommit === 'string'
            ? preview.shortCommit
            : preview.commit.slice(0, 7),
        builtAt: preview.builtAt,
        url: typeof preview.url === 'string' ? preview.url : '',
      };
    }
  }

  // 两个通道都缺有效记录时视为无效清单。
  if (!manifest.stable && !manifest.preview) return null;
  return manifest;
}

/**
 * 预览通道：清单构建时间晚于本机构建时间（超容差）即有更新。
 * 清单提交与本机提交相同（同一 nightly 被两个工作流先后部署、builtAt 口径
 * 漂移等情形）时直接视为最新，避免对自己这一版反复提示更新。
 */
export function isPreviewUpdateAvailable(
  preview: PreviewReleaseInfo,
  appBuildTimeMs: number,
  appCommitSha?: string
): boolean {
  if (appCommitSha && appCommitSha !== 'dev' && preview.commit === appCommitSha) return false;
  const builtAtMs = Date.parse(preview.builtAt);
  if (!Number.isFinite(builtAtMs) || appBuildTimeMs <= 0) return false;
  return builtAtMs - appBuildTimeMs > PREVIEW_UPDATE_TOLERANCE_MS;
}

/** 稳定通道：清单版本高于当前版本即有更新。 */
export function isStableUpdateAvailable(stable: StableReleaseInfo, appVersion: string): boolean {
  return compareSemver(stable.version, appVersion) > 0;
}

/** 稳定通道：当前版本是否低于清单预留的 minVersion（仅提示，不阻断）。 */
export function isBelowMinVersion(stable: StableReleaseInfo, appVersion: string): boolean {
  if (!stable.minVersion) return false;
  return compareSemver(appVersion, stable.minVersion) < 0;
}

export class UpdateCheckService {
  /** 拉取并解析更新清单；失败返回 null（调用方静默处理）。 */
  static async fetchManifest(url: string = UPDATE_MANIFEST_URL): Promise<UpdateManifest | null> {
    try {
      // 时间戳参数兜底绕开中间层缓存（服务端另有 Cache-Control: no-cache）。
      const sep = url.includes('?') ? '&' : '?';
      const res = await HttpClient.request<unknown>(`${url}${sep}t=${Date.now()}`, {
        timeout: 10000,
      });
      if (res.status < 200 || res.status >= 300) {
        logger.info(`[更新] 清单请求返回 HTTP ${res.status}，本次跳过更新检查`);
        return null;
      }
      const manifest = parseUpdateManifest(res.data);
      if (!manifest) {
        logger.info('[更新] 清单格式无效，本次跳过更新检查');
        return null;
      }
      return manifest;
    } catch (err) {
      logger.info(
        `[更新] 清单拉取失败，本次跳过更新检查：${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  }

  /** 按当前构建通道检查更新；失败返回 unavailable。 */
  static async checkForUpdate(
    manifestUrl: string = UPDATE_MANIFEST_URL
  ): Promise<UpdateCheckResult> {
    const channel = await getUpdateChannelPref();
    if (channel === 'preview') {
      const manifest = await this.fetchManifest(manifestUrl);
      const current = APP_BUILD_TIME_MS
        ? new Date(APP_BUILD_TIME_MS).toISOString().slice(0, 10)
        : '未知';
      if (!manifest) {
        return { status: 'unavailable', channel, current };
      }
      if (!manifest.preview) {
        return { status: 'unavailable', channel, current };
      }
      if (isPreviewUpdateAvailable(manifest.preview, APP_BUILD_TIME_MS, APP_COMMIT_SHA)) {
        return {
          status: 'available',
          channel,
          current,
          latest: `${manifest.preview.shortCommit}（${manifest.preview.builtAt.slice(0, 10)}）`,
          url: manifest.preview.url || undefined,
        };
      }
      return { status: 'up-to-date', channel, current };
    }

    // 稳定通道
    const manifest = await this.fetchManifest(manifestUrl);
    if (!manifest) {
      return { status: 'unavailable', channel, current: APP_VERSION };
    }
    if (!manifest.stable) {
      return { status: 'no-stable', channel, current: APP_VERSION };
    }
    const belowMinVersion = isBelowMinVersion(manifest.stable, APP_VERSION);
    if (isStableUpdateAvailable(manifest.stable, APP_VERSION)) {
      return {
        status: 'available',
        channel,
        current: APP_VERSION,
        latest: manifest.stable.version,
        url: manifest.stable.url,
        notes: manifest.stable.notes,
        belowMinVersion,
        mandatory: manifest.stable.mandatory === true,
      };
    }
    // 已是最新但仍低于 minVersion（清单配置不一致时）：透传标记供界面提示，不阻断。
    return { status: 'up-to-date', channel, current: APP_VERSION, belowMinVersion };
  }

  /** 自动检查是否到期（每天最多一次）；到期返回 true。 */
  static async shouldAutoCheck(): Promise<boolean> {
    try {
      const { value } = await Preferences.get({ key: LAST_AUTO_CHECK_KEY });
      if (!value) return true;
      const last = Number(value);
      if (!Number.isFinite(last)) return true;
      return Date.now() - last >= AUTO_CHECK_MIN_INTERVAL_MS;
    } catch {
      return true;
    }
  }

  /** 记录一次自动检查的时间戳（无论结果如何都记，避免失败时反复重试）。 */
  static async markAutoChecked(): Promise<void> {
    try {
      await Preferences.set({ key: LAST_AUTO_CHECK_KEY, value: String(Date.now()) });
    } catch {
      // 忽略持久化失败
    }
  }
}
