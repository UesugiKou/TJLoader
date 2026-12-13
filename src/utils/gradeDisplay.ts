import type { Grade } from '@/types/campus';

export type GradeSortKey = 'serial' | 'score-desc' | 'point-desc' | 'credits-desc' | 'updated-desc';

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
    case 'point-desc':
      return copy.sort((a, b) => b.point - a.point || b.credits - a.credits);
    case 'credits-desc':
      return copy.sort((a, b) => b.credits - a.credits || b.point - a.point);
    case 'updated-desc':
      return copy.sort((a, b) => (b.updatedTime || '').localeCompare(a.updatedTime || ''));
    case 'serial':
    default:
      return copy.sort((a, b) => (a.serial ?? Number.MAX_SAFE_INTEGER) - (b.serial ?? Number.MAX_SAFE_INTEGER));
  }
}
