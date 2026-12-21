/**
 * 偏好备份导出/导入：选项卡开关顺序、提醒开关、日历偏好、主题、
 * 更新渠道、收藏等界面偏好导出为 JSON 文本，可粘贴导入恢复。
 * 白名单键，绝不包含凭据、会话与数据缓存。
 */
import { StorageService } from './storage';

export const PREFS_BACKUP_KEYS = [
  'tab_visibility',
  'theme_mode',
  'class_reminder_enabled',
  'dnd_reminder_enabled',
  'canvas_reminder_enabled',
  'grade_notify_enabled',
  'calendar_sync_use_dedicated',
  'calendar_sync_course_calendar_title',
  'calendar_sync_exam_calendar_title',
  'calendar_sync_excluded_course_keys',
  'update_channel_pref',
  'favorite_classroom_buildings',
  'pinned_library_areas',
  'election_watch_teach_classes',
] as const;

export interface PrefsBackup {
  app: 'TJLoader';
  kind: 'prefs-backup';
  version: 1;
  exportedAt: string;
  prefs: Record<string, unknown>;
}

/** 组装备份对象（纯函数）：只保留白名单内且有值的键。 */
export function buildPrefsBackup(
  values: Record<string, unknown>,
  exportedAt: string = new Date().toISOString(),
): PrefsBackup {
  const prefs: Record<string, unknown> = {};
  for (const key of PREFS_BACKUP_KEYS) {
    if (values[key] !== undefined && values[key] !== null) prefs[key] = values[key];
  }
  return { app: 'TJLoader', kind: 'prefs-backup', version: 1, exportedAt, prefs };
}

/** 解析导入文本：校验标记与白名单，返回可写入的键值；无效返回 null（纯函数）。 */
export function parsePrefsBackup(text: string): Record<string, unknown> | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || raw.app !== 'TJLoader' || raw.kind !== 'prefs-backup') return null;
    const prefs = raw.prefs as Record<string, unknown> | undefined;
    if (!prefs || typeof prefs !== 'object') return null;
    const out: Record<string, unknown> = {};
    for (const key of PREFS_BACKUP_KEYS) {
      if (prefs[key] !== undefined) out[key] = prefs[key];
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

export async function exportPrefsBackupText(): Promise<string> {
  const values: Record<string, unknown> = {};
  await Promise.all(
    PREFS_BACKUP_KEYS.map(async (key) => {
      values[key] = await StorageService.get(key);
    }),
  );
  return JSON.stringify(buildPrefsBackup(values), null, 2);
}

/** 导入备份文本并写入偏好；成功返回写入键数，无效返回 0。 */
export async function importPrefsBackupText(text: string): Promise<number> {
  const prefs = parsePrefsBackup(text);
  if (!prefs) return 0;
  await Promise.all(
    Object.entries(prefs).map(([key, value]) => StorageService.set(key, value)),
  );
  return Object.keys(prefs).length;
}
