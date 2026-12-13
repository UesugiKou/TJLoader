import { defineStore } from 'pinia';
import { StorageService } from '@/services/storage';
import { CampusSyncService } from '@/services/campusSync';
import { parserRegistry } from '@/parsers';
import { defaultDisplayWeek } from '@/utils/nextClass';
import { alignTermKey, isViewingCurrentTerm, mergeTermOptions } from '@/utils/termOptions';
import type { Course, ParsedScheduleResult, ScheduleTermOption } from '@/types/campus';

export type CourseItem = Course;

const CACHE_KEY_COURSES = 'cached_courses';
const CACHE_KEY_TERMS = 'cached_schedule_terms';
const CACHE_KEY_COURSES_BY_TERM = 'cached_courses_by_term';
const CACHE_KEY_SELECTED_TERM = 'cached_schedule_selected_term';
/** 课表缓存更新时间戳（功能 3：缓存优先标注）。 */
const CACHE_KEY_SCHEDULE_UPDATED = 'cached_courses_updated_at';
/** 学期第 1 周周一日期（功能 2：下一节课推算；默认 2026-09-07）。 */
const CACHE_KEY_TERM_START = 'cached_term_start_date';
/** 课表缓存结构版本：v2 清理被当前课表污染的历史学期存档（见 loadCachedCourses）。 */
const CACHE_KEY_SCHEMA_VERSION = 'cached_schedule_schema_version';
const SCHEDULE_SCHEMA_VERSION = 2;
export const DEFAULT_TERM_START_DATE = '2026-09-07';

function formatParseError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return fallback;
}

export const useScheduleStore = defineStore('schedule', {
  state: () => ({
    currentWeek: 1,
    totalWeeks: 18,
    selectedTerm: '' as string,
    availableTerms: [] as ScheduleTermOption[],
    coursesByTerm: {} as Record<string, Course[]>,
    courses: [] as Course[],
    isLoading: false,
    error: null as string | null,
    /** 课表缓存最近一次成功同步的时间戳（毫秒；功能 3 标注用）。 */
    lastUpdatedAt: null as number | null,
    /** 学期第 1 周周一日期（YYYY-MM-DD；功能 2 下一节课推算用）。 */
    termStartDate: DEFAULT_TERM_START_DATE as string,
    /** termStartDate 是否来自缓存/同步的真实值（false 时为默认兜底，不据此跳周）。 */
    termStartDateKnown: false,
    /** 用户是否手动换过周；手动后不再自动跳到当前周（只影响初始显示周）。 */
    weekManuallySet: false,
  }),

  getters: {
    coursesForCurrentWeek: (state) => {
      return state.courses.filter((course) => course.weeks.includes(state.currentWeek));
    },
    /** 是否正在查看当前学期（今日列/红线/下一节课门控；历史学期为 false）。 */
    isViewingCurrentTerm: (state): boolean =>
      isViewingCurrentTerm(state.selectedTerm, state.availableTerms),
    currentTermOption: (state): ScheduleTermOption | undefined => {
      if (!state.selectedTerm) return state.availableTerms[0];
      return (
        state.availableTerms.find((t) => t.term === state.selectedTerm) || {
          term: state.selectedTerm,
          label: state.selectedTerm,
        }
      );
    },
  },

  actions: {
    /**
     * 加载本地沙箱缓存课表（严格真实数据优先：无缓存时保持空态，绝不自动注入 Mock 数据）
     */
    async loadCachedCourses() {
      this.isLoading = true;
      this.error = null;
      try {
        const [cachedCourses, cachedTerms, cachedByTerm, cachedSelected, cachedUpdated, cachedTermStart, cachedSchemaVersion] = await Promise.all([
          StorageService.get<Course[]>(CACHE_KEY_COURSES),
          StorageService.get<ScheduleTermOption[]>(CACHE_KEY_TERMS),
          StorageService.get<Record<string, Course[]>>(CACHE_KEY_COURSES_BY_TERM),
          StorageService.get<string>(CACHE_KEY_SELECTED_TERM),
          StorageService.get<number>(CACHE_KEY_SCHEDULE_UPDATED),
          StorageService.get<string>(CACHE_KEY_TERM_START),
          StorageService.get<number>(CACHE_KEY_SCHEMA_VERSION),
        ]);

        if (typeof cachedUpdated === 'number' && Number.isFinite(cachedUpdated)) {
          this.lastUpdatedAt = cachedUpdated;
        }
        if (typeof cachedTermStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cachedTermStart)) {
          this.termStartDate = cachedTermStart;
          this.termStartDateKnown = true;
        }

        if (Array.isArray(cachedTerms)) {
          // 遗留缓存自愈：双当前选项合并、cal- 键与归一化键统一。
          this.availableTerms = mergeTermOptions([], cachedTerms);
        }
        if (cachedByTerm && typeof cachedByTerm === 'object') {
          // cal-<id> 键存档不是可展示学期，一律清掉。
          this.coursesByTerm = Object.fromEntries(
            Object.entries(cachedByTerm).filter(([term]) => !term.startsWith('cal-'))
          );
        }
        if (cachedSelected) {
          // selectedTerm 停在 cal-<id> 键时对齐到归一化键，避免与
          // coursesByTerm/考试过滤键错位（2026-12-12 双症状）。
          this.selectedTerm = alignTermKey(cachedSelected, this.availableTerms);
          if (this.selectedTerm.startsWith('cal-')) this.selectedTerm = '';
        }
        // v2 迁移（一次性）：历史学期拉取曾被当前学期 calendarId 覆盖，
        // 当前课表被标成历史学期存档，缓存命中后永远不再重拉。清掉全部
        // 非当前学期存档并回到当前学期，用户重选历史学期即按正确
        // calendarId 重新拉取；当前学期存档与选项不受影响。
        if (cachedSchemaVersion !== SCHEDULE_SCHEMA_VERSION) {
          const currentTerm = this.availableTerms.find((t) => t.isCurrent)?.term;
          if (currentTerm) {
            this.coursesByTerm = this.coursesByTerm[currentTerm]
              ? { [currentTerm]: this.coursesByTerm[currentTerm] }
              : {};
            this.selectedTerm = currentTerm;
          }
          await StorageService.set(CACHE_KEY_SCHEMA_VERSION, SCHEDULE_SCHEMA_VERSION);
          await Promise.all([
            StorageService.set(CACHE_KEY_TERMS, this.availableTerms),
            StorageService.set(CACHE_KEY_COURSES_BY_TERM, this.coursesByTerm),
            StorageService.set(CACHE_KEY_SELECTED_TERM, this.selectedTerm),
          ]);
        }

        if (this.selectedTerm && Array.isArray(this.coursesByTerm[this.selectedTerm])) {
          this.courses = this.coursesByTerm[this.selectedTerm];
        } else if (
          Array.isArray(cachedCourses) &&
          cachedCourses.length > 0 &&
          // 选中历史学期但无该学期存档时，不得拿当前课表缓存冒充显示。
          (!this.selectedTerm ||
            !cachedCourses[0]?.term ||
            cachedCourses[0].term === this.selectedTerm)
        ) {
          this.courses = cachedCourses;
          if (!this.selectedTerm && cachedCourses[0]?.term) {
            this.selectedTerm = cachedCourses[0].term;
          }
        } else {
          this.courses = [];
        }

        this.recomputeTotalWeeks();
        // 打开默认显示当前周（手动换周后不再自动跳，见 applyCurrentWeekIfUntouched）。
        this.applyCurrentWeekIfUntouched();
      } catch (err) {
        this.error = formatParseError(err, '课表缓存读取失败，请稍后重试。');
        console.error('[ScheduleStore] loadCachedCourses error:', err);
      } finally {
        this.isLoading = false;
      }
    },

    recomputeTotalWeeks() {
      const maxWeek = this.courses.reduce((max, c) => {
        const cw = c.weeks && c.weeks.length > 0 ? Math.max(...c.weeks) : 0;
        return Math.max(max, cw);
      }, 18);
      this.totalWeeks = Math.max(18, Math.min(30, maxWeek));
      if (this.currentWeek > this.totalWeeks) {
        this.currentWeek = 1;
      }
    },

    async persistScheduleState() {
      await Promise.all([
        StorageService.set(CACHE_KEY_COURSES, this.courses),
        StorageService.set(CACHE_KEY_TERMS, this.availableTerms),
        StorageService.set(CACHE_KEY_COURSES_BY_TERM, this.coursesByTerm),
        StorageService.set(CACHE_KEY_SELECTED_TERM, this.selectedTerm),
        StorageService.set(CACHE_KEY_SCHEDULE_UPDATED, this.lastUpdatedAt),
        StorageService.set(CACHE_KEY_TERM_START, this.termStartDate),
      ]);
    },

    /** 设置学期第 1 周周一日期并持久化（同步时由 currentTermCalendar 的 beginDay 推算）。 */
    async setTermStartDate(date: string) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
      this.termStartDate = date;
      this.termStartDateKnown = true;
      await StorageService.set(CACHE_KEY_TERM_START, date);
    },

    /**
     * 未手动换周时把显示周设为当前周（钳制到 [1, totalWeeks]）。
     * termStartDate 仍为默认兜底（从未缓存/同步到真实值）时不跳，保持第 1 周。
     */
    applyCurrentWeekIfUntouched() {
      if (this.weekManuallySet || !this.termStartDateKnown) return;
      this.currentWeek = defaultDisplayWeek(this.termStartDate, this.totalWeeks);
    },

    /**
     * 应用包含学期信息的多学期解析结果并持久化
     */
    async applyParsedSchedule(result: ParsedScheduleResult, preferredTerm?: string) {
      if (Array.isArray(result.availableTerms) && result.availableTerms.length > 0) {
        this.availableTerms = mergeTermOptions(this.availableTerms, result.availableTerms);
      }

      if (result.coursesByTerm) {
        this.coursesByTerm = {
          ...this.coursesByTerm,
          ...result.coursesByTerm,
        };
      }

      // 自动同步（无 preferredTerm）拉的是当前学期：用户正查看历史学期时
      // 只更新缓存与选项，不把视图切走。selectedTerm 为 cal- 键时先对齐
      // 归一化键再查缓存，否则保持判定恒假、历史视图被切回当前。
      const alignedSelected = alignTermKey(this.selectedTerm, this.availableTerms);
      const preserveHistorical =
        !preferredTerm &&
        !!alignedSelected &&
        !isViewingCurrentTerm(alignedSelected, this.availableTerms) &&
        Array.isArray(this.coursesByTerm[alignedSelected]);
      // 显式选择 cal-<id> 学期且响应带归一化学期键时，选中键对齐响应键，
      // 与 coursesByTerm 存档键一致。
      const alignedPreferred =
        preferredTerm && preferredTerm.startsWith('cal-') && result.term
          ? result.term
          : preferredTerm;
      const targetTerm = preserveHistorical
        ? alignedSelected
        : alignedPreferred ||
          result.term ||
          alignedSelected ||
          this.availableTerms.find((t) => t.isCurrent)?.term ||
          this.availableTerms[0]?.term ||
          '';

      if (targetTerm) {
        this.selectedTerm = targetTerm;
        if (!this.availableTerms.some((t) => t.term === targetTerm)) {
          this.availableTerms = [
            // 显式选择的历史学期不得标为当前学期（曾导致考试按历史
            // calendarId 查询、当前判定错位）。
            { term: targetTerm, label: targetTerm, isCurrent: !preferredTerm },
            ...this.availableTerms,
          ];
        }
        if (result.courses.length > 0) {
          const archiveTerm = result.term || targetTerm;
          this.coursesByTerm = {
            ...this.coursesByTerm,
            [archiveTerm]: result.courses,
          };
        }
        this.courses = this.coursesByTerm[targetTerm] ?? result.courses;
      } else {
        this.courses = result.courses;
      }

      this.recomputeTotalWeeks();
      this.error = null;
      // 功能 3：成功解析即记一次缓存更新时间；功能 2：同步结果带学期起始日时更新。
      this.lastUpdatedAt = Date.now();
      if (result.termStartDate && /^\d{4}-\d{2}-\d{2}$/.test(result.termStartDate)) {
        this.termStartDate = result.termStartDate;
        this.termStartDateKnown = true;
      }
      // 同步到当前学期时默认显示当前周；应用的是历史学期则不跳
      // （历史学期由 selectTerm 的最早周逻辑处理），手动换周后也不跳。
      const appliedIsHistorical =
        !!targetTerm &&
        this.availableTerms.find((t) => t.term === targetTerm)?.isCurrent === false;
      if (!appliedIsHistorical) {
        this.applyCurrentWeekIfUntouched();
      }
      await this.persistScheduleState();
      // 课表刷新后 Look 课程映射失效，下次打开课程详情重新映射。
      try {
        const { LookReplayService } = await import('@/services/lookReplay');
        LookReplayService.invalidateCaches();
      } catch {
        /* 缓存失效失败不阻断课表应用 */
      }
    },

    /**
     * 切换课表学期（含历史学期）：若本地已缓存则直接切换，否则自动从教务系统拉取该学期课表
     */
    async selectTerm(term: string, options: { fetchIfMissing?: boolean } = {}) {
      if (!term) return;
      // cal-<id> 键对齐归一化键后查缓存/设选中，避免同学期双键。
      term = alignTermKey(term, this.availableTerms);
      this.selectedTerm = term;
      this.error = null;

      if (Array.isArray(this.coursesByTerm[term])) {
        this.courses = this.coursesByTerm[term];
        this.recomputeTotalWeeks();
        if (isViewingCurrentTerm(term, this.availableTerms)) {
          // 切回当前学期：恢复默认当前周。
          this.weekManuallySet = false;
          this.applyCurrentWeekIfUntouched();
        } else if (this.courses.length > 0) {
          // 历史学期：显示最早有课周，不套用当前周逻辑。
          const earliest = Math.min(...this.courses.flatMap((c) => c.weeks));
          if (Number.isFinite(earliest) && earliest >= 1) {
            this.currentWeek = earliest;
          }
        }
        await StorageService.set(CACHE_KEY_COURSES, this.courses);
        await StorageService.set(CACHE_KEY_SELECTED_TERM, this.selectedTerm);
        return;
      }

      if (options.fetchIfMissing !== false) {
        const termOpt =
          this.availableTerms.find((t) => t.term === term) || {
            term,
            label: term,
          };
        await this.refreshFromParser(undefined, termOpt);
      }
    },

    /**
     * 刷新并解析课表（传入原始载荷时直接解析；无载荷时调用真实同步或仅在 DEV 下使用 Mock）
     */
    async refreshFromParser(rawData?: string | object, termOption?: ScheduleTermOption) {
      this.isLoading = true;
      this.error = null;
      try {
        const parser = parserRegistry.getActiveParser();

        if (rawData !== undefined) {
          if ('parseScheduleWithTerms' in parser && typeof (parser as any).parseScheduleWithTerms === 'function') {
            const result: ParsedScheduleResult = await (parser as any).parseScheduleWithTerms(rawData);
            await this.applyParsedSchedule(result, termOption?.term);
          } else {
            const parsed = await parser.parseSchedule(rawData);
            await this.applyParsedSchedule(
              { term: termOption?.term, availableTerms: [], courses: parsed },
              termOption?.term
            );
          }
          return;
        }

        if (parser.id === 'tongji-1-parser') {
          const result = await CampusSyncService.fetchSchedule(termOption || this.currentTermOption);
          await this.applyParsedSchedule(result, termOption?.term);
          return;
        }

        if (import.meta.env.DEV) {
          const parsed = await parser.parseSchedule('');
          await this.applyParsedSchedule(
            { term: termOption?.term, availableTerms: [], courses: parsed },
            termOption?.term
          );
          return;
        }

        this.courses = [];
      } catch (err) {
        this.error = formatParseError(err, '课表刷新与解析失败，请检查登录状态或稍后重试。');
        console.error('[ScheduleStore] refreshFromParser error:', err);
      } finally {
        this.isLoading = false;
      }
    },

    clearError() {
      this.error = null;
    },

    setWeek(week: number) {
      if (week >= 1 && week <= this.totalWeeks) {
        this.currentWeek = week;
        // 手动换周后，缓存加载/同步不再自动跳回当前周。
        this.weekManuallySet = true;
      }
    },

    async saveCourses(courses: Course[], term?: string) {
      const targetTerm = term || this.selectedTerm || courses[0]?.term || '';
      this.courses = courses;
      if (targetTerm) {
        this.selectedTerm = targetTerm;
        this.coursesByTerm = { ...this.coursesByTerm, [targetTerm]: courses };
      }
      this.recomputeTotalWeeks();
      this.error = null;
      await this.persistScheduleState();
    },

    reset() {
      this.currentWeek = 1;
      this.totalWeeks = 18;
      this.selectedTerm = '';
      this.availableTerms = [];
      this.coursesByTerm = {};
      this.courses = [];
      this.isLoading = false;
      this.error = null;
      this.lastUpdatedAt = null;
      this.termStartDate = DEFAULT_TERM_START_DATE;
      this.termStartDateKnown = false;
      this.weekManuallySet = false;
    },
  },
});
