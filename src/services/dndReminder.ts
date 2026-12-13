/**
* 上课自动勿扰（功能 7，降级实现）。
*
* 调研结论（2026-12-09，见本文件底部注释）：
* - iOS 不允许 App 以编程方式开关勿扰/专注模式（无公开 API；@gachlab/capacitor-dnd-plugin
* 在 iOS 上仅能检测，无法控制；capacitor-audio-manager 的 setRingerMode/getDndMode 在 iOS
* 上均不支持）。Android 需 NotificationManager 勿扰权限 + 原生插件才能控制。
* - 因此不引入新的第三方原生插件（未验证的依赖 + iOS 上本来也做不到），做降级实现：
* ① 上课开始时发一条本地通知，提醒用户手动开启勿扰（复用 @capacitor/local-notifications，
* 与课前提醒同一基础设施）；② “打开勿扰设置”按钮尽力直达系统勿扰设置页（iOS 用
* App-Prefs: 非公开 URL scheme，未来 iOS 版本可能失效；Android 无 JS 可达的直达方式，
* 只给手动路径）；③ 界面与本注释写清局限。
*/
import { Capacitor} from '@capacitor/core';
import { LocalNotifications} from '@capacitor/local-notifications';
import { StorageService} from './storage';
import { expandCourseOccurrences, type CourseOccurrence} from '@/utils/calendar';
import type { Course} from '@/types/campus';

export interface DndReminderNotification {
id: number;
title: string;
body: string;
/** 提醒触发时间（= 上课开始时间）。 */
scheduleAt: Date;
}

export interface BuildDndReminderOptions {
/** 只调度未来多少天内的课程（默认 14，受 iOS 64 条上限约束，与课前提醒一致）。 */
daysAhead?: number;
/** 最多调度条数（默认 60）。 */
maxCount?: number;
/** 当前时间（仅测试注入）。 */
now?: Date;
}

export const DND_REMINDER_DAYS_AHEAD = 14;
export const DND_REMINDER_MAX_COUNT = 60;

const DND_ENABLED_KEY = 'dnd_reminder_enabled';
const DND_TERM_START_KEY = 'dnd_reminder_term_start';
const DND_SCHEDULED_IDS_KEY = 'dnd_reminder_scheduled_ids';

/** 由课程+周次+日期+节次生成稳定的通知 id（前缀 'dnd|'，避免与课前提醒 id 碰撞）。 */
function dndReminderIdFor(occ: CourseOccurrence): number {
const key = `dnd|${occ.course.id || occ.course.name}|${occ.week}|${occ.date.toISOString().slice(0, 10)}|${occ.course.startSection}`;
let hash = 5381;
for (let i = 0; i < key.length; i++) {
hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
}
return (hash >>> 0) % 2147483647;
}

/**
* 由课程表构造上课勿扰提醒（纯函数，可单测）。
* 每节课开始时触发一条，提醒用户手动开启勿扰模式；只保留未来 daysAhead 天内的课程。
*/
export function buildDndReminderNotifications(
courses: Course[],
termStartDate: string | Date,
options: BuildDndReminderOptions = {}
): DndReminderNotification[] {
const daysAhead = options.daysAhead?? DND_REMINDER_DAYS_AHEAD;
const maxCount = options.maxCount?? DND_REMINDER_MAX_COUNT;
const now = options.now?? new Date();
const horizon = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);

const occurrences = expandCourseOccurrences(courses, termStartDate);
const notifications: DndReminderNotification[] = [];
for (const occ of occurrences) {
if (occ.start > horizon) continue;
if (occ.start <= now) continue;
const startTime = `${String(occ.start.getHours()).padStart(2, '0')}:${String(occ.start.getMinutes()).padStart(2, '0')}`;
notifications.push({
id: dndReminderIdFor(occ),
title: '上课勿扰提醒',
body: `【${occ.course.name}】正在上课（${startTime}），记得开启勿扰模式 · ${occ.course.location || '地点未定'}`,
scheduleAt: occ.start,
});
}
notifications.sort((a, b) => a.scheduleAt.getTime() - b.scheduleAt.getTime());
return notifications.slice(0, maxCount);
}

export class DndReminderService {
/** 本地通知仅在原生 App 可用（Web 浏览器无此能力；Electron 用主进程通知，无定时调度）。 */
static isSupported(): boolean {
return Capacitor.isNativePlatform();
}

/** 读取“上课勿扰提醒”开关偏好（默认关闭）。 */
static async getEnabled(): Promise<boolean> {
const v = await StorageService.get<boolean>(DND_ENABLED_KEY);
return v === true;
}

static async setEnabled(enabled: boolean): Promise<void> {
await StorageService.set(DND_ENABLED_KEY, enabled);
}

static async getStoredTermStart(): Promise<string | null> {
return StorageService.get<string>(DND_TERM_START_KEY);
}

private static async getScheduledIds(): Promise<number[]> {
const ids = await StorageService.get<number[]>(DND_SCHEDULED_IDS_KEY);
return Array.isArray(ids)? ids: [];
}

static async checkPermissionGranted(): Promise<boolean> {
const check = await LocalNotifications.checkPermissions();
return check.display === 'granted';
}

static async ensurePermission(): Promise<boolean> {
const check = await LocalNotifications.checkPermissions();
if (check.display === 'granted') return true;
const req = await LocalNotifications.requestPermissions();
return req.display === 'granted';
}

/**
* 调度上课勿扰提醒：先取消上次调度的，再按当前课表调度未来 14 天内的。
* 返回实际调度条数。未授权时抛出错误，由调用方提示用户去系统设置开启。
*/
static async scheduleDndReminders(
courses: Course[],
termStartDate: string | Date,
options: BuildDndReminderOptions = {}
): Promise<{ scheduled: number}> {
if (!this.isSupported()) {
throw new Error('上课勿扰提醒仅在 App 内可用');
}
if (!(await this.ensurePermission())) {
throw new Error('未获得通知权限，请在系统设置中允许 TJLoader 发送通知后重试');
}
const termStart =
typeof termStartDate === 'string'? termStartDate: termStartDate.toISOString().slice(0, 10);
const notifications = buildDndReminderNotifications(courses, termStartDate, options);

const oldIds = await this.getScheduledIds();
if (oldIds.length > 0) {
await LocalNotifications.cancel({ notifications: oldIds.map((id) => ({ id}))}).catch(
() => undefined
);
}
if (notifications.length > 0) {
await LocalNotifications.schedule({
notifications: notifications.map((n) => ({
id: n.id,
title: n.title,
body: n.body,
schedule: { at: n.scheduleAt},
})),
});
}
await Promise.all([
StorageService.set(
DND_SCHEDULED_IDS_KEY,
notifications.map((n) => n.id)
),
StorageService.set(DND_TERM_START_KEY, termStart),
]);
return { scheduled: notifications.length};
}

/** 取消全部已调度的勿扰提醒（关闭开关时调用）。 */
static async cancelDndReminders(): Promise<void> {
const ids = await this.getScheduledIds();
if (Capacitor.isNativePlatform() && ids.length > 0) {
await LocalNotifications.cancel({ notifications: ids.map((id) => ({ id}))}).catch(
() => undefined
);
}
await Promise.all([
StorageService.set(DND_SCHEDULED_IDS_KEY, []),
StorageService.remove(DND_TERM_START_KEY),
]);
}

/** 开关开启时按当前课表刷新提醒；开关关闭时什么都不做。 */
static async refreshIfEnabled(
courses: Course[],
termStartDate: string | Date
): Promise<{ scheduled: number} | null> {
if (!(await this.getEnabled())) return null;
if (!courses || courses.length === 0) return null;
return this.scheduleDndReminders(courses, termStartDate);
}

/**
* 尽力打开系统勿扰设置页。
* - iOS：尝试 App-Prefs:root=DO_NOT_DISTURB（非公开 URL scheme，Capacitor WebView 会
* 交由系统打开；未来 iOS 版本可能失效，失败时无任何提示，需按手动路径操作）。
* - Android / Web / Electron：JS 无法直达勿扰设置，不尝试，只返回手动路径。
* 无论如何都返回手动路径，调用方应在界面上同时展示手动路径。
*/
static openDndSettings(): { attempted: boolean; manualPath: string} {
const platform = Capacitor.getPlatform();
if (platform === 'ios') {
try {
const a = document.createElement('a');
a.href = 'App-Prefs:root=DO_NOT_DISTURB';
document.body.appendChild(a);
a.click();
document.body.removeChild(a);
return { attempted: true, manualPath: '设置 → 专注模式 → 勿扰模式'};
} catch {
return { attempted: false, manualPath: '设置 → 专注模式 → 勿扰模式'};
}
}
if (platform === 'android') {
return { attempted: false, manualPath: '设置 → 声音和振动 → 勿扰'};
}
return { attempted: false, manualPath: '请在系统设置中开启勿扰模式'};
}
}
