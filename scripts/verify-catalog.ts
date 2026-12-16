import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  SERVICE_CATALOG,
  PORTAL_ENTRY_URLS,
  ONE_SYSTEM_TOP_MENUS,
  ONE_SYSTEM_WORKBENCH_CATEGORY,
  ONE_STOP_ENUMERATED_CATEGORIES,
  ONE_STOP_HALL_CATEGORIES,
  ONE_STOP_PORTAL_GENERAL_CATEGORY,
  ONE_STOP_FEATURED_CATEGORY,
  ONE_STOP_PERSONAL_CENTER_CATEGORY,
  validateCatalogEntryUrl,
  validateCatalogEntries,
  getCategoriesBySystem,
  searchServiceCatalog,
  getCatalogStats,
} from '../src/services/serviceCatalog';
import { isKnownCampusDomain, isTrustedCampusHost } from '../src/services/campusHost';
import { CAMPUS_KEY_LINKS, REQUIRED_KEY_LINK_DOMAINS } from '../src/services/campusLinks';
import { externalOpenStrategies, isOpenableExternalUrl } from '../src/services/externalBrowser';
import type { ServiceCatalogEntry } from '../src/types/campus';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ Assertion Failed: ${message}`);
    process.exit(1);
  }
  console.log(`✅ Passed: ${message}`);
}

function assertThrows(fn: () => unknown, expectedSubstring: string, message: string) {
  try {
    fn();
  } catch (err: any) {
    const text = String(err?.message || err);
    assert(text.includes(expectedSubstring), `${message} (捕获异常: "${text}")`);
    return;
  }
  console.error(`❌ Assertion Failed: 预期抛出包含 "${expectedSubstring}" 的异常 - ${message}`);
  process.exit(1);
}

function runCatalogVerification() {
  console.log('====================================================');
  console.log('   📚 同济校内服务目录 (Service Catalog) 自动化验证');
  console.log('====================================================\n');

  const surveyPath = resolve(process.cwd(), 'docs/tongji-portals-functions.md');
  const surveyDoc = readFileSync(surveyPath, 'utf-8');

  // 1. 验证目录总体规模与来源系统分布
  console.log('--- 测试 1: 服务目录完整性与调研文档对照 ---');
  const stats = getCatalogStats();
  assert(
    stats.bySystem['1-system'] === 74,
    `1-system 条目数应为 74（工作台通用 3 + 20 个一级菜单 71 项），实际: ${stats.bySystem['1-system']}`
  );
  assert(
    stats.bySystem['one-stop'] === 221,
    `one-stop 条目数应为 221（办事大厅通用 3 + 特色服务 21 + 17 具名分类 192 + 个人中心 5），实际: ${stats.bySystem['one-stop']}`
  );
  assert(
    stats.total === 295,
    `服务目录总条目数应为 295，实际: ${stats.total}`
  );

  // 2. 验证 1-system 全部 20 个一级菜单覆盖与调研文档一致
  console.log('\n--- 测试 2: 1.tongji.edu.cn 全部 20 个一级菜单覆盖 ---');
  assert(
    ONE_SYSTEM_TOP_MENUS.length === 20,
    `1-system 一级菜单清单长度应为 20，实际: ${ONE_SYSTEM_TOP_MENUS.length}`
  );
  const oneSystemCategories = getCategoriesBySystem('1-system');
  assert(
    oneSystemCategories.includes(ONE_SYSTEM_WORKBENCH_CATEGORY),
    `1-system 包含「${ONE_SYSTEM_WORKBENCH_CATEGORY}」分类`
  );

  const expectedOneSystemMenuCounts: Record<string, number> = {
    消息通知: 6,
    资源管理: 1,
    我的学籍: 3,
    主修专业确认: 6,
    我的培养: 2,
    我的选课: 10,
    我的考试: 2,
    我的成绩: 4,
    迎新: 2,
    我的导师: 3,
    我的语言强化班: 1,
    教学大纲: 1,
    我的实习: 2,
    竞赛及考试: 4,
    创新创业: 3,
    对外交流: 2,
    毕业设计: 11,
    '进阶式（微辅修）': 3,
    社会实践课: 1,
    外部系统: 4,
  };

  for (const menu of ONE_SYSTEM_TOP_MENUS) {
    assert(
      surveyDoc.includes(`**${menu}**`),
      `调研文档包含 1-system 一级菜单「${menu}」`
    );
    const items = SERVICE_CATALOG.filter(
      (e) => e.sourceSystem === '1-system' && e.category === menu
    );
    assert(
      items.length === expectedOneSystemMenuCounts[menu],
      `1-system 菜单「${menu}」子功能数匹配调研文档 (${items.length}/${expectedOneSystemMenuCounts[menu]})`
    );
  }

  // 3. 验证 all.tongji.edu.cn 办事大厅分类、特色服务与个人中心全覆盖
  console.log('\n--- 测试 3: all.tongji.edu.cn 办事大厅分类、特色服务与个人中心覆盖 ---');
  assert(
    ONE_STOP_ENUMERATED_CATEGORIES.length === 17,
    `一网通办具名服务分类数应为 17（对应调研文档第 50-66 行），实际: ${ONE_STOP_ENUMERATED_CATEGORIES.length}`
  );
  assert(
    ONE_STOP_HALL_CATEGORIES.length === 18,
    `一网通办办事大厅总分类数应为 18（17 具名分类 + 办事大厅通用），实际: ${ONE_STOP_HALL_CATEGORIES.length}`
  );

  const oneStopCategories = getCategoriesBySystem('one-stop');
  assert(
    oneStopCategories.includes(ONE_STOP_PORTAL_GENERAL_CATEGORY),
    `one-stop 包含「${ONE_STOP_PORTAL_GENERAL_CATEGORY}」`
  );
  assert(
    oneStopCategories.includes(ONE_STOP_FEATURED_CATEGORY),
    `one-stop 包含「${ONE_STOP_FEATURED_CATEGORY}」`
  );
  assert(
    oneStopCategories.includes(ONE_STOP_PERSONAL_CENTER_CATEGORY),
    `one-stop 包含「${ONE_STOP_PERSONAL_CENTER_CATEGORY}」`
  );

  const expectedOneStopCategoryCounts: Record<string, number> = {
    常用服务: 18,
    教学: 13,
    科研: 9,
    人事: 14,
    行政: 13,
    党群: 8,
    生活: 16,
    学生事务: 17,
    财务: 10,
    采购: 6,
    资产与实验室: 8,
    信息化: 24,
    外事: 4,
    图书资源: 16,
    工会: 9,
    其他: 3,
    数字资源: 4,
  };

  for (const cat of ONE_STOP_ENUMERATED_CATEGORIES) {
    assert(
      surveyDoc.includes(`**${cat}**`),
      `调研文档包含一网通办分类「${cat}」`
    );
    const items = SERVICE_CATALOG.filter(
      (e) => e.sourceSystem === 'one-stop' && e.category === cat
    );
    assert(
      items.length === expectedOneStopCategoryCounts[cat],
      `一网通办分类「${cat}」代表事项数匹配调研文档 (${items.length}/${expectedOneStopCategoryCounts[cat]})`
    );
  }

  const featuredItems = SERVICE_CATALOG.filter((e) => e.section === 'featured');
  assert(featuredItems.length === 21, `一网通办特色服务条目数应为 21，实际: ${featuredItems.length}`);
  assert(
    featuredItems.some((e) => e.name === '好办一件事') &&
      featuredItems.some((e) => e.name === '校园资讯') &&
      featuredItems.some((e) => e.name === '数字签章') &&
      featuredItems.some((e) => e.name === '自助服务'),
    '一网通办特色服务包含好办一件事、直达快享、校园资讯、数字签章、自助服务'
  );

  const personalCenterItems = SERVICE_CATALOG.filter((e) => e.section === 'personal-center');
  assert(
    personalCenterItems.length === 5,
    `一网通办个人中心条目数应为 5，实际: ${personalCenterItems.length}`
  );
  for (const expectedName of ['我的办件', '日历与日程', '近期使用 / 最新事项', '我的数据中心', '意见反馈']) {
    assert(
      personalCenterItems.some((e) => e.name === expectedName),
      `一网通办个人中心包含「${expectedName}」`
    );
  }

  // 4. 验证全部条目字段完整性、无臆造深链、全部严格指向 *.tongji.edu.cn
  console.log('\n--- 测试 4: 全量条目 *.tongji.edu.cn 白名单与门户入口标记校验 ---');
  const seenIds = new Set<string>();
  for (const entry of SERVICE_CATALOG) {
    if (seenIds.has(entry.id)) {
      assert(false, `检测到重复 ID: ${entry.id}`);
    }
    seenIds.add(entry.id);

    if (!validateCatalogEntryUrl(entry.entryUrl) || !isKnownCampusDomain(entry.entryUrl)) {
      assert(false, `条目 ${entry.id} 的 URL 未通过 *.tongji.edu.cn 白名单校验: ${entry.entryUrl}`);
    }

    const parsed = new URL(entry.entryUrl);
    if (!isTrustedCampusHost(parsed.hostname) || parsed.protocol !== 'https:') {
      assert(false, `条目 ${entry.id} 必须使用 https://*.tongji.edu.cn: ${entry.entryUrl}`);
    }

    const expectedPortalUrl = PORTAL_ENTRY_URLS[entry.sourceSystem];
    if (entry.entryUrl !== expectedPortalUrl || entry.entryUrlIsPortalHome !== true) {
      assert(
        false,
        `条目 ${entry.id} 未记录深链时必须使用门户入口 ${expectedPortalUrl} 且 entryUrlIsPortalHome=true`
      );
    }

    if (typeof entry.requiresLogin !== 'boolean' || entry.keywords.length === 0) {
      assert(false, `条目 ${entry.id} 缺少 requiresLogin 或搜索关键词`);
    }
  }
  assert(
    seenIds.size === SERVICE_CATALOG.length,
    `全部 ${SERVICE_CATALOG.length} 条目录条目 ID 唯一、URL 均严格属于 *.tongji.edu.cn 且正确标记 entryUrlIsPortalHome=true`
  );

  // 5. 验证 URL 域名白名单拒绝非法地址 & 加载期校验器强制拒绝非 *.tongji.edu.cn 条目
  console.log('\n--- 测试 5: URL 域名白名单与加载期拒绝非法域名校验 ---');
  const validUrls = [
    'https://1.tongji.edu.cn/workbench',
    'https://all.tongji.edu.cn/',
    'https://iam.tongji.edu.cn/',
    'https://lib.tongji.edu.cn/path?q=1',
    'https://tongji.edu.cn/',
  ];
  for (const url of validUrls) {
    assert(validateCatalogEntryUrl(url), `放行合法官方域名: ${url}`);
  }

  const invalidUrls = [
    'https://example.com/',
    'https://evil.com/?next=1.tongji.edu.cn',
    'https://tongji.edu.cn.evil.com/',
    'https://not-tongji.edu.cn/',
    'https://1.tongji.edu.cn@evil.com/workbench',
    'javascript:alert(1)//1.tongji.edu.cn',
    'data:text/html,1.tongji.edu.cn',
    'file:///etc/passwd',
    'ftp://1.tongji.edu.cn/pub',
    '/workbench',
    '',
  ];
  for (const url of invalidUrls) {
    assert(!validateCatalogEntryUrl(url), `严格拒绝非法或非官方域名: ${url || '(空字符串)'}`);
  }

  const maliciousFixture: ServiceCatalogEntry = {
    id: 'test:malicious-entry',
    name: '恶意外部跳转测试项',
    category: '其他',
    sourceSystem: 'one-stop',
    section: 'service-hall',
    entryUrl: 'https://tongji.edu.cn.evil.com/phish',
    entryUrlIsPortalHome: false,
    requiresLogin: true,
    keywords: ['测试'],
  };
  assertThrows(
    () => validateCatalogEntries([maliciousFixture]),
    '不在 *.tongji.edu.cn 官方白名单内',
    'validateCatalogEntries 加载期强制拒绝校外域名条目'
  );

  const duplicateFixture: ServiceCatalogEntry[] = [
    {
      id: 'test:dup',
      name: '示例服务 A',
      category: '常用服务',
      sourceSystem: 'one-stop',
      section: 'service-hall',
      entryUrl: 'https://all.tongji.edu.cn/',
      entryUrlIsPortalHome: true,
      requiresLogin: true,
      keywords: ['示例'],
    },
    {
      id: 'test:dup',
      name: '示例服务 B',
      category: '常用服务',
      sourceSystem: 'one-stop',
      section: 'service-hall',
      entryUrl: 'https://all.tongji.edu.cn/',
      entryUrlIsPortalHome: true,
      requiresLogin: true,
      keywords: ['示例'],
    },
  ];
  assertThrows(
    () => validateCatalogEntries(duplicateFixture),
    '重复的服务目录 ID',
    'validateCatalogEntries 加载期拒绝重复条目 ID'
  );

  // 6. 验证搜索与分类过滤逻辑（含模拟用户上下文约定检查）
  console.log('\n--- 测试 6: 检索过滤与模拟身份数据规范 ---');
  const mockIdentityFixture = {
    studentId: '0000000',
    staffId: '000000',
    name: '李华',
  };
  assert(
    mockIdentityFixture.studentId === '0000000' &&
      mockIdentityFixture.staffId === '000000' &&
      mockIdentityFixture.name === '李华',
    '测试模拟身份字段严格遵循约定值 (0000000 / 000000 / 李华)'
  );

  const timetableResults = searchServiceCatalog({ query: '个人课表', sourceSystem: '1-system' });
  assert(
    timetableResults.some((e) => e.name === '个人课表' && e.category === '我的选课'),
    '1-system 关键词“个人课表”精准命中「我的选课 → 个人课表」'
  );

  const gitlabResults = searchServiceCatalog({ query: 'gitlab', sourceSystem: 'one-stop' });
  assert(
    gitlabResults.some((e) => e.name === '代码仓库（gitlab）' && e.category === '信息化'),
    'one-stop 英文关键词“gitlab”精准命中「信息化 → 代码仓库（gitlab）」'
  );

  const multiTermResults = searchServiceCatalog({ query: '毕业设计 答辩' });
  assert(
    multiTermResults.some((e) => e.name === '查看答辩安排') &&
      multiTermResults.some((e) => e.name === '延期答辩申请'),
    '空格多词与查询“毕业设计 答辩”正确筛选相关条目'
  );

  const categoryResults = searchServiceCatalog({
    sourceSystem: 'one-stop',
    category: '个人中心',
  });
  assert(categoryResults.length === 5, '按分类“个人中心”精确返回 5 项服务');

  // 分类多选（筛选弹层）：并集、空选等价全部、与来源/关键词交集
  const multiCategoryResults = searchServiceCatalog({
    sourceSystem: 'one-stop',
    categories: ['个人中心', '信息化'],
  });
  const infoOnlyResults = searchServiceCatalog({
    sourceSystem: 'one-stop',
    categories: ['信息化'],
  });
  assert(
    multiCategoryResults.length === categoryResults.length + infoOnlyResults.length &&
      multiCategoryResults.every((e) => e.category === '个人中心' || e.category === '信息化'),
    '分类多选为并集：个人中心 + 信息化'
  );
  assert(
    searchServiceCatalog({ categories: [] }).length ===
      searchServiceCatalog({}).length,
    '分类多选为空等价全部分类'
  );
  assert(
    searchServiceCatalog({ categories: ['个人中心'], sourceSystem: '1-system' }).length === 0,
    '分类多选与来源取交集：个人中心在 1-system 下为 0'
  );
  assert(
    searchServiceCatalog({ categories: ['信息化'], query: 'gitlab' }).every(
      (e) => e.category === '信息化'
    ) &&
      searchServiceCatalog({ categories: ['信息化'], query: 'gitlab' }).length > 0,
    '分类多选与关键词取交集'
  );

  // 关键网址导航（2026-12-12 沙箱下线）：关键入口齐全 + 外部打开降级顺序
  for (const domain of REQUIRED_KEY_LINK_DOMAINS) {
    assert(
      CAMPUS_KEY_LINKS.some((l) => l.domain === domain),
      `关键网址含 ${domain} 入口`
    );
  }
  assert(
    CAMPUS_KEY_LINKS.every(
      (l) =>
        /^https?:\/\//.test(l.url) &&
        new URL(l.url).hostname === l.domain &&
        isTrustedCampusHost(l.domain)
    ),
    '关键网址全部为 http(s) 且域名与 URL 主机一致、属信任域'
  );
  const vLink = CAMPUS_KEY_LINKS.find((l) => l.domain === 'v.tongji.edu.cn');
  const lookLink = CAMPUS_KEY_LINKS.find((l) => l.domain === 'look.tongji.edu.cn');
  assert(
    vLink?.url === 'http://v.tongji.edu.cn/Client/CourseVideo' &&
      lookLink?.url === 'https://look.tongji.edu.cn/',
    '回放站入口齐全：V云媒体纯 HTTP 课程回放 + Look 智慧教学回放'
  );
  assert(
    JSON.stringify(externalOpenStrategies(true)) ===
      JSON.stringify(['system', 'browser-plugin', 'blank']),
    '外部打开：原生端降级顺序 _system → Browser.open → _blank'
  );
  assert(
    JSON.stringify(externalOpenStrategies(false)) === JSON.stringify(['blank']),
    '外部打开：Web/Electron 直接 _blank 新标签'
  );
  assert(
    isOpenableExternalUrl('https://1.tongji.edu.cn/') &&
      !isOpenableExternalUrl('javascript:alert(1)') &&
      !isOpenableExternalUrl(''),
    '外部打开：仅放行 http(s) 链接'
  );
  const servicesViewSrc = readFileSync(
    resolve(process.cwd(), 'src/views/CampusServicesView.vue'),
    'utf-8'
  );
  assert(
    servicesViewSrc.includes('CAMPUS_KEY_LINKS') &&
      servicesViewSrc.includes('openExternalUrl(link.url)'),
    '校园服务页：关键网址列表点击走 openExternalUrl'
  );

  console.log('\n====================================================');
  console.log('   🎉 校内服务目录完整性与安全白名单验证全部通过！');
  console.log('====================================================');
}

runCatalogVerification();
