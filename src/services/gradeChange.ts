/**
 * 成绩新出提醒（2026-12-21 Kou：同步更频繁、通知更少）。
 *
 * 成绩同步后与上次缓存比对：新增或分数变更的行合并为一条本地通知，
 * 不逐门发。首次同步（无旧缓存）不报；开关默认开，设置页可关。
 * 通知只在已授权时发（不为此弹窗要权限）；Electron 走主进程通知。
 */
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { StorageService } from './storage';
import { logger } from './logger';
import { electronShowNotification, isElectron } from '@/utils/electron';
import type { Grade } from '@/types/campus';

export const GRADE_NOTIFY_ENABLED_KEY = 'grade_notify_enabled';
const GRADE_NOTIFY_ID = 20261221;

export interface GradeChange {
  name: string;
  score: number | string;
  kind: 'new' | 'changed';
}

function gradeKey(g: Grade): string {
  return [g.term, g.courseNumber || g.code || g.name, g.examType || ''].join('|');
}

/** 比对新旧成绩：返回新增与分数变更项（纯函数）。旧为空视为首次同步，返回空。 */
export function diffGrades(oldGrades: Grade[], newGrades: Grade[]): GradeChange[] {
  if (!oldGrades.length || !newGrades.length) return [];
  const oldMap = new Map(oldGrades.map((g) => [gradeKey(g), g]));
  const changes: GradeChange[] = [];
  for (const g of newGrades) {
    const old = oldMap.get(gradeKey(g));
    if (!old) {
      changes.push({ name: g.name, score: g.score, kind: 'new' });
    } else if (String(old.score) !== String(g.score)) {
      changes.push({ name: g.name, score: g.score, kind: 'changed' });
    }
  }
  return changes;
}

/** 合并为一条通知文案（纯函数）：最多列 3 门，其余计数。 */
export function gradeChangeMessage(changes: GradeChange[]): { title: string; body: string } {
  const listed = changes
    .slice(0, 3)
    .map((c) => `${c.name} ${c.score}`)
    .join('、');
  const rest = changes.length > 3 ? ` 等 ${changes.length} 门` : '';
  return { title: '成绩更新', body: `${listed}${rest}` };
}

export async function getGradeNotifyEnabled(): Promise<boolean> {
  const v = await StorageService.get<boolean>(GRADE_NOTIFY_ENABLED_KEY);
  return v !== false;
}

export async function setGradeNotifyEnabled(enabled: boolean): Promise<void> {
  await StorageService.set(GRADE_NOTIFY_ENABLED_KEY, enabled);
}

/**
 * 同步后调用：与旧缓存比对，有变化且开关开时发一条汇总通知。
 * 必须在新成绩写入缓存之前调用（oldGrades 为写入前缓存）。
 * 任何失败静默，不影响同步。
 */
export async function notifyGradeChanges(
  oldGrades: Grade[],
  newGrades: Grade[],
): Promise<number> {
  try {
    const changes = diffGrades(oldGrades, newGrades);
    if (!changes.length) return 0;
    if (!(await getGradeNotifyEnabled())) return 0;
    const { title, body } = gradeChangeMessage(changes);
    if (isElectron()) {
      await electronShowNotification(title, body);
      return changes.length;
    }
    if (!Capacitor.isNativePlatform()) return 0;
    const perm = await LocalNotifications.checkPermissions().catch(() => null);
    if (perm?.display !== 'granted') return 0;
    await LocalNotifications.schedule({
      notifications: [
        {
          id: GRADE_NOTIFY_ID,
          title,
          body,
          schedule: { at: new Date(Date.now() + 1000) },
        },
      ],
    });
    logger.info(`[成绩] 新出/变更 ${changes.length} 门，已发汇总通知`);
    return changes.length;
  } catch {
    return 0;
  }
}
