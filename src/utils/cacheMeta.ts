/**
 * 缓存新鲜度标注（功能 3：缓存优先 + 更新时间标注）。
 *
 * 课表/成绩/考试页先显示本地缓存，顶部标注缓存的更新时间；
 * 超过 30 天未更新的缓存标“已过期”，提示用户下拉刷新。
 * 全部为纯函数，可单测（见 scripts/verify-features.ts）。
 */

/** 缓存过期阈值：超过 30 天未更新才标“已过期”（Kou 2026-12-16）。 */
export const CACHE_STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 缓存距今的文字描述。
 * - null → '暂无缓存数据'
 * - <60 秒 → '刚刚更新'
 * - <60 分钟 → 'X 分钟前更新'
 * - <24 小时 → 'X 小时前更新'
 * - 否则 → 'X 天前更新'
 */
export function formatCacheAge(updatedAt: number | null, now: Date = new Date()): string {
  if (updatedAt === null || updatedAt === undefined || !Number.isFinite(updatedAt)) {
    return '暂无缓存数据';
  }
  const diffMs = now.getTime() - updatedAt;
  if (diffMs < 0) return '刚刚更新';
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return '刚刚更新';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前更新`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前更新`;
  const days = Math.floor(hours / 24);
  return `${days} 天前更新`;
}

/** 缓存是否已过期（超过 maxAgeMs 未更新；无缓存视为已过期）。 */
export function isCacheStale(
  updatedAt: number | null,
  now: Date = new Date(),
  maxAgeMs: number = CACHE_STALE_AFTER_MS
): boolean {
  if (updatedAt === null || updatedAt === undefined || !Number.isFinite(updatedAt)) {
    return true;
  }
  return now.getTime() - updatedAt > maxAgeMs;
}

/**
 * 完整的缓存标注文本。
 * - 无缓存 → '暂无缓存数据'
 * - 未过期 → 'X 分钟前更新'
 * - 已过期 → '已过期（X 天前更新）'
 */
export function formatCacheLabel(
  updatedAt: number | null,
  now: Date = new Date(),
  maxAgeMs: number = CACHE_STALE_AFTER_MS
): string {
  if (updatedAt === null || updatedAt === undefined || !Number.isFinite(updatedAt)) {
    return '暂无缓存数据';
  }
  const age = formatCacheAge(updatedAt, now);
  return isCacheStale(updatedAt, now, maxAgeMs) ? `已过期（${age}）` : age;
}
