/**
 * 嘉定校区班车时刻表（静态数据）。
 * 来源：包子曰《同济大学嘉定校区出行时刻表》VER 15.6（2026.09.14），
 * 乘车点地图 VER 6.3（2026-10-17）；Kou 2026-12-21 提供，逐格转录。
 * 寒暑假/节假日另行安排，以学校通知为准。
 */

import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { StorageService } from './storage';
import { ReminderService } from './reminderService';
import {
  loadCustomEvents,
  saveCustomEvents,
  newCustomEvent,
  type CustomScheduleEvent,
} from './customEvents';

export type ShuttleDayType = 'weekday' | 'weekend' | 'holiday' | 'daily';

export interface ShuttleSchedule {
  dayType: ShuttleDayType;
  /** 仅特定星期运行（1=周一…7=周日）。 */
  weekdays?: number[];
  times: string[];
}

export interface ShuttleDirection {
  label: string;
  from: string;
  schedules: ShuttleSchedule[];
  /** 特殊班次标识（原表颜色班次改文字标签）：time -> 标签，如 内环/仅周五。 */
  timeTags?: Record<string, string>;
}

export interface ShuttleLine {
  id: string;
  name: string;
  group: string;
  note: string;
  directions: ShuttleDirection[];
}

const daily = (times: string[]): ShuttleSchedule[] => [{ dayType: 'daily', times }];
const wdWe = (weekday: string[], weekend: string[]): ShuttleSchedule[] => [
  { dayType: 'weekday', times: weekday },
  { dayType: 'weekend', times: weekend },
];

export const SHUTTLE_DATA_VERSION = 'VER 15.6（2026.09.14）· 乘车点 VER 6.3';

export const SHUTTLE_LINES: ShuttleLine[] = [
  {
    id: 'dz1',
    name: '嘉定 DZ1（封浜短驳）',
    group: '轨交 14 号线',
    note: '免预约，一站直达约 20 分钟；票价 2 元，DZ1 无换乘优惠。',
    directions: [
      {
        label: '学校 → 封浜',
        from: '7 号楼候车点、仰望星空、同心楼、曹安公路绿苑路',
        schedules: daily(['6:50', '8:10', '9:50', '16:10', '17:35', '19:10']),
      },
      {
        label: '封浜 → 学校',
        from: '封浜站 5 号口翔封路对面',
        schedules: daily(['7:25', '8:45', '10:25', '16:45', '18:10', '19:45']),
      },
    ],
  },
  {
    id: 'beian',
    name: '北安跨线',
    group: '轨交 14 号线 / 四平路',
    note: '免预约，票价 2 元；中途仅停靠封浜、真如西村、曹杨八村、曹杨路兰溪路，约 80–125 分钟。',
    directions: [
      {
        label: '学校 → 封浜/四平路',
        from: '曹安公路绿苑路（学校正门不过马路东侧）',
        schedules: daily([
          '6:00', '7:00', '8:00', '9:00', '10:10', '11:20', '12:30', '13:30',
          '14:30', '15:30', '16:30', '17:40', '18:50', '19:50', '20:50',
        ]),
      },
      {
        label: '封浜 → 学校',
        from: '封浜站 5 号口翔封路对面',
        schedules: daily([
          '7:10', '8:10', '9:10', '10:10', '11:20', '12:30', '13:40', '14:40',
          '15:40', '16:40', '17:40', '18:50', '20:00', '21:00', '22:00',
        ]),
      },
      {
        label: '四平路 → 学校',
        from: '国康路四平路',
        schedules: daily([
          '6:00', '7:00', '8:00', '9:00', '10:10', '11:20', '12:30', '13:30',
          '14:30', '15:30', '16:30', '17:40', '18:50', '19:50', '20:50',
        ]),
      },
    ],
  },
  {
    id: '822',
    name: '822 路',
    group: '轨交 14 号线',
    note: '停靠曹安公路沿途各站，约 27 分钟；票价 2 元。',
    directions: [
      {
        label: '学校 → 封浜',
        from: '曹安公路绿苑路（学校正门过马路东侧）',
        schedules: wdWe(
          [
            '5:05', '5:26', '5:47', '6:08', '6:28', '6:48', '6:58', '7:08', '7:18', '7:28',
            '7:38', '7:48', '7:58', '8:08', '8:18', '8:33', '8:48', '9:03', '9:18', '9:38',
            '9:58', '10:13', '10:28', '10:48', '11:08', '11:28', '11:53', '12:23', '12:48',
            '13:13', '13:33', '13:53', '14:08', '14:23', '14:43', '14:58', '15:13', '15:23',
            '15:38', '15:58', '16:08', '16:18', '16:33', '16:48', '17:03', '17:18', '17:38',
            '18:03', '18:28', '18:43', '18:58', '19:13', '19:28', '19:48', '20:13', '20:28', '20:48',
          ],
          [
            '5:05', '5:36', '6:08', '6:33', '6:53', '7:08', '7:28', '7:48', '8:18', '8:38',
            '8:58', '9:18', '9:33', '9:48', '10:03', '10:18', '10:33', '10:48', '11:03', '11:18',
            '11:33', '11:53', '12:18', '12:48', '13:08', '13:38', '13:58', '14:13', '14:28',
            '14:48', '15:03', '15:18', '15:33', '15:48', '16:03', '16:18', '16:38', '16:58',
            '17:18', '17:38', '17:53', '18:08', '18:28', '18:48', '19:03', '19:18', '19:33',
            '19:48', '20:03', '20:18', '20:33', '20:48',
          ],
        ),
      },
      {
        label: '封浜 → 学校',
        from: '封浜站 5 号口翔封路对面',
        schedules: wdWe(
          [
            '5:43', '6:05', '6:26', '6:42', '6:59', '7:09', '7:19', '7:29', '7:44', '7:59',
            '8:14', '8:29', '8:44', '8:54', '9:09', '9:24', '9:39', '9:49', '9:59', '10:09',
            '10:19', '10:34', '10:49', '11:04', '11:19', '11:39', '11:59', '12:24', '12:49',
            '13:09', '13:34', '14:04', '14:24', '14:39', '14:54', '15:09', '15:29', '15:49',
            '16:09', '16:29', '16:44', '16:59', '17:09', '17:24', '17:39', '17:59', '18:19',
            '18:39', '18:59', '19:19', '19:44', '20:09', '20:29', '20:49', '21:19', '21:49', '22:14',
          ],
          [
            '5:43', '6:15', '6:47', '7:09', '7:29', '7:49', '8:09', '8:29', '8:49', '9:04',
            '9:19', '9:29', '9:44', '9:59', '10:19', '10:39', '10:59', '11:19', '11:49',
            '12:09', '12:29', '12:44', '12:59', '13:14', '13:34', '13:59', '14:29', '14:49',
            '15:04', '15:19', '15:39', '15:59', '16:14', '16:29', '16:39', '16:49', '16:59',
            '17:14', '17:29', '17:44', '17:59', '18:19', '18:39', '18:59', '19:19', '19:39',
            '20:09', '20:29', '20:49', '21:14', '21:44', '22:14',
          ],
        ),
      },
    ],
  },
  {
    id: 'autocity',
    name: '上海汽车城短驳车',
    group: '轨交 11 号线',
    note: '免预约免费，直接上车，不允许站立；标「仅周五」班次只在周五开行。',
    directions: [
      {
        label: '学校 → 汽车城',
        from: '7 号楼候车点、仰望星空、同心楼',
        timeTags: { '16:00': '仅周五' },
        schedules: wdWe(
          [
            '6:25', '6:40', '6:55', '7:10', '7:30', '7:50', '8:20', '8:55', '9:30', '10:10',
            '10:45', '11:45', '12:20', '12:55', '13:30', '14:05', '14:40', '15:15', '16:00',
            '16:40', '17:35', '18:15', '18:45', '19:15', '19:45', '20:15', '20:45', '21:15', '21:45',
          ],
          [
            '6:40', '6:55', '7:30', '7:50', '8:20', '8:55', '9:30', '10:10', '10:45', '11:45',
            '12:20', '13:30', '14:05', '14:40', '16:40', '17:35', '18:15', '18:45', '19:15',
            '19:45', '20:15', '20:45', '21:15', '21:45',
          ],
        ),
      },
      {
        label: '汽车城 → 学校',
        from: '曹安公路安谐路（曹安公路南侧 822 路公交车站）',
        timeTags: { '16:15': '仅周五' },
        schedules: wdWe(
          [
            '6:40', '6:55', '7:10', '7:25', '7:45', '8:05', '8:35', '9:10', '9:45', '10:25',
            '11:00', '12:00', '12:35', '13:10', '13:45', '14:20', '14:55', '15:30', '16:15',
            '16:55', '17:50', '18:30', '19:00', '19:30', '20:00', '20:30', '21:00', '21:30', '22:20',
          ],
          [
            '6:55', '7:10', '7:45', '8:05', '8:35', '9:10', '9:45', '10:25', '11:00', '12:00',
            '12:35', '13:45', '14:20', '14:55', '16:55', '17:50', '18:30', '19:00', '19:30',
            '20:00', '20:30', '21:00', '21:30', '22:20',
          ],
        ),
      },
    ],
  },
  {
    id: '112',
    name: '嘉定 112 路',
    group: '轨交 11 号线',
    note: '单一票价 2 元。',
    directions: [
      {
        label: '学校 → 汽车城/安亭',
        from: '绿苑路曹安公路',
        schedules: wdWe(
          [
            '6:52', '7:17', '7:47', '8:22', '9:02', '9:32', '9:57', '10:27', '11:12', '11:57',
            '12:42', '13:27', '14:17', '15:07', '15:57', '16:37', '17:22', '17:52', '18:32',
            '19:12', '19:47', '20:22',
          ],
          [
            '6:52', '7:42', '8:32', '9:12', '9:57', '10:42', '11:27', '12:12', '12:57', '13:42',
            '14:32', '15:22', '16:12', '17:02', '17:52', '18:32', '19:07', '19:42', '20:22',
          ],
        ),
      },
      {
        label: '汽车城 → 学校',
        from: '曹安公路安谐路',
        schedules: wdWe(
          [
            '5:47', '6:12', '6:37', '7:07', '7:37', '8:07', '8:37', '9:17', '10:02', '10:47',
            '11:32', '12:17', '13:07', '13:57', '14:47', '15:27', '16:07', '16:37', '17:17',
            '17:57', '18:37', '19:17',
          ],
          [
            '5:47', '6:37', '7:27', '8:07', '8:47', '9:32', '10:17', '11:02', '11:47', '12:27',
            '13:17', '14:07', '14:57', '15:47', '16:37', '17:17', '17:52', '18:37', '19:17',
          ],
        ),
      },
      {
        label: '安亭 → 学校',
        from: '安亭地铁站',
        schedules: wdWe(
          [
            '5:38', '6:03', '6:28', '6:58', '7:28', '7:58', '8:28', '9:08', '9:53', '10:38',
            '11:23', '12:08', '12:58', '13:48', '14:38', '15:18', '15:58', '16:28', '17:08',
            '17:48', '18:28', '19:08',
          ],
          [
            '5:38', '6:28', '7:18', '7:58', '8:38', '9:23', '10:08', '10:53', '11:38', '12:18',
            '13:08', '13:58', '14:48', '15:38', '16:28', '17:08', '17:43', '18:28', '19:08',
          ],
        ),
      },
    ],
  },
  {
    id: '132',
    name: '嘉定 132 路',
    group: '轨交 11 号线',
    note: '单一票价 2 元。',
    directions: [
      {
        label: '学校 → 昌吉东路',
        from: '昌吉东路绿苑路（学校北门马路斜对面）',
        schedules: wdWe(
          [
            '7:03', '7:30', '7:56', '8:16', '8:36', '8:56', '9:21', '9:41', '9:56', '10:16',
            '10:36', '10:56', '11:21', '11:46', '12:11', '12:36', '13:01', '13:26', '13:56',
            '14:26', '14:56', '15:26', '15:56', '16:26', '16:46', '17:06', '17:26', '17:51',
            '18:11', '18:36', '19:01', '19:28', '19:48', '20:08', '20:23',
          ],
          [
            '7:03', '7:41', '8:16', '8:46', '9:16', '9:41', '10:06', '10:31', '10:56', '11:26',
            '11:56', '12:26', '12:56', '13:26', '13:56', '14:26', '14:56', '15:26', '15:56',
            '16:26', '16:56', '17:26', '17:56', '18:26', '18:56', '19:23', '19:53', '20:23',
          ],
        ),
      },
      {
        label: '昌吉东路 → 学校',
        from: '公交昌吉东路站（昌吉东路大桥正下方）',
        schedules: wdWe(
          [
            '6:00', '6:20', '6:40', '7:00', '7:15', '7:35', '8:00', '8:25', '8:45', '9:05',
            '9:25', '9:50', '10:15', '10:40', '11:05', '11:30', '11:55', '12:20', '12:50',
            '13:20', '13:50', '14:20', '14:50', '15:20', '15:40', '16:00', '16:20', '16:40',
            '17:00', '17:25', '17:50', '18:15', '18:40', '19:00', '19:20',
          ],
          [
            '6:00', '6:35', '7:10', '7:40', '8:05', '8:30', '8:55', '9:20', '9:45', '10:15',
            '10:45', '11:15', '11:45', '12:15', '12:45', '13:15', '13:45', '14:15', '14:45',
            '15:15', '15:45', '16:15', '16:45', '17:15', '17:45', '18:15', '18:45', '19:20',
          ],
        ),
      },
    ],
  },
  {
    id: 'dingban',
    name: '定班车（嘉定—四平路）',
    group: '定班车',
    note: '免预约，现场排队上车；刷本人一卡通，教职工 2 元、学生 5 元；约 45–75 分钟。标「仅周六」班次只在周六开行（法定假日所在小长假期间不开行）。',
    directions: [
      {
        label: '嘉定 → 四平路',
        from: '广楼（G 楼）南侧',
        timeTags: { '15:30': '仅周六' },
        schedules: wdWe(['6:30', '12:15', '16:30'], ['6:30', '12:15', '15:30', '17:30']),
      },
      {
        label: '四平路 → 嘉定',
        from: '西南门停车场（西苑食堂南边）',
        timeTags: { '11:00': '仅周六' },
        schedules: wdWe(['8:45', '14:00', '20:30'], ['11:00']),
      },
    ],
  },
  {
    id: 'teacher-siping',
    name: '教师班车（嘉定—四平路）',
    group: '教师班车',
    note: '学生需提前在「同济大学移动门户」微信小程序预约（每天 6:00 起可约次日），预约后请勿失约；无预约临发车时如有座也可排队。刷一卡通，学生 5 元。未标注班次中环直达约 45–75 分钟（8:00 班次于 8:00–8:45 坐满发车）；标「内环」班次走内环线停靠曹杨八村等，约 65–95 分钟。',
    directions: [
      {
        label: '嘉定 → 四平路',
        from: '复楼（F 楼）南侧',
        timeTags: { '12:15': '内环', '17:20': '内环' },
        schedules: wdWe(
          ['6:20', '7:00', '8:00', '10:00', '12:15', '14:00', '15:30', '16:30', '17:20', '19:35', '20:25', '21:20'],
          ['16:30'],
        ),
      },
      {
        label: '四平路 → 嘉定',
        from: '西南门停车场（西苑食堂南边）',
        timeTags: { '12:05': '内环', '12:15': '内环' },
        schedules: wdWe(
          ['6:30', '6:45', '7:05', '8:45', '10:00', '12:05', '12:15', '14:00', '15:30', '16:40', '17:30', '19:00'],
          ['7:00'],
        ),
      },
    ],
  },
  {
    id: 'teacher-caoyang',
    name: '教师班车（嘉定—曹杨八村）',
    group: '教师班车',
    note: '需小程序预约，学生 5 元；标「终点四平路」班次终点站为四平路校区，标「始发四平路」班次始发站为四平路校区。',
    directions: [
      {
        label: '嘉定 → 曹杨八村',
        from: '复楼（F 楼）南侧',
        timeTags: { '12:15': '终点四平路', '16:30': '终点四平路', '17:20': '终点四平路' },
        schedules: wdWe(['12:15', '16:30', '17:20', '19:35', '20:25', '21:20'], ['7:00', '16:30']),
      },
      {
        label: '曹杨八村 → 嘉定',
        from: '曹杨八村公交站',
        timeTags: { '12:45': '始发四平路', '16:30': '始发四平路' },
        schedules: wdWe(['7:10', '12:45', '16:30'], ['7:25']),
      },
    ],
  },
  {
    id: 'teacher-huxi',
    name: '教师班车（嘉定—沪西校区）',
    group: '教师班车',
    note: '需小程序预约，学生 5 元；双休日停运。标「终点三门路」班次终点站为三门路同济北苑，标「始发三门路」班次始发站为三门路同济北苑。',
    directions: [
      {
        label: '嘉定 → 沪西',
        from: '仰望星空（12:15 为复楼南侧）',
        timeTags: { '16:30': '终点三门路' },
        schedules: [
          { dayType: 'weekday', times: ['12:15', '16:30', '17:20'] },
          { dayType: 'holiday', times: ['16:30'] },
        ],
      },
      {
        label: '沪西 → 嘉定',
        from: '沪西校区校门内大屏幕',
        timeTags: { '16:30': '始发三门路' },
        schedules: [
          { dayType: 'weekday', times: ['6:50', '12:45', '16:30'] },
          { dayType: 'holiday', times: ['7:25'] },
        ],
      },
    ],
  },
  {
    id: 'teacher-sanmen',
    name: '教师班车（嘉定—三门路同济北苑）',
    group: '教师班车',
    note: '需小程序预约，学生 5 元；双休日停运。标「终点四平路」班次终点站为四平路校区，停靠曹杨八村、曹杨路兰溪路。',
    directions: [
      {
        label: '嘉定 → 三门路',
        from: '仰望星空（17:20 为复楼南侧）',
        timeTags: { '17:20': '终点四平路' },
        schedules: [
          { dayType: 'weekday', times: ['17:20'] },
          { dayType: 'holiday', times: ['16:30'] },
        ],
      },
      {
        label: '三门路 → 嘉定',
        from: '同济北苑小区门口',
        schedules: [
          { dayType: 'weekday', times: ['6:30', '6:50'] },
          { dayType: 'holiday', times: ['7:00'] },
        ],
      },
    ],
  },
];

/** 班车方式分类（筛选：定班车/教师班车/公交短驳）。 */
export type ShuttleMode = '定班车' | '教师班车' | '公交短驳';
export function shuttleMode(line: ShuttleLine): ShuttleMode {
  if (line.id === 'dingban') return '定班车';
  if (line.group === '教师班车') return '教师班车';
  return '公交短驳';
}

export function isWeekendDay(date: Date): boolean {
  const d = date.getDay();
  return d === 0 || d === 6;
}

/** 当天班次合并（多 schedule 合并去重排序；标「仅周五/仅周六」班次按星期过滤）。 */
function scheduleForDay(direction: ShuttleDirection, date: Date): ShuttleSchedule | null {
  const weekdayNum = date.getDay() === 0 ? 7 : date.getDay();
  const weekend = isWeekendDay(date);
  const times = new Set<string>();
  let matched = false;
  for (const s of direction.schedules) {
    if (s.weekdays && !s.weekdays.includes(weekdayNum)) continue;
    const dayMatch =
      s.dayType === 'daily' ||
      (s.dayType === 'weekday' && !weekend) ||
      (s.dayType === 'weekend' && weekend);
    // holiday 班次无法从日期推断法定节假日，默认不选，界面单独标注
    if (!dayMatch) continue;
    matched = true;
    for (const t of s.times) {
      const tag = direction.timeTags?.[t];
      if (tag === '仅周五' && weekdayNum !== 5) continue;
      if (tag === '仅周六' && weekdayNum !== 6) continue;
      times.add(t);
    }
  }
  if (!matched) return null;
  return { dayType: 'daily', times: Array.from(times).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) };
}

export interface NextBus {
  time: string;
  minutesLeft: number;
  /** true 表示今天已无班次，为次日首班（按次日日类型）。 */
  nextDay: boolean;
}

/** 下一班（纯函数）：今天剩余班次优先，否则次日首班。 */
export function nextBus(direction: ShuttleDirection, now: Date = new Date()): NextBus | null {
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const today = scheduleForDay(direction, now);
  if (today) {
    for (const t of today.times) {
      const [h, m] = t.split(':').map(Number);
      const mins = h * 60 + m;
      if (mins >= nowMin) return { time: t, minutesLeft: mins - nowMin, nextDay: false };
    }
  }
  for (let offset = 1; offset <= 7; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const sched = scheduleForDay(direction, day);
    if (sched?.times.length) {
      const [h, m] = sched.times[0].split(':').map(Number);
      return {
        time: sched.times[0],
        minutesLeft: offset * 1440 - nowMin + h * 60 + m,
        nextDay: true,
      };
    }
  }
  return null;
}

/** 当天全部班次（纯函数）。 */
export function todayTimes(direction: ShuttleDirection, now: Date = new Date()): string[] {
  return scheduleForDay(direction, now)?.times ?? [];
}

/* ---------- 班车班次与置顶（独立班车页选班，置顶卡在课表页，Kou 2026-12-21） ---------- */

export interface ShuttleDeparture {
  lineId: string;
  lineName: string;
  directionLabel: string;
  from: string;
  /** HH:mm */
  time: string;
  minutes: number;
}

/** 某日全部班次（纯函数，按时间排序）。 */
export function departuresForDate(date: Date): ShuttleDeparture[] {
  const out: ShuttleDeparture[] = [];
  for (const line of SHUTTLE_LINES) {
    for (const dir of line.directions) {
      for (const t of todayTimes(dir, date)) {
        const [h, m] = t.split(':').map(Number);
        out.push({
          lineId: line.id,
          lineName: line.name,
          directionLabel: dir.label,
          from: dir.from,
          time: t,
          minutes: h * 60 + m,
        });
      }
    }
  }
  out.sort((a, b) => a.minutes - b.minutes || a.lineName.localeCompare(b.lineName));
  return out;
}

export interface PinnedShuttle extends ShuttleDeparture {
  /** YYYY-MM-DD */
  date: string;
}

const PIN_KEY = 'shuttle_pinned_departure';
const PINS_KEY = 'shuttle_pinned_departures';

export function pinnedDepartureAt(pin: PinnedShuttle): Date {
  const [y, mo, d] = pin.date.split('-').map(Number);
  return new Date(y, mo - 1, d, Math.floor(pin.minutes / 60), pin.minutes % 60);
}

/** 置顶班次是否已到时（到时自动取消置顶）。 */
export function isPinnedExpired(pin: PinnedShuttle, now: Date = new Date()): boolean {
  return pinnedDepartureAt(pin).getTime() <= now.getTime();
}

function pinIdentity(pin: PinnedShuttle): string {
  return `${pin.lineId}|${pin.directionLabel}|${pin.date}|${pin.time}`;
}

/** 置顶同步的自定义日程 id（取消置顶时按此删除）。 */
export function shuttlePinEventId(pin: PinnedShuttle): string {
  return `shuttle-pin-${pinIdentity(pin).replace(/[^a-zA-Z0-9]+/g, '-')}`;
}

function fmtMinutes(mins: number): string {
  const m = ((mins % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** 置顶班次 → 自定义日程（发车前 15 分钟开始、发车截止，纯函数）。 */
export function shuttlePinToEvent(pin: PinnedShuttle): CustomScheduleEvent {
  return newCustomEvent({
    id: shuttlePinEventId(pin),
    title: `班车 ${pin.lineName} ${pin.directionLabel}`,
    location: pin.from,
    note: '班车置顶日程，取消置顶时删除',
    mode: 'time',
    startTime: fmtMinutes(pin.minutes - 15),
    endTime: pin.time,
    repeat: 'none',
    startDate: pin.date,
    endDate: pin.date,
    remindMinutes: null,
  });
}

function pinNotificationId(pin: PinnedShuttle): number {
  const key = `shuttle|${pinIdentity(pin)}`;
  let hash = 5381;
  for (let i = 0; i < key.length; i++) hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
  return ((hash >>> 0) % 2147483646) + 1;
}

async function syncPinEvents(pins: PinnedShuttle[]): Promise<void> {
  const events = await loadCustomEvents();
  const pinEventIds = new Set(pins.map(shuttlePinEventId));
  const kept = events.filter((e) => !e.id.startsWith('shuttle-pin-') || pinEventIds.has(e.id));
  const existing = new Set(kept.map((e) => e.id));
  for (const pin of pins) {
    const ev = shuttlePinToEvent(pin);
    if (!existing.has(ev.id)) kept.push(ev);
  }
  if (kept.length !== events.length || pins.some((p) => !existing.has(shuttlePinEventId(p)))) {
    await saveCustomEvents(kept);
  }
}

async function schedulePinReminder(pin: PinnedShuttle): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  const id = pinNotificationId(pin);
  await LocalNotifications.cancel({ notifications: [{ id }] }).catch(() => undefined);
  if (!(await ReminderService.checkPermissionGranted())) return;
  const at = pinnedDepartureAt(pin);
  const remindAt = new Date(at.getTime() - 10 * 60000);
  const scheduleAt = remindAt > new Date() ? remindAt : at;
  if (scheduleAt <= new Date()) return;
  await LocalNotifications.schedule({
    notifications: [
      {
        id,
        title: '班车提醒',
        body: `${pin.time} ${pin.lineName} ${pin.directionLabel}（${pin.from}）`,
        schedule: { at: scheduleAt },
      },
    ],
  }).catch(() => undefined);
}

async function cancelPinReminder(pin: PinnedShuttle): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  await LocalNotifications.cancel({ notifications: [{ id: pinNotificationId(pin) }] }).catch(
    () => undefined
  );
}

/** 全部置顶（多置顶，按发车时间排序；过期自动清理含日程与提醒）。 */
export async function loadPinnedShuttles(): Promise<PinnedShuttle[]> {
  let pins = (await StorageService.get<PinnedShuttle[]>(PINS_KEY)) ?? [];
  if (!Array.isArray(pins)) pins = [];
  if (pins.length === 0) {
    const legacy = await StorageService.get<PinnedShuttle>(PIN_KEY);
    if (legacy?.date && legacy?.time) pins = [legacy];
  }
  const alive = pins
    .filter((p) => p && p.date && p.time && !isPinnedExpired(p))
    .sort((a, b) => pinnedDepartureAt(a).getTime() - pinnedDepartureAt(b).getTime());
  if (alive.length !== pins.length) {
    for (const p of pins) if (!alive.includes(p)) await cancelPinReminder(p);
    await StorageService.set(PINS_KEY, alive);
    await StorageService.remove(PIN_KEY);
  }
  await syncPinEvents(alive);
  return alive;
}

/** 未来最近的一班置顶（课表页置顶卡）。 */
export async function loadPinnedShuttle(): Promise<PinnedShuttle | null> {
  const pins = await loadPinnedShuttles();
  return pins[0] ?? null;
}

/** 置顶一班（可多置顶）：持久化 + 同步自定义日程 + 提前 10 分钟提醒。 */
export async function pinShuttle(pin: PinnedShuttle): Promise<void> {
  const pins = await loadPinnedShuttles();
  const next = [...pins.filter((p) => pinIdentity(p) !== pinIdentity(pin)), pin].sort(
    (a, b) => pinnedDepartureAt(a).getTime() - pinnedDepartureAt(b).getTime()
  );
  await StorageService.set(PINS_KEY, next);
  await StorageService.remove(PIN_KEY);
  await syncPinEvents(next);
  await schedulePinReminder(pin);
}

/** 取消置顶：传 pin 只取消该班（含日程与提醒），不传取消全部。 */
export async function clearPinnedShuttle(pin?: PinnedShuttle): Promise<void> {
  const pins = await loadPinnedShuttles();
  const removed = pin ? pins.filter((p) => pinIdentity(p) === pinIdentity(pin)) : pins;
  const next = pin ? pins.filter((p) => pinIdentity(p) !== pinIdentity(pin)) : [];
  await StorageService.set(PINS_KEY, next);
  await StorageService.remove(PIN_KEY);
  for (const p of removed) await cancelPinReminder(p);
  await syncPinEvents(next);
}
