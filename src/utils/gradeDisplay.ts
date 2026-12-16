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

/** 成绩档位：优 / 良 / 中 / 及格 / 不及格（百分制按同济五分制区间归档）。 */
export type GradeBand = 'excellent' | 'good' | 'medium' | 'pass' | 'failed';

/** 成绩页筛选选项：成绩逐档（优/良/中/及格/不及格）、课程性质（必修/选修）。 */
export type GradeFilterOption = GradeBand | 'required' | 'elective';

/** 多重筛选选择：类别内多选（任一命中），类别间取交集（AND）；空数组 = 该类别不限。 */
export interface GradeFilterSelection {
  status: GradeBand[];
  nature: Array<'required' | 'elective'>;
  /** 课程类别原文（精品课等，动态选项） */
  category: string[];
  /** 选修子类型原文（通识选修/限选等，动态选项） */
  electiveType: string[];
}

export const emptyGradeFilterSelection = (): GradeFilterSelection => ({
  status: [],
  nature: [],
  category: [],
  electiveType: [],
});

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
  if (grade.electiveType && grade.electiveType.trim() !== (grade.type ?? '').trim()) {
    push(grade.electiveType);
  }
  for (const special of grade.specialCategories ?? []) push(special);

  const categoryText = (grade.courseCategory ?? '').replace(/\[[^\]]*\]\s*$/, '').trim();
  const categoryBase = categoryText.replace(/（.*）|\(.*\)$/, '').trim();
  if (
    categoryBase &&
    categoryBase !== grade.name &&
    !grade.name.startsWith(categoryBase) &&
    categoryBase !== (grade.type ?? '').trim() &&
    categoryText !== (grade.electiveType ?? '').trim()
  ) {
    push(categoryText);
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
 * 成绩归档到优/良/中/及格/不及格逐档筛选。
 * 百分制按同济五分制区间：≥90 优、≥80 良、≥70 中、≥60 及格、<60 不及格（与 GPA 换算一致）；
 * 等级制文本（含 A–F、合格/通过等表述）按档映射；无法识别返回 null（不计入任何档）。
 * isPassed === false 一律不及格（与成绩文本矛盾时以未通过为准）。
 */
export function classifyGradeBand(grade: Grade): GradeBand | null {
  if (grade.isPassed === false) return 'failed';
  const score = grade.score;
  if (typeof score === 'number' && Number.isFinite(score)) {
    if (score >= 90) return 'excellent';
    if (score >= 80) return 'good';
    if (score >= 70) return 'medium';
    if (score >= 60) return 'pass';
    return 'failed';
  }
  const text = String(score ?? '').trim();
  if (/^(优|优秀|A\+?)$/.test(text)) return 'excellent';
  if (/^(良|良好|B\+?)$/.test(text)) return 'good';
  if (/^(中|中等|C\+?)$/.test(text)) return 'medium';
  if (/^(及格|合格|通过|P|D\+?)$/.test(text)) return 'pass';
  if (/^(不及格|不合格|不通过|NP|F)$/.test(text)) return 'failed';
  return null;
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

/** 课程类别聚合项：序号类型名含「精品」→ 精品课程，含「艺术」→ 艺术类课程。 */
export const GRADE_CATEGORY_AGGREGATES = ['精品课程', '艺术类课程'] as const;

/**
 * 课程类别筛选值列表：特殊分类（一门课可多个）优先，
 * 无特殊分类时用类别原文。命中序号类型时附带聚合项（精品课程/艺术类课程），
 * 计数按课程去重（同一门课多个精品类只计一次）。
 * 旧缓存类别原文可能带方括号代码串，剥掉不展示。
 */
export function gradeCategoryValues(grade: Grade): string[] {
  const specials = (grade.specialCategories ?? []).map((v) => v.trim()).filter(Boolean);
  if (specials.length > 0) {
    const values = [...new Set(specials)];
    if (values.some((v) => v.includes('精品'))) values.push('精品课程');
    if (values.some((v) => v.includes('艺术'))) values.push('艺术类课程');
    return values;
  }
  const text = (grade.courseCategory ?? '').replace(/\[[^\]]*\]\s*$/, '').trim();
  return text ? [text] : [];
}

/**
 * 选修子类型筛选值：优先解析层保留的 electiveType；
 * 旧缓存无该字段时从性质/类别原文推导（通识选修、专业限选、任选、公选等）。
 */
export function gradeElectiveTypeValue(grade: Grade): string | null {
  const stored = (grade.electiveType ?? '').trim();
  if (stored) return stored;
  for (const raw of [grade.type, grade.courseCategory]) {
    const text = (raw ?? '').trim();
    if (text && text !== '选修' && /(选修|限选|任选|公选)/.test(text) && !/必修|必选/.test(text)) {
      return text;
    }
  }
  return null;
}

/** 单条成绩是否命中某个筛选选项。 */
export function matchesGradeFilter(grade: Grade, filter: GradeFilterOption): boolean {
  if (filter === 'required' || filter === 'elective') {
    return classifyGradeNature(grade) === filter;
  }
  return classifyGradeBand(grade) === filter;
}

/** 多重筛选：类别内多选任一命中，类别间交集；类别为空表示不限。 */
export function matchesGradeSelection(grade: Grade, selection: GradeFilterSelection): boolean {
  const statusOk =
    selection.status.length === 0 || selection.status.some((f) => matchesGradeFilter(grade, f));
  const natureOk =
    selection.nature.length === 0 || selection.nature.some((f) => matchesGradeFilter(grade, f));
  const categoryValues = gradeCategoryValues(grade);
  const categoryOk =
    selection.category.length === 0 ||
    categoryValues.some((v) => selection.category.includes(v));
  const electiveTypeValue = gradeElectiveTypeValue(grade);
  const electiveTypeOk =
    selection.electiveType.length === 0 ||
    (electiveTypeValue !== null && selection.electiveType.includes(electiveTypeValue));
  return statusOk && natureOk && categoryOk && electiveTypeOk;
}

export function filterGrades(grades: Grade[], selection: GradeFilterSelection): Grade[] {
  return grades.filter((g) => matchesGradeSelection(g, selection));
}

/** 各筛选选项在给定范围（已按学期过滤）内的计数，筛选弹层标注用。 */
export interface GradeFilterCounts extends Record<GradeFilterOption | 'all', number> {
  /** 课程类别动态选项计数（键为类别原文） */
  category: Record<string, number>;
  /** 选修子类型动态选项计数（键为子类型原文） */
  electiveType: Record<string, number>;
}

export function countGradeFilters(grades: Grade[]): GradeFilterCounts {
  const counts: GradeFilterCounts = {
    all: grades.length,
    excellent: 0,
    good: 0,
    medium: 0,
    pass: 0,
    failed: 0,
    required: 0,
    elective: 0,
    category: {},
    electiveType: {},
  };
  const fixedKeys: GradeFilterOption[] = [
    'excellent', 'good', 'medium', 'pass', 'failed', 'required', 'elective',
  ];
  for (const g of grades) {
    for (const key of fixedKeys) {
      if (matchesGradeFilter(g, key)) counts[key] += 1;
    }
    for (const categoryValue of gradeCategoryValues(g)) {
      counts.category[categoryValue] = (counts.category[categoryValue] ?? 0) + 1;
    }
    const electiveTypeValue = gradeElectiveTypeValue(g);
    if (electiveTypeValue) {
      counts.electiveType[electiveTypeValue] = (counts.electiveType[electiveTypeValue] ?? 0) + 1;
    }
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
