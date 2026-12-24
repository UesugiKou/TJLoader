import { defineStore } from 'pinia';
import { StorageService } from '@/services/storage';
import { CampusSyncService } from '@/services/campusSync';
import { parserRegistry } from '@/parsers';
import { normalizeTermName, termKeysMatch } from '@/utils/termOptions';
import { sortCampuses, sortBuildingsByCampus, effectiveCampus } from '@/utils/classroomFilter';
import type { ExamSchedule, EmptyClassroom, ScheduleTermOption } from '@/types/campus';

export interface ExamWithMeta extends ExamSchedule {
  /** 倒计时文本（如 "3天后"、"今天 14:00"、"已结束"、"非考试考核"） */
  countdownText: string;
  /** 紧迫程度级别 */
  urgencyLevel: 'past' | 'today' | 'urgent' | 'normal' | 'assessment';
}

const CACHE_KEY_EXAMS = 'cached_exams';
const CACHE_KEY_CLASSROOMS = 'cached_classrooms';
/** 考试/教室缓存更新时间戳（功能 3：缓存优先标注）。 */
const CACHE_KEY_EXAMS_UPDATED = 'cached_exams_updated_at';
const CACHE_KEY_CLASSROOMS_UPDATED = 'cached_classrooms_updated_at';
/** 空教室按周缓存：{ [week]: { data, updatedAt } }，当日优先读缓存秒开。 */
const CACHE_KEY_CLASSROOMS_BY_WEEK = 'cached_classrooms_by_week';
interface ClassroomWeekCache { data: EmptyClassroom[]; updatedAt: number }
/** 空教室刷新去重：同周同模式并发只发一次请求（后台刷新/预取/手动互不重复）。 */
const classroomRefreshInflight = new Map<string, Promise<void>>();

function formatParseError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return fallback;
}

function enrichExamsWithMeta(exams: ExamSchedule[]): ExamWithMeta[] {
  const now = new Date();

  const list: ExamWithMeta[] = exams.map((exam) => {
    if (exam.entryType === 'assessment' || (!exam.date && !exam.location)) {
      return {
        ...exam,
        countdownText: '非考试考核',
        urgencyLevel: 'assessment',
      };
    }

    let countdownText = '时间待定';
    let urgencyLevel: ExamWithMeta['urgencyLevel'] = 'normal';

    if (exam.date && /^\d{4}-\d{2}-\d{2}$/.test(exam.date)) {
      const timePart = exam.startTime || '09:00';
      const examDate = new Date(`${exam.date}T${timePart}:00`);

      if (!isNaN(examDate.getTime())) {
        const diffMs = examDate.getTime() - now.getTime();
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

        if (diffMs < 0) {
          countdownText = exam.status === 'ongoing' ? '进行中' : '已结束';
          urgencyLevel = 'past';
        } else if (diffDays <= 1) {
          countdownText = `今天 ${timePart}`;
          urgencyLevel = 'today';
        } else if (diffDays <= 3) {
          countdownText = `${diffDays} 天后`;
          urgencyLevel = 'urgent';
        } else {
          countdownText = `${diffDays} 天后`;
          urgencyLevel = 'normal';
        }
      }
    }

    return {
      ...exam,
      countdownText,
      urgencyLevel,
    };
  });

  const rank = (u: ExamWithMeta['urgencyLevel']) => {
    if (u === 'today') return 0;
    if (u === 'urgent') return 1;
    if (u === 'normal') return 2;
    if (u === 'assessment') return 3;
    return 4;
  };

  return list.sort((a, b) => {
    const diff = rank(a.urgencyLevel) - rank(b.urgencyLevel);
    if (diff !== 0) return diff;
    return (a.date || '').localeCompare(b.date || '');
  });
}

export const useCampusServiceStore = defineStore('campusService', {
  state: () => ({
    exams: [] as ExamSchedule[],
    selectedExamTerm: 'all' as string,
    classrooms: [] as EmptyClassroom[],
    isLoadingExams: false,
    isLoadingClassrooms: false,
    examsError: null as string | null,
    classroomsError: null as string | null,
    selectedCampus: 'all' as 'all' | '四平路校区' | '嘉定校区' | '沪西校区' | string,
    selectedBuilding: 'all',
    /** 功能 1：空教室筛选（周次 / 星期；'all' 表示不过滤）。 */
    selectedWeek: 'all' as number | 'all',
    selectedWeekday: 'all' as number | 'all',
    /** 节次多选（连续自习）：空数组表示不过滤；非空时只显示所选节次均空闲的教室。 */
    selectedSections: [] as number[],
    /** 考试/教室缓存最近一次成功同步的时间戳（毫秒；功能 3 标注用）。 */
    examsLastUpdatedAt: null as number | null,
    classroomsLastUpdatedAt: null as number | null,
  }),

  getters: {
    /**
     * 带倒计时与元数据的高级考试列表（全部学期）
     */
    sortedExamsWithMeta: (state): ExamWithMeta[] => {
      return enrichExamsWithMeta(state.exams);
    },

    /**
     * 按当前选中学期筛选后的考试日程（未标注 term 的考试项在无匹配学期时按当前列表保留或精确过滤）
     */
    filteredExamsWithMeta: (state): ExamWithMeta[] => {
      const target = state.selectedExamTerm;
      if (!target || target === 'all') {
        return enrichExamsWithMeta(state.exams);
      }
      const hasTermTagged = state.exams.some((e) => Boolean(e.term));
      if (!hasTermTagged) {
        return enrichExamsWithMeta(state.exams);
      }
      // 学期键归一化比较：中文名/编码/cal-<id> 等键形态不一致时不误过滤成 0。
      return enrichExamsWithMeta(
        state.exams.filter((e) => e.term !== undefined && termKeysMatch(e.term, target))
      );
    },

    availableExamTerms: (state): string[] => {
      return Array.from(new Set(state.exams.map((e) => e.term).filter(Boolean) as string[])).sort(
        (a, b) => b.localeCompare(a)
      );
    },

    /**
     * 当前教室数据中存在的全部校区选项
     */
    availableCampuses: (state): string[] => {
      const campuses = Array.from(
        new Set(state.classrooms.map((c) => effectiveCampus(c.campus, c.building)).filter(Boolean))
      );
      return ['all', ...sortCampuses(campuses)];
    },

    /**
     * 当前筛选校区下可用的教学楼选项
     */
    availableBuildings: (state): string[] => {
      const filtered = state.selectedCampus === 'all'
        ? state.classrooms
        : state.classrooms.filter(
            (c) => effectiveCampus(c.campus, c.building) === state.selectedCampus
          );

      const campusByBuilding = new Map<string, Set<string>>();
      for (const room of filtered) {
        if (!room.building) continue;
        const set = campusByBuilding.get(room.building) ?? new Set<string>();
        set.add(effectiveCampus(room.campus, room.building));
        campusByBuilding.set(room.building, set);
      }
      const buildings = sortBuildingsByCampus(
        Array.from(campusByBuilding, ([building, campuses]) => ({ building, campuses }))
      ).map((e) => e.building);
      return ['all', ...buildings];
    },

    /**
     * 当前教室数据中存在的周次选项（功能 1）
     */
    availableWeeks: (state): number[] => {
      const weeks = Array.from(
        new Set(state.classrooms.map((c) => c.week).filter((w): w is number => typeof w === 'number'))
      );
      return weeks.sort((a, b) => a - b);
    },

    /**
     * 经过校区、教学楼、周次、星期、节次五重筛选的教室列表（功能 1）。
     * 行缺失某字段时视为匹配（不因缺字段而漏掉教室）；
     * 节次多选只保留所选节次全部空闲的教室（连续自习语义）。
     */
    filteredClassrooms: (state): EmptyClassroom[] => {
      return state.classrooms.filter((item) => {
        const matchCampus =
          state.selectedCampus === 'all' ||
          effectiveCampus(item.campus, item.building) === state.selectedCampus;
        const matchBuilding = state.selectedBuilding === 'all' || item.building === state.selectedBuilding;
        const matchWeek =
          state.selectedWeek === 'all' || item.week === undefined || item.week === state.selectedWeek;
        const matchWeekday =
          state.selectedWeekday === 'all' ||
          !item.weekdays ||
          item.weekdays.length === 0 ||
          item.weekdays.includes(state.selectedWeekday);
        const matchSection =
          state.selectedSections.length === 0 ||
          state.selectedSections.every((sec) => item.availableSections.includes(sec));
        return matchCampus && matchBuilding && matchWeek && matchWeekday && matchSection;
      });
    },
  },

  actions: {
    /**
     * 加载考试日程数据（严格真实数据优先：无缓存且非强制刷新时保持空态，绝不注入 Mock）
     */
    async loadExams(forceRefresh = false, termOption?: ScheduleTermOption) {
      this.isLoadingExams = true;
      this.examsError = null;
      try {
        if (!forceRefresh) {
          const [cached, cachedUpdated] = await Promise.all([
            StorageService.get<ExamSchedule[]>(CACHE_KEY_EXAMS),
            StorageService.get<number>(CACHE_KEY_EXAMS_UPDATED),
          ]);
          this.exams = Array.isArray(cached) ? cached : [];
          if (typeof cachedUpdated === 'number' && Number.isFinite(cachedUpdated)) {
            this.examsLastUpdatedAt = cachedUpdated;
          }
          return;
        }

        const parser = parserRegistry.getActiveParser();
        if (parser.id === 'tongji-1-parser') {
          const result = await CampusSyncService.fetchExams(termOption);
          await this.saveExams(result, termOption?.term);
          if (
            result.length === 0 &&
            termOption?.isCurrent === false &&
            !this.examsError
          ) {
            // 历史学期查无考试时明确提示，避免用户停在历史学期刷新
            // 当前考试却只看到静默空态（2026-12-12 双症状）。
            this.examsError =
              '所选历史学期未返回考试安排；查看本学期考试请切回当前学期后刷新。';
          }
          return;
        }

        if (import.meta.env.DEV && parser.parseExams) {
          const result = await parser.parseExams('');
          await this.saveExams(result, termOption?.term);
          return;
        }

        this.exams = [];
      } catch (err) {
        this.examsError = formatParseError(err, '考试日程解析失败，请稍后重试。');
        console.error('[CampusServiceStore] loadExams error:', err);
      } finally {
        this.isLoadingExams = false;
      }
    },

    /**
     * 加载空教室（缓存优先秒开 + 后台静默刷新）：
     * - 任意年龄的按周缓存都先上屏（旧版只认当日缓存，跨天首开必等网络全程）；
     *   超过 10 分钟后台刷新，失败保留缓存不报错。
     * - 无按周缓存时回退扁平缓存先上屏（周次匹配或未指定周），再后台刷新。
     * - forceRefresh 为手动刷新：保留现有列表、等新数据回来替换。
     * - 成功后预取下一周进缓存（切周秒开），预取不改当前显示。
     */
    async loadClassrooms(forceRefresh = false, week?: number) {
      const targetWeek =
        week && Number.isFinite(week) && week >= 1
          ? Math.floor(week)
          : typeof this.selectedWeek === 'number'
            ? this.selectedWeek
            : undefined;
      if (!forceRefresh) {
        const byWeek =
          (await StorageService.get<Record<string, ClassroomWeekCache>>(
            CACHE_KEY_CLASSROOMS_BY_WEEK
          )) ?? {};
        const hit = targetWeek ? byWeek[String(targetWeek)] : undefined;
        if (hit && Array.isArray(hit.data) && hit.data.length) {
          this.classrooms = hit.data;
          this.classroomsLastUpdatedAt = hit.updatedAt;
          this.classroomsError = null;
          if (Date.now() - hit.updatedAt > 10 * 60 * 1000) {
            void this.refreshClassrooms(targetWeek)
              .then(() => this.prefetchNextWeek(targetWeek))
              .catch(() => undefined);
          } else {
            void this.prefetchNextWeek(targetWeek);
          }
          return;
        }
        // 无按周缓存：扁平缓存周次匹配时先上屏，后台刷新替换。
        const flat = await StorageService.get<EmptyClassroom[]>(CACHE_KEY_CLASSROOMS);
        const flatWeek = Array.isArray(flat)
          ? flat.find((c) => typeof c.week === 'number')?.week
          : undefined;
        if (Array.isArray(flat) && flat.length && (!targetWeek || flatWeek === targetWeek)) {
          this.classrooms = flat;
          this.classroomsError = null;
          void this.refreshClassrooms(targetWeek)
            .then(() => this.prefetchNextWeek(targetWeek))
            .catch(() => undefined);
          return;
        }
      }
      this.isLoadingClassrooms = true;
      try {
        await this.refreshClassrooms(targetWeek);
        this.classroomsError = null;
        void this.prefetchNextWeek(targetWeek);
      } catch (err) {
        // 拉取失败时回退任意已有缓存，避免空态；已有列表则保留不报错。
        if (!this.classrooms.length) {
          const cached = await StorageService.get<EmptyClassroom[]>(CACHE_KEY_CLASSROOMS);
          if (Array.isArray(cached) && cached.length) {
            this.classrooms = cached;
          } else {
            this.classroomsError = formatParseError(err, '空闲教室解析失败，请稍后重试。');
          }
        }
        console.error('[CampusServiceStore] loadClassrooms error:', err);
      } finally {
        this.isLoadingClassrooms = false;
      }
    },

    /** 预取下一周到按周缓存（缺失或超过 1 天才拉），不改当前显示、失败静默。 */
    async prefetchNextWeek(week?: number) {
      if (!week || week >= 18) return;
      const next = week + 1;
      try {
        const byWeek =
          (await StorageService.get<Record<string, ClassroomWeekCache>>(
            CACHE_KEY_CLASSROOMS_BY_WEEK
          )) ?? {};
        const hit = byWeek[String(next)];
        if (hit && Date.now() - hit.updatedAt < 24 * 60 * 60 * 1000) return;
        await this.refreshClassrooms(next, true);
      } catch {
        // 预取失败静默，下次进入再试。
      }
    },

    async refreshClassrooms(week?: number, cacheOnly = false) {
      const key = `${week ?? 'current'}:${cacheOnly ? 'cache' : 'show'}`;
      const inflight = classroomRefreshInflight.get(key);
      if (inflight) return inflight;
      const task = (async () => {
        const parser = parserRegistry.getActiveParser();
        if (parser.id === 'tongji-1-parser') {
          const result = await CampusSyncService.fetchClassrooms(week);
          await this.saveClassrooms(result, week, cacheOnly);
          return;
        }
        if (import.meta.env.DEV && parser.parseClassrooms) {
          const result = await parser.parseClassrooms('');
          await this.saveClassrooms(result, week, cacheOnly);
          return;
        }
        if (!cacheOnly) this.classrooms = [];
      })();
      classroomRefreshInflight.set(key, task);
      try {
        await task;
      } finally {
        classroomRefreshInflight.delete(key);
      }
    },

    async saveExams(exams: ExamSchedule[], term?: string) {
      const normalizedTerm = term ? normalizeTermName(term) ?? term : undefined;
      // 空覆盖防线（2026-12-12 考试回归）：拉取返回空且已有非空缓存时
      // 保留旧数据并标注，绝不静默把好缓存覆盖成 0（未知 calendarId
      // 时服务端返回 200 + 0 条，正是此类假空）。内存为空时先读磁盘缓存。
      if (exams.length === 0) {
        let existing = this.exams;
        if (existing.length === 0) {
          const cached = await StorageService.get<ExamSchedule[]>(CACHE_KEY_EXAMS);
          existing = Array.isArray(cached) ? cached : [];
        }
        const relevant = normalizedTerm
          ? existing.filter((e) => !e.term || termKeysMatch(e.term, normalizedTerm))
          : existing;
        if (relevant.length > 0) {
          this.exams = existing;
          this.examsError = '本次同步未返回考试安排，已保留上次数据；请稍后重试刷新。';
          return;
        }
      }
      if (normalizedTerm) {
        const others = this.exams.filter(
          (e) => e.term && !termKeysMatch(e.term, normalizedTerm)
        );
        const tagged = exams.map((e) => ({
          ...e,
          term: e.term ? normalizeTermName(e.term) ?? e.term : normalizedTerm,
        }));
        this.exams = [...tagged, ...others];
      } else {
        this.exams = exams;
      }
      this.examsError = null;
      // 功能 3：成功保存即记一次缓存更新时间。
      this.examsLastUpdatedAt = Date.now();
      await Promise.all([
        StorageService.set(CACHE_KEY_EXAMS, this.exams),
        StorageService.set(CACHE_KEY_EXAMS_UPDATED, this.examsLastUpdatedAt),
      ]);
    },

    async saveClassrooms(classrooms: EmptyClassroom[], week?: number, cacheOnly = false) {
      const now = Date.now();
      if (!cacheOnly) {
        this.classrooms = classrooms;
        this.classroomsError = null;
        this.classroomsLastUpdatedAt = now;
      }
      const writes: Promise<void>[] = cacheOnly
        ? []
        : [
            StorageService.set(CACHE_KEY_CLASSROOMS, classrooms),
            StorageService.set(CACHE_KEY_CLASSROOMS_UPDATED, now),
          ];
      const cacheWeek = week ?? classrooms.find((c) => typeof c.week === 'number')?.week;
      if (cacheWeek) {
        const byWeek =
          (await StorageService.get<Record<string, ClassroomWeekCache>>(
            CACHE_KEY_CLASSROOMS_BY_WEEK
          )) ?? {};
        byWeek[String(cacheWeek)] = { data: classrooms, updatedAt: now };
        // 只保留最近 4 周缓存，控制体积。
        const keys = Object.keys(byWeek).sort((a, b) => Number(b) - Number(a));
        for (const k of keys.slice(4)) delete byWeek[k];
        writes.push(StorageService.set(CACHE_KEY_CLASSROOMS_BY_WEEK, byWeek));
      }
      await Promise.all(writes);
    },

    setExamTerm(term: string) {
      this.selectedExamTerm = term ? normalizeTermName(term) ?? term : 'all';
    },

    setCampusFilter(campus: string) {
      this.selectedCampus = campus;
      // 已选教学楼不属于新校区时重置为全部；属于则保留
      if (
        campus !== 'all' &&
        this.selectedBuilding !== 'all' &&
        !this.classrooms.some(
          (c) =>
            effectiveCampus(c.campus, c.building) === campus &&
            c.building === this.selectedBuilding
        )
      ) {
        this.selectedBuilding = 'all';
      }
    },

    setBuildingFilter(building: string) {
      this.selectedBuilding = building;
    },

    /** 功能 1：空教室筛选（周次 / 星期 / 节次）。 */
    setWeekFilter(week: number | 'all') {
      this.selectedWeek = week;
    },

    setWeekdayFilter(weekday: number | 'all') {
      this.selectedWeekday = weekday;
    },

    /** 节次多选切换：已选则取消，未选则加入（保持升序）。 */
    toggleSectionFilter(section: number) {
      if (this.selectedSections.includes(section)) {
        this.selectedSections = this.selectedSections.filter((s) => s !== section);
      } else {
        this.selectedSections = [...this.selectedSections, section].sort((a, b) => a - b);
      }
    },

    /** 清空节次选择（“全部”= 不筛选）。 */
    clearSectionFilter() {
      this.selectedSections = [];
    },

    resetClassroomFilters() {
      this.selectedCampus = 'all';
      this.selectedBuilding = 'all';
      this.selectedWeek = 'all';
      this.selectedWeekday = 'all';
      this.selectedSections = [];
    },

    reset() {
      this.exams = [];
      this.selectedExamTerm = 'all';
      this.classrooms = [];
      this.isLoadingExams = false;
      this.isLoadingClassrooms = false;
      this.examsError = null;
      this.classroomsError = null;
      this.selectedCampus = 'all';
      this.selectedBuilding = 'all';
      this.selectedWeek = 'all';
      this.selectedWeekday = 'all';
      this.selectedSections = [];
      this.examsLastUpdatedAt = null;
      this.classroomsLastUpdatedAt = null;
    },
  },
});
