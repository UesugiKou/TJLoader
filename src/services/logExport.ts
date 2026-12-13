/**
 * 运行日志导出：把当前统一日志写成 .log 文件，交给系统分享面板（原生）
 * 或浏览器下载（Web）。导出内容即 logger.getLogText()，已脱敏。
 * Electron 桌面端：走主进程保存对话框 + Node fs 写文件。
 */
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { logger } from './logger';
import { electronSaveTextFile, isElectron } from '@/utils/electron';

export type LogExportResult = 'shared' | 'downloaded' | 'saved' | 'cancelled';

function buildFileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `tjloader-log-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.log`
  );
}

/**
 * 导出当前运行日志。
 * - Electron 桌面端：主进程保存对话框 + Node fs 写文件；用户取消返回
 *   'cancelled'，对话框/写盘失败时抛明确错误（不静默失败）；
 * - 原生（iOS/Android）：写到缓存目录，再用系统分享面板分享文件；
 * - Web：Blob 直接下载。
 * 用户取消分享时 Share.share 不抛错，直接返回；真正失败才抛错。
 */
export async function exportRunLog(): Promise<LogExportResult> {
  const text = logger.getLogText();
  const fileName = buildFileName(new Date());
  if (isElectron()) {
    const result = await electronSaveTextFile(fileName, text);
    if (!result.saved) {
      if (result.error) throw new Error(`保存日志失败：${result.error}`);
      return 'cancelled';
    }
    return 'saved';
  }
  if (Capacitor.isNativePlatform()) {
    const saved = await Filesystem.writeFile({
      path: fileName,
      data: text,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
    });
    await Share.share({
      title: '运行日志',
      url: saved.uri,
      dialogTitle: '导出日志',
    });
    return 'shared';
  }
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
  return 'downloaded';
}
