/**
 * Look 课程详情回放 + 院系资料修复验证（2026-12-12）。
 * 全部离线纯逻辑测试，夹具只用模拟身份（李华 / 0000000）与虚构值，
 * 不登录、不联网。用法：npm run test:look
 */
import {
  extractLookTokenCandidates,
  authVariantOrder,
  parseLookTerms,
  parseLookCourses,
  parseLookStudy,
  parseLookSubs,
  parseLookDateTime,
  normalizeCourseName,
  looseCourseNameKey,
  codesCompatible,
  pickCandidateBySubs,
  matchStoreKey,
  termKey,
  teachersMatch,
  matchLookCourse,
  courseOccurrence,
  matchLookSub,
  lookSubDiagnostics,
  roomsMatch,
  lookSubAction,
  buildLookSubUrl,
  buildLookCourseUrl,
  buildLookHomeUrl,
  ReplayRequestGate,
  type LookCourse,
  type LookSub,
} from '../src/services/lookReplay';
import {
  parseProfileFromSessionUser,
  hasPlaceholderProfile,
  stripPlaceholderProfile,
  mergeRealProfile,
} from '../src/services/userProfile';
import { Tongji1SystemParser } from '../src/parsers/tongji1';
import type { Course } from '../src/types/campus';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let passed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (!cond) throw new Error(`断言失败：${name}${detail ? `（${detail}）` : ''}`);
  passed += 1;
  console.log(`  ✅ ${name}`);
}

function testCourse(overrides: Partial<Course> = {}): Course {
  return {
    id: 'TEST-1',
    name: '测试课程甲',
    code: '100001',
    newCourseCode: 'TEST001',
    classCode: '10000101',
    newClassCode: 'TEST00101',
    teachingClassId: '1000000000000001',
    location: '测试楼 101',
    teacher: '测试教师甲',
    dayOfWeek: 1,
    startSection: 1,
    endSection: 2,
    weeks: [1, 2, 3],
    term: '2026-2027-1',
    ...overrides,
  };
}

const lookA: LookCourse = {
  id: '90001',
  title: '测试课程甲',
  teachers: ['测试教师甲'],
  termName: '2026-2027学年第一学期',
  codes: [],
};
const lookB: LookCourse = {
  id: '90002',
  title: '测试课程甲',
  teachers: ['测试教师乙'],
  termName: '2026-2027学年第一学期',
  codes: [],
};
const lookOld: LookCourse = {
  id: '90003',
  title: '测试课程甲',
  teachers: ['测试教师甲'],
  termName: '2025-2026学年第二学期',
  codes: [],
};

async function main() {
  console.log('====================================================');
  console.log('   Look 回放 + 院系资料离线验证');
  console.log('====================================================');

  // ---------- token 候选 ----------
  const jwt = `${'a'.repeat(20)}.${'b'.repeat(30)}.${'c'.repeat(20)}`;
  const wrapped = encodeURIComponent(JSON.stringify({ token: jwt, expire: 123 }));
  const cands = extractLookTokenCandidates(wrapped);
  check('token 候选：JSON 包装内层 JWT 排第一', cands[0] === jwt, cands.join('|').slice(0, 60));
  check('token 候选：含原值兜底', cands.includes(wrapped));
  check('token 候选：空值返回空数组', extractLookTokenCandidates('').length === 0);
  const plain = extractLookTokenCandidates(jwt);
  check('token 候选：裸 JWT 原样返回', plain[0] === jwt);

  // ---------- Authorization 变体顺序 ----------
  const userVariants = authVariantOrder('userapi', [jwt, wrapped]);
  check(
    'userapi 变体：Bearer 原值优先（已实测可用）',
    userVariants[0].authorization === `Bearer ${wrapped}`
  );
  const vlabVariants = authVariantOrder('vlabpassportapi', [jwt, wrapped]);
  check(
    'vlab 变体：裸内层 token 优先（Bearer 原值已实测 403）',
    vlabVariants[0].authorization === jwt
  );
  check('变体末位为仅 Cookie', vlabVariants[vlabVariants.length - 1].authorization === null);

  // ---------- 解析 ----------
  const terms = parseLookTerms({
    code: 200,
    data: [
      { id: 11, term_name: '2026-2027学年第一学期', current: 1, begin_date: '2026-09-14' },
      { id: 10, term_name: '2025-2026学年第二学期', current: 0 },
    ],
  });
  check('term-list 解析 current 标志', terms.length === 2 && terms[0].current && !terms[1].current);

  const courses = parseLookCourses({
    data: {
      list: [
        {
          Id: 90001,
          Title: '测试课程甲',
          Teacher: '测试教师甲',
          Teachers: [{ name: '测试教师甲' }, { name: '测试教师丙' }],
          TermName: '2026-2027学年第一学期',
          KkxyName: '测试学院',
        },
      ],
      total: 1,
    },
  });
  check(
    'account-profile/course 解析教师集合去重',
    courses.length === 1 &&
      courses[0].id === '90001' &&
      courses[0].teachers.join(',') === '测试教师甲,测试教师丙'
  );

  const study = parseLookStudy({
    data: [
      {
        course_code: '100001',
        kcwybm: 'TEST00101',
        kcbh: '1000000000000001',
        class_id: '90001',
        class_name: '测试课程甲',
      },
    ],
  });
  check('study 解析代码字段', study.length === 1 && study[0].codes.includes('1000000000000001'));

  const subs = parseLookSubs({
    data: {
      sub_list: [
        {
          id: 7001,
          type: 'course_live',
          sub_title: '第1次课',
          lecturer_name: '测试教师甲',
          sub_status: 6,
          play_time: '2026-09-14 08:00:00',
          detail: { room_name: '测试楼 101', end_at: '2026-09-14 09:35:00' },
        },
        {
          id: 7002,
          type: 'video',
          sub_title: '第2次课',
          lecturer_name: '测试教师甲',
          sub_status: 3,
          start_at: 1790000000,
        },
      ],
    },
  });
  check(
    'sub_list 解析 play_time 与嵌套 room/end',
    subs.length === 2 &&
      subs[0].startAt?.getHours() === 8 &&
      subs[0].room === '测试楼 101' &&
      subs[0].endAt?.getMinutes() === 35
  );
  check('unix 秒时间解析', parseLookDateTime(1790000000) instanceof Date);
  check('中文日期解析', parseLookDateTime('2026年9月14日 08:00')?.getDate() === 14);
  check('非日期字符串返回 null', parseLookDateTime('生成中') === null);

  // ---------- 归一化 ----------
  check('课程名归一化全半角与空格', normalizeCourseName(' 测试课程 （甲） ') === '测试课程(甲)');
  check('学期键：课表格式', termKey('2026-2027-1') === '2026-2027-1');
  check('学期键：Look 格式', termKey('2026-2027学年第一学期') === '2026-2027-1');
  check('学期键：第二学期', termKey('2025-2026学年第二学期') === '2025-2026-2');
  check('教师子串匹配（多教师拼接）', teachersMatch(['测试教师甲测试教师乙'], ['测试教师乙']));
  check('教师不匹配', !teachersMatch(['测试教师甲'], ['测试教师乙']));

  // ---------- 课程匹配 ----------
  const byName = matchLookCourse(testCourse(), [lookA, lookB, lookOld]);
  check(
    '名+学期+教师唯一匹配（同名异师/异学期排除）',
    byName.lookCourse?.id === '90001' && byName.method === 'name-teacher'
  );
  const multi = matchLookCourse(testCourse({ teacher: '测试教师丁' }), [lookA, lookB]);
  check('教师对不上不猜测降级', multi.lookCourse === null && multi.candidateCount === 2);
  const none = matchLookCourse(testCourse({ name: '不存在的课程' }), [lookA]);
  check('无同名课程降级', none.lookCourse === null && none.candidateCount === 0);
  // 回归（2026-12-16）：唯一同名候选不得被教师形态误杀
  const soleTeacherMismatch = matchLookCourse(testCourse({ teacher: '测试教师丁(000000)' }), [lookA]);
  check('唯一候选教师对不上仍匹配', soleTeacherMismatch.lookCourse?.id === '90001');
  const withStaffId = matchLookCourse(testCourse({ teacher: '测试教师甲(000000)' }), [lookA, lookB]);
  check('教师带工号括号仍可消歧', withStaffId.lookCourse?.id === '90001');
  check('课程名罗马数字单字折字母', normalizeCourseName('测试课程Ⅰ') === normalizeCourseName('测试课程I'));
  check('课程名全角字母折半角', normalizeCourseName('测试课程Ｉ') === normalizeCourseName('测试课程I'));
  const roman = matchLookCourse(
    testCourse({ name: '测试课程I' }),
    [{ ...lookA, title: '测试课程Ⅰ' }]
  );
  check('罗马数字形态不一致仍匹配', roman.lookCourse?.id === '90001');
  const byCode = matchLookCourse(testCourse({ teacher: '测试教师丁' }), [lookA, lookB], study);
  check(
    '代码精确匹配优先于教师（study kcbh=teachingClassId）',
    byCode.lookCourse?.id === '90001' && byCode.method === 'code'
  );
  const codeAmbiguous = matchLookCourse(
    testCourse(),
    [lookA, lookB],
    [{ codes: ['100001'], courseIdCandidates: ['90001', '90002'], titleCandidates: [] }]
  );
  check(
    '代码命中但定位不唯一时回落名+教师',
    codeAmbiguous.lookCourse?.id === '90001' && codeAmbiguous.method === 'name-teacher'
  );

  // ---------- 匹配优化（2026-12-21） ----------
  check('宽松名键：括号/数字形态折叠',
    looseCourseNameKey('测试实验（I）') === looseCourseNameKey('测试实验1') &&
    looseCourseNameKey('测试实验一') === looseCourseNameKey('测试实验1') &&
    looseCourseNameKey('测试课程·甲') === looseCourseNameKey('测试课程甲'));
  const looseMatch = matchLookCourse(
    testCourse({ name: '测试实验1' }),
    [{ ...lookA, title: '测试实验（I）' }]
  );
  check('宽松名第二层唯一匹配', looseMatch.lookCourse?.id === '90001' && looseMatch.method === 'name-loose');
  const looseAmbiguous = matchLookCourse(
    testCourse({ name: '测试实验1', teacher: '测试教师丁' }),
    [
      { ...lookA, title: '测试实验（I）' },
      { ...lookB, title: '测试实验一' },
    ]
  );
  check('宽松名多候选不猜并返回候选供选择',
    looseAmbiguous.lookCourse === null && looseAmbiguous.candidates.length === 2);
  check('代码前缀相容（教学班=课程+2位）',
    codesCompatible('10000101', '100001') && !codesCompatible('10000101', '100002') &&
    !codesCompatible('12345', '1234567'));
  const prefixCode = matchLookCourse(
    testCourse({ teacher: '测试教师丁' }),
    [lookA, lookB],
    [{ codes: ['100001'], courseIdCandidates: ['90002'], titleCandidates: [] }]
  );
  check('代码精确命中优先', prefixCode.lookCourse?.id === '90002');
  const prefixOnly = matchLookCourse(
    testCourse({ code: '', newCourseCode: '', classCode: '', newClassCode: '', teachingClassId: '', teacher: '测试教师丁' }),
    [lookA, lookB],
    [{ codes: ['10000101'], courseIdCandidates: ['90001'], titleCandidates: [] }]
  );
  check('无代码时不误用前缀', prefixOnly.lookCourse === null);
  check('学期键单年季节映射',
    termKey('2026秋季') === '2026-2027-1' && termKey('2027年春季') === '2026-2027-2');
  check('教师职称后缀剥离消歧',
    matchLookCourse(testCourse({ teacher: '测试教师甲教授' }), [lookA, lookB]).lookCourse?.id === '90001');
  check('匹配缓存键为哈希不含课程名',
    !matchStoreKey(testCourse(), '2026-2027-1').includes('测试') &&
    matchStoreKey(testCourse(), '2026-2027-1') === matchStoreKey(testCourse(), '2026-2027-1'));

  // ---------- 单次匹配 ----------
  const occ = courseOccurrence(testCourse(), '2026-09-14', 1);
  check(
    'occurrence 推算日期与节次时间',
    !!occ &&
      occ.dateKey === '2026-09-14' &&
      occ.start.getHours() === 8 &&
      occ.end.getMinutes() === 35
  );
  const sub = (over: Partial<LookSub>): LookSub => ({
    id: '7001',
    type: 'course_live',
    title: '',
    lecturer: '测试教师甲',
    status: 6,
    startAt: new Date(2026, 8, 14, 8, 0),
    endAt: new Date(2026, 8, 14, 9, 35),
    room: '测试楼 101',
    ...over,
  });
  check('单次同日重叠匹配', matchLookSub(testCourse(), occ!, [sub({})])?.id === '7001');
  check(
    '连堂第二段映射同一 sub',
    matchLookSub(
      testCourse({ startSection: 2, endSection: 2 }),
      courseOccurrence(testCourse({ startSection: 2, endSection: 2 }), '2026-09-14', 1)!,
      [sub({})]
    )?.id === '7001'
  );
  check(
    '不同日期不匹配',
    matchLookSub(testCourse(), occ!, [
      sub({ startAt: new Date(2026, 8, 21, 8, 0), endAt: new Date(2026, 8, 21, 9, 35) }),
    ]) === null
  );
  check(
    '容差内开始时间匹配',
    matchLookSub(testCourse(), occ!, [
      sub({ startAt: new Date(2026, 8, 14, 7, 40), endAt: new Date(2026, 8, 14, 7, 45) }),
    ])?.id === '7001'
  );
  check(
    '同分并列不猜测',
    matchLookSub(testCourse(), occ!, [sub({ id: '7001' }), sub({ id: '7002' })]) === null
  );
  check(
    '教师加分区分同日两场',
    matchLookSub(testCourse(), occ!, [
      sub({ id: '7001', lecturer: '测试教师乙', room: '' }),
      sub({ id: '7002', lecturer: '测试教师甲', room: '' }),
    ])?.id === '7002'
  );
  check(
    '无时间字段的 sub 不匹配',
    matchLookSub(testCourse(), occ!, [sub({ startAt: null })]) === null
  );
  // 放宽定位（2026-12-16：课程匹配成功但未定位到本次课堂）
  check(
    '同日唯一 sub 只有日期也定位',
    matchLookSub(testCourse(), occ!, [
      sub({ startAt: new Date(2026, 8, 14, 0, 0), endAt: null, dateOnly: true }),
    ])?.id === '7001'
  );
  check(
    '同日多场时刻都远时最近明显胜出才取',
    matchLookSub(testCourse(), occ!, [
      sub({ id: '7001', startAt: new Date(2026, 8, 14, 10, 30), endAt: null }),
      sub({ id: '7002', startAt: new Date(2026, 8, 14, 13, 30), endAt: null }),
    ])?.id === '7001' &&
      matchLookSub(testCourse(), occ!, [
        sub({ id: '7001', startAt: new Date(2026, 8, 14, 10, 30), endAt: null }),
        sub({ id: '7002', startAt: new Date(2026, 8, 14, 10, 50), endAt: null }),
      ]) === null
  );
  check(
    '无时间字段标题第N周+星期唯一命中',
    matchLookSub(testCourse(), occ!, [
      sub({ id: '7001', startAt: null, endAt: null, title: '第1周 周一' }),
      sub({ id: '7002', startAt: null, endAt: null, title: '第2周 周一' }),
    ])?.id === '7001'
  );
  check('教室归一化（校区括号/房号核心）',
    roomsMatch('测试楼101（嘉定校区）', '101') && roomsMatch('B304', '博楼B304 (嘉定校区)') &&
    !roomsMatch('B304', 'B305'));
  const dateClockSubs = parseLookSubs({
    data: {
      sub_list: [
        { id: 7101, sub_status: 6, live_date: '2026-09-14', play_time: '08:00-09:35' },
        { id: 7102, sub_status: 6, play_time: '2026-09-21' },
        { id: 7103, sub_status: 3, play_time: '2026.09.28 08:00' },
      ],
    },
  });
  check(
    'sub 日期+纯时刻拼合、只有日期标记、点分隔日期',
    dateClockSubs.length === 3 &&
      dateClockSubs[0].startAt?.getHours() === 8 &&
      dateClockSubs[0].dateOnly === false &&
      dateClockSubs[1].dateOnly === true &&
      dateClockSubs[2].startAt?.getDate() === 28
  );
  const diag = lookSubDiagnostics(
    [sub({}), sub({ id: '7002', status: 3, startAt: null, endAt: null })],
    occ!
  );
  check(
    '单次定位诊断（总数/状态计数/同日/最近时间差）',
    diag.total === 2 && diag.withStart === 1 && diag.sameDate === 1 &&
      diag.statusCounts === '3:1,6:1' && diag.nearestDiffMin === 0
  );

  // 多候选场次交叉验证
  check('交叉验证：同日重叠+教室一致唯一胜出',
    pickCandidateBySubs(testCourse(), occ!, [
      { course: lookA, subs: [sub({})] },
      { course: lookB, subs: [sub({ id: '7002', startAt: new Date(2026, 8, 14, 13, 30), endAt: new Date(2026, 8, 14, 15, 5), room: '其他楼 202' })] },
    ])?.id === '90001');
  check('交叉验证：并列不猜',
    pickCandidateBySubs(testCourse(), occ!, [
      { course: lookA, subs: [sub({})] },
      { course: lookB, subs: [sub({ id: '7002' })] },
    ]) === null);
  check('交叉验证：无同日场次不猜',
    pickCandidateBySubs(testCourse(), occ!, [
      { course: lookA, subs: [sub({ startAt: new Date(2026, 8, 21, 8, 0), endAt: null })] },
      { course: lookB, subs: [] },
    ]) === null);

  // ---------- 状态文案与深链 ----------
  check(
    '状态 6 查看回放可打开',
    lookSubAction(6).label === '查看回放' && lookSubAction(6).openable
  );
  check(
    '状态 1 进入直播可打开',
    lookSubAction(1).label === '进入直播' && lookSubAction(1).openable
  );
  check(
    '状态 3 生成中不可打开',
    lookSubAction(3).label === '回放生成中' && !lookSubAction(3).openable
  );
  check('状态 5 无回放', lookSubAction(5).label === '无回放' && !lookSubAction(5).openable);
  check('状态 2 尚未开始', lookSubAction(2).label === '尚未开始' && !lookSubAction(2).openable);
  check(
    '回放深链 coursevideo',
    buildLookSubUrl('90001', sub({})) ===
      'https://look.tongji.edu.cn/coursevideo?id=90001&sub_id=7001&tenant_code=222'
  );
  check(
    '直播深链 livingroom',
    buildLookSubUrl('90001', sub({ status: 1 })) ===
      'https://look.tongji.edu.cn/livingroom?course_id=90001&sub_id=7001&tenant_code=222'
  );
  check(
    '课程页降级链接',
    buildLookCourseUrl('90001') ===
      'https://look.tongji.edu.cn/coursevideo?id=90001&tenant_code=222'
  );
  check('首页降级链接', buildLookHomeUrl() === 'https://look.tongji.edu.cn/');

  // ---------- 院系资料 ----------
  const profile = parseProfileFromSessionUser({
    code: 200,
    data: {
      sessionid: 'fake-session',
      uid: '0000000',
      user: {
        name: '李华',
        facultyName: '测试学院',
        grade: '2024',
        extend: { deptOrMajor: '测试专业', userName: '李华' },
      },
    },
  });
  check(
    'getSessionUser 解析姓名/院系/专业/年级',
    profile.name === '李华' &&
      profile.department === '测试学院' &&
      profile.majorOrClass === '测试专业' &&
      profile.grade === '2024'
  );
  const profileDup = parseProfileFromSessionUser({
    data: { user: { name: '李华', facultyName: '测试学院', extend: { deptOrMajor: '测试学院' } } },
  });
  check('deptOrMajor 与院系相同不重复存', profileDup.majorOrClass === undefined);
  check('空响应解析为空资料', Object.keys(parseProfileFromSessionUser(null)).length === 0);

  const legacy = { studentId: '0000000', name: '已认证用户', department: '同济大学' };
  check('旧占位资料被识别', hasPlaceholderProfile(legacy));
  const stripped = stripPlaceholderProfile(legacy);
  check(
    '占位清理：姓名清空、院系移除',
    stripped.stripped && stripped.user.name === '' && stripped.user.department === undefined
  );
  const merged = mergeRealProfile(legacy, profile);
  check(
    '真实资料覆盖旧占位并保留学号',
    merged.studentId === '0000000' && merged.name === '李华' && merged.department === '测试学院'
  );
  const mergedKeep = mergeRealProfile(
    { studentId: '0000000', name: '李华', department: '测试学院' },
    {}
  );
  check(
    '取不到新资料时保留旧真实值',
    mergedKeep.name === '李华' && mergedKeep.department === '测试学院'
  );

  // ---------- 课表解析器代码字段 ----------
  const parser = new Tongji1SystemParser();
  const parsed = await parser.parseScheduleWithTerms({
    code: 200,
    data: [
      {
        courseName: '测试课程甲',
        courseCode: '100001',
        newCourseCode: 'TEST001',
        classCode: '10000101',
        newClassCode: 'TEST00101',
        teachingClassId: 1000000000000001,
        teacherName: '测试教师甲',
        credits: 3,
        timeTableList: [
          {
            dayOfWeek: 1,
            timeStart: 1,
            timeEnd: 2,
            weeks: [1, 2, 3],
            teacherName: '测试教师甲',
            roomIdI18n: '测试楼 101',
            courseCode: '100001',
            newCourseCode: 'TEST001',
            classCode: '10000101',
            newClassCode: 'TEST00101',
            teachingClassId: 1000000000000001,
          },
        ],
      },
    ],
  });
  check(
    '课表解析填充 Look 匹配代码字段',
    parsed.courses.length === 1 &&
      parsed.courses[0].newCourseCode === 'TEST001' &&
      parsed.courses[0].classCode === '10000101' &&
      parsed.courses[0].newClassCode === 'TEST00101' &&
      parsed.courses[0].teachingClassId === '1000000000000001'
  );

  // ---------- 匹配状态跨课程残留回归 ----------
  {
    const gate = new ReplayRequestGate();
    const tokenA = gate.begin('course-a'); // 无回放课先开，匹配较慢
    const tokenB = gate.begin('course-b'); // 随即切有回放课
    check('旧课程迟到结果被门控丢弃', !gate.isCurrent(tokenA, 'course-a'));
    check('新课程结果可写入', gate.isCurrent(tokenB, 'course-b'));
    check('同课重试发新令牌、旧令牌失效', (() => {
      const retry = gate.begin('course-b');
      return !gate.isCurrent(tokenB, 'course-b') && gate.isCurrent(retry, 'course-b');
    })());
    gate.invalidate(); // 关闭详情
    check('关闭后迟到结果丢弃', !gate.isCurrent(tokenB, 'course-b'));
  }

  // ---------- 源码接线断言 ----------
  const authSrc = readFileSync(resolve('src/stores/auth.ts'), 'utf8');
  check(
    'auth store 不再写入占位姓名/院系',
    !authSrc.includes("name: '已认证用户'") && !authSrc.includes("department: '同济大学'")
  );
  const settingsSrc = readFileSync(resolve('src/views/SettingsView.vue'), 'utf8');
  check(
    '设置页院系缺失显示 — 而非假院系',
    settingsSrc.includes("authStore.user?.department || '—'")
  );
  const scheduleSrc = readFileSync(resolve('src/views/ScheduleView.vue'), 'utf8');
  check(
    '课程详情接入 Look 回放与外部浏览器',
    scheduleSrc.includes('LookReplayService.getReplayForCourse') &&
      scheduleSrc.includes('openExternalUrl')
  );
  check(
    '回放结果先过门控校验再写入状态（防跨课程残留）',
    scheduleSrc.includes('replayGate.begin(course.id)') &&
      scheduleSrc.indexOf('replayGate.isCurrent(token, course.id)') <
        scheduleSrc.indexOf('replayOutcome.value = outcome') &&
      !scheduleSrc.includes('replayOutcome.value = await')
  );
  check(
    '多候选手动选择 UI 与记住映射接线',
    scheduleSrc.includes("replayOutcome?.kind === 'choose'") &&
      scheduleSrc.includes('rememberManualChoice')
  );
  const lookSrc = readFileSync(resolve('src/services/lookReplay.ts'), 'utf8');
  check(
    '匹配持久化与负缓存接线',
    lookSrc.includes('look_match_v1') && lookSrc.includes('NONE_MATCH_TTL_MS')
  );
  check(
    'Look token 不落日志（日志只记候选个数）',
    lookSrc.includes('token 候选') &&
      !/logger\.\w+\([^)]*tokenCandidates\[|logger\.\w+\([^)]*Authorization/.test(lookSrc)
  );

  console.log('====================================================');
  console.log(`   Look 回放 + 院系资料验证通过（${passed} 断言）`);
  console.log('====================================================');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
