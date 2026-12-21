import { defineStore } from 'pinia';
import { StorageService } from '@/services/storage';
import { CampusSyncService } from '@/services/campusSync';
import { parserRegistry } from '@/parsers';
import type { Grade, GradesReportSummary, GradeSummary } from '@/types/campus';
import { notifyGradeChanges } from '@/services/gradeChange';

const CACHE_KEY_GRADES = 'cached_grades';
const CACHE_KEY_GRADES_SUMMARY = 'cached_grades_summary';
const CACHE_KEY_TERM_GPA_MAP = 'cached_term_gpa_map';
/** 成绩缓存更新时间戳（功能 3：缓存优先标注）。 */
const CACHE_KEY_GRADES_UPDATED = 'cached_grades_updated_at';

function formatParseError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return fallback;
}

function buildFallbackSummary(grades: Grade[], term?: string): GradeSummary {
  const targetList = !term || term === 'all' ? grades : grades.filter((g) => g.term === term);

  let totalCredits = 0;
  let earnedCredits = 0;
  let failedCredits = 0;
  let failedCourseCount = 0;
  let weightedPoints = 0;

  for (const g of targetList) {
    const credit = Number(g.credits) || 0;
    const pt = Number(g.point) || 0;
    totalCredits += credit;
    weightedPoints += credit * pt;
    const passed = g.isPassed ?? (pt > 0 || (typeof g.score === 'number' ? g.score >= 60 : true));
    if (passed) {
      earnedCredits += credit;
    } else {
      failedCredits += credit;
      failedCourseCount += 1;
    }
  }

  return {
    gpa: totalCredits > 0 ? Number((weightedPoints / totalCredits).toFixed(2)) : 0,
    totalCredits: Number(totalCredits.toFixed(1)),
    earnedCredits: Number(earnedCredits.toFixed(1)),
    courseCount: targetList.length,
    term: term === 'all' ? undefined : term,
    failedCredits: Number(failedCredits.toFixed(1)),
    failedCourseCount,
  };
}

export const useGradesStore = defineStore('grades', {
  state: () => ({
    grades: [] as Grade[],
    selectedTerm: 'all',
    officialSummary: null as GradeSummary | null,
    termGpaMap: {} as Record<string, number>,
    isLoading: false,
    error: null as string | null,
    /** 成绩缓存最近一次成功同步的时间戳（毫秒；功能 3 标注用）。 */
    lastUpdatedAt: null as number | null,
  }),

  getters: {
    /**
     * 获取所有可选的学期列表 (去重并倒序排列)
     */
    availableTerms: (state): string[] => {
      const terms = Array.from(new Set(state.grades.map((g) => g.term).filter(Boolean)));
      return terms.sort((a, b) => b.localeCompare(a));
    },

    /**
     * 当前筛选学期下的成绩列表
     */
    filteredGrades: (state): Grade[] => {
      if (!state.selectedTerm || state.selectedTerm === 'all') {
        return state.grades;
      }
      return state.grades.filter((g) => g.term === state.selectedTerm);
    },

    /**
     * 当前筛选学期的 GPA 与学分统计
     */
    currentSummary: (state): GradeSummary => {
      if ((!state.selectedTerm || state.selectedTerm === 'all') && state.officialSummary) {
        return state.officialSummary;
      }

      const parser = parserRegistry.getActiveParser();
      let summary: GradeSummary;
      if ('calculateGpa' in parser && typeof (parser as any).calculateGpa === 'function') {
        summary = (parser as any).calculateGpa(
          state.grades,
          state.selectedTerm === 'all' ? undefined : state.selectedTerm
        );
      } else {
        summary = buildFallbackSummary(state.grades, state.selectedTerm);
      }

      if (
        state.selectedTerm &&
        state.selectedTerm !== 'all' &&
        state.termGpaMap[state.selectedTerm] !== undefined
      ) {
        return {
          ...summary,
          gpa: state.termGpaMap[state.selectedTerm],
        };
      }
      return summary;
    },

    /**
     * 全部已修学期的综合总 GPA 与总学分统计
     */
    overallSummary: (state): GradeSummary => {
      if (state.officialSummary) {
        return state.officialSummary;
      }

      const parser = parserRegistry.getActiveParser();
      if ('calculateGpa' in parser && typeof (parser as any).calculateGpa === 'function') {
        return (parser as any).calculateGpa(state.grades);
      }
      return buildFallbackSummary(state.grades);
    },
  },

  actions: {
    /**
     * 加载本地沙箱缓存成绩（严格真实数据优先：无缓存保持空态，绝不自动调用 Mock）
     */
    async loadCachedGrades() {
      this.isLoading = true;
      this.error = null;
      try {
        const [cached, cachedSummary, cachedTermGpa, cachedUpdated] = await Promise.all([
          StorageService.get<Grade[]>(CACHE_KEY_GRADES),
          StorageService.get<GradeSummary | null>(CACHE_KEY_GRADES_SUMMARY),
          StorageService.get<Record<string, number>>(CACHE_KEY_TERM_GPA_MAP),
          StorageService.get<number>(CACHE_KEY_GRADES_UPDATED),
        ]);

        this.grades = Array.isArray(cached) ? cached : [];
        this.officialSummary = cachedSummary || null;
        this.termGpaMap = cachedTermGpa && typeof cachedTermGpa === 'object' ? cachedTermGpa : {};
        if (typeof cachedUpdated === 'number' && Number.isFinite(cachedUpdated)) {
          this.lastUpdatedAt = cachedUpdated;
        }

        if (
          this.selectedTerm !== 'all' &&
          this.availableTerms.length > 0 &&
          !this.availableTerms.includes(this.selectedTerm)
        ) {
          this.selectedTerm = 'all';
        }
      } catch (err) {
        this.error = formatParseError(err, '成绩缓存读取失败，请稍后重试。');
        console.error('[GradesStore] loadCachedGrades error:', err);
      } finally {
        this.isLoading = false;
      }
    },

    async applyParsedGrades(grades: Grade[], reportSummary?: GradesReportSummary) {
      // 成绩新出提醒：写入前与旧缓存比对，新增/变更合并一条通知（首次同步不报）。
      const oldCached = await StorageService.get<Grade[]>(CACHE_KEY_GRADES).catch(() => null);
      void notifyGradeChanges(Array.isArray(oldCached) ? oldCached : [], grades);
      this.grades = grades;
      this.officialSummary = reportSummary?.overall ?? null;

      const nextTermGpaMap: Record<string, number> = {};
      if (reportSummary?.termSummaries) {
        for (const item of reportSummary.termSummaries) {
          if (item.term && Number.isFinite(item.termGPA) && item.termGPA > 0) {
            nextTermGpaMap[item.term] = item.termGPA;
          }
        }
      }
      this.termGpaMap = nextTermGpaMap;
      this.error = null;
      // 功能 3：成功解析即记一次缓存更新时间。
      this.lastUpdatedAt = Date.now();

      await Promise.all([
        StorageService.set(CACHE_KEY_GRADES, grades),
        StorageService.set(CACHE_KEY_GRADES_SUMMARY, this.officialSummary),
        StorageService.set(CACHE_KEY_TERM_GPA_MAP, this.termGpaMap),
        StorageService.set(CACHE_KEY_GRADES_UPDATED, this.lastUpdatedAt),
      ]);

      if (
        this.selectedTerm !== 'all' &&
        this.availableTerms.length > 0 &&
        !this.availableTerms.includes(this.selectedTerm)
      ) {
        this.selectedTerm = 'all';
      }
    },

    /**
     * 通过解析器重新解析或抓取成绩数据
     */
    async refreshFromParser(rawData?: string | object) {
      this.isLoading = true;
      this.error = null;
      try {
        const parser = parserRegistry.getActiveParser();

        if (rawData !== undefined) {
          const parsed = await parser.parseGrades(rawData);
          const reportSummary: GradesReportSummary | undefined =
            'parseGradesSummary' in parser && typeof (parser as any).parseGradesSummary === 'function'
              ? (parser as any).parseGradesSummary(rawData)
              : undefined;
          await this.applyParsedGrades(parsed, reportSummary);
          return;
        }

        if (parser.id === 'tongji-1-parser') {
          const { grades, reportSummary } = await CampusSyncService.fetchGrades();
          await this.applyParsedGrades(grades, reportSummary);
          return;
        }

        if (import.meta.env.DEV) {
          const parsed = await parser.parseGrades('');
          await this.applyParsedGrades(parsed);
          return;
        }

        this.grades = [];
      } catch (err) {
        this.error = formatParseError(err, '成绩刷新与解析失败，请检查登录会话或稍后重试。');
        console.error('[GradesStore] refreshFromParser error:', err);
      } finally {
        this.isLoading = false;
      }
    },

    clearError() {
      this.error = null;
    },

    setSelectedTerm(term: string) {
      this.selectedTerm = term;
    },

    async saveGrades(grades: Grade[], reportSummary?: GradesReportSummary) {
      await this.applyParsedGrades(grades, reportSummary);
    },

    reset() {
      this.grades = [];
      this.selectedTerm = 'all';
      this.officialSummary = null;
      this.termGpaMap = {};
      this.isLoading = false;
      this.error = null;
      this.lastUpdatedAt = null;
    },
  },
});
