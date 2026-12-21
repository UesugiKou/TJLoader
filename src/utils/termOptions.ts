import type { ScheduleTermOption } from '@/types/campus';

/**
 * 学期选项工具（历史学期课表）。
 *
 * 数据来源：GET /api/baseresservice/schoolCalendar/list
 * （2026-12-09 真凭证探针验证：200、66 项，currentTermFlag 项 id 与
 * currentTermCalendar 的 schoolCalendar.id 一致）。列表项除 id /
 * currentTermFlag 外的名称、起始日字段名未经逐项记录，故解析层做多别名防御；
 * 名称无法归一化时以 calendarId 作学期键，选中后由 applyTermOption 强制对齐缓存键。
 */

/** 归一化学期编码："2026-2027学年第一学期" / "2026-2027-1" → "2026-2027-1"；无法识别返回 null。 */
export function normalizeTermName(raw: unknown): string | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const standard = text.match(/(\d{4})\s*-\s*(\d{4})\s*-\s*([123])/);
  if (standard) return `${standard[1]}-${standard[2]}-${standard[3]}`;
  const cn = text.match(/(\d{4})\s*-\s*(\d{4}).*?第?([一二三123])学期/);
  if (cn) {
    const digit = cn[3] === '一' ? '1' : cn[3] === '二' ? '2' : cn[3] === '三' ? '3' : cn[3];
    return `${cn[1]}-${cn[2]}-${digit}`;
  }
  return null;
}

/** 学期短标签："2026-2027-1" → "2026-2027 第1学期"（窄下拉里不截断）。 */
export function formatTermShortLabel(opt: ScheduleTermOption): string {
  const normalized = normalizeTermName(opt.term) ?? normalizeTermName(opt.label);
  if (normalized) {
    const [y1, y2, n] = normalized.split('-');
    return `${y1}-${y2} 第${n}学期`;
  }
  return opt.label || opt.term;
}

function parseBeginDay(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // 秒级时间戳补齐到毫秒（beginDay 实测为时间戳，见 currentTermCalendar）。
    return raw < 1e11 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const t = Date.parse(raw.trim().replace(/\//g, '-'));
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

interface ParsedTermOption extends ScheduleTermOption {
  beginAt: number | null;
}

/**
 * 解析 schoolCalendar/list 响应为学期选项：
 * 只保留已开始的学期（当前学期恒保留），按起始日倒序，最多 limit 个
 * （66 项全量含远古/未来学期，全放进选择器不可用；12 个覆盖本科+研究生跨度）。
 */
export function parseSchoolCalendarList(
  payload: unknown,
  now: Date = new Date(),
  limit = 12
): ScheduleTermOption[] {
  const root = payload as Record<string, unknown> | unknown[] | null;
  const data = Array.isArray(root) ? root : (root?.data as unknown);
  const pickList = (v: unknown): unknown[] | null => {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const k of ['list', 'records', 'dataList', 'rows', 'data']) {
        const found = pickList(o[k]);
        if (found) return found;
      }
    }
    return null;
  };
  const list = pickList(data) ?? [];

  const byCalendarId = new Map<string, ParsedTermOption>();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const calendarIdRaw = item.id ?? item.calendarId ?? item.value;
    if (calendarIdRaw === undefined || calendarIdRaw === null || calendarIdRaw === '') continue;
    const calendarId = String(calendarIdRaw);
    const nested = (item.schoolCalendar ?? item.calendar) as
      | Record<string, unknown>
      | undefined;
    const name = String(
      item.name ??
        item.calendarName ??
        item.termName ??
        item.nameI18n ??
        item.calendarNameI18n ??
        item.termNameI18n ??
        item.semesterName ??
        item.schoolCalendarName ??
        item.xqmc ??
        item.label ??
        item.title ??
        nested?.name ??
        nested?.calendarName ??
        nested?.termName ??
        ''
    ).trim();
    const beginAt = parseBeginDay(
      item.beginDay ?? item.startDate ?? item.beginDate ?? item.startDay ?? item.startTime ??
        nested?.beginDay ?? nested?.startDate
    );
    const isCurrent = Boolean(item.currentTermFlag ?? item.isCurrent ?? item.current);
    // 名称别名未命中时通用扫描：任一字符串字段（含嵌套）含学期编码/中文名
    // 即归一化采用，避免整表退化为 cal-<id> 键（2026-12-12 历史学期/考试
    // 双症状：cal- 键与遗留归一化键并存、selectedTerm 停在 cal- 键上，
    // 自动同步把历史视图切回当前、考试按历史 calendarId 查成空）。
    let scannedTerm: string | null = null;
    if (!normalizeTermName(name)) {
      const scan = (obj: Record<string, unknown> | undefined) => {
        if (!obj || scannedTerm) return;
        for (const v of Object.values(obj)) {
          if (typeof v === 'string') {
            scannedTerm = normalizeTermName(v);
            if (scannedTerm) return;
          }
        }
      };
      scan(item);
      scan(nested);
    }
    const term = normalizeTermName(name) ?? scannedTerm ?? `cal-${calendarId}`;
    const label =
      name ||
      (beginAt
        ? `${new Date(beginAt).getFullYear()}年${new Date(beginAt).getMonth() + 1}月学期`
        : term);
    const prev = byCalendarId.get(calendarId);
    byCalendarId.set(calendarId, {
      term: prev && !prev.term.startsWith('cal-') ? prev.term : term,
      label: prev?.label && prev.label !== prev.term ? prev.label : label,
      calendarId,
      isCurrent: isCurrent || prev?.isCurrent || false,
      beginAt: beginAt ?? prev?.beginAt ?? null,
    });
  }

  const nowMs = now.getTime();
  // 当前学期归一化键：晚于它的归一化学期必为未来学期。beginDay 字段
  // 别名未命中时 beginAt 为 null、未来过滤失效，曾把未来/无名日历项
  // 以 cal-<id> 形态漏进选择器顶部（2026-12-12 真机 cal-122/121/116）。
  const currentTermKey = Array.from(byCalendarId.values()).find(
    (o) => o.isCurrent && !o.term.startsWith('cal-')
  )?.term;
  const started = Array.from(byCalendarId.values()).filter((o) => {
    if (o.isCurrent) return true;
    // 名称无法归一化的非当前项不进选择器：内部 calendarId 不是学期名，
    // 展示出来只会误导（未来学期与特殊日历项多属此类）。
    if (o.term.startsWith('cal-')) return false;
    if (currentTermKey && o.term > currentTermKey) return false;
    return o.beginAt === null || o.beginAt <= nowMs;
  });
  started.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    const byBegin = (b.beginAt ?? 0) - (a.beginAt ?? 0);
    if (byBegin !== 0) return byBegin;
    return b.term.localeCompare(a.term);
  });
  // 当前学期恒保留；其余按倒序截断到 limit。
  const current = started.filter((o) => o.isCurrent);
  const rest = started.filter((o) => !o.isCurrent).slice(0, Math.max(0, limit - current.length));
  return [...current, ...rest]
    .sort((a, b) => (b.beginAt ?? 0) - (a.beginAt ?? 0) || b.term.localeCompare(a.term))
    .map(({ beginAt: _beginAt, ...opt }) => opt);
}

/**
 * 合并学期选项（incoming 优先补 calendarId/isCurrent/label）。
 * incoming 中出现 isCurrent=true 时，其余选项的 isCurrent 一律清掉，避免双当前。
 */
export function mergeTermOptions(
  existing: ScheduleTermOption[],
  incoming: ScheduleTermOption[]
): ScheduleTermOption[] {
  const merged = new Map<string, ScheduleTermOption>();
  // 遗留缓存里的非当前 cal-<id> 选项一律清掉（无名/未来日历项，
  // 2026-12-12 真机选择器顶部三项）；当前 cal- 项保留待与归一化键合并。
  for (const opt of existing) {
    if (opt.term.startsWith('cal-') && !opt.isCurrent) continue;
    merged.set(opt.term, { ...opt });
  }
  // calendarId 相同但学期键不同（如旧缓存 cal-<id> 与新归一化键）时合并为新键。
  const termByCalendarId = new Map<string, string>();
  for (const opt of merged.values()) {
    if (opt.calendarId) termByCalendarId.set(opt.calendarId, opt.term);
  }
  for (const opt of incoming) {
    if (opt.term.startsWith('cal-') && !opt.isCurrent) continue;
    const aliasTerm = opt.calendarId ? termByCalendarId.get(opt.calendarId) : undefined;
    const prev = merged.get(opt.term) ?? (aliasTerm ? merged.get(aliasTerm) : undefined);
    if (aliasTerm && aliasTerm !== opt.term) merged.delete(aliasTerm);
    merged.set(opt.term, {
      term: opt.term,
      label: opt.label || prev?.label || opt.term,
      calendarId: opt.calendarId || prev?.calendarId,
      isCurrent: opt.isCurrent ?? prev?.isCurrent,
    });
    if (opt.calendarId) termByCalendarId.set(opt.calendarId, opt.term);
  }
  let result = Array.from(merged.values());
  // 当前学期去重统一：遗留归一化键（无 calendarId）与列表 cal-<id> 键
  // 同为当前学期时合并为归一化键并带上 calendarId，避免双当前选项并存、
  // selectedTerm 与选项键错位（2026-12-12 双症状根因之一）。
  const currents = result.filter((o) => o.isCurrent);
  if (currents.length > 1) {
    const normalized = currents.find((o) => !o.term.startsWith('cal-'));
    const withId = currents.find((o) => o.calendarId);
    if (normalized && withId && normalized !== withId) {
      normalized.calendarId = normalized.calendarId || withId.calendarId;
      result = result.filter((o) => o !== withId);
    }
    // 仍有多个当前标记时只保留带 calendarId / 归一化键者，其余清标记。
    const keep =
      result.find((o) => o.isCurrent && o.calendarId && !o.term.startsWith('cal-')) ??
      result.find((o) => o.isCurrent && o.calendarId) ??
      result.find((o) => o.isCurrent);
    for (const opt of result) opt.isCurrent = opt === keep;
  }
  return result.sort((a, b) => b.term.localeCompare(a.term));
}

/** 两个学期键是否指同一学期：原样相等，或归一化后相等（如中文名与编码）。 */
export function termKeysMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const na = normalizeTermName(a);
  const nb = normalizeTermName(b);
  return na !== null && na === nb;
}

/**
 * 为学期选项解析真实 calendarId（纯函数）。
 * 顺序：选项自带 calendarId → cal-<id> 键内嵌 id → 学期列表按学期键匹配
 * → 选项标为当前学期时取列表中当前项。解析不到返回 undefined，
 * 调用方必须报错/降级，绝不能把学期编码冒充 calendarId 请求
 * （服务端对未知 calendarId 返回 200 + 0 条，会把好缓存覆盖成空）。
 */
export function resolveCalendarIdForTerm(
  termOption: ScheduleTermOption | undefined,
  options: ScheduleTermOption[] = []
): string | undefined {
  if (termOption?.calendarId) return termOption.calendarId;
  const calKey = termOption?.term?.match(/^cal-(.+)$/);
  if (calKey) return calKey[1];
  if (termOption?.term) {
    const byTerm = options.find((o) => o.calendarId && termKeysMatch(o.term, termOption.term));
    if (byTerm?.calendarId) return byTerm.calendarId;
  }
  if (termOption?.isCurrent) {
    return options.find((o) => o.isCurrent)?.calendarId;
  }
  return undefined;
}

/**
 * 是否正在查看当前学期（今日列/红线/下一节课的门控）。
 * 无选项或无 isCurrent 标记（旧缓存）时按当前学期处理，保持既有行为。
 */
export function isViewingCurrentTerm(
  selectedTerm: string,
  options: ScheduleTermOption[]
): boolean {
  if (!selectedTerm || options.length === 0) return true;
  const current = options.find((o) => o.isCurrent);
  if (!current) return true;
  return selectedTerm === current.term;
}

/**
 * 把 cal-<id> 选中键对齐到同学期的归一化键（经选项 calendarId 别名）。
 * 无别名时原样返回。用于 selectedTerm/coursesByTerm 键迁移与历史视图保持。
 */
export function alignTermKey(
  term: string,
  options: ScheduleTermOption[]
): string {
  if (!term.startsWith('cal-')) return term;
  const id = term.slice(4);
  const alias = options.find(
    (o) => o.calendarId === id && !o.term.startsWith('cal-')
  );
  return alias?.term ?? term;
}

/**
 * 课表响应学期与请求学期是否不一致（服务端忽略 calendarId、恒返回
 * 当前学期时的防污染判定）：请求为归一化键，响应课程自带学期标记
 * 全部指向另一学期，或响应学期键明确不同 → true。
 * 请求为 cal- 键或响应无学期信息时无法判定，返回 false（不误杀）。
 */
export function detectTermMismatch(
  requestedTerm: string | undefined,
  responseTerm: string | undefined,
  courseTerms: (string | undefined)[]
): boolean {
  if (!requestedTerm || requestedTerm.startsWith('cal-')) return false;
  const requested = normalizeTermName(requestedTerm) ?? requestedTerm;
  const tagged = courseTerms
    .map((t) => (t ? normalizeTermName(t) ?? t : null))
    .filter((t): t is string => Boolean(t));
  if (tagged.length > 0) {
    return tagged.every((t) => t !== requested);
  }
  if (responseTerm) {
    const resp = normalizeTermName(responseTerm) ?? responseTerm;
    return resp !== requested;
  }
  return false;
}

/**
 * 学期行展示标签（纯函数）：选项归一化名优先；选项缺失/标签为空/cal- 键时
 * 按学期起始日推导学年学期（9 月开学=第1学期，2 月开学=第2学期），
 * 保证学期行左侧永远有明确文字（2026-12-21 真机学期名空白）。
 */
export function resolveSelectedTermLabel(
  option: ScheduleTermOption | undefined,
  termStartDate?: string | null
): string {
  if (option) {
    const normalized = normalizeTermName(option.term) ?? normalizeTermName(option.label);
    if (normalized) {
      const [y1, y2, n] = normalized.split('-');
      return `${y1}-${y2} 第${n}学期`;
    }
    const label = (option.label ?? '').trim();
    if (label && !label.startsWith('cal-')) return label;
  }
  if (termStartDate) {
    const d = new Date(termStartDate);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      if (m >= 8) return `${y}-${y + 1} 第1学期`;
      if (m <= 3) return `${y - 1}-${y} 第2学期`;
      return `${y - 1}-${y} 第3学期`;
    }
  }
  return '选择学期';
}
