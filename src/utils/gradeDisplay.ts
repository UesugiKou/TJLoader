import type { Grade } from '@/types/campus';

export type GradeSortKey =
  | 'serial'
  | 'score-desc'
  | 'score-asc'
  | 'point-desc'
  | 'point-asc'
  | 'credits-desc'
  | 'credits-asc'
  | 'updated-desc';

/** 成绩页筛选选项：成绩（优秀/通过/不及格）、课程性质（必修/选修）。 */
export type GradeFilterOption = 'excellent' | 'passed' | 'failed' | 'required' | 'elective';

/** 多重筛选选择：类别内多选（任一命中），类别间取交集（AND）；空数组 = 该类别不限。 */
export interface GradeFilterSelection {
  status: Array<'excellent' | 'passed' | 'failed'>;
  nature: Array<'required' | 'elective'>;
}

export const emptyGradeFilterSelection = (): GradeFilterSelection => ({ status: [], nature: [] });

/**
 * 将归一化后的学期编码转换为可读中文标题
 */
export function formatTermLabel(term: string): string {
  const parts = term.split('-');
  if (parts.length === 3) {
    const termNum = parts[2] === '1' ? '一' : parts[2] === '2' ? '二' : parts[2] === '3' ? '三' : parts[2];
    return `${parts[0]}-${parts[1]}学年 第${termNum}学期`;
  }
  return term;
}

/**
 * 成绩行元信息：成绩性质 · 课程类别 · 学分 · 考核方式（严格去重）。
 * - 课程类别与课程名或成绩性质重复时不重复显示；
 * - 考核方式（仅在明确存在时传入）与成绩性质重复时不重复显示。
 */
export function formatGradeMeta(grade: Grade): string {
  const parts: string[] = [];
  const push = (value?: string) => {
    const text = (value ?? '').trim();
    if (text && !parts.includes(text)) {
      parts.push(text);
    }
  };

  push(grade.type);

  const categoryBase = (grade.courseCategory ?? '').replace(/（.*）|\(.*\)$/, '').trim();
  if (
    categoryBase &&
    categoryBase !== grade.name &&
    !grade.name.startsWith(categoryBase) &&
    categoryBase !== (grade.type ?? '').trim()
  ) {
    push(grade.courseCategory);
  }

  push(`${grade.credits} 学分`);

  if (grade.examType && grade.examType.trim() !== (grade.type ?? '').trim()) {
    push(grade.examType);
  }

  return parts.join(' · ');
}

/**
 * 判断成绩是否为优秀等级
 */
export function isExcellentScore(score: number | string): boolean {
  if (typeof score === 'number') {
    return score >= 90;
  }
  return ['优', '优秀', 'A', 'A+'].includes(String(score).trim());
}

/**
 * 课程性质分类：必修 / 选修 / 未知。
 * 同济表述多样：专业必修、通识选修、限选、任选、公选等，限选/任选/公选归选修。
 * type 与 courseCategory 一并看（性质可能只出现在类别里）。
 */
export function classifyGradeNature(grade: Grade): 'required' | 'elective' | null {
  const text = `${grade.type ?? ''} ${grade.courseCategory ?? ''}`;
  if (/选修|限选|任选|公选/.test(text)) return 'elective';
  if (/必修|必选/.test(text)) return 'required';
  return null;
}

/** 单条成绩是否命中某个筛选选项。 */
export function matchesGradeFilter(grade: Grade, filter: GradeFilterOption): boolean {
  switch (filter) {
    case 'excellent':
      return grade.isPassed !== false && isExcellentScore(grade.score);
    case 'passed':
      return grade.isPassed !== false;
    case 'failed':
      return grade.isPassed === false;
    case 'required':
    case 'elective':
      return classifyGradeNature(grade) === filter;
  }
}

/** 多重筛选：类别内多选任一命中，类别间交集；类别为空表示不限。 */
export function matchesGradeSelection(grade: Grade, selection: GradeFilterSelection): boolean {
  const statusOk =
    selection.status.length === 0 || selection.status.some((f) => matchesGradeFilter(grade, f));
  const natureOk =
    selection.nature.length === 0 || selection.nature.some((f) => matchesGradeFilter(grade, f));
  return statusOk && natureOk;
}

export function filterGrades(grades: Grade[], selection: GradeFilterSelection): Grade[] {
  return grades.filter((g) => matchesGradeSelection(g, selection));
}

/** 各筛选选项在给定范围（已按学期过滤）内的计数，筛选弹层标注用。 */
export function countGradeFilters(
  grades: Grade[]
): Record<GradeFilterOption | 'all', number> {
  const counts: Record<GradeFilterOption | 'all', number> = {
    all: grades.length,
    excellent: 0,
    passed: 0,
    failed: 0,
    required: 0,
    elective: 0,
  };
  for (const g of grades) {
    (Object.keys(counts) as Array<GradeFilterOption | 'all'>).forEach((key) => {
      if (key !== 'all' && matchesGradeFilter(g, key)) counts[key] += 1;
    });
  }
  return counts;
}

function scoreRankValue(grade: Grade): number {
  if (typeof grade.score === 'number') return grade.score;
  const s = String(grade.score).trim();
  const map: Record<string, number> = {
    'A+': 98,
    优: 95,
    优秀: 95,
    A: 95,
    良: 85,
    良好: 85,
    B: 85,
    中: 75,
    中等: 75,
    C: 75,
    及格: 65,
    合格: 65,
    通过: 65,
    P: 65,
    D: 65,
    不及格: 40,
    不合格: 40,
    不通过: 40,
    NP: 40,
    F: 40,
  };
  return map[s] ?? grade.point * 20;
}

/**
 * 成绩列表排序（不修改原数组）
 */
export function sortGrades(grades: Grade[], sortBy: GradeSortKey): Grade[] {
  const copy = [...grades];
  switch (sortBy) {
    case 'score-desc':
      return copy.sort((a, b) => scoreRankValue(b) - scoreRankValue(a) || b.point - a.point);
    case 'score-asc':
      return copy.sort((a, b) => scoreRankValue(a) - scoreRankValue(b) || a.point - b.point);
    case 'point-desc':
      return copy.sort((a, b) => b.point - a.point || b.credits - a.credits);
    case 'point-asc':
      return copy.sort((a, b) => a.point - b.point || b.credits - a.credits);
    case 'credits-desc':
      return copy.sort((a, b) => b.credits - a.credits || b.point - a.point);
    case 'credits-asc':
      return copy.sort((a, b) => a.credits - b.credits || b.point - a.point);
    case 'updated-desc':
      return copy.sort((a, b) => (b.updatedTime || '').localeCompare(a.updatedTime || ''));
    case 'serial':
    default:
      return copy.sort((a, b) => (a.serial ?? Number.MAX_SAFE_INTEGER) - (b.serial ?? Number.MAX_SAFE_INTEGER));
  }
}
