import { StorageService } from '@/services/storage';

/**
 * 自动同步节流（2026-12-12 用户反馈：数据同步刷新太频繁）。
 *
 * 课表/考试/成绩都是低频变化数据：启动与回到前台的自动全量同步
 * 距上次成功同步满 7 天才执行（用户 2026-12-12 定：一周一次就充足）；同步失败后 30 分钟内不自动重试，
 * 避免每次回前台都打一遍失败请求。手动刷新与刚登录成功后的同步
 * 不走这里的判定（调用方直接执行），不受节流。
 */

/** 自动同步最小间隔：距上次成功同步满 7 天才再次自动同步。 */
export const AUTO_SYNC_MIN_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
/** 自动同步失败退避：失败尝试后 30 分钟内不自动重试。 */
export const AUTO_SYNC_FAILURE_BACKOFF_MS = 30 * 60 * 1000;

const KEY_LAST_SUCCESS_AT = 'auto_sync_last_success_at';
const KEY_LAST_ATTEMPT_AT = 'auto_sync_last_attempt_at';
/**
 * 各模块既有缓存更新时间戳键（与 stores/schedule.ts、stores/grades.ts、
 * stores/campusService.ts 中的 CACHE_KEY_*_UPDATED 保持一致）。
 * 统一成功时间戳缺失时（旧版本升级上来），用三模块时间戳推导，
 * 避免升级后第一次回前台就无谓全量同步。
 */
const MODULE_UPDATED_KEYS = [
  'cached_courses_updated_at',
  'cached_exams_updated_at',
  'cached_grades_updated_at',
] as const;

function validTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 纯判定：现在是否应执行自动同步。
 * - 从未成功同步 → 同步（除非失败退避中）；
 * - 距上次成功同步 ≥ 7 天 → 同步；
 * - 上次尝试在上次成功之后（即失败尝试）且距今 < 30 分钟 → 不重试；
 * - 未来时间戳（时钟回拨）按“刚发生”处理，不同步。
 */
export function shouldAutoSync(
  lastSuccessAt: number | null | undefined,
  lastAttemptAt: number | null | undefined,
  now: number = Date.now()
): boolean {
  const success = validTimestamp(lastSuccessAt);
  const attempt = validTimestamp(lastAttemptAt);
  const failedAttempt = attempt !== null && (success === null || attempt > success);
  if (failedAttempt && now - attempt < AUTO_SYNC_FAILURE_BACKOFF_MS) {
    return false;
  }
  if (success === null) return true;
  return now - success >= AUTO_SYNC_MIN_INTERVAL_MS;
}

/**
 * 由各模块缓存更新时间戳推导“上次全量成功同步”：
 * 三模块都有时间戳时取最旧者（全量同步的完成时刻不晚于最旧模块）；
 * 任一模块从未成功保存 → null（视为从未全量同步）。
 */
export function deriveLastSuccessAt(
  moduleUpdatedAts: ReadonlyArray<number | null | undefined>
): number | null {
  const valid = moduleUpdatedAts.map(validTimestamp);
  if (valid.length === 0 || valid.some((v) => v === null)) return null;
  return Math.min(...(valid as number[]));
}

export interface AutoSyncTimestamps {
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
}

/** 读取持久化的自动同步时间戳（统一键优先，缺失时用模块时间戳推导成功时刻）。 */
export async function getAutoSyncTimestamps(): Promise<AutoSyncTimestamps> {
  const [success, attempt, ...moduleUpdated] = await Promise.all([
    StorageService.get<number>(KEY_LAST_SUCCESS_AT),
    StorageService.get<number>(KEY_LAST_ATTEMPT_AT),
    ...MODULE_UPDATED_KEYS.map((key) => StorageService.get<number>(key)),
  ]);
  return {
    lastSuccessAt: validTimestamp(success) ?? deriveLastSuccessAt(moduleUpdated),
    lastAttemptAt: validTimestamp(attempt),
  };
}

/** 读持久化时间戳并判定现在是否应自动同步。 */
export async function shouldAutoSyncNow(now: number = Date.now()): Promise<boolean> {
  const { lastSuccessAt, lastAttemptAt } = await getAutoSyncTimestamps();
  return shouldAutoSync(lastSuccessAt, lastAttemptAt, now);
}

/** 记录一次自动/登录后全量同步尝试的开始时刻（失败退避以此计时）。 */
export async function recordAutoSyncAttempt(now: number = Date.now()): Promise<void> {
  await StorageService.set(KEY_LAST_ATTEMPT_AT, now);
}

/** 记录全量同步成功时刻（仅三模块全部成功时调用；部分成功不更新）。 */
export async function recordAutoSyncSuccess(now: number = Date.now()): Promise<void> {
  await StorageService.set(KEY_LAST_SUCCESS_AT, now);
}
