import type { Course, Grade, GradeSummary, ExamSchedule, EmptyClassroom } from '@/types/campus';

/**
 * 校园解析器通用接口 (ICampusParser)
 */
export interface ICampusParser {
  /** 解析器唯一标识符 (例如: 'mock-parser', 'tongji-1-parser') */
  readonly id: string;
  /** 解析器展示名称 (例如: '本地通用 Mock 解析器') */
  readonly name: string;
  /** 版本号 */
  readonly version: string;
  /** 描述信息 */
  readonly description?: string;

  /**
   * 解析课表原始数据
   * @param rawData 教务系统接口返回的原始数据 (JSON 字符串、已反序列化对象或 HTML 文本)
   * @returns 标准化课程数组
   */
  parseSchedule(rawData: string | object): Promise<Course[]> | Course[];

  /**
   * 解析成绩原始数据
   * @param rawData 成绩接口返回的原始数据
   * @returns 标准化成绩记录数组
   */
  parseGrades(rawData: string | object): Promise<Grade[]> | Grade[];

  /**
   * 解析考试日程原始数据 (可选实现)
   */
  parseExams?(rawData: string | object): Promise<ExamSchedule[]> | ExamSchedule[];

  /**
   * 解析空闲教室原始数据 (可选实现)
   */
  parseClassrooms?(rawData: string | object): Promise<EmptyClassroom[]> | EmptyClassroom[];
}

/**
 * 校园解析器抽象基类 (BaseCampusParser)
 * 提供解析器公共工具函数，涵盖容错 JSON 解析、DOMParser 表格提取、文本清洗及 GPA 统一算法。
 */
export abstract class BaseCampusParser implements ICampusParser {
  abstract readonly id: string;
  abstract readonly name: string;
  abstract readonly version: string;
  readonly description?: string;

  abstract parseSchedule(rawData: string | object): Promise<Course[]> | Course[];
  abstract parseGrades(rawData: string | object): Promise<Grade[]> | Grade[];

  parseExams?(rawData: string | object): Promise<ExamSchedule[]> | ExamSchedule[];
  parseClassrooms?(rawData: string | object): Promise<EmptyClassroom[]> | EmptyClassroom[];

  /**
   * 安全解析 JSON 输入
   * 支持传入纯字符串、JSON 序列化串或已有 JS 对象
   */
  protected safeJsonParse<T = any>(input: string | object | null | undefined): T | null {
    if (!input) return null;
    if (typeof input === 'object') {
      return input as T;
    }
    if (typeof input === 'string') {
      try {
        return JSON.parse(input) as T;
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * 清理 HTML/接口中的杂质文本（如去除 &nbsp;、多余换行、首尾空格）。
   * 防御性：真实接口可能返回数字型字段（如成绩行 id 为数字），
   * 直接调 .replace 会抛 `text.replace is not a function`（2026-12-09
   * getMyGrades 实测：parseGrades 数字 id 抛错、解析出 0 门）。
   * 数字/布尔先转字符串，null/undefined 返回空串，其他非字符串
   * （对象/数组）返回空串，绝不抛错、绝不产出 "[object Object]"。
   */
  protected cleanText(text: unknown): string {
    if (text == null) return '';
    let str: string;
    if (typeof text === 'string') {
      str = text;
    } else if (typeof text === 'number' || typeof text === 'boolean' || typeof text === 'bigint') {
      str = String(text);
    } else {
      return '';
    }
    if (!str) return '';
    return str
      .replace(/&nbsp;/gi, ' ')
      .replace(/\r\n/g, '\n')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * 使用浏览器端原生 DOMParser 解析 HTML 字符串为 Document DOM
   * 便于后续解析老旧教务系统的 <table> 或 <div> 网页排版
   */
  protected parseHTML(html: string): Document | null {
    if (typeof DOMParser === 'undefined') {
      return null;
    }
    const parser = new DOMParser();
    return parser.parseFromString(html, 'text/html');
  }

  /**
   * 标准加权平均绩点 (GPA) 计算辅助方法
   * GPA = Σ(课程学分 * 课程绩点) / Σ(课程学分)
   */
  public calculateGpa(grades: Grade[], targetTerm?: string): GradeSummary {
    const filtered = targetTerm
      ? grades.filter((g) => g.term === targetTerm)
      : grades;

    let totalCredits = 0;
    let earnedCredits = 0;
    let failedCredits = 0;
    let failedCourseCount = 0;
    let weightedPointsSum = 0;

    for (const g of filtered) {
      const credit = Number(g.credits) || 0;
      const point = Number(g.point) || 0;

      totalCredits += credit;
      weightedPointsSum += credit * point;

      // 判断是否及格获得学分
      const isPassed = g.isPassed ?? (point > 0 || (typeof g.score === 'number' ? g.score >= 60 : true));
      if (isPassed) {
        earnedCredits += credit;
      } else {
        failedCredits += credit;
        failedCourseCount += 1;
      }
    }

    const gpa = totalCredits > 0 ? Number((weightedPointsSum / totalCredits).toFixed(2)) : 0;

    return {
      gpa,
      totalCredits: Number(totalCredits.toFixed(1)),
      earnedCredits: Number(earnedCredits.toFixed(1)),
      courseCount: filtered.length,
      term: targetTerm,
      failedCredits: Number(failedCredits.toFixed(1)),
      failedCourseCount,
    };
  }

  /**
   * 根据课程名称生成稳定一致的调色板主题色
   */
  protected generateCourseColor(courseName: string): string {
    const palette = [
      '#005bac', // 同济蓝
      '#2dd36f', // 翠绿
      '#3880ff', // 亮蓝
      '#5260ff', // 靛蓝
      '#7044ff', // 紫罗兰
      '#ff8b3d', // 暖橙
      '#eb445a', // 绯红
      '#0cd1e8', // 湖水青
      '#e040fb', // 魅粉
      '#3dc2ff', // 天蓝
    ];
    let hash = 0;
    for (let i = 0; i < courseName.length; i++) {
      hash = courseName.charCodeAt(i) + ((hash << 5) - hash);
    }
    const index = Math.abs(hash) % palette.length;
    return palette[index];
  }
}
