/**
 * GPA 计算器（功能 4）。
 *
 * 纯函数：由当前总 GPA / 总学分 + 一门课的假定成绩，推算总 GPA 变化。
 * 成绩→绩点换算与解析器（tongji1.ts resolveGradeMetrics）一致：
 * 百分制 ≥90→5.0、≥80→4.0、≥70→3.0、≥60→2.0、<60→0；
 * 五级制 优/A+→5.0、良/B→4.0、中/C→3.0、及格/D/P→2.0、不及格/F→0。
 * 仅做计算，不含任何查询逻辑；查询核对见 feature-roadmap（成绩接口 0 条待核对）。
 */

export interface GpaProjection {
  /** 原总 GPA。 */
  currentGpa: number;
  /** 预计总 GPA。 */
  projectedGpa: number;
  /** 变化量（预计 − 原）。 */
  delta: number;
  /** 预计总学分。 */
  projectedCredits: number;
}

export const GRADE_POINT_LEVELS: { label: string; point: number }[] = [
  { label: '优 / A+', point: 5.0 },
  { label: '良 / B', point: 4.0 },
  { label: '中 / C', point: 3.0 },
  { label: '及格 / D', point: 2.0 },
  { label: '不及格 / F', point: 0 },
];

/** 百分制分数换算为绩点（同济五分制近似换算）。 */
export function numericScoreToPoint(score: number): number {
  if (!Number.isFinite(score)) return 0;
  if (score >= 90) return 5.0;
  if (score >= 80) return 4.0;
  if (score >= 70) return 3.0;
  if (score >= 60) return 2.0;
  return 0;
}

/** 等级制成绩换算为绩点；无法识别时返回 null。 */
export function levelScoreToPoint(level: string): number | null {
  const s = level.trim();
  const map: Record<string, number> = {
    优: 5.0,
    优秀: 5.0,
    'A+': 5.0,
    A: 5.0,
    良: 4.0,
    良好: 4.0,
    B: 4.0,
    中: 3.0,
    中等: 3.0,
    C: 3.0,
    及格: 2.0,
    合格: 2.0,
    通过: 2.0,
    P: 2.0,
    D: 2.0,
    不及格: 0,
    不合格: 0,
    不通过: 0,
    NP: 0,
    F: 0,
  };
  const v = map[s] ?? map[s.toUpperCase()];
  return v === undefined ? null : v;
}

/**
 * 假定成绩（百分制数字或等级字符串）换算为绩点；无法识别返回 null。
 */
export function assumedScoreToPoint(score: number | string): number | null {
  if (typeof score === 'number') return numericScoreToPoint(score);
  const s = String(score).trim();
  if (s === '') return null;
  const n = Number(s);
  if (!isNaN(n)) return numericScoreToPoint(n);
  return levelScoreToPoint(s);
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

/**
 * 场景一：新增一门课（学分 credits、假定成绩 score），推算总 GPA 变化。
 * 当前无已修学分时，预计 GPA 即该门课绩点。
 */
export function projectGpaWithNewCourse(
  currentGpa: number,
  currentCredits: number,
  credits: number,
  score: number | string
): GpaProjection | null {
  const point = assumedScoreToPoint(score);
  if (point === null) return null;
  const c = Math.max(0, Number(credits) || 0);
  if (c === 0) return null;
  const base = Math.max(0, Number(currentCredits) || 0);
  const weighted = currentGpa * base + point * c;
  const projectedCredits = base + c;
  const projectedGpa = projectedCredits > 0 ? round2(weighted / projectedCredits) : 0;
  return {
    currentGpa: round2(currentGpa),
    projectedGpa,
    delta: round2(projectedGpa - currentGpa),
    projectedCredits: Number(projectedCredits.toFixed(1)),
  };
}

/**
 * 重算选课选项文案：课程名在前、绩点/学分在后，
 * 窄幅呈现时先看到课程名，不会被截断到只剩绩点学分。
 */
export function formatRescoreCourseLabel(name: string, point: number, credits: number): string {
  const label = (name ?? '').trim() || '未命名课程';
  return `${label}（绩点 ${point.toFixed(1)} · ${credits} 学分）`;
}

/**
 * 场景二：重算已有的一门课（该门课原绩点 oldPoint、学分 credits），
 * 用假定成绩 newScore 替换其贡献，推算总 GPA 变化。
 */
export function projectGpaWithRescore(
  currentGpa: number,
  currentCredits: number,
  courseCredits: number,
  oldPoint: number,
  newScore: number | string
): GpaProjection | null {
  const point = assumedScoreToPoint(newScore);
  if (point === null) return null;
  const c = Math.max(0, Number(courseCredits) || 0);
  if (c === 0) return null;
  const base = Math.max(0, Number(currentCredits) || 0);
  if (c > base) return null;
  const weighted = currentGpa * base - oldPoint * c + point * c;
  const projectedGpa = base > 0 ? round2(weighted / base) : 0;
  return {
    currentGpa: round2(currentGpa),
    projectedGpa,
    delta: round2(projectedGpa - currentGpa),
    projectedCredits: Number(base.toFixed(1)),
  };
}
