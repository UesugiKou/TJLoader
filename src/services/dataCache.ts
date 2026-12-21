import { StorageService } from './storage';

/**
 * 数据与缓存（2026-12-21 Kou 拍板新增设置组）。
 * 只管理各模块的本地数据缓存：总览更新时间 + 一键清除。
 * 清除范围是白名单：只删下列缓存键，不登出、不删凭据/会话、
 * 不删界面与提醒偏好（选项卡、主题、提醒开关、日历偏好等）。
 * 同时清自动同步节流时间戳，清完下次启动/回前台会重新全量同步。
 */

export interface CacheModule {
  id: string;
  label: string;
  /** 更新时间戳键（毫秒）；Canvas 快照时间在快照内，单独读。 */
  updatedAtKey: string | null;
  /** 该模块全部缓存键（清除时逐个删除）。 */
  keys: string[];
}

export const CACHE_MODULES: CacheModule[] = [
  {
    id: 'schedule',
    label: '课表',
    updatedAtKey: 'cached_courses_updated_at',
    keys: [
      'cached_courses',
      'cached_schedule_terms',
      'cached_courses_by_term',
      'cached_schedule_selected_term',
      'cached_courses_updated_at',
      'cached_term_start_date',
      'cached_schedule_schema_version',
    ],
  },
  {
    id: 'exams',
    label: '考试',
    updatedAtKey: 'cached_exams_updated_at',
    keys: ['cached_exams', 'cached_exams_updated_at'],
  },
  {
    id: 'grades',
    label: '成绩',
    updatedAtKey: 'cached_grades_updated_at',
    keys: [
      'cached_grades',
      'cached_grades_summary',
      'cached_term_gpa_map',
      'cached_grades_updated_at',
    ],
  },
  {
    id: 'classrooms',
    label: '空教室',
    updatedAtKey: 'cached_classrooms_updated_at',
    keys: ['cached_classrooms', 'cached_classrooms_updated_at'],
  },
  {
    id: 'election',
    label: '选课',
    updatedAtKey: null,
    keys: ['election_snapshot'],
  },
  {
    id: 'arrangement',
    label: '全校课表',
    updatedAtKey: null,
    keys: ['arrangement_courses_122', 'arrangement_courses_123'],
  },
  {
    id: 'canvas',
    label: 'Canvas',
    updatedAtKey: null,
    keys: ['canvas_snapshot', 'canvas_sync_last_success_at', 'canvas_sync_last_attempt_at', 'canvas_course_cache_ids'],
  },
];

/** 自动同步节流时间戳：随缓存一并清，下次自动同步不受日级节流挡住。 */
export const CACHE_THROTTLE_KEYS = ['auto_sync_last_success_at', 'auto_sync_last_attempt_at'];

/** 清除缓存的全部键（白名单汇总，去重）。 */
export function allCacheKeys(): string[] {
  return Array.from(
    new Set([...CACHE_MODULES.flatMap((m) => m.keys), ...CACHE_THROTTLE_KEYS]),
  );
}

export interface CacheOverviewItem {
  id: string;
  label: string;
  /** 最近更新时间（毫秒），无缓存为 null。 */
  updatedAt: number | null;
}

function validTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** 各模块缓存更新时间总览。 */
export async function getCacheOverview(): Promise<CacheOverviewItem[]> {
  return Promise.all(
    CACHE_MODULES.map(async (mod) => {
      let updatedAt: number | null = null;
      if (mod.updatedAtKey) {
        updatedAt = validTimestamp(await StorageService.get<number>(mod.updatedAtKey));
      } else if (mod.id === 'canvas') {
        const snap = await StorageService.get<{ fetchedAt?: unknown }>('canvas_snapshot');
        updatedAt = validTimestamp(snap?.fetchedAt);
        if (updatedAt === null) {
          updatedAt = validTimestamp(
            await StorageService.get<number>('canvas_sync_last_success_at'),
          );
        }
      }
      return { id: mod.id, label: mod.label, updatedAt };
    }),
  );
}

/**
 * 清除全部数据缓存（白名单键逐个删除）。
 * 不动凭据、会话、用户资料与任何偏好；调用方负责重置内存中的 store。
 */
export async function clearDataCaches(): Promise<void> {
  // Canvas 课程详情缓存键带课程 id，按索引逐个清。
  const courseCacheIds =
    (await StorageService.get<number[]>('canvas_course_cache_ids').catch(() => null)) ?? [];
  await Promise.all([
    ...allCacheKeys().map((key) => StorageService.remove(key)),
    ...courseCacheIds.map((id) => StorageService.remove(`canvas_course_detail_${id}`)),
  ]);
}
