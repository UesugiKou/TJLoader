/**
 * 统一运行日志（不按模块分），是唯一的日志视图，已取代原来的登录诊断/同步诊断两个模块日志。
 *
 * debug 构建：默认开启记录（info 及以上），登录、会话、同步、解析各环节的诊断行
 * （[登录/...]、[同步/...]）都会写入这里；设置页可点击开关暂停/恢复记录，
 * 刷新、复制、清空、导出都在同一张卡片里完成。
 * release 构建：默认不记录，不提供日志卡片。
 *
 * 隐私：所有写入日志的文本先经过 redactLogMessage 脱敏（会话令牌、授权码、
 * 账号、姓名等敏感值一律遮蔽），落盘与显示的都是脱敏后的内容；密码从不记入日志。
 */
import { Preferences } from '@capacitor/preferences';
import { isDebugBuild } from '@/config/buildConfig';

const REDACTED = '[已脱敏]';

/** URL 查询串 / 表单串里的敏感键（key=value 形式，一律遮蔽）。 */
const SENSITIVE_QUERY_KEYS = [
  'authnLcKey',
  'state',
  'sessionToken',
  'code',
  'sessionid',
  'sessionId',
  'JSESSIONID',
  'SESSION',
  '_idp_authn_lc_key',
  'j_password',
  'password',
  'token',
  'aesKey',
  'aesIv',
  'uid',
  'studentCode',
  'studentId',
  'j_username',
  'username',
  'name',
];

/** JSON 对象里的敏感键（"key": "value" 字符串值，一律遮蔽；数值/布尔保留，如 "code": 200）。 */
const SENSITIVE_JSON_KEYS = [...SENSITIVE_QUERY_KEYS, 'phone', 'email', 'idCard', 'idNumber'];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 脱敏日志文本：遮蔽会话令牌、授权码、账号、姓名等敏感值，其余内容原样保留。
 *
 * 覆盖三种出现形式：
 * - 查询串/表单串：`key=value`（含嵌套在 redirect_uri 等编码串里的 `key%3Dvalue`）；
 * - JSON 对象：`"key": "value"`（字符串值；数值/布尔保留）；
 * - 请求头原始值：`Authorization:` / `Cookie:` / `Set-Cookie:`。
 *
 * Cookie 正常只记名字（jar=[...] 名字列表），这里是防漏网的兜底。
 */
export function redactLogMessage(text: string): string {
  if (!text) return text;
  let out = text;
  for (const key of SENSITIVE_QUERY_KEYS) {
    const k = escapeRegExp(key);
    // key=value：值到 &、空白、;、,、"、'、} 为止；键前须是起始或分隔符，
    // 避免误伤 response_type=code、sessionToken 里的 token 等包含关系。
    out = out.replace(
      new RegExp(`(^|[\\s?&;,"'{])(${k})\\s*=\\s*[^&\\s;,"'}]+`, 'g'),
      `$1$2=${REDACTED}`
    );
    // key%3Dvalue：嵌套在 URL 编码串里的形式（如 redirect_uri 中的 sessionToken）。
    out = out.replace(new RegExp(`(${k})%3[dD][^%&]+`, 'gi'), `$1%3D${REDACTED}`);
  }
  for (const key of SENSITIVE_JSON_KEYS) {
    const k = escapeRegExp(key);
    // "key": "value"：不要求闭合引号，截断后的残值同样遮蔽。
    out = out.replace(new RegExp(`("${k}"\\s*:\\s*")[^"]*`, 'g'), `$1${REDACTED}`);
    out = out.replace(new RegExp(`('${k}'\\s*:\\s*')[^']*`, 'g'), `$1${REDACTED}`);
  }
  // 请求头原始值（Authorization 形如 "Bearer <token>"，方案词与令牌一起遮蔽）。
  out = out.replace(/(Authorization\s*:\s*)(?:\S+\s+)?[^\s,;]+/gi, `$1${REDACTED}`);
  out = out.replace(/(Cookie\s*:\s*)[^\n]+/gi, `$1${REDACTED}`);
  out = out.replace(/(Set-Cookie\s*:\s*)[^\n]+/gi, `$1${REDACTED}`);
  return out;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const MIN_LEVEL: LogLevel = isDebugBuild ? 'info' : 'warn';
const MAX_LOG_ENTRIES = 200;
const RECORDING_ENABLED_KEY = 'tjloader_log_recording_enabled';

export interface LogEntry {
  time: string;
  level: LogLevel;
  message: string;
}

const logBuffer: LogEntry[] = [];
/** 是否正在记录。debug 构建默认开启（登录在启动时自动发生，关了就抓不到启动诊断）；release 默认关闭。 */
let recordingEnabled = isDebugBuild;

function formatTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export const logger = {
  /** 是否正在记录日志（设置页开关控制，持久化）。 */
  isRecordingEnabled(): boolean {
    return recordingEnabled;
  },

  /** 开启/关闭日志记录（持久化；关闭后 log() 不再写入缓冲）。 */
  setRecordingEnabled(enabled: boolean): void {
    recordingEnabled = enabled;
    Preferences.set({ key: RECORDING_ENABLED_KEY, value: enabled ? '1' : '0' }).catch(
      () => undefined
    );
  },

  /** 启动时从持久化恢复记录开关（在自动登录前调用，避免漏记启动诊断）。 */
  async restoreRecordingEnabled(): Promise<void> {
    try {
      const { value } = await Preferences.get({ key: RECORDING_ENABLED_KEY });
      if (value === '0') recordingEnabled = false;
      else if (value === '1') recordingEnabled = true;
    } catch {
      // 恢复失败时保持默认（debug 开启、release 关闭）
    }
  },

  /** 记录一条日志；未开启记录或低于最低级别时直接丢弃。写入前统一脱敏。 */
  log(level: LogLevel, message: string): void {
    if (!recordingEnabled) return;
    if (LEVEL_ORDER[level] < LEVEL_ORDER[MIN_LEVEL]) return;
    const redacted = redactLogMessage(message);
    const entry: LogEntry = { time: formatTime(new Date()), level, message: redacted };
    logBuffer.push(entry);
    if (logBuffer.length > MAX_LOG_ENTRIES) {
      logBuffer.splice(0, logBuffer.length - MAX_LOG_ENTRIES);
    }
    // 同步输出到控制台（便于查看）
    if (level === 'error') console.error(`[TJLoader] ${entry.time} ${redacted}`);
    else if (level === 'warn') console.warn(`[TJLoader] ${entry.time} ${redacted}`);
    else if (isDebugBuild) console.log(`[TJLoader] ${entry.time} ${redacted}`);
  },

  debug(message: string): void {
    this.log('debug', message);
  },
  info(message: string): void {
    this.log('info', message);
  },
  warn(message: string): void {
    this.log('warn', message);
  },
  error(message: string): void {
    this.log('error', message);
  },

  /** 取统一日志文本（供日志区展示、复制与导出；内容已脱敏）。 */
  getLogText(): string {
    if (logBuffer.length === 0) return '（暂无运行日志）';
    return logBuffer.map((e) => `[${e.time}] ${e.level.toUpperCase()} ${e.message}`).join('\n');
  },

  clear(): void {
    logBuffer.length = 0;
  },
};
