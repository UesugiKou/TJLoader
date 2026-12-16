import { isTrustedCampusHost } from '@/services/campusHost';
import type {
  CampusSourceSystem,
  ServiceCatalogEntry,
  ServiceCatalogQuery,
  ServiceCatalogSection,
} from '@/types/campus';

/**
 * 同济校内门户入口常量（均来自 docs/tongji-portals-functions.md，不臆造未记录深链）
 */
export const PORTAL_ENTRY_URLS: Record<CampusSourceSystem, string> = {
  '1-system': 'https://1.tongji.edu.cn/workbench',
  'one-stop': 'https://all.tongji.edu.cn/',
} as const;

export const SOURCE_SYSTEM_LABELS: Record<CampusSourceSystem, string> = {
  '1-system': '教学管理信息系统 (1.tongji.edu.cn)',
  'one-stop': '一网通办门户 (all.tongji.edu.cn)',
} as const;

export const SOURCE_SYSTEM_SHORT_LABELS: Record<CampusSourceSystem, string> = {
  '1-system': '1-system',
  'one-stop': '一网通办',
} as const;

/**
 * 1.tongji.edu.cn 调研确认的 20 个一级菜单
 */
export const ONE_SYSTEM_TOP_MENUS = [
  '消息通知',
  '资源管理',
  '我的学籍',
  '主修专业确认',
  '我的培养',
  '我的选课',
  '我的考试',
  '我的成绩',
  '迎新',
  '我的导师',
  '我的语言强化班',
  '教学大纲',
  '我的实习',
  '竞赛及考试',
  '创新创业',
  '对外交流',
  '毕业设计',
  '进阶式（微辅修）',
  '社会实践课',
  '外部系统',
] as const;

export const ONE_SYSTEM_WORKBENCH_CATEGORY = '工作台通用' as const;

/**
 * all.tongji.edu.cn 调研文档第 50-66 行显式列举的 17 个办事大厅服务分类
 * 注：调研文档第 49 行标题记为“18 类”并列举了以下 17 个具名分类；
 * 另有第 42 行门户级入口（全部事项搜索/顶部入口/同济同学）归入“办事大厅通用”，不臆造未记录的分类名。
 */
export const ONE_STOP_ENUMERATED_CATEGORIES = [
  '常用服务',
  '教学',
  '科研',
  '人事',
  '行政',
  '党群',
  '生活',
  '学生事务',
  '财务',
  '采购',
  '资产与实验室',
  '信息化',
  '外事',
  '图书资源',
  '工会',
  '其他',
  '数字资源',
] as const;

export const ONE_STOP_PORTAL_GENERAL_CATEGORY = '办事大厅通用' as const;
export const ONE_STOP_FEATURED_CATEGORY = '特色服务' as const;
export const ONE_STOP_PERSONAL_CENTER_CATEGORY = '个人中心' as const;

/**
 * 一网通办全部办事大厅分类（17 个具名分类 + 办事大厅通用 = 18 类）
 */
export const ONE_STOP_HALL_CATEGORIES = [
  ONE_STOP_PORTAL_GENERAL_CATEGORY,
  ...ONE_STOP_ENUMERATED_CATEGORIES,
] as const;

/**
 * 严格校验服务目录入口 URL 是否位于 *.tongji.edu.cn 白名单内
 * - 仅允许显式 http:// 或 https:// 协议
 * - 禁止内嵌 userinfo (user:pass@host)
 * - 主机名必须严格匹配 tongji.edu.cn 或 *.tongji.edu.cn
 */
export function validateCatalogEntryUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    return isTrustedCampusHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * 断言单条服务目录 URL 合法，非法时立即抛出异常
 */
export function assertValidCatalogEntryUrl(url: string, entryId?: string): void {
  if (!validateCatalogEntryUrl(url)) {
    const label = entryId ? `服务目录条目 "${entryId}"` : '服务目录条目';
    throw new Error(
      `[ServiceCatalog] 安全边界拦截：${label} 的入口 URL "${url}" 不在 *.tongji.edu.cn 官方白名单内。`
    );
  }
}

/**
 * 在加载期校验整批服务目录条目的结构完整性、ID 唯一性与域名白名单
 */
export function validateCatalogEntries(
  entries: readonly ServiceCatalogEntry[]
): readonly ServiceCatalogEntry[] {
  const seenIds = new Set<string>();

  for (const entry of entries) {
    if (!entry.id || !entry.id.trim()) {
      throw new Error('[ServiceCatalog] 检测到缺少 id 的服务目录条目。');
    }
    if (seenIds.has(entry.id)) {
      throw new Error(`[ServiceCatalog] 检测到重复的服务目录 ID: "${entry.id}"。`);
    }
    seenIds.add(entry.id);

    if (!entry.name || !entry.name.trim()) {
      throw new Error(`[ServiceCatalog] 服务目录条目 "${entry.id}" 缺少名称。`);
    }
    if (!entry.category || !entry.category.trim()) {
      throw new Error(`[ServiceCatalog] 服务目录条目 "${entry.id}" 缺少分类。`);
    }
    if (entry.sourceSystem !== '1-system' && entry.sourceSystem !== 'one-stop') {
      throw new Error(
        `[ServiceCatalog] 服务目录条目 "${entry.id}" 包含非法来源系统: "${String(entry.sourceSystem)}"。`
      );
    }
    if (!Array.isArray(entry.keywords) || entry.keywords.length === 0) {
      throw new Error(`[ServiceCatalog] 服务目录条目 "${entry.id}" 必须包含至少一个搜索关键词。`);
    }
    assertValidCatalogEntryUrl(entry.entryUrl, entry.id);
  }

  return Object.freeze(
    entries.map((entry) =>
      Object.freeze({
        ...entry,
        keywords: Object.freeze([...entry.keywords]),
      })
    )
  );
}

interface RawEntrySeed {
  slug: string;
  name: string;
  keywords?: string[];
  description?: string;
}

interface RawCategoryGroup {
  groupSlug: string;
  category: string;
  sourceSystem: CampusSourceSystem;
  section: ServiceCatalogSection;
  defaultKeywords?: string[];
  items: RawEntrySeed[];
}

function buildGroupEntries(group: RawCategoryGroup): ServiceCatalogEntry[] {
  const portalUrl = PORTAL_ENTRY_URLS[group.sourceSystem];
  const systemKeywords =
    group.sourceSystem === '1-system'
      ? ['1.tongji', '教学管理', '教务系统', '工作台']
      : ['all.tongji', '一网通办', '办事大厅'];

  return group.items.map((item) => {
    const keywordSet = new Set<string>([
      item.name,
      group.category,
      ...(group.defaultKeywords ?? []),
      ...(item.keywords ?? []),
      ...systemKeywords,
    ]);

    return {
      id: `${group.sourceSystem}:${group.groupSlug}:${item.slug}`,
      name: item.name,
      category: group.category,
      sourceSystem: group.sourceSystem,
      section: group.section,
      entryUrl: portalUrl,
      entryUrlIsPortalHome: true,
      requiresLogin: true,
      keywords: Array.from(keywordSet),
      description:
        item.description ||
        `${SOURCE_SYSTEM_SHORT_LABELS[group.sourceSystem]} · ${group.category}`,
    };
  });
}

/**
 * 1.tongji.edu.cn — 教学管理信息系统（工作台通用 + 20 个一级菜单，共 74 项）
 */
const ONE_SYSTEM_GROUPS: RawCategoryGroup[] = [
  {
    groupSlug: 'workbench',
    category: ONE_SYSTEM_WORKBENCH_CATEGORY,
    sourceSystem: '1-system',
    section: 'workbench',
    defaultKeywords: ['workbench', '工作台'],
    items: [
      {
        slug: 'calendar-timetable',
        name: '日历与课表入口',
        keywords: ['日历', '课表', '按月', '周次', '星期'],
        description: '工作台通用功能：按月、周次、星期查看教学日历与课表入口',
      },
      {
        slug: 'quick-access',
        name: '快捷访问（可自定义）',
        keywords: ['快捷入口', '自定义', '常用菜单'],
        description: '工作台通用功能：自定义常用教务快捷访问入口',
      },
      {
        slug: 'menu-search-preferences',
        name: '菜单搜索与视图切换',
        keywords: ['菜单搜索', '语言切换', '旧版', '新版', '学期切换', '周次切换'],
        description: '工作台通用功能：菜单搜索、语言切换、旧版/新版切换及学期与周次切换',
      },
    ],
  },
  {
    groupSlug: 'notifications',
    category: '消息通知',
    sourceSystem: '1-system',
    section: 'top-menu',
    items: [
      {
        slug: 'help-center',
        name: '帮助中心',
        keywords: ['操作指南', '筛选', '搜索', 'FAQ'],
        description: '教务系统帮助中心（支持筛选、搜索与操作指南）',
      },
      { slug: 'message-center', name: '消息中心', keywords: ['站内信', '消息提醒'] },
      { slug: 'my-applications', name: '我的申请', keywords: ['审批进度', '申请记录'] },
      { slug: 'announcements', name: '通知公告', keywords: ['教务通知', '公告'] },
      { slug: 'academic-calendar', name: '校历', keywords: ['学期日历', '教学周'] },
      { slug: 'download-history', name: '下载历史', keywords: ['导出记录', '文件下载'] },
    ],
  },
  {
    groupSlug: 'resources',
    category: '资源管理',
    sourceSystem: '1-system',
    section: 'top-menu',
    items: [
      {
        slug: 'classroom-usage-report',
        name: '教室使用情况报表',
        keywords: ['空教室', '教室查询', '教学楼', '排课占用'],
      },
    ],
  },
  {
    groupSlug: 'student-status',
    category: '我的学籍',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['学籍', 'studentservice'],
    items: [
      { slug: 'my-info', name: '我的信息', keywords: ['学籍信息', '个人档案', '基本信息'] },
      { slug: 'status-templates', name: '下载学籍模板文件', keywords: ['学籍模板', '表格下载'] },
      { slug: 'reissue-student-id', name: '补办学生证', keywords: ['学生证', '挂失补办'] },
    ],
  },
  {
    groupSlug: 'major-confirmation',
    category: '主修专业确认',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['大类分流', '专业确认'],
    items: [
      { slug: 'percentage-ranking', name: '学业成绩（百分制）排名', keywords: ['排名', '百分制', '绩点'] },
      { slug: 'preference-submission', name: '志愿填报', keywords: ['专业志愿', '填报'] },
      { slug: 'admission-status', name: '录取状态查询', keywords: ['录取查询', '分流结果'] },
      {
        slug: 'interview-assessment-schedule',
        name: '类内/跨类面试与特色评测考核安排查询',
        keywords: ['面试安排', '特色评测', '跨类', '类内'],
      },
      { slug: 'comprehensive-score', name: '类内/跨类综合成绩查询', keywords: ['综合成绩', '类内', '跨类'] },
      { slug: 'cross-category-confirmation', name: '跨类录取确认', keywords: ['跨类', '录取确认'] },
    ],
  },
  {
    groupSlug: 'cultivation',
    category: '我的培养',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['培养'],
    items: [
      { slug: 'cultivation-scheme', name: '我的培养方案', keywords: ['培养方案', '学分要求'] },
      { slug: 'cultivation-plan', name: '我的培养计划', keywords: ['培养计划', '修读计划'] },
    ],
  },
  {
    groupSlug: 'course-election',
    category: '我的选课',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['选课', '课表', 'electionservice', 'arrangementservice'],
    items: [
      { slug: 'personal-election', name: '个人选课', keywords: ['抢课', '选课系统'] },
      { slug: 'undergrad-grad-cross-election', name: '本研互选选课', keywords: ['本研互选', '研究生课'] },
      { slug: 'personal-timetable', name: '个人课表', keywords: ['我的课表', '课程表', 'timetable'] },
      { slug: 'major-timetable', name: '专业课表', keywords: ['班级课表', '专业课表'] },
      { slug: 'university-timetable', name: '全校课表', keywords: ['全校开课', '公选课查询'] },
      { slug: 'teaching-progress', name: '教学进度查询', keywords: ['教学进度', '授课计划'] },
      { slug: 'retake-payment', name: '重修缴费', keywords: ['重修', '缴费'] },
      { slug: 'midterm-withdrawal', name: '期中退课', keywords: ['退课', '期中退选'] },
      { slug: 'interdisciplinary-application', name: '申请跨学科选课', keywords: ['跨学科', '跨院选课'] },
      { slug: 'cross-level-application', name: '申请本研互选', keywords: ['本研互选申请'] },
    ],
  },
  {
    groupSlug: 'exams',
    category: '我的考试',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['考试', 'arrangementservice'],
    items: [
      { slug: 'my-exams', name: '我的考试', keywords: ['考试安排', '考场', '座位号', '期末考试'] },
      { slug: 'retake-exam-application', name: '申请重考', keywords: ['重考', '缓考', '补考'] },
    ],
  },
  {
    groupSlug: 'grades',
    category: '我的成绩',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['成绩', 'scoremanagementservice'],
    items: [
      { slug: 'exemption-attendance', name: '免听申请', keywords: ['免听'] },
      { slug: 'exemption-course', name: '免修申请', keywords: ['免修'] },
      { slug: 'my-grades', name: '选课网我的成绩', keywords: ['成绩查询', 'GPA', '绩点'] },
      { slug: 'credit-recognition', name: '申请校内/校外学分认定', keywords: ['学分认定', '学分转换'] },
    ],
  },
  {
    groupSlug: 'orientation',
    category: '迎新',
    sourceSystem: '1-system',
    section: 'top-menu',
    items: [
      { slug: 'orientation-tasks', name: '我的迎新任务', keywords: ['新生报到', '迎新任务'] },
      { slug: 'entrance-exam-info', name: '我的入学考试信息', keywords: ['入学考试', '分级考试'] },
    ],
  },
  {
    groupSlug: 'mentors',
    category: '我的导师',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['导师'],
    items: [
      { slug: 'freshman-mentor', name: '新生导师', keywords: ['新生导师'] },
      { slug: 'college-mentor', name: '学院导师', keywords: ['学院导师'] },
      {
        slug: 'mutual-selection-mentor',
        name: '互选导师（导师库查询、申请、指导记录）',
        keywords: ['互选导师', '导师库', '指导记录'],
      },
    ],
  },
  {
    groupSlug: 'language-intensive',
    category: '我的语言强化班',
    sourceSystem: '1-system',
    section: 'top-menu',
    items: [
      { slug: 'registration', name: '语言强化班报名', keywords: ['德语', '英语', '语言强化'] },
    ],
  },
  {
    groupSlug: 'syllabus',
    category: '教学大纲',
    sourceSystem: '1-system',
    section: 'top-menu',
    items: [
      { slug: 'query', name: '教学大纲查询', keywords: ['课程大纲', 'syllabus'] },
    ],
  },
  {
    groupSlug: 'internship',
    category: '我的实习',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['实习', '实践'],
    items: [
      { slug: 'dispersed-internship', name: '申请分散实习', keywords: ['分散实习', '自主实习'] },
      { slug: 'practice-retake', name: '申请实践重修', keywords: ['实践重修'] },
    ],
  },
  {
    groupSlug: 'competitions-exams',
    category: '竞赛及考试',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['竞赛', '水平考试'],
    items: [
      {
        slug: 'proficiency-test-registration',
        name: '普通话/信息技术/汉字应用水平考试报名',
        keywords: ['普通话', '信息技术', '汉字应用', '考级报名'],
      },
      { slug: 'subject-competition-scores', name: '学科竞赛成绩', keywords: ['学科竞赛', '获奖成绩'] },
      { slug: 'competition-registration', name: '竞赛报名', keywords: ['竞赛报名'] },
      { slug: 'my-competition-scores', name: '我的竞赛成绩', keywords: ['个人竞赛成绩'] },
    ],
  },
  {
    groupSlug: 'innovation',
    category: '创新创业',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['双创', '创新创业'],
    items: [
      { slug: 'competition-directory', name: '竞赛目录查询', keywords: ['竞赛目录', '认定目录'] },
      { slug: 'achievement-record', name: '申请成果记录', keywords: ['成果登记', '创新成果'] },
      { slug: 'course-credit-recognition', name: '申请校级/院级课程认定', keywords: ['创新学分', '课程认定'] },
    ],
  },
  {
    groupSlug: 'exchange',
    category: '对外交流',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['交换生', '出国交流'],
    items: [
      { slug: 'apply-exchange', name: '申请对外交流', keywords: ['交换申请', '海外交流'] },
      { slug: 'exchange-credit-recognition', name: '申请学分认定', keywords: ['交流学分认定', '学分互认'] },
    ],
  },
  {
    groupSlug: 'graduation-design',
    category: '毕业设计',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['毕设', '毕业论文'],
    items: [
      { slug: 'self-proposed-topic', name: '自拟课题申报', keywords: ['自拟题目', '申报'] },
      { slug: 'topic-selection', name: '学生选题', keywords: ['毕设选题'] },
      { slug: 'view-task-book', name: '查看任务书', keywords: ['任务书'] },
      { slug: 'topic-change', name: '申请课题变更', keywords: ['题目变更', '改题'] },
      { slug: 'opening-report', name: '提交开题报告', keywords: ['开题报告'] },
      { slug: 'midterm-check', name: '提交中期检查', keywords: ['中期检查'] },
      { slug: 'submit-thesis', name: '提交毕业设计（论文）', keywords: ['毕业论文提交', '论文上传'] },
      { slug: 'download-files', name: '下载相关文件', keywords: ['毕设模板', '文件下载'] },
      { slug: 'defense-schedule', name: '查看答辩安排', keywords: ['答辩安排', '答辩时间'] },
      { slug: 'defer-defense', name: '延期答辩申请', keywords: ['延期答辩'] },
      { slug: 'upload-archive', name: '上传归档材料', keywords: ['归档材料', '论文归档'] },
    ],
  },
  {
    groupSlug: 'micro-minor',
    category: '进阶式（微辅修）',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['微专业', '辅修', '进阶式'],
    items: [
      { slug: 'my-registration', name: '我的报名', keywords: ['微专业报名', '辅修报名'] },
      { slug: 'course-payment', name: '进阶式选课缴费', keywords: ['微辅修缴费', '选课缴费'] },
      { slug: 'my-grades', name: '我的进阶式成绩', keywords: ['微辅修成绩'] },
    ],
  },
  {
    groupSlug: 'social-practice',
    category: '社会实践课',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['社会实践'],
    items: [
      {
        slug: 'my-grades',
        name: '我的成绩',
        keywords: ['社会实践成绩'],
        description: '1-system · 社会实践课成绩查询',
      },
    ],
  },
  {
    groupSlug: 'external-systems',
    category: '外部系统',
    sourceSystem: '1-system',
    section: 'top-menu',
    defaultKeywords: ['教学平台', '外部系统入口'],
    items: [
      { slug: 'canvas', name: 'Canvas 平台', keywords: ['Canvas', '课程作业', '在线教学'] },
      { slug: 'cloud-classroom', name: '云课堂教学系统', keywords: ['云课堂', '在线课程'] },
      { slug: 'zhihuishu-spoc', name: '智慧树 SPOC', keywords: ['智慧树', 'SPOC', '慕课'] },
      { slug: 'media-library', name: '媒资库｜录课回看', keywords: ['媒资库', '录播', '课程回放'] },
    ],
  },
];

/**
 * all.tongji.edu.cn — 一网通办门户（办事大厅通用 + 特色服务 + 17 个具名分类 + 个人中心，共 221 项）
 */
const ONE_STOP_GROUPS: RawCategoryGroup[] = [
  {
    groupSlug: 'portal-general',
    category: ONE_STOP_PORTAL_GENERAL_CATEGORY,
    sourceSystem: 'one-stop',
    section: 'portal-general',
    defaultKeywords: ['全部事项', '首页', '门户'],
    items: [
      {
        slug: 'service-search',
        name: '办事大厅事项搜索',
        keywords: ['事项搜索', '搜索历史', '热门搜索', '智能推荐', '319项', '255项在线办理'],
        description: '办事大厅首页事项检索入口（收录 319 项进驻事项、255 项可在线办理）',
      },
      {
        slug: 'top-navigation',
        name: '门户顶部导航入口',
        keywords: ['学校主页', '部门主页', '待办', '邮件', '反馈', '账号菜单'],
        description: '一网通办顶部入口：学校主页、部门主页、待办、邮件、反馈与账号菜单',
      },
      {
        slug: 'tongji-assistant',
        name: '“同济同学”智能助手',
        keywords: ['同济同学', '智能助手', '智能问答', '客服'],
        description: '一网通办门户右下角“同济同学”智能办事助手',
      },
    ],
  },
  {
    groupSlug: 'featured',
    category: ONE_STOP_FEATURED_CATEGORY,
    sourceSystem: 'one-stop',
    section: 'featured',
    defaultKeywords: ['轮播', '特色服务'],
    items: [
      {
        slug: 'one-thing-bundle',
        name: '好办一件事',
        keywords: [
          '跨部门打包办理',
          '会议',
          '预约',
          '义务兵',
          '人事证明打印',
          '医保',
          '退休',
          '出国境',
          '新教师入职',
        ],
        description: '跨部门打包办理（会议、预约、义务兵、人事证明打印、医保、退休、出国境、新教师入职）',
      },
      { slug: 'fast-pass-renewal', name: '进校证续办', keywords: ['直达快享', '进校证', '车辆入校'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-cake-voucher', name: '蛋糕券', keywords: ['直达快享', '生日券', '工会福利'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-licensed-software', name: '正版软件', keywords: ['直达快享', '软件下载', 'MATLAB', 'Office'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-vpn', name: 'VPN', keywords: ['直达快享', '校外访问', '内网'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-ceair-ticket', name: '东航购票', keywords: ['直达快享', '机票', '差旅'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-huazhu-travel', name: '华住商旅', keywords: ['直达快享', '酒店', '差旅'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-wps-edu', name: 'WPS 教育版激活', keywords: ['直达快享', 'WPS', '办公软件'], description: '办事大厅特色服务 · 直达快享' },
      {
        slug: 'fast-hr-certificate',
        name: '人事证明打印（线上电子章）',
        keywords: ['直达快享', '在职证明', '电子章'],
        description: '办事大厅特色服务 · 直达快享',
      },
      { slug: 'fast-transcript-verify', name: '电子成绩单验证', keywords: ['直达快享', '成绩单', '验真'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-reissue-student-id', name: '学生证补办', keywords: ['直达快享', '补办学生证'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-ai-llm', name: 'AI 大模型服务', keywords: ['直达快享', '大模型', 'AI'], description: '办事大厅特色服务 · 直达快享' },
      { slug: 'fast-cloud-meeting', name: '云会议', keywords: ['直达快享', '视频会议', '腾讯会议'], description: '办事大厅特色服务 · 直达快享' },
      {
        slug: 'fast-library-seat',
        name: '图书馆座位/研习室预约',
        keywords: ['直达快享', '图书馆', '座位预约', '研习室'],
        description: '办事大厅特色服务 · 直达快享',
      },
      { slug: 'fast-buy-electricity', name: '购电', keywords: ['直达快享', '寝室电费', '电费充值'], description: '办事大厅特色服务 · 直达快享' },
      {
        slug: 'fast-ecard-services',
        name: '一卡通挂失/补卡/延期/申领',
        keywords: ['直达快享', '校园卡', '一卡通', '挂失', '补卡'],
        description: '办事大厅特色服务 · 直达快享',
      },
      { slug: 'fast-survey-system', name: '问卷系统', keywords: ['直达快享', '问卷调查'], description: '办事大厅特色服务 · 直达快享' },
      {
        slug: 'fast-medical-insurance-claim',
        name: '补充医疗保险理赔',
        keywords: ['直达快享', '医保', '医疗理赔'],
        description: '办事大厅特色服务 · 直达快享',
      },
      {
        slug: 'campus-news',
        name: '校园资讯',
        keywords: ['同济要闻', '校内公告', '实时动态'],
        description: '办事大厅特色服务：同济要闻、校内公告、实时动态',
      },
      { slug: 'digital-signature', name: '数字签章', keywords: ['电子印章', '签章'], description: '办事大厅特色服务 · 数字签章' },
      { slug: 'self-service', name: '自助服务', keywords: ['自助办理', '证明打印'], description: '办事大厅特色服务 · 自助服务' },
    ],
  },
  {
    groupSlug: 'common',
    category: '常用服务',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'oa', name: 'OA', keywords: ['办公自动化', '公文'] },
      { slug: 'hr', name: '人事', keywords: ['人事系统'] },
      { slug: 'finance', name: '财务', keywords: ['财务系统'] },
      { slug: 'procurement', name: '采购', keywords: ['采购系统'] },
      { slug: 'integrated-teaching', name: '教学一体化', keywords: ['教务', '1.tongji'] },
      { slug: 'research-portal', name: '科研门户', keywords: ['科研系统'] },
      { slug: 'canvas', name: 'Canvas', keywords: ['课程平台', '作业'] },
      { slug: 'personal-income', name: '个人收入查询', keywords: ['工资', '津贴', '酬金'] },
      { slug: 'meeting-room-booking', name: '公用会议室预约', keywords: ['会议室', '场地预约'] },
      { slug: 'scholarship', name: '奖学金', keywords: ['评奖', '资助'] },
      { slug: 'green-channel', name: '绿色通道', keywords: ['缓交学费', '新生资助'] },
      { slug: 'work-study', name: '勤工助学', keywords: ['校内兼职', '助学岗位'] },
      { slug: 'online-payment', name: '网上缴费', keywords: ['学费', '住宿费', '缴费平台'] },
      { slug: 'student-e-cert', name: '学生电子证明文件', keywords: ['在读证明', '电子证明'] },
      { slug: 'student-basic-info', name: '学生基本信息', keywords: ['个人信息', '学籍卡片'] },
      { slug: 'grad-three-assist', name: '研究生三助', keywords: ['助教', '助研', '助管'] },
      { slug: 'student-loan', name: '助学贷款', keywords: ['国家助学贷款', '生源地贷款'] },
      { slug: 'grant', name: '助学金', keywords: ['国家助学金', '困难资助'] },
    ],
  },
  {
    groupSlug: 'teaching',
    category: '教学',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'undergrad-grades', name: '本科生成绩查询', keywords: ['成绩', 'GPA'] },
      { slug: 'timetable-query', name: '课程表查询', keywords: ['课表'] },
      { slug: 'course-election', name: '选课', keywords: ['选课系统'] },
      { slug: 'teaching-task-book', name: '教学任务书', keywords: ['开课任务'] },
      { slug: 'thesis-management', name: '毕业论文（设计）管理系统', keywords: ['毕设', '论文系统'] },
      { slug: 'grad-degree-review', name: '研究生学位申请/查重/盲审', keywords: ['学位申请', '查重', '盲审'] },
      { slug: 'student-evaluation', name: '学生评教', keywords: ['评教', '课程评价'] },
      { slug: 'cloud-classroom', name: '云课堂', keywords: ['在线课堂'] },
      { slug: 'cloud-media', name: '云媒体', keywords: ['教学视频'] },
      { slug: 'media-library', name: '媒资库｜录课回看', keywords: ['录课', '回放'] },
      { slug: 'e-transcript-verify', name: '电子成绩单验证', keywords: ['成绩单验证'] },
      { slug: 'bilingual-transcript', name: '本科生中英文成绩', keywords: ['中文成绩单', '英文成绩单'] },
      { slug: 'status-cert-seal', name: '学籍证明打印及密封', keywords: ['学籍证明', '密封件'] },
    ],
  },
  {
    groupSlug: 'research',
    category: '科研',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'funding-five-part-form', name: '科研项目经费五联单', keywords: ['五联单', '经费入账'] },
      { slug: 'four-tech-projects', name: '“四技”项目立项/结题/延期/终止', keywords: ['四技', '横向项目', '技术合同'] },
      { slug: 'patent-system', name: '专利系统', keywords: ['知识产权', '专利申请'] },
      { slug: 'research-dept-seal', name: '科研管理部用印', keywords: ['科研用印', '盖章'] },
      { slug: 'closing-audit', name: '结题审计', keywords: ['科研审计', '结题'] },
      { slug: 'institutional-research', name: '院校研究系统', keywords: ['院校研究'] },
      { slug: 'research-operating-fund', name: '科研业务费', keywords: ['基本科研业务费'] },
      { slug: 'research-portal', name: '科研门户', keywords: ['科研管理系统'] },
      { slug: 'academic-assistant', name: '学术助手', keywords: ['科研助手', '学术服务'] },
    ],
  },
  {
    groupSlug: 'hr',
    category: '人事',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'leave', name: '请假', keywords: ['教职工请假', '休假审批'] },
      { slug: 'hr-consultation', name: '人事信息咨询', keywords: ['人事政策'] },
      { slug: 'campus-recruitment', name: '校内招聘', keywords: ['岗位招聘'] },
      { slug: 'position-appointment', name: '岗位聘任', keywords: ['职称', '聘任'] },
      { slug: 'onboarding-approval', name: '入职审批', keywords: ['新进教职工', '入职'] },
      { slug: 'performance-allowance', name: '绩效津贴', keywords: ['绩效', '津贴'] },
      { slug: 'hr-cert-print', name: '人事证明打印', keywords: ['在职证明', '收入证明'] },
      { slug: 'annual-review', name: '年度考核', keywords: ['考核'] },
      { slug: 'review-360', name: '360考核', keywords: ['360度测评'] },
      { slug: 'retirement-management', name: '离退休管理', keywords: ['退休'] },
      { slug: 'offboarding', name: '离校手续', keywords: ['教职工离校'] },
      { slug: 'work-retiree-card', name: '工作证/退休证办理', keywords: ['工作证', '退休证'] },
      { slug: 'housing-fund-withdrawal', name: '公积金提取单', keywords: ['公积金'] },
      { slug: 'hukou-matters', name: '户籍事宜', keywords: ['户口', '集体户'] },
    ],
  },
  {
    groupSlug: 'admin',
    category: '行政',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'oa', name: 'OA', keywords: ['办公系统', '发文'] },
      { slug: 'seal-usage', name: '印鉴使用', keywords: ['用印', '公章'] },
      { slug: 'legal-consultation', name: '法律咨询', keywords: ['法务'] },
      { slug: 'contract-review', name: '合同审核', keywords: ['合同审批'] },
      { slug: 'meeting-notice', name: '会议通知', keywords: ['会务'] },
      { slug: 'president-mailbox', name: '校长信箱', keywords: ['建言献策', '申诉'] },
      { slug: 'archive-borrowing', name: '档案借阅', keywords: ['档案馆', '查档'] },
      { slug: 'info-disclosure', name: '信息公开', keywords: ['校务公开'] },
      { slug: 'office-phone', name: '办公电话业务', keywords: ['座机', '内线电话'] },
      { slug: 'campus-mail-delivery', name: '校区文件传递', keywords: ['跨校区递送', '公文传递'] },
      { slug: 'logistics-repair', name: '后勤报修', keywords: ['宿舍报修', '物业维修'] },
      { slug: 'alumni-return', name: '校友返校', keywords: ['校友入校', '校友卡'] },
      { slug: 'converged-media', name: '融媒体资源管理', keywords: ['宣传', '融媒体'] },
    ],
  },
  {
    groupSlug: 'party-mass',
    category: '党群',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'lecture-seminar-application', name: '讲座研讨会申报', keywords: ['学术讲座', '报告会审批'] },
      { slug: 'party-building-ehome', name: '党建e家', keywords: ['党建', '党支部'] },
      { slug: 'conscript-management', name: '义务兵管理', keywords: ['征兵', '入伍'] },
      { slug: 'publicity-display', name: '宣传品布置', keywords: ['横幅', '海报审批'] },
      { slug: 'campus-activity-application', name: '校内活动申请', keywords: ['场地审批', '活动报备'] },
      { slug: 'party-member-transfer', name: '党员组织关系', keywords: ['组织关系转接'] },
      { slug: 'democratic-party-transfer', name: '民主党派关系转接', keywords: ['统战', '民主党派'] },
      { slug: 'cadre-system', name: '干部系统', keywords: ['干部管理'] },
    ],
  },
  {
    groupSlug: 'campus-life',
    category: '生活',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'student-community', name: '学生社区', keywords: ['宿舍', '社区服务'] },
      { slug: 'private-car-pass', name: '自驾车进校证', keywords: ['停车', '车辆进校'] },
      { slug: 'insurance-claim', name: '保险理赔', keywords: ['理赔', '医疗保险'] },
      { slug: 'ceair-ticket', name: '东航购票', keywords: ['机票', '东方航空'] },
      { slug: 'sports-venue-booking', name: '体育场馆预约', keywords: ['羽毛球', '游泳馆', '体育馆'] },
      { slug: 'shuttle-bus-query', name: '班车查询', keywords: ['校车', '北安跨线', '嘉定班车'] },
      { slug: 'jiading-id-card-letter', name: '补办身份证申请书（嘉定）', keywords: ['身份证', '嘉定校区'] },
      { slug: 'abc-social-card', name: '农行联名卡/社保卡申办', keywords: ['农行卡', '社保卡', '银行卡'] },
      { slug: 'health-protection', name: '师生健康保障', keywords: ['校医院', '医保'] },
      { slug: 'huazhu-travel', name: '华住商旅', keywords: ['商旅', '酒店'] },
      { slug: 'buy-electricity', name: '购电', keywords: ['宿舍买电', '电费充值'] },
      { slug: 'resident-insurance', name: '居保办理', keywords: ['城乡居民医保'] },
      { slug: 'utility-bill-query', name: '能源费/水电费查询', keywords: ['水电费', '能源费'] },
      { slug: 'vaccine-booking', name: '疫苗预约', keywords: ['接种预约'] },
      { slug: 'jiading-temp-lodging', name: '嘉定临时住宿', keywords: ['临时宿舍', '嘉定'] },
      { slug: 'residence-permit', name: '居住证办理', keywords: ['上海居住证'] },
    ],
  },
  {
    groupSlug: 'student-affairs',
    category: '学生事务',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'student-activities', name: '学生活动', keywords: ['社团', '第二课堂'] },
      { slug: 'handbook-safety-exam', name: '学生手册与安全考试', keywords: ['学生手册', '安全考试'] },
      { slug: 'work-study', name: '勤工助学', keywords: ['校内兼职'] },
      { slug: 'employment-agreement', name: '毕业生就业协议鉴证', keywords: ['三方协议', '就业鉴证'] },
      { slug: 'job-application', name: '就业职位申请', keywords: ['求职', '校招'] },
      { slug: 'green-channel', name: '绿色通道', keywords: ['新生资助'] },
      { slug: 'career-coaching', name: '就业辅导', keywords: ['简历指导', '职业规划'] },
      { slug: 'dispatch-certificate', name: '就业报到证打印', keywords: ['报到证'] },
      { slug: 'career-fair', name: '就业宣讲会/招聘会', keywords: ['宣讲会', '双选会', '招聘会'] },
      { slug: 'career-consulting', name: '职业咨询', keywords: ['生涯咨询'] },
      { slug: 'hardship-subsidy', name: '困难补助', keywords: ['临时困难补助'] },
      { slug: 'awards-honors', name: '评奖评优', keywords: ['优秀学生', '奖学金'] },
      { slug: 'military-training-uniform', name: '学生军训服装尺寸填报', keywords: ['军训服', '军训'] },
      { slug: 'counselor-info', name: '辅导员信息管理', keywords: ['辅导员'] },
      { slug: 'growth-portfolio', name: '学生成长档案', keywords: ['成长记录'] },
      { slug: 'aid-reporting', name: '资助上报', keywords: ['资助管理'] },
      { slug: 'mobile-employment', name: '移动就业', keywords: ['就业服务'] },
    ],
  },
  {
    groupSlug: 'finance',
    category: '财务',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'business-trip', name: '出差申请', keywords: ['差旅审批'] },
      { slug: 'reception-list', name: '接待清单', keywords: ['公务接待'] },
      { slug: 'reimbursement-booking', name: '网上预约财务报销', keywords: ['财务报销', '报销预约'] },
      { slug: 'personal-income', name: '个人收入查询', keywords: ['工资查询', '个税'] },
      { slug: 'project-funding-query', name: '项目经费查询', keywords: ['经费余额', '科研经费'] },
      { slug: 'research-budget-review', name: '科研预算审核', keywords: ['预算审核'] },
      { slug: 'invoicing', name: '财务开票', keywords: ['发票', '票据'] },
      { slug: 'online-payment', name: '网上缴费', keywords: ['缴纳学费', '缴费'] },
      { slug: 'salary-card-housing-fund', name: '工资卡及公积金登记', keywords: ['银行卡登记', '公积金'] },
      { slug: 'special-funds', name: '专项经费', keywords: ['专项预算'] },
    ],
  },
  {
    groupSlug: 'procurement',
    category: '采购',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'contract-seal', name: '采购合同盖章', keywords: ['采购合同', '用印'] },
      { slug: 'acceptance-form', name: '验收单（服务/材料/图书/工程）', keywords: ['采购验收', '验收单'] },
      { slug: 'bidding-management', name: '磋商与招标管理', keywords: ['招投标', '竞争性磋商'] },
      { slug: 'requisition-form', name: '申购单（服务/材料/图书/工程/设备）', keywords: ['采购申请', '申购'] },
      { slug: 'jd-enterprise', name: '京东慧采', keywords: ['电商采购', '办公用品'] },
      { slug: 'procurement-system', name: '采购管理系统', keywords: ['采购平台'] },
    ],
  },
  {
    groupSlug: 'assets-labs',
    category: '资产与实验室',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'equipment-transfer', name: '设备调剂', keywords: ['资产调剂', '仪器设备'] },
      { slug: 'equipment-sharing', name: '设备开放共享', keywords: ['大型仪器预约', '共享平台'] },
      { slug: 'housing-subsidy', name: '公寓及住房补贴申请', keywords: ['教师公寓', '住房补贴'] },
      { slug: 'reagents-consumables', name: '试剂耗材', keywords: ['实验耗材', '试剂申购'] },
      { slug: 'hazardous-chemicals', name: '危化品申购审批', keywords: ['危化品', '化学品管理'] },
      { slug: 'lab-safety-access', name: '实验室安全准入', keywords: ['安全准入', '门禁权限'] },
      { slug: 'lab-safety-exam', name: '实验室安全教育与考试', keywords: ['安全考试', '实验室安全'] },
      { slug: 'equipment-management', name: '设备管理系统', keywords: ['固定资产', '资产管理'] },
    ],
  },
  {
    groupSlug: 'it-services',
    category: '信息化',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    defaultKeywords: ['信息办', 'IT'],
    items: [
      { slug: 'system-construction', name: '信息系统建设', keywords: ['立项', '信息系统'] },
      { slug: 'licensed-software', name: '正版软件下载', keywords: ['正版化', 'Windows', 'Office', 'MATLAB'] },
      { slug: 'tongji-cloud-drive', name: '同济云盘', keywords: ['网盘', '文件同步'] },
      { slug: 'campus-network-account', name: '校园网上网账号', keywords: ['校园网', 'WiFi', '宽带'] },
      { slug: 'campus-5g-network', name: '校园5G专网', keywords: ['5G专网', '融合网'] },
      { slug: 'server-domain-request', name: '服务器域名申请', keywords: ['域名申请', 'DNS'] },
      { slug: 'data-service', name: '数据服务', keywords: ['数据接口', '共享数据'] },
      { slug: 'network-printer', name: '网络打印机', keywords: ['云打印', '打印服务'] },
      { slug: 'vpn-account', name: 'VPN账号', keywords: ['VPN', '远程接入'] },
      { slug: 'virtual-server', name: '虚拟服务器', keywords: ['云主机', 'VM'] },
      { slug: 'public-email', name: '公共电子邮箱', keywords: ['部门邮箱', '公共邮箱'] },
      { slug: 'wecom-guide', name: '企业微信服务指南', keywords: ['企业微信', '同济微校'] },
      {
        slug: 'ecard-all-in-one',
        name: '一卡通流水/补卡/信息/余额/密码/挂失/申领/冻结/延期',
        keywords: ['一卡通', '校园卡', '流水', '余额', '密码', '挂失', '冻结', '延期'],
      },
      { slug: 'wps-edu-activation', name: 'WPS 教育版激活', keywords: ['WPS', '教育版'] },
      { slug: 'llm-api-request', name: '大模型API申请', keywords: ['大模型', 'API', 'Token'] },
      { slug: 'cloud-platform', name: '云平台', keywords: ['同济云', '算力'] },
      { slug: 'ai-innovation-platform', name: 'AI应用创新平台', keywords: ['人工智能', 'AI平台'] },
      { slug: 'e-signature', name: '电子签章', keywords: ['电子章', '签章'] },
      { slug: 'survey-system', name: '问卷系统', keywords: ['在线问卷'] },
      { slug: 'gitlab', name: '代码仓库（gitlab）', keywords: ['GitLab', 'Git', '代码托管'] },
      { slug: 'iam-self-service', name: '统一身份认证自助服务', keywords: ['IAM', '密码找回', '统一身份认证'] },
      { slug: 'cloud-meeting', name: '云会议', keywords: ['视频会议'] },
      { slug: 'mail-system', name: '邮件系统', keywords: ['同济邮箱', '电子邮箱'] },
      { slug: 'graduation-clearance', name: '离校系统', keywords: ['毕业离校', '离校手续'] },
    ],
  },
  {
    groupSlug: 'foreign-affairs',
    category: '外事',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    defaultKeywords: ['出国境', '外事'],
    items: [
      { slug: 'official-visit-return', name: '因公出访回校报到', keywords: ['出访报到', '回国总结'] },
      { slug: 'official-passport-visa', name: '因公出国护照签证', keywords: ['因公护照', '签证'] },
      { slug: 'hk-macao-endorsement', name: '因公赴港澳通行证签注', keywords: ['港澳通行证', '签注'] },
      { slug: 'foreign-exchange', name: '因公出境换汇', keywords: ['换汇', '外汇'] },
    ],
  },
  {
    groupSlug: 'library',
    category: '图书资源',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    defaultKeywords: ['图书馆', 'lib'],
    items: [
      { slug: 'book-recommendation', name: '读者荐购', keywords: ['推荐购书'] },
      { slug: 'reader-consultation', name: '读者咨询', keywords: ['参考咨询'] },
      { slug: 'sci-tech-novelty', name: '科技查新', keywords: ['查新报告'] },
      { slug: 'institutional-repository', name: '机构知识库', keywords: ['学术成果库'] },
      { slug: 'paper-claim', name: '论文认领', keywords: ['成果认领'] },
      { slug: 'paper-citation', name: '论文收引', keywords: ['收录引用', '查收查引'] },
      { slug: 'database-recommendation', name: '数据库资源推荐', keywords: ['学术数据库', '文献库'] },
      { slug: 'image-library', name: '图片库', keywords: ['视觉资源'] },
      { slug: 'library-crowd', name: '图书馆人流量查询', keywords: ['在馆人数', '拥挤度'] },
      { slug: 'library-system', name: '图书馆系统', keywords: ['馆藏检索', 'OPAC'] },
      { slug: 'study-room-booking', name: '研习室预约', keywords: ['研讨间', '小组学习室'] },
      { slug: 'seat-booking', name: '座位预约', keywords: ['自习座位'] },
      { slug: 'book-borrowing', name: '图书借阅', keywords: ['借书', '续借'] },
      { slug: 'document-delivery', name: '文献传递', keywords: ['馆际互借'] },
      { slug: 'new-books', name: '新书通报', keywords: ['新上架图书'] },
      { slug: 'lost-book-compensation', name: '遗失图书赔偿', keywords: ['丢书赔偿'] },
    ],
  },
  {
    groupSlug: 'union',
    category: '工会',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'branch-evaluation', name: '部门工会考评', keywords: ['工会考核'] },
      { slug: 'holiday-welfare', name: '节日福利采购', keywords: ['慰问品', '节日福利'] },
      { slug: 'union-reimbursement', name: '工会报销预约', keywords: ['工会财务'] },
      { slug: 'union-membership', name: '工会入会申请', keywords: ['加入工会'] },
      { slug: 'hardship-assistance', name: '帮困申请', keywords: ['困难帮扶'] },
      { slug: 'cake-voucher', name: '蛋糕券申领', keywords: ['生日蛋糕券'] },
      { slug: 'medical-claim', name: '补充医疗保险理赔', keywords: ['补充医保', '理赔'] },
      { slug: 'recuperation', name: '疗休养', keywords: ['教职工疗休养'] },
      { slug: 'show-tickets', name: '文艺剧目抢票', keywords: ['演出票', '礼堂抢票'] },
    ],
  },
  {
    groupSlug: 'other',
    category: '其他',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'health-checkup-50plus', name: '50岁以上体检预约', keywords: ['体检预约', '教职工体检'] },
      { slug: 'enrollment-needs-survey', name: '入学需求调研', keywords: ['新生调研'] },
      { slug: 'test-service-listing', name: '测试事项上架', keywords: ['测试事项'] },
    ],
  },
  {
    groupSlug: 'digital-resources',
    category: '数字资源',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    items: [
      { slug: 'database-recommendation', name: '数据库资源推荐', keywords: ['数字文献', '数据库'] },
      { slug: 'institutional-repository', name: '机构知识库', keywords: ['知识库', '论文库'] },
      { slug: 'image-library', name: '图片库', keywords: ['数字图片'] },
      { slug: 'sci-tech-novelty', name: '科技查新', keywords: ['查新'] },
    ],
  },
  {
    groupSlug: 'personal-center',
    category: ONE_STOP_PERSONAL_CENTER_CATEGORY,
    sourceSystem: 'one-stop',
    section: 'personal-center',
    defaultKeywords: ['个人中心', '我的'],
    items: [
      {
        slug: 'my-tasks',
        name: '我的办件',
        keywords: ['待办', '已办', '我发起的', '流程进度', '筛选'],
        description: '个人中心：待办、已办、我发起的三个页签，支持按标题/发起人/来源/时间筛选',
      },
      {
        slug: 'calendar-schedule',
        name: '日历与日程',
        keywords: ['日程订阅', '假期', '调休', '课程', 'OA日程', '校庆', '添加日程'],
        description: '个人中心：订阅假期/调休/课程/OA/校庆，支持添加个人日程与 OA 日程',
      },
      {
        slug: 'recent-and-new',
        name: '近期使用 / 最新事项',
        keywords: ['最近使用', '历史服务', '新上架事项'],
        description: '个人中心：最近用过的服务快捷入口与新上架事项',
      },
      {
        slug: 'my-data-center',
        name: '我的数据中心',
        keywords: ['基本信息', '一卡通', '课程成绩', '奖助信息', '图书借阅', '我的体锻', '宿舍信息', '电费'],
        description: '个人中心数据入口汇总：基本信息、一卡通、课程成绩、奖助信息、图书借阅、体锻、宿舍与电费',
      },
      {
        slug: 'feedback',
        name: '意见反馈',
        keywords: ['问题反馈', '图片上传', '建议'],
        description: '个人中心：支持 500 字内文字反馈与最多 3 张 png/jpg 图片上传',
      },
    ],
  },
];

const RAW_SERVICE_CATALOG: ServiceCatalogEntry[] = [
  ...ONE_SYSTEM_GROUPS.flatMap(buildGroupEntries),
  ...ONE_STOP_GROUPS.flatMap(buildGroupEntries),
];

/**
 * 经过加载期白名单与结构完整性校验的不可变校内服务目录
 */
export const SERVICE_CATALOG: readonly ServiceCatalogEntry[] =
  validateCatalogEntries(RAW_SERVICE_CATALOG);

/**
 * 获取指定来源系统下的去重分类列表（按目录定义顺序保留）
 */
export function getCategoriesBySystem(
  sourceSystem: CampusSourceSystem | 'all' = 'all'
): string[] {
  const seen = new Set<string>();
  const categories: string[] = [];

  for (const entry of SERVICE_CATALOG) {
    if (sourceSystem !== 'all' && entry.sourceSystem !== sourceSystem) {
      continue;
    }
    if (!seen.has(entry.category)) {
      seen.add(entry.category);
      categories.push(entry.category);
    }
  }
  return categories;
}

/**
 * 按来源系统、分类与关键词全文检索校内服务目录（支持空格分隔的多词与匹配）
 */
export function searchServiceCatalog(options: ServiceCatalogQuery = {}): ServiceCatalogEntry[] {
  const {
    query = '',
    sourceSystem = 'all',
    category = 'all',
    categories,
    section = 'all',
  } = options;
  const categorySet =
    categories && categories.length > 0 ? new Set(categories) : null;

  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return SERVICE_CATALOG.filter((entry) => {
    if (sourceSystem !== 'all' && entry.sourceSystem !== sourceSystem) {
      return false;
    }
    if (category && category !== 'all' && entry.category !== category) {
      return false;
    }
    if (categorySet && !categorySet.has(entry.category)) {
      return false;
    }
    if (section !== 'all' && entry.section !== section) {
      return false;
    }
    if (terms.length === 0) {
      return true;
    }

    const haystack = [
      entry.name,
      entry.category,
      entry.description ?? '',
      ...entry.keywords,
    ]
      .join(' ')
      .toLowerCase();

    return terms.every((term) => haystack.includes(term));
  });
}

/**
 * 统计服务目录条目数与分类覆盖概况
 */
export function getCatalogStats(): {
  total: number;
  bySystem: Record<CampusSourceSystem, number>;
  categoriesBySystem: Record<CampusSourceSystem, string[]>;
  categoryCounts: Record<string, number>;
} {
  const bySystem: Record<CampusSourceSystem, number> = {
    '1-system': 0,
    'one-stop': 0,
  };
  const categoryCounts: Record<string, number> = {};

  for (const entry of SERVICE_CATALOG) {
    bySystem[entry.sourceSystem]++;
    const key = `${entry.sourceSystem}:${entry.category}`;
    categoryCounts[key] = (categoryCounts[key] ?? 0) + 1;
  }

  return {
    total: SERVICE_CATALOG.length,
    bySystem,
    categoriesBySystem: {
      '1-system': getCategoriesBySystem('1-system'),
      'one-stop': getCategoriesBySystem('one-stop'),
    },
    categoryCounts,
  };
}
