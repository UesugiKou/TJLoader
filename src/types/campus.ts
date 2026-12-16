/**
 * 校园业务标准数据结构契约 (Campus Standard Data Contracts)
 *
 * 规范化端侧数据模型，所有教务系统解析器（无论是 JSON API、HTML 表格还是 CAS 重定向）
 * 均需将原始数据映射为本文件中定义的统一契约模型，确保 UI 与具体学校接口彻底解耦。
 */

/**
 * 统一课程模型 (Course)
 */
export interface Course {
  /** 课程唯一标识符 (通常由 课程代码 + 班级/节次 生成) */
  id: string;
  /** 课程名称 (例如: "高等数学 (A)") */
  name: string;
  /** 课程代码 (例如: "MATH1001.01") */
  code?: string;
  /** 新课程代码（1 系统 newCourseCode，Look 代码匹配用） */
  newCourseCode?: string;
  /** 教学班编号（1 系统 classCode） */
  classCode?: string;
  /** 新教学班编号（1 系统 newClassCode） */
  newClassCode?: string;
  /** 教学班 ID（1 系统 teachingClassId，16 位数字字符串） */
  teachingClassId?: string;
  /** 上课地点 (例如: "四平路校区 教学南楼 201") */
  location: string;
  /** 校区 (例如: "四平路校区", "嘉定校区") */
  campus?: string;
  /** 任课教师姓名 (例如: "张教授") */
  teacher: string;
  /** 星期几 (1: 周一, 2: 周二, ..., 7: 周日) */
  dayOfWeek: number;
  /** 开始节次 (1-11，经 1.tongji.edu.cn 实测从原 1-12 节修正) */
  startSection: number;
  /** 结束节次 (1-11，经 1.tongji.edu.cn 实测从原 1-12 节修正) */
  endSection: number;
  /** 生效周次列表 (例如: [1, 2, 3, 4, 5, 6, 7, 8]) */
  weeks: number[];
  /** 学分 (例如: 4.0) */
  credits?: number;
  /** 课程性质/类别 (例如: "专业必修", "通识选修", "公共基础") */
  category?: string;
  /** UI 呈现高亮主题色 (例如: "#3880ff") */
  color?: string;
  /** 备注信息 (例如: "双周上课", "自带笔记本") */
  remark?: string;
  /** 上课起始具体时间 (可选, 例如: "08:00") */
  startTime?: string;
  /** 下课具体时间 (可选, 例如: "09:35") */
  endTime?: string;
  /** 所属学期编码 (例如: "2026-2027-1") */
  term?: string;
}

/**
 * 课表可选学期选项（含历史学期）
 */
export interface ScheduleTermOption {
  /** 归一化学期编码 (如 "2026-2027-1") */
  term: string;
  /** 展示名称 (如 "2026-2027学年第一学期") */
  label: string;
  /** 教务系统下拉框中的原始 value / calendarId */
  calendarId?: string;
  /** 是否为当前选中学期 */
  isCurrent?: boolean;
}

/**
 * 含学期信息的多学期课表解析结果
 */
export interface ParsedScheduleResult {
  /** 当前课表所属归一化学期 */
  term?: string;
  /** 学期第 1 周周一日期（YYYY-MM-DD；功能 2 下一节课推算用，同步时由 currentTermCalendar 推算） */
  termStartDate?: string;
  /** 页面/响应中包含的全部可选学期 */
  availableTerms: ScheduleTermOption[];
  /** 当前学期的课程列表 */
  courses: Course[];
  /** 按学期归档的课程映射（当一次返回多学期数据时） */
  coursesByTerm?: Record<string, Course[]>;
  /** 个人课表下方已选课程明细 */
  selectedCourses?: SelectedCourseEntry[];
}

/**
 * 已选课程列表中的单段上课时间解析结果
 */
export interface SelectedCourseTimeSlot {
  /** 星期几 (1: 周一, ..., 7: 周日) */
  dayOfWeek: number;
  /** 开始节次 (1-11) */
  startSection: number;
  /** 结束节次 (1-11) */
  endSection: number;
  /** 周次列表 */
  weeks: number[];
  /** 原始时间片段文本 */
  rawText: string;
}

/**
 * 1.tongji.edu.cn 个人课表下方“已选课程”表格条目
 */
export interface SelectedCourseEntry {
  /** 新课程序号 */
  newCourseNumber?: string;
  /** 课程序号 */
  courseNumber: string;
  /** 课程名称 */
  courseName: string;
  /** 必/选修 */
  requiredOrElective?: string;
  /** 修读类别 */
  studyCategory?: string;
  /** 考试/查 */
  examOrCheck?: string;
  /** 学分 */
  credits: number;
  /** 任课教师 */
  teacher: string;
  /** 解析后的多段上课时间 */
  timeSlots: SelectedCourseTimeSlot[];
  /** 上课地点 */
  location: string;
  /** 备注 */
  notes?: string;
  /** 校区 */
  campus: string;
}

/**
 * 统一成绩模型 (Grade)
 */
export interface Grade {
  /** 成绩记录唯一标识 */
  id: string;
  /** 课程名称 */
  name: string;
  /** 课程编码（选课网我的成绩“课程编码”列） */
  courseNumber?: string;
  /** 课程代码 */
  code?: string;
  /** 学分 (例如: 4.0) */
  credits: number;
  /** 原始成绩 (支持数值 95 或 等级制 "优", "通过", "P") */
  score: number | string;
  /** 绩点 (Grade Point, 例如: 4.5) */
  point: number;
  /** 开课学期 (例如: "2025-2026-1", "2024-2025-2") */
  term: string;
  /** 课程性质 (例如: "专业必修", "通识选修", "思想政治") */
  type: string;
  /** 考核方式/考试性质 (例如: "正常考试", "补考", "重修") */
  examType?: string;
  /** 是否及格/获得学分 */
  isPassed?: boolean;
  /** 成绩等级 (例如: "A", "B+", "合格") */
  gradeLevel?: string;
  /** 详细分项成绩 (例如: { "平时成绩": 90, "期末考": 95 }) */
  details?: Record<string, number | string>;
  /** 表格序号 */
  serial?: number;
  /** 课程类别（精品课/通识教育等类别文本，动态筛选选项来源） */
  courseCategory?: string;
  /** 选修子类型（通识选修/专业选修/限选/任选/公选等原文，动态筛选选项来源） */
  electiveType?: string;
  /** 特殊分类列表（一门课可带多个，如精品类（核心）、艺术类通识） */
  specialCategories?: string[];
  /** 成绩更新时间 */
  updatedTime?: string;
}

/**
 * 成绩概览与统计摘要模型 (GradeSummary)
 */
export interface GradeSummary {
  /** 平均绩点 (GPA) */
  gpa: number;
  /** 已修总学分 */
  totalCredits: number;
  /** 已获学分 (及格课程学分总和) */
  earnedCredits: number;
  /** 已修课程门数 */
  courseCount: number;
  /** 统计所属学期 (可选, 若未提供则为全学期总览) */
  term?: string;
  /** 不及格学分 */
  failedCredits?: number;
  /** 不及格门数 */
  failedCourseCount?: number;
}

/**
 * 按学期汇总的成绩单摘要项
 */
export interface GradesTermSummary {
  /** 归一化后的学期编码 (如 "2024-2025-2") */
  term: string;
  /** 原始学期标题 */
  rawTerm: string;
  /** 学期官方平均绩点 */
  termGPA: number;
  /** 该学期课程门数 */
  courseCount: number;
}

/**
 * 成绩页面官方汇总结构（包含总汇总与各学期汇总）
 */
export interface GradesReportSummary {
  overall?: GradeSummary;
  termSummaries: GradesTermSummary[];
}

/**
 * 统一考试日程模型 (ExamSchedule)
 */
export interface ExamSchedule {
  /** 考试唯一 ID */
  id: string;
  /** 条目类型：'exam' 为有排考时间地点的考试，'assessment' 为非考试考核项 */
  entryType?: 'exam' | 'assessment';
  /** 考试科目 / 课程名称 */
  courseName: string;
  /** 课程代码 */
  courseCode?: string;
  /** 考试日期 (格式: YYYY-MM-DD，非考试考核项为空字符串) */
  date: string;
  /** 第 N 周（从合并文本解析） */
  week?: number;
  /** 星期几 (1-7) */
  dayOfWeek?: number;
  /** 星期文本（如 "星期一"） */
  weekdayText?: string;
  /** 考试开始时间 (例如: "08:30"，非考试考核项为空字符串) */
  startTime: string;
  /** 考试结束时间 (例如: "10:30"，非考试考核项为空字符串) */
  endTime: string;
  /** 考试考场 (合并文本：校区+楼+教室，非考试考核项为空字符串) */
  location: string;
  /**
   * @deprecated 仅保留用于 MockCampusParser 兼容；
   * 1.tongji.edu.cn 我的考试页面无座位号列，Tongji1SystemParser 不解析也不编造座位号。
   */
  seatNumber?: string;
  /** 考试形式 / 考核方式说明 */
  examType?: string;
  /** 考试情况（如 "正常"） */
  examStatus?: string;
  /** 考试备注（非考试考核项通常在此注明考核方式） */
  remarks?: string;
  /** 申请缓考按钮是否可用 */
  deferExamButtonEnabled?: boolean;
  /** 考试状态 ('upcoming': 即将开始, 'ongoing': 进行中, 'finished': 已结束) */
  status?: 'upcoming' | 'ongoing' | 'finished';
  /** 所属排考学期 (例如: "2026-2027-1") */
  term?: string;
}

/**
 * 统一空闲教室模型 (EmptyClassroom)
 */
export interface EmptyClassroom {
  /** 教室唯一标识 */
  id: string;
  /** 校区 (例如: "四平路校区", "嘉定校区", "沪西校区") */
  campus: string;
  /** 教学楼 (例如: "教学南楼", "济事楼") */
  building: string;
  /** 教室门牌号 (例如: "南 201", "305") */
  roomName: string;
  /** 容纳人数 (例如: 120) */
  capacity?: number;
  /** 空闲节次列表 (1-11；表格行 = 1-11 节中除橙色高亮外的节次) */
  availableSections: number[];
  /** 查询日期 (YYYY-MM-DD) */
  date?: string;
  /** 星期几 (1-7) */
  dayOfWeek?: number;
  /** 是否可用 */
  isAvailable: boolean;
  /** 所属学期 */
  semester?: string;
  /** 查询周次 */
  week?: number;
  /** 原始报表中的星期列表 (1-7) */
  weekdays?: number[];
  /** 橙色高亮节次 (1-11) = 已占用节次（2026-11-25 用户确认橙色代表该时段有使用情况） */
  highlightedSections?: number[];
  /** 保留字段：高亮含义已确认后不再设置（历史数据可能仍为 true） */
  meaningUnverified?: boolean;
  /** 报表分页总条数 */
  pageTotal?: number;
}

/**
 * 校内服务目录来源系统
 * - '1-system': 教学管理信息系统 (1.tongji.edu.cn)
 * - 'one-stop': 一网通办门户 (all.tongji.edu.cn)
 */
export type CampusSourceSystem = '1-system' | 'one-stop';

/**
 * 校内服务目录分区标识
 */
export type ServiceCatalogSection =
  | 'workbench'
  | 'top-menu'
  | 'portal-general'
  | 'featured'
  | 'service-hall'
  | 'personal-center';

/**
 * 校内服务目录条目契约 (ServiceCatalogEntry)
 *
 * 依据 docs/tongji-portals-functions.md 功能梳理结果建模，仅包含功能元数据，
 * 入口 URL 严格限制在 *.tongji.edu.cn 信任域内；未记录深链的条目回退至对应门户主页并标注 entryUrlIsPortalHome=true。
 */
export interface ServiceCatalogEntry {
  /** 服务目录全局唯一标识 */
  id: string;
  /** 功能 / 事项名称 */
  name: string;
  /** 所属一级菜单或服务分类 */
  category: string;
  /** 来源门户系统 */
  sourceSystem: CampusSourceSystem;
  /** 所属门户分区 */
  section: ServiceCatalogSection;
  /** 入口 URL（严格校验为 *.tongji.edu.cn 的 http/https 地址） */
  entryUrl: string;
  /** 是否回退为门户主页 / 工作台入口（未记录深链时必须为 true） */
  entryUrlIsPortalHome: boolean;
  /** 是否需要校园统一身份认证登录 */
  requiresLogin: boolean;
  /** 搜索关键词列表 */
  keywords: readonly string[];
  /** 功能范围简要说明（仅功能层面，不含个人数据） */
  description?: string;
}

/**
 * 服务目录搜索过滤参数
 */
export interface ServiceCatalogQuery {
  query?: string;
  sourceSystem?: CampusSourceSystem | 'all';
  category?: string;
  /** 分类多选（并集）；为空或不传等价全部分类，与 category 同时传时取交集 */
  categories?: readonly string[];
  section?: ServiceCatalogSection | 'all';
}
