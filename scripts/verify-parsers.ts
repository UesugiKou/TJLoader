import {
  MockCampusParser,
  Tongji1SystemParser,
  TONGJI1_ENDPOINTS,
  BaseCampusParser,
  ParserRegistry,
} from '../src/parsers';
import {
  formatTermLabel,
  formatGradeMeta,
  sortGrades,
  isExcellentScore,
  filterGrades,
  countGradeFilters,
  classifyGradeNature,
  classifyGradeBand,
  emptyGradeFilterSelection,
} from '../src/utils/gradeDisplay';
import { isKnownCampusDomain } from '../src/services/campusHost';
import {
  effectiveCampus,
  sortCampuses,
  sortBuildingsByCampus,
  OTHER_CAMPUS,
} from '../src/utils/classroomFilter';
import {
  generateExamIcs,
  buildExamEventWindow,
} from '../src/utils/calendar';
import type { Course, Grade } from '../src/types/campus';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ Assertion Failed: ${message}`);
    process.exit(1);
  }
  console.log(`✅ Passed: ${message}`);
}

async function assertRejects(fn: () => Promise<unknown>, expectedSubstring: string, message: string) {
  try {
    await fn();
  } catch (err: any) {
    const text = String(err?.message || err);
    assert(text.includes(expectedSubstring), `${message} (捕获错误: "${text}")`);
    return;
  }
  console.error(`❌ Assertion Failed: 预期抛出包含 "${expectedSubstring}" 的异常 - ${message}`);
  process.exit(1);
}

async function runTests() {
  console.log('====================================================');
  console.log('   🚀 端侧解析器抽象层 (Parser Architecture) 自动化验证');
  console.log('====================================================\n');

  const mockParser = new MockCampusParser();

  // Test 1: 默认 Mock 课表数据解析
  console.log('--- 测试 1: Mock 课表默认解析 ---');
  const defaultCourses = await mockParser.parseSchedule('');
  assert(Array.isArray(defaultCourses), 'defaultCourses 应当是数组');
  assert(defaultCourses.length >= 5, `课表课程数量应 >= 5，实际: ${defaultCourses.length}`);
  const firstCourse = defaultCourses[0];
  assert(firstCourse.name === '高等数学 (A)', `第一门课程应为高数，实际: ${firstCourse.name}`);
  assert(firstCourse.campus === '四平路校区', `校区映射正确: ${firstCourse.campus}`);
  assert(Array.isArray(firstCourse.weeks) && firstCourse.weeks.length > 0, '周次列表非空');

  // Test 2: 自定义 JSON 课表原始数据解析
  console.log('\n--- 测试 2: 原始 JSON 课表数据动态映射 ---');
  const customJsonPayload = JSON.stringify({
    courses: [
      {
        courseName: '  编译原理与技术  &nbsp; ',
        code: 'CS30005',
        classroom: '嘉定校区 智信馆 101',
        teacherName: '李导师',
        day: 2,
        startSection: 3,
        endSection: 4,
        weeks: [1, 2, 3, 4],
        credits: 4.0,
      },
    ],
  });
  const customCourses = await mockParser.parseSchedule(customJsonPayload);
  assert(customCourses.length === 1, '应解析出 1 门自定义课程');
  assert(customCourses[0].name === '编译原理与技术', `文本杂质清洗正常: "${customCourses[0].name}"`);
  assert(customCourses[0].campus === '嘉定校区', '自动推断校区成功');
  assert(customCourses[0].dayOfWeek === 2, '星期解析正确');
  assert(customCourses[0].color !== undefined, '自动生成主题高亮色');

  // Test 3: 默认 Mock 成绩解析与 GPA 计算
  console.log('\n--- 测试 3: Mock 成绩与多学期 GPA 契约 ---');
  const defaultGrades = await mockParser.parseGrades('');
  assert(Array.isArray(defaultGrades) && defaultGrades.length >= 10, `成绩记录数应 >= 10，实际: ${defaultGrades.length}`);

  const terms = Array.from(new Set(defaultGrades.map((g) => g.term)));
  assert(terms.includes('2025-2026-1'), '包含 2025-2026-1 学期');
  assert(terms.includes('2024-2025-2'), '包含 2024-2025-2 学期');

  const gpaSummaryTerm1 = mockParser.calculateGpa(defaultGrades, '2025-2026-1');
  assert(gpaSummaryTerm1.courseCount === 5, `第 1 学期应有 5 门课，实际: ${gpaSummaryTerm1.courseCount}`);
  assert(gpaSummaryTerm1.totalCredits === 16.5, `第 1 学期学分应为 16.5，实际: ${gpaSummaryTerm1.totalCredits}`);
  assert(gpaSummaryTerm1.gpa > 3.5, `GPA 计算正常: ${gpaSummaryTerm1.gpa}`);

  const overallGpa = mockParser.calculateGpa(defaultGrades);
  assert(overallGpa.courseCount === defaultGrades.length, '综合 GPA 课程门数统计正确');
  assert(overallGpa.totalCredits > 40, `全学期总学分统计正确: ${overallGpa.totalCredits}`);

  // Test 4: 自定义成绩 JSON 数据映射
  console.log('\n--- 测试 4: 自定义成绩数据解析与异常容错 ---');
  const customGradeJson = JSON.stringify({
    grades: [
      { name: '软件测试与质量保证', credits: '3.5', score: 95, point: 4.5, term: '2025-2026-2' },
      { name: '计算机体系结构', credits: 4, score: 85, point: 3.5, term: '2025-2026-2' },
    ],
  });
  const parsedCustomGrades = await mockParser.parseGrades(customGradeJson);
  assert(parsedCustomGrades.length === 2, '自定义成绩列表数量为 2');
  const customSummary = mockParser.calculateGpa(parsedCustomGrades);
  assert(customSummary.gpa === 3.97, `加权平均 GPA 计算精确: 期望 3.97，实际 ${customSummary.gpa}`);

  // Test 5: 考试日程与空余自习室解析
  console.log('\n--- 测试 5: 考试日程与空闲教室契约 ---');
  const exams = await mockParser.parseExams?.('');
  assert(Array.isArray(exams) && exams!.length >= 2, '考试日程解析正常');
  assert(exams![0].courseName.includes('软件工程导论'), '考试课程匹配正确');

  const classrooms = await mockParser.parseClassrooms?.('');
  assert(Array.isArray(classrooms) && classrooms!.length >= 4, '空闲教室解析正常');
  assert(classrooms![0].availableSections.length > 0, '教室空闲节次解析完整');

  // Test 6: 解析器注册中心 (ParserRegistry) 预注册与热插拔机制
  console.log('\n--- 测试 6: ParserRegistry 预注册、真实解析器默认与动态切换 ---');
  const registry = ParserRegistry.getInstance();
  assert(
    registry.getActiveParser().id === 'tongji-1-parser',
    '默认激活解析器必须为 tongji-1-parser（绝不默认指向 Mock）'
  );
  assert(
    registry.getParser('tongji-1-parser') instanceof Tongji1SystemParser,
    'Tongji1SystemParser 已内置注册于 ParserRegistry'
  );
  assert(
    registry.getAvailableParsers().length >= 2,
    `DEV 模式下已注册解析器数量应 >= 2，实际: ${registry.getAvailableParsers().length}`
  );

  // 验证动态注册第三方自定义解析器并热切换
  class CustomDummyParser extends BaseCampusParser {
    readonly id = 'custom-dummy-parser';
    readonly name = '测试扩展解析器';
    readonly version = '0.0.1';

    async parseSchedule(_data: any): Promise<Course[]> {
      return [{
        id: 'real-1',
        name: '微服务架构与云原生',
        location: '四平校区 综合楼 301',
        teacher: '赵教授',
        dayOfWeek: 5,
        startSection: 1,
        endSection: 2,
        weeks: [1, 2, 3],
      }];
    }

    async parseGrades(_data: any): Promise<Grade[]> {
      return [];
    }
  }

  registry.registerParser(new CustomDummyParser(), false);
  assert(registry.getActiveParser().id === 'tongji-1-parser', '非激活注册不影响默认解析器');
  assert(registry.setActiveParser('custom-dummy-parser'), '切换至 custom-dummy-parser 应成功');
  const dummyCourses = await registry.getActiveParser().parseSchedule('');
  assert(dummyCourses[0].name === '微服务架构与云原生', '热切换后的解析器工作正常');
  registry.setActiveParser('tongji-1-parser');
  assert(registry.getActiveParser().id === 'tongji-1-parser', '还原为 tongji-1-parser 成功');
  // 切换不存在的解析器时应拒绝且不回退到 Mock
  assert(!registry.setActiveParser('non-existent-parser'), '切换至未注册解析器应返回 false');
  assert(registry.getActiveParser().id === 'tongji-1-parser', '回退保护始终保持 tongji-1-parser');

  // Test 7: MockCampusParser 异常与边界容错性
  console.log('\n--- 测试 7: MockCampusParser 边缘容错性测试 ---');
  const corruptData = '{ invalid: json :::: }';
  const corruptCourses = await mockParser.parseSchedule(corruptData);
  assert(corruptCourses.length > 0, 'MockCampusParser 传入非法 JSON 时优雅降级返回默认数据');

  // Test 8: Tongji1SystemParser 课表解析（含嵌套 timeTableList、单双周与时间自动补全）
  console.log('\n--- 测试 8: Tongji1SystemParser 课表 Fixture 解析 ---');
  const tj1 = registry.getParser('tongji-1-parser') as Tongji1SystemParser;
  const tj1ScheduleFixture = {
    code: 200,
    message: 'ok',
    data: [
      {
        courseCode: '100001.01',
        courseName: '  高等数学 (上) &nbsp; ',
        credits: 5,
        teacherName: '周教授',
        campusI18n: '四平路校区',
        courseLabelName: '公共必修',
        timeTableList: [
          {
            dayOfWeek: 1,
            timeStart: 1,
            timeEnd: 2,
            weeksStr: '1-8,10-16',
            roomLable: '教学南楼 201',
          },
          {
            dayOfWeek: '周三',
            timeStart: 3,
            timeEnd: 4,
            weeksStr: '1-15(单)',
            roomIdI18n: '教学南楼 203',
          },
        ],
      },
      {
        courseCode: '420012.02',
        courseName: '分布式系统实践',
        credits: 3,
        teacherName: '林副教授',
        campusName: '嘉定校区',
        dayOfWeek: 4,
        startSection: 5,
        endSection: 7,
        weeks: '2-16(双)',
        roomName: '济事楼 417',
      },
    ],
  };

  const tj1Courses = await tj1.parseSchedule(JSON.stringify(tj1ScheduleFixture));
  assert(tj1Courses.length === 3, `应展开嵌套排课为 3 条课程记录，实际: ${tj1Courses.length}`);
  assert(tj1Courses[0].name === '高等数学 (上)', `课程名清洗正确: "${tj1Courses[0].name}"`);
  assert(tj1Courses[0].weeks.length === 15 && !tj1Courses[0].weeks.includes(9), '多段周次 1-8,10-16 解析精确');
  assert(tj1Courses[0].startTime === '08:00' && tj1Courses[0].endTime === '09:35', '作息起止时间自动补全正确');
  assert(tj1Courses[1].dayOfWeek === 3, '中文星期 "周三" 解析为 3');
  assert(tj1Courses[1].weeks.every((w) => w % 2 === 1) && tj1Courses[1].weeks.length === 8, '单周 1-15(单) 解析精确');
  assert(tj1Courses[2].campus === '嘉定校区', '嘉定校区映射正确');
  assert(tj1Courses[2].weeks.every((w) => w % 2 === 0) && tj1Courses[2].weeks.length === 8, '双周 2-16(双) 解析精确');

  // roomIdI18n 返回纯数字教室 id 时不得当作地点（真机日历地点显示成电话号码样式数字串）
  const numericRoomCourses = await tj1.parseSchedule(JSON.stringify({
    code: 200,
    data: [{
      courseCode: '100002.01',
      courseName: '测试课程',
      teacherName: '李华',
      timeTableList: [
        { dayOfWeek: 2, timeStart: 1, timeEnd: 2, weeksStr: '1-16', roomIdI18n: '50002150002', roomName: '博楼 B111' },
        { dayOfWeek: 4, timeStart: 3, timeEnd: 4, weeksStr: '1-16', roomIdI18n: 50002150002 },
      ],
    }],
  }));
  assert(numericRoomCourses[0].location === '博楼 B111', `数字 roomId 跳过取 roomName，实际: ${numericRoomCourses[0].location}`);
  assert(numericRoomCourses[1].location === '未定地点', `只有数字 roomId 时地点未定，实际: ${numericRoomCourses[1].location}`);

  // 研究生课表接口 findSchoolTimetab2 返回 {code, data:{list, timeTables}}，
  // 排课时间槽在 timeTables（每项含 weeks/courseCode/dayOfWeek/timeStart/timeEnd/value），
  // 解析器须优先取 timeTables 而非 list。
  const tj1GraduateFixture = {
    code: 200,
    data: {
      list: [{ courseName: '展示用课程名', courseCode: 'GRAD0000' }],
      timeTables: [
        {
          weeks: '1-16',
          courseCode: 'GRAD1001',
          courseName: '研究生课程',
          teacherName: '李教授',
          dayOfWeek: 2,
          timeStart: 3,
          timeEnd: 4,
          roomIdI18n: '四平路校区 教学北楼 301',
          value: '研究生课程',
        },
      ],
    },
  };
  const tj1GradCourses = await tj1.parseSchedule(JSON.stringify(tj1GraduateFixture));
  assert(tj1GradCourses.length === 1, `研究生 timeTables 应解析出 1 条课程记录，实际: ${tj1GradCourses.length}`);
  assert(tj1GradCourses[0].code === 'GRAD1001', `研究生课程代码取自 timeTables: "${tj1GradCourses[0].code}"`);
  assert(tj1GradCourses[0].dayOfWeek === 2 && tj1GradCourses[0].startSection === 3 && tj1GradCourses[0].endSection === 4, '研究生星期/节次解析正确');

  // Test 9: Tongji1SystemParser 成绩解析（嵌套学期分组 + 等级制 + 学期规范化 + GPA）
  console.log('\n--- 测试 9: Tongji1SystemParser 成绩 Fixture 解析 ---');
  const tj1GradesFixture = {
    code: '200',
    message: 'success',
    data: {
      term: [
        {
          calendarName: '2025-2026学年第一学期',
          creditInfo: [
            {
              courseCode: 'CS2001',
              courseName: '计算机网络',
              credit: 3.5,
              score: 92,
              gradePoint: 4.5,
              courseLabelName: '专业核心',
              examModeName: '正常考试',
            },
            {
              courseCode: 'PE1002',
              courseName: '体育 (二)',
              credit: 1.0,
              score: '优',
              courseLabelName: '通识必修',
            },
            {
              courseCode: 'SE3001',
              courseName: '专业实习',
              credit: 2.0,
              score: '不及格',
              gradePoint: 0,
            },
          ],
        },
      ],
    },
  };

  const tj1Grades = await tj1.parseGrades(tj1GradesFixture);
  assert(tj1Grades.length === 3, `应解析出 3 条成绩，实际: ${tj1Grades.length}`);
  assert(tj1Grades[0].term === '2025-2026-1', `中文学期规范化正确: ${tj1Grades[0].term}`);
  assert(tj1Grades[1].point === 5 && tj1Grades[1].isPassed === true, '五级制 "优" 自动映射绩点与及格状态');
  assert(tj1Grades[2].isPassed === false, '"不及格" 标记 isPassed=false');
  const tj1Gpa = tj1.calculateGpa(tj1Grades, '2025-2026-1');
  assert(tj1Gpa.totalCredits === 6.5 && tj1Gpa.earnedCredits === 4.5, `总学分/已获学分统计正确: ${tj1Gpa.totalCredits}/${tj1Gpa.earnedCredits}`);

  // Test 10: Tongji1SystemParser 考试日程与空闲教室 Fixture 解析
  console.log('\n--- 测试 10: Tongji1SystemParser 考试与空教室 Fixture 解析 ---');
  const tj1ExamsFixture = {
    code: 200,
    data: {
      list: [
        {
          courseCode: 'CS2001',
          courseName: '计算机网络',
          examTime: '2027-01-12 08:30-10:30',
          campusI18n: '嘉定校区',
          examRoom: '济事楼 201',
          seatNo: '18',
          examMode: '闭卷笔试',
        },
      ],
    },
  };
  const tj1Exams = await tj1.parseExams(tj1ExamsFixture);
  assert(tj1Exams.length === 1, '考试日程数量正确');
  assert(tj1Exams[0].date === '2027-01-12' && tj1Exams[0].startTime === '08:30' && tj1Exams[0].endTime === '10:30', '组合 examTime 拆分正确');
  assert(tj1Exams[0].location === '嘉定校区 济事楼 201' && tj1Exams[0].seatNumber === undefined, '考场映射正确且不解析/编造座号');

  const tj1ClassroomsFixture = {
    code: 200,
    data: {
      roomList: [
        {
          classroomId: 'jd-js-302',
          campusName: '嘉定校区',
          towerName: '济事楼',
          roomName: '302',
          seatCount: 90,
          occupiedSections: [1, 2, 5, 6],
        },
      ],
    },
  };
  const tj1Rooms = await tj1.parseClassrooms(tj1ClassroomsFixture);
  assert(tj1Rooms.length === 1, '空闲教室数量正确');
  assert(
    tj1Rooms[0].availableSections.length === 7 &&
      !tj1Rooms[0].availableSections.includes(1) &&
      tj1Rooms[0].availableSections.includes(3),
    '由 occupiedSections 反推空闲节次正确（1-11 节）'
  );

  // Test 10b: 真实接口形状（2026-12-09 前端 JS 包逆向确认，chunk 664/519；均为虚构值）：
  // 成绩 listMyScorePage {code, data:{list, total}}，行字段 totalMarkScore / newCourseCode / calendar；
  // 考试 getStudentListPage {code, data:{data:{list, total_}, switchRrmark}}（双层 data），
  // 行字段 examSite / examSituation(数字) / examType(数字) / calendarIdI18n。
  console.log('\n--- 测试 10b: 真实成绩/考试接口形状解析（前端逆向确认） ---');
  const realGradesFixture = {
    code: 200,
    data: {
      list: [
        {
          courseName: '测试课程甲',
          courseCode: 'TEST1001',
          newCourseCode: '(2026-2027-1)-TEST1001-1',
          credit: 3,
          totalMarkScore: 88,
          gradePoint: 4.0,
          isPass: true,
          calendar: '2026-2027学年第一学期',
          calendarId: 'test-calendar-id',
        },
        {
          courseName: '测试课程乙',
          courseCode: 'TEST1002',
          newCourseCode: '(2026-2027-1)-TEST1002-1',
          credit: 1.0,
          totalMarkScore: '优',
          isPass: true,
          calendar: '2026-2027学年第一学期',
          calendarId: 'test-calendar-id',
        },
      ],
      total: 2,
    },
  };
  const realGrades = await tj1.parseGrades(realGradesFixture);
  assert(realGrades.length === 2, `真实成绩形状应解析出 2 条，实际: ${realGrades.length}`);
  assert(
    realGrades[0].score === 88 && realGrades[0].point === 4 && realGrades[0].credits === 3,
    `totalMarkScore 应映射为分数/绩点/学分: ${realGrades[0].score}/${realGrades[0].point}/${realGrades[0].credits}`
  );
  assert(
    realGrades[0].term === '2026-2027-1' && realGrades[0].courseNumber === '(2026-2027-1)-TEST1001-1',
    `calendar 应规范化学期、newCourseCode 应映射课程序号: ${realGrades[0].term}/${realGrades[0].courseNumber}`
  );
  assert(
    realGrades[1].point === 5 && realGrades[1].isPassed === true,
    '五级制 totalMarkScore "优" 应映射绩点 5.0 与及格状态'
  );

  const realExamsFixture = {
    code: 200,
    data: {
      data: {
        list: [
          {
            courseName: '测试考试甲',
            newTeachingClassCode: '(2026-2027-1)-TEST1001-1',
            teachingClassCode: 'TEST1001',
            examTime: '2027年01月04日 第18周 星期一 08:30-10:30',
            examSite: '嘉定校区 教学北楼 A101',
            examSituation: 1,
            examType: 1,
            remark: '',
            calendarIdI18n: '2026-2027学年第一学期',
          },
          {
            courseName: '测试考核乙',
            newTeachingClassCode: '(2026-2027-1)-TEST1002-1',
            teachingClassCode: 'TEST1002',
            examTime: '',
            examSite: '',
            examSituation: 4,
            examType: 1,
            remark: '课程论文考核',
            calendarIdI18n: '2026-2027学年第一学期',
          },
        ],
        total_: 2,
      },
      switchRrmark: '备注文本',
    },
  };
  const realExams = await tj1.parseExams(realExamsFixture);
  assert(realExams.length === 2, `真实考试形状（双层 data）应解析出 2 条，实际: ${realExams.length}`);
  assert(
    realExams[0].date === '2027-01-04' && realExams[0].startTime === '08:30' && realExams[0].endTime === '10:30',
    `examTime 合并文本应拆分: ${realExams[0].date} ${realExams[0].startTime}-${realExams[0].endTime}`
  );
  assert(
    realExams[0].location === '嘉定校区 教学北楼 A101',
    `examSite 应映射为考场地点: ${realExams[0].location}`
  );
  assert(
    realExams[0].examStatus === '正常' && realExams[0].examType === '期末考试',
    `数字 examSituation/examType 应映射文本: ${realExams[0].examStatus}/${realExams[0].examType}`
  );
  assert(
    realExams[0].entryType === 'exam' && realExams[1].entryType === 'assessment',
    '无时间地点的行应为非考试考核项（assessment），不虚构考试'
  );
  assert(
    buildExamEventWindow(realExams[0]) !== null && buildExamEventWindow(realExams[1]) === null,
    '考试窗口：有排考时间的行可建窗口，考核项返回 null'
  );
  const realExamIcs = generateExamIcs(realExams, { calendarName: '同济大学考试安排测试' });
  assert(
    realExamIcs.exported === 1 && realExamIcs.skipped === 1,
    `真实考试形状走 .ics 应导出 1 场、跳过 1 项，实际导出 ${realExamIcs.exported}、跳过 ${realExamIcs.skipped}`
  );
  assert(
    realExamIcs.ics.includes('TRIGGER:-PT60M') && realExamIcs.ics.includes('DTSTART;TZID=Asia/Shanghai:20270104T083000'),
    '真实考试 .ics 应含考前 60 分钟 VALARM 与正确开始时间'
  );

  // Test 10c: 考试时间格式归一化（2026-12-09 timed=0 修复）：
  // 真实行含 examTime/startTime/endTime/startDate/endDate/examDate/weekNumber/weekDay 等键，
  // 但 examDate/startTime 可能为完整 datetime 或带秒时间，旧代码原样取值后拼出非法 Date
  // 导致 buildExamEventWindow 返回 null、考试 .ics 为空。此处用虚构值覆盖各形态。
  console.log('\n--- 测试 10c: 考试时间格式归一化（JSON 行多形态） ---');
  const fmtExamsFixture = {
    code: 200,
    data: {
      data: {
        list: [
          // (b) ISO 日期 + 时间段
          { courseName: '格式乙', newTeachingClassCode: 'T-B', examTime: '2026-12-28 18:30-20:05', examSite: '嘉定校区 A101', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
          // (c) 仅分离字段（examTime 为空）
          { courseName: '格式丙', newTeachingClassCode: 'T-C', examTime: '', examDate: '2026-12-29', startTime: '08:30', endTime: '10:30', examSite: '嘉定校区 A102', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
          // (d) 日期只在 startDate
          { courseName: '格式丁', newTeachingClassCode: 'T-D', examTime: '', startDate: '2026-12-30', startTime: '13:30', endTime: '15:30', examSite: '嘉定校区 A103', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
          // (e) examDate 为完整 datetime
          { courseName: '格式戊', newTeachingClassCode: 'T-E', examTime: '', examDate: '2026-12-31T08:30:00', startTime: '08:30', endTime: '10:30', examSite: '嘉定校区 A104', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
          // (f) examTime 带秒
          { courseName: '格式己', newTeachingClassCode: 'T-F', examTime: '2027-01-04 08:30:00-10:30:00', examSite: '嘉定校区 A105', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
          // (g) 分离字段带秒
          { courseName: '格式庚', newTeachingClassCode: 'T-G', examTime: '', examDate: '2027-01-05', startTime: '18:30:00', endTime: '20:05:00', examSite: '嘉定校区 A106', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
          // (h) 点分隔日期
          { courseName: '格式辛', newTeachingClassCode: 'T-H', examTime: '2027.01.06 08:30-10:30', examSite: '嘉定校区 A107', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
          // (i) 独立 weekNumber/weekDay + 斜杠日期
          { courseName: '格式壬', newTeachingClassCode: 'T-I', examTime: '2027/01/07 08:30-10:30', weekNumber: 18, weekDay: 4, examSite: '嘉定校区 A108', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
          // (j) 仅 examSite 有地点、无 examTime，但有 startDate/startTime：应为 exam 而非 assessment
          { courseName: '格式癸', newTeachingClassCode: 'T-J', examTime: '', startDate: '2027-01-08', startTime: '08:30', endTime: '10:30', examSite: '嘉定校区 A109', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
        ],
        total_: 9,
      },
      switchRrmark: '',
    },
  };
  const fmtExams = await tj1.parseExams(fmtExamsFixture);
  assert(fmtExams.length === 9, `多形态考试行应解析出 9 条，实际: ${fmtExams.length}`);
  const fmtTimed = fmtExams.filter((e) => buildExamEventWindow(e) !== null);
  assert(fmtTimed.length === 9, `多形态考试行应全部产出 timed 事件，实际 timed=${fmtTimed.length}`);
  const fmtByName = new Map(fmtExams.map((e) => [e.courseName, e]));
  assert(fmtByName.get('格式乙')?.date === '2026-12-28' && fmtByName.get('格式乙')?.startTime === '18:30', 'ISO 日期+时间段应归一化');
  assert(fmtByName.get('格式丙')?.date === '2026-12-29' && fmtByName.get('格式丙')?.startTime === '08:30', '仅分离字段应解析');
  assert(fmtByName.get('格式丁')?.date === '2026-12-30', '日期只在 startDate 时应取到');
  assert(fmtByName.get('格式戊')?.date === '2026-12-31' && fmtByName.get('格式戊')?.startTime === '08:30', 'examDate 为完整 datetime 时应只取日期部分');
  assert(fmtByName.get('格式己')?.date === '2027-01-04' && fmtByName.get('格式己')?.startTime === '08:30' && fmtByName.get('格式己')?.endTime === '10:30', 'examTime 带秒不应错配为 "30:00"');
  assert(fmtByName.get('格式庚')?.startTime === '18:30' && fmtByName.get('格式庚')?.endTime === '20:05', '分离字段带秒应归一化为 HH:MM');
  assert(fmtByName.get('格式辛')?.date === '2027-01-06', '点分隔日期应归一化');
  assert(fmtByName.get('格式壬')?.week === 18 && fmtByName.get('格式壬')?.dayOfWeek === 4, '独立 weekNumber/weekDay 字段应采用');
  assert(fmtByName.get('格式癸')?.entryType === 'exam' && fmtByName.get('格式癸')?.location === '嘉定校区 A109', '仅 examSite 有地点时不应判为考核项');
  const fmtIcs = generateExamIcs(fmtExams, { calendarName: '同济大学考试安排测试' });
  assert(fmtIcs.exported === 9 && fmtIcs.skipped === 0, `多形态考试 .ics 应导出 9 场，实际导出 ${fmtIcs.exported}、跳过 ${fmtIcs.skipped}`);
  assert(
    fmtIcs.ics.includes('TRIGGER:-PT60M') && fmtIcs.ics.includes('DTSTART;TZID=Asia/Shanghai:20261228T183000'),
    '多形态考试 .ics 应含 60 分钟 VALARM 与正确开始时间'
  );
  // buildExamEventWindow 防御：直接传入 datetime/带秒值也应归一化出窗口
  const hardenedWindow = buildExamEventWindow({
    id: 'defensive',
    entryType: 'exam',
    courseName: '防御测试',
    date: '2026-12-28 18:30:00',
    startTime: '18:30:00',
    endTime: '20:05:00',
    location: '嘉定校区 A101',
  } as any);
  assert(
    hardenedWindow !== null && hardenedWindow.start.getHours() === 18 && hardenedWindow.end.getHours() === 20,
    'buildExamEventWindow 收到 datetime/带秒值时应归一化出窗口而非返回 null'
  );

  // Test 10d: 成绩/考试行数字型字段（2026-12-09 第 5 次登录：getMyGrades 真实响应
  // 行 id 为数字，旧 cleanText 直接调 text.replace 抛错、parseGrades 解析出 0 门）。
  // 覆盖：数字 id / 数字 courseCode / 数字 updateTime（时间戳）/ 数字 exam id，
  // 以及 cleanText 对数字/null/undefined/对象的行为。均为虚构值。
  console.log('\n--- 测试 10d: 成绩/考试行数字型字段（getMyGrades 真实形状） ---');
  const numericIdGradesFixture = {
    code: 200,
    data: {
      term: [
        {
          termName: '2026-2027学年第一学期',
          averagePoint: 4.2,
          creditInfo: [
            {
              id: 123456,
              courseName: '测试课程甲',
              courseCode: 1001,
              newCourseCode: '(2026-2027-1)-TEST1001-1',
              credit: 3,
              totalMarkScore: 88,
              gradePoint: 4.0,
              isPass: true,
              updateTime: 1765000000000,
              calendar: '2026-2027学年第一学期',
            },
            {
              id: 123457,
              courseName: '测试课程乙',
              courseCode: 'TEST1002',
              credit: 2,
              totalMarkScore: '优',
              gradePoint: 5.0,
              isPassName: '是',
              updateTime: '2026-12-01',
              calendar: '2026-2027学年第一学期',
            },
          ],
        },
      ],
      totalGradePoint: 4.5,
      actualCredit: 5,
      failingCredits: 0,
      failingCourseCount: 0,
    },
  };
  const numericIdGrades = await tj1.parseGrades(numericIdGradesFixture);
  assert(numericIdGrades.length === 2, `数字 id 成绩行应解析出 2 条（不抛错），实际: ${numericIdGrades.length}`);
  assert(
    numericIdGrades[0].id === '123456',
    `数字 id 应转字符串保留: ${numericIdGrades[0].id}`
  );
  assert(
    numericIdGrades[0].code === '1001',
    `数字 courseCode 应转字符串: ${numericIdGrades[0].code}`
  );
  assert(
    numericIdGrades[0].score === 88 && numericIdGrades[0].point === 4,
    `数字 id 行分数/绩点应正常: ${numericIdGrades[0].score}/${numericIdGrades[0].point}`
  );
  assert(
    numericIdGrades[1].isPassed === true && numericIdGrades[1].point === 5,
    'isPassName "是" 与五级制 "优" 应正常解析'
  );
  const numericIdSummary = tj1.parseGradesSummary(numericIdGradesFixture);
  assert(
    numericIdSummary.termSummaries.length === 1 && numericIdSummary.termSummaries[0].courseCount === 2,
    `数字 id 汇总应有 1 学期、2 门，实际: ${numericIdSummary.termSummaries.length} 学期、${numericIdSummary.termSummaries[0]?.courseCount} 门`
  );
  assert(
    numericIdSummary.overall?.gpa === 4.5 && numericIdSummary.overall?.earnedCredits === 5,
    `汇总总 GPA/实修学分应取 totalGradePoint/actualCredit: ${numericIdSummary.overall?.gpa}/${numericIdSummary.overall?.earnedCredits}`
  );

  // 考试行数字 id 同样不应抛错
  const numericIdExamFixture = {
    code: 200,
    data: {
      data: {
        list: [
          { id: 999001, courseName: '测试考试甲', newTeachingClassCode: 'T-N', examTime: '2027年01月04日 第18周 星期一 08:30-10:30', examSite: '嘉定校区 A101', examSituation: 1, examType: 1, calendarIdI18n: '2026-2027学年第一学期' },
        ],
        total_: 1,
      },
      switchRrmark: '',
    },
  };
  const numericIdExams = await tj1.parseExams(numericIdExamFixture);
  assert(
    numericIdExams.length === 1 && numericIdExams[0].id === '999001',
    `数字 id 考试行应解析出 1 条且 id 转字符串: ${numericIdExams[0]?.id}`
  );

  // cleanText 直接行为（探针子类暴露 protected 方法）
  class CleanTextProbe extends BaseCampusParser {
    readonly id = 'probe';
    readonly name = 'probe';
    readonly version = '1.0.0';
    parseSchedule(): Course[] { return []; }
    parseGrades(): Grade[] { return []; }
    public probe(value: unknown): string { return this.cleanText(value); }
  }
  const probe = new CleanTextProbe();
  assert(probe.probe(12345) === '12345', 'cleanText(数字) 应转字符串');
  assert(probe.probe(0) === '0', 'cleanText(0) 应为 "0" 而非空串');
  assert(probe.probe(true) === 'true', 'cleanText(布尔) 应转字符串');
  assert(probe.probe(null) === '' && probe.probe(undefined) === '', 'cleanText(null/undefined) 应为空串');
  assert(probe.probe({}) === '' && probe.probe([1, 2]) === '', 'cleanText(对象/数组) 应为空串，不产出 "[object Object]"');
  assert(probe.probe('  a&nbsp; b  ') === 'a b', 'cleanText 仍应清理 &nbsp; 与多余空白');

  // Test 11: Tongji1SystemParser 会话过期与非法载荷显式错误提示
  console.log('\n--- 测试 11: Tongji1SystemParser 错误与空载荷边界 ---');
  assert((await tj1.parseSchedule('')).length === 0, '空字符串安全返回空数组');
  await assertRejects(
    () => tj1.parseSchedule(JSON.stringify({ message: 'sessionid is not exist.' })),
    '会话已过期',
    '识别 1.tongji.edu.cn sessionid 过期响应'
  );
  await assertRejects(
    () => tj1.parseGrades('<html><title>统一身份认证</title></html>'),
    'CAS 登录页',
    '识别被网关重定向至 CAS 登录页'
  );
  await assertRejects(
    () => tj1.parseExams('<html><body><form action="https://iam.tongji.edu.cn/idp/auth"></form></body></html>'),
    'CAS 登录页',
    '识别被网关重定向至 iam.tongji.edu.cn 统一身份认证页'
  );
  assert(
    TONGJI1_ENDPOINTS.workbench === '/workbench',
    `TONGJI1_ENDPOINTS.workbench 与调研文档一致: ${TONGJI1_ENDPOINTS.workbench}`
  );
  await assertRejects(
    () => tj1.parseSchedule('{ not valid json'),
    '无法解析为有效 JSON',
    '非法 JSON 载荷抛出清晰可读错误'
  );

  // Test 12: *.tongji.edu.cn 信任边界安全校验（原沙箱 Origin 校验已随沙箱下线移除）
  console.log('\n--- 测试 12: 信任域严格安全边界校验 ---');
  assert(isKnownCampusDomain('https://1.tongji.edu.cn/api/test'), '放行 https://1.tongji.edu.cn');
  assert(isKnownCampusDomain('https://all.tongji.edu.cn/'), '放行 https://all.tongji.edu.cn');
  assert(isKnownCampusDomain('http://1.tongji.edu.cn/legacy'), '放行 *.tongji.edu.cn HTTP');
  assert(!isKnownCampusDomain('https://evil.com/?q=1.tongji.edu.cn'), '拦截含 tongji.edu.cn 查询参数的外部域');
  assert(!isKnownCampusDomain('https://tongji.edu.cn.evil.com/'), '拦截后缀欺骗域名');
  assert(!isKnownCampusDomain('javascript:alert(1)//tongji.edu.cn'), '拦截 javascript: 伪协议');
  // Test 13 已随内嵌沙箱下线移除（2026-12-12：注入桩/自动填充不再存在）。

  // Test 14: 历史学期课表 HTML 解析（含 <select> 学期列表、1-11 节网格与已选课程表）
  console.log('\n--- 测试 14: Tongji1SystemParser 历史学期课表 HTML 解析 ---');
  const timetableHtmlCurrent = `
    <html><body>
      <select id="calendarId" name="calendarId">
        <option value="cal-2026-1" selected>2026-2027学年第一学期</option>
        <option value="cal-2025-2">2025-2026学年第二学期</option>
      </select>
      <table>
        <thead>
          <tr><th>节次</th><th>星期一</th><th>星期二</th><th>星期三</th><th>星期四</th><th>星期五</th><th>星期六</th><th>星期日</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>1</td>
            <td rowspan="2">软件工程实践<br/>李华<br/>[1-16]<br/>四平路校区 综合楼 101</td>
            <td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td>
          </tr>
          <tr><td>2</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td></tr>
          <tr>
            <td>3</td><td>--</td>
            <td rowspan="2">编译系统导论<br/>王教授<br/>[2-16双]<br/>嘉定校区 济事楼 202</td>
            <td>--</td><td>--</td><td>--</td><td>--</td><td>--</td>
          </tr>
          <tr><td>4</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td></tr>
        </tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>新课程序号</th><th>课程序号</th><th>课程名称</th><th>必/选修</th><th>修读类别</th>
            <th>考试/查</th><th>学分</th><th>教师</th><th>上课时间</th><th>上课地点</th><th>备注</th><th>校区</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>N001</td><td>CS0001.01</td><td>软件工程实践</td><td>必修</td><td>正常</td>
            <td>考试</td><td>3.5</td><td>李华</td><td>星期一 1-2节 [1-16]</td><td>四平路校区 综合楼 101</td><td>含实验</td><td>四平路校区</td>
          </tr>
          <tr>
            <td>N002</td><td>CS0002.01</td><td>编译系统导论</td><td>选修</td><td>正常</td>
            <td>考查</td><td>2.5</td><td>王教授</td><td>星期二 3-4节 [2-16双]</td><td>嘉定校区 济事楼 202</td><td></td><td>嘉定校区</td>
          </tr>
        </tbody>
      </table>
    </body></html>
  `;

  const parsedCurrentTerm = await tj1.parseScheduleWithTerms(timetableHtmlCurrent);
  assert(parsedCurrentTerm.term === '2026-2027-1', `当前学期解析正确: ${parsedCurrentTerm.term}`);
  assert(parsedCurrentTerm.availableTerms.length === 2, '提取到 2 个可选学期（含历史学期）');
  assert(parsedCurrentTerm.availableTerms[1].calendarId === 'cal-2025-2', '保留历史学期 calendarId');
  assert(parsedCurrentTerm.courses.length === 2, `HTML 课表网格解析出 2 门课，实际: ${parsedCurrentTerm.courses.length}`);
  assert(
    parsedCurrentTerm.courses[0].term === '2026-2027-1' &&
      parsedCurrentTerm.courses[0].credits === 3.5 &&
      parsedCurrentTerm.courses[0].category === '必修',
    'HTML 网格课程与已选课程元信息合并正确'
  );
  assert(
    parsedCurrentTerm.courses[1].weeks.length === 8 &&
      parsedCurrentTerm.courses[1].weeks.every((w) => w % 2 === 0),
    'HTML 课表双周 [2-16双] 解析精确'
  );

  // 历史学期课表 JSON/HTML 切换解析
  const timetableHtmlHistory = `
    <html><body>
      <select id="calendarId" name="calendarId">
        <option value="cal-2026-1">2026-2027学年第一学期</option>
        <option value="cal-2025-2" selected>2025-2026学年第二学期</option>
      </select>
      <table>
        <thead>
          <tr><th>节次</th><th>星期一</th><th>星期二</th><th>星期三</th><th>星期四</th><th>星期五</th><th>星期六</th><th>星期日</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>9</td><td>--</td><td>--</td>
            <td rowspan="3">计算机体系结构专题<br/>陈老师<br/>[1-8, 16]<br/>嘉定校区 智信馆 105</td>
            <td>--</td><td>--</td><td>--</td><td>--</td>
          </tr>
        </tbody>
      </table>
    </body></html>
  `;
  const parsedHistoryTerm = await tj1.parseScheduleWithTerms(timetableHtmlHistory);
  assert(parsedHistoryTerm.term === '2025-2026-2', `历史学期切换识别正确: ${parsedHistoryTerm.term}`);
  assert(
    parsedHistoryTerm.courses.length === 1 &&
      parsedHistoryTerm.courses[0].startSection === 9 &&
      parsedHistoryTerm.courses[0].endSection === 11 &&
      parsedHistoryTerm.courses[0].weeks.includes(16) &&
      parsedHistoryTerm.courses[0].term === '2025-2026-2',
    '历史学期第 9-11 节及混合周次 [1-8, 16] 解析精确'
  );

  // Test 15: 选课网我的成绩 HTML 表格解析与 gradeDisplay 去重工具验证
  console.log('\n--- 测试 15: 成绩 HTML 表格解析与展示工具校验 ---');
  const gradesHtml = `
    <html><body>
      <div class="summary">总平均绩点：4.15 实修学分：6.0 不及格学分：2.0 不及格门数：1</div>
      <h3>2025-2026学年第二学期 本学期平均绩点：3.80</h3>
      <table>
        <thead>
          <tr>
            <th>序号</th><th>课程编码</th><th>课程代码</th><th>课程名称</th><th>课程类别</th>
            <th>成绩性质</th><th>学分</th><th>绩点</th><th>成绩</th><th>是否通过</th><th>更新时间</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1</td><td>000101</td><td>CS0101</td><td>工程能力与创新思维(12)</td><td>工程能力与创新思维(12)</td>
            <td>必修</td><td>1.0</td><td>5.0</td><td>优</td><td>是</td><td>2026-07-02 10:00</td>
          </tr>
          <tr>
            <td>2</td><td>000102</td><td>CS0102</td><td>形式语言与自动机</td><td></td>
            <td>必修</td><td>2.0</td><td>0</td><td>52</td><td>否</td><td>2026-07-03 14:20</td>
          </tr>
        </tbody>
      </table>
    </body></html>
  `;
  const parsedHtmlGrades = await tj1.parseGrades(gradesHtml);
  const parsedHtmlSummary = tj1.parseGradesSummary(gradesHtml);
  assert(parsedHtmlGrades.length === 2, `HTML 成绩解析出 2 条记录，实际: ${parsedHtmlGrades.length}`);
  assert(parsedHtmlGrades[0].courseNumber === '000101' && parsedHtmlGrades[0].code === 'CS0101', '保留课程编码与课程代码两列');
  assert(parsedHtmlGrades[0].examType === undefined, '真实成绩表无考试方式列，examType 不得用成绩性质冒充');
  assert(parsedHtmlGrades[1].isPassed === false, '正确识别未通过成绩');
  assert(
    parsedHtmlSummary.overall?.gpa === 4.15 &&
      parsedHtmlSummary.overall?.earnedCredits === 6.0 &&
      parsedHtmlSummary.overall?.failedCredits === 2.0 &&
      parsedHtmlSummary.overall?.failedCourseCount === 1,
    '成绩 HTML 顶层 4 项汇总解析完整'
  );
  assert(parsedHtmlSummary.termSummaries[0]?.termGPA === 3.8, '学期平均绩点解析准确');

  const metaDedup = formatGradeMeta(parsedHtmlGrades[0]);
  assert(
    metaDedup === '必修 · 1 学分',
    `成绩元信息严格去重（不重复显示课程类别与考核方式），实际: "${metaDedup}"`
  );
  assert(formatTermLabel('2025-2026-2') === '2025-2026学年 第二学期', '学期中文标签格式化正确');
  assert(isExcellentScore('优') && !isExcellentScore(52), '优秀等级判定正确');
  const sortedByScore = sortGrades(parsedHtmlGrades, 'score-desc');
  assert(sortedByScore[0].name === '工程能力与创新思维(12)', '按成绩降序排序正确');

  // Test 15b: getMyGrades 行内 term 只是学期序数（1/2）时，完整学期取分组 termName，
  // 跨学年同学期不得合并（2026-12-16 真机：57 门被并成「1」「2」两组）。
  console.log('\n--- 测试 15b: 成绩学期分组（行内序数不覆盖分组学年）与筛选计数 ---');
  const crossYearFixture = {
    code: 200,
    data: {
      term: [
        {
          termName: '2024-2025学年第一学期',
          averagePoint: 4.0,
          creditInfo: [
            { courseName: '测试课程甲', courseCode: 'T1001', credit: 3, score: 95, gradePoint: 5, isPass: 1, term: 1, courseTypeI18n: '专业必修' },
            { courseName: '测试课程乙', courseCode: 'T1002', credit: 2, score: '优', gradePoint: 5, isPass: 1, term: '1', courseTypeI18n: '通识选修' },
          ],
        },
        {
          termName: '2024-2025学年第二学期',
          averagePoint: 3.5,
          creditInfo: [
            { courseName: '测试课程丙', courseCode: 'T1003', credit: 4, score: 52, gradePoint: 0, isPass: 0, term: 2, courseTypeI18n: '专业必修' },
          ],
        },
        {
          termName: '2025-2026学年第一学期',
          averagePoint: 4.2,
          creditInfo: [
            { courseName: '测试课程丁', courseCode: 'T1004', credit: 1, score: '良', gradePoint: 4, isPass: 1, term: 1, courseTypeI18n: '通识选修' },
          ],
        },
        {
          termName: '2025-2026学年第二学期',
          averagePoint: 3.8,
          creditInfo: [
            { courseName: '测试课程戊', courseCode: 'T1005', credit: 2.5, score: 88, gradePoint: 4, isPass: 1, term: 2, courseTypeI18n: '专业必修' },
          ],
        },
      ],
      totalGradePoint: 3.9,
      actualCredit: 10.5,
      failingCredits: 4,
      failingCourseCount: 1,
    },
  };
  const crossYearGrades = await tj1.parseGrades(crossYearFixture);
  const crossYearTerms = Array.from(new Set(crossYearGrades.map((g) => g.term))).sort();
  assert(
    crossYearTerms.join(',') === '2024-2025-1,2024-2025-2,2025-2026-1,2025-2026-2',
    `跨学年同学期分 4 组且含学年，实际: ${crossYearTerms.join(',')}`
  );
  assert(
    formatTermLabel(crossYearGrades[0].term) === '2024-2025学年 第一学期',
    `分组标题为学年+学期，实际: ${formatTermLabel(crossYearGrades[0].term)}`
  );
  const crossYearSummary = tj1.parseGradesSummary(crossYearFixture);
  assert(
    crossYearSummary.termSummaries.map((s) => s.term).join(',') ===
      '2024-2025-1,2024-2025-2,2025-2026-1,2025-2026-2',
    '汇总学期键与成绩行学期键一致（学期 GPA 能对上组）'
  );
  // 季节/月份学期表述归一化
  assert(tj1.normalizeTerm('2024-2025学年秋季学期') === '2024-2025-1', '秋季学期归一化为第 1 学期');
  assert(tj1.normalizeTerm('2024-2025学年春季学期') === '2024-2025-2', '春季学期归一化为第 2 学期');
  assert(tj1.normalizeTerm('2024-2025年9月学期') === '2024-2025-1', '9 月学期归一化为第 1 学期');
  assert(tj1.normalizeTerm('2024-2025年2月学期') === '2024-2025-2', '2 月学期归一化为第 2 学期');
  // 筛选计数逐档：全部 5 / 优 2（95、优）/ 良 2（良、88）/ 中 0 / 及格 0 / 不及格 1 / 必修 3 / 选修 2
  const filterCounts = countGradeFilters(crossYearGrades);
  assert(
    filterCounts.all === 5 && filterCounts.excellent === 2 && filterCounts.good === 2 &&
      filterCounts.medium === 0 && filterCounts.pass === 0 &&
      filterCounts.failed === 1 && filterCounts.required === 3 && filterCounts.elective === 2,
    `筛选计数正确，实际: ${JSON.stringify(filterCounts)}`
  );
  // 逐档归档：百分制区间与等级制文本一致，未通过一律不及格，未知不归档
  const bandOf = (score: number | string, isPassed?: boolean) =>
    classifyGradeBand({ score, isPassed } as Grade);
  assert(bandOf(90) === 'excellent' && bandOf(89) === 'good' && bandOf(80) === 'good', '百分制 90/80 档界正确');
  assert(bandOf(79) === 'medium' && bandOf(70) === 'medium' && bandOf(69) === 'pass' && bandOf(60) === 'pass', '百分制 70/60 档界正确');
  assert(bandOf(59) === 'failed' && bandOf('中') === 'medium' && bandOf('及格') === 'pass', '不及格/中/及格归档正确');
  assert(bandOf('优', false) === 'failed', '未通过一律不及格');
  assert(bandOf('未知') === null, '未知成绩不归档');
  assert(
    filterGrades(crossYearGrades, { status: ['good', 'medium'], nature: [], category: [], electiveType: [] }).length === 2,
    '逐档多选（良或中）只留对应档'
  );
  assert(
    filterGrades(crossYearGrades, { status: [], nature: ['elective'], category: [], electiveType: [] }).length === 2,
    '选修筛选只留选修课'
  );
  // 多重筛选：类别内多选（优秀或不及格）、类别间交集（且必修）
  assert(
    filterGrades(crossYearGrades, { status: ['excellent', 'failed'], nature: [], category: [], electiveType: [] }).length === 3,
    '类别内多选任一命中'
  );
  assert(
    filterGrades(crossYearGrades, { status: ['excellent', 'failed'], nature: ['required'], category: [], electiveType: [] }).length === 2,
    '类别间取交集'
  );
  assert(
    filterGrades(crossYearGrades, emptyGradeFilterSelection()).length === 5,
    '空选择不限'
  );
  // 课程性质分类：限选/任选/公选归选修，未知不编造
  const natureOf = (type: string) =>
    classifyGradeNature({ type } as Grade);
  assert(natureOf('专业必修') === 'required', '专业必修归必修');
  assert(natureOf('通识选修') === 'elective', '通识选修归选修');
  assert(natureOf('专业限选') === 'elective', '限选归选修');
  assert(natureOf('任选') === 'elective', '任选归选修');
  assert(natureOf('公选课') === 'elective', '公选归选修');
  assert(natureOf('') === null, '性质未知为 null');
  // gradeNature 为空字符串不能截断后面的真实性质值，也不能默认必修
  const emptyNatureGrades = await tj1.parseGrades({
    code: 200,
    data: {
      term: [{
        termName: '2025-2026学年第一学期',
        creditInfo: [
          { courseName: '测试课程己', courseCode: 'T1006', credit: 2, score: '良', gradePoint: 4, isPass: 1, gradeNature: '', courseTypeI18n: '通识选修' },
          { courseName: '测试课程庚', courseCode: 'T1007', credit: 2, score: 80, gradePoint: 4, isPass: 1 },
        ],
      }],
    },
  });
  assert(emptyNatureGrades[0].type === '通识选修', `空 gradeNature 不截断性质，实际: ${emptyNatureGrades[0].type}`);
  assert(emptyNatureGrades[1].type === '', `无性质字段不默认必修，实际: ${emptyNatureGrades[1].type}`);
  // 靠前类别文本不含性质词时，后面字段的真实性质不被遮住
  const shadowedNatureGrades = await tj1.parseGrades({
    code: 200,
    data: {
      term: [{
        termName: '2025-2026学年第一学期',
        creditInfo: [
          { courseName: '测试课程辛', courseCode: 'T1008', credit: 2, score: '中', gradePoint: 3, isPass: 1, courseTypeI18n: '通识教育', courseCategory: '人文经典', requiredOrElective: '选修' },
        ],
      }],
    },
  });
  assert(shadowedNatureGrades[0].type === '选修', `真实性质不被类别文本遮住，实际: ${shadowedNatureGrades[0].type}`);
  assert(classifyGradeNature(shadowedNatureGrades[0]) === 'elective', '遮住场景下选修判定正确');
  // 上海探针实测字段形态：publicCoursesType bx=必修、01-04=选修子类型（名称在
  // publicCoursesName）；courseLabel 编号按特殊分类图例映射
  const probeShapeGrades = await tj1.parseGrades({
    code: 200,
    data: {
      term: [{
        termName: '2025-2026学年第一学期',
        creditInfo: [
          { courseName: '测试课程壬', courseCode: 'T1009', credit: 2, score: '优', gradePoint: 5, isPass: 1, publicCoursesType: 'bx', publicCoursesName: '必修', courseLabel: '1', courseType: '946' },
          { courseName: '测试课程癸', courseCode: 'T1010', credit: 2, score: '良', gradePoint: 4, isPass: 1, publicCoursesType: '02', publicCoursesName: '工程能力与创新思维', courseLabName: '工程能力与创新思维[2,124]', courseLabel: null, courseType: '953' },
          { courseName: '测试课程子', courseCode: 'T1011', credit: 1, score: '中', gradePoint: 3, isPass: 1, publicCoursesType: '03', publicCoursesName: '人文经典与审美素养', courseLabName: '人文经典与审美素养[41]', courseLabel: '7' },
          { courseName: '测试课程丑', courseCode: 'T1012', credit: 1, score: '中', gradePoint: 3, isPass: 1, publicCoursesType: '03', publicCoursesName: '人文经典与审美素养', courseLabName: '人文经典与审美素养[999]', courseLabel: null },
        ],
      }],
    },
  }, [
    { id: 2, shortName: '精品类（核心）' },
    { id: 124, shortName: '精品类（精品）' },
    { id: 41, shortName: '艺术类通识' },
  ]);
  assert(probeShapeGrades[0].type === '必修' && probeShapeGrades[0].courseCategory === '精品类（长青）', `bx 必修+①精品类（长青），实际: ${probeShapeGrades[0].type}/${probeShapeGrades[0].courseCategory}`);
  assert(probeShapeGrades[1].type === '选修' && probeShapeGrades[1].electiveType === '工程能力与创新思维', `选修子类型取 publicCoursesName，实际: ${probeShapeGrades[1].type}/${probeShapeGrades[1].electiveType}`);
  assert(probeShapeGrades[2].courseCategory === '艺术类通识', `⑦艺术类通识，实际: ${probeShapeGrades[2].courseCategory}`);
  const probeCounts = countGradeFilters(probeShapeGrades);
  assert(probeCounts.required === 1 && probeCounts.elective === 3, '探针形态必修/选修计数');
  assert(probeCounts.category['精品类（长青）'] === 1 && probeCounts.category['艺术类通识'] === 1, '特殊分类动态计数');
  assert(probeCounts.category['精品类（核心）'] === 1 && probeCounts.category['精品类（精品）'] === 1, '方括号代码经字典拆出多个特殊分类');
  assert(filterGrades(probeShapeGrades, { status: [], nature: [], category: ['精品类（精品）'], electiveType: [] }).length === 1, '按字典特殊分类筛选');
  assert(probeCounts.category['精品课程'] === 2 && probeCounts.category['艺术类课程'] === 1, '精品课程/艺术类课程聚合计数按课程去重');
  assert(filterGrades(probeShapeGrades, { status: [], nature: [], category: ['精品课程'], electiveType: [] }).length === 2, '按精品课程聚合筛选');
  assert(!Object.keys(probeCounts.category).some((k) => k.includes('[') || k.includes('999')), '类别选项无代码串、未命中代码丢弃');
  assert(probeShapeGrades[3].courseCategory === undefined, '方向名不进课程类别');
  assert(probeCounts.electiveType['工程能力与创新思维'] === 1 && probeCounts.electiveType['人文经典与审美素养'] === 2, '选修类型动态计数');
  assert(filterGrades(probeShapeGrades, { status: [], nature: [], category: ['精品类（长青）'], electiveType: [] }).length === 1, '按特殊分类筛选');
  assert(filterGrades(probeShapeGrades, { status: [], nature: ['elective'], category: [], electiveType: ['人文经典与审美素养'] }).length === 2, '选修+选修类型交集筛选');
  // 空教室其他校区归组：其他/其它楼与未知校区归其他校区，排序在三校区之后
  assert(effectiveCampus('沪西校区', '其他') === OTHER_CAMPUS, '其他楼归其他校区');
  assert(effectiveCampus('四平路校区', '其它') === OTHER_CAMPUS, '其它楼归其他校区');
  assert(effectiveCampus('未知校区', '瑞安楼') === OTHER_CAMPUS, '未知校区归其他校区');
  assert(effectiveCampus('嘉定校区', '博楼') === '嘉定校区', '正常楼保留原校区');
  assert(
    sortCampuses([OTHER_CAMPUS, '沪西校区', '嘉定校区', '四平路校区']).join(',') ===
      '四平路校区,嘉定校区,沪西校区,其他校区',
    '校区顺序四平→嘉定→沪西→其他'
  );
  const buildingOrder = sortBuildingsByCampus([
    { building: '其他', campuses: [OTHER_CAMPUS] },
    { building: '瑞安楼', campuses: ['沪西校区'] },
    { building: '博楼', campuses: ['嘉定校区'] },
    { building: '安楼', campuses: ['四平路校区'] },
  ]).map((e) => e.building);
  assert(buildingOrder.join(',') === '安楼,博楼,瑞安楼,其他', `教学楼按校区序含其他最后，实际: ${buildingOrder.join(',')}`);
  assert(sortGrades(crossYearGrades, 'point-asc')[0].point === 0, '绩点从低到高排序正确');
  assert(sortGrades(crossYearGrades, 'credits-asc')[0].credits === 1, '学分从低到高排序正确');

  // Test 16: 考试与教室报表 HTML 解析
  console.log('\n--- 测试 16: 考试与教室报表 HTML 解析 ---');
  const examsHtml = `
    <html><body>
      <select name="term"><option value="2026-2027-1" selected>2026-2027学年第一学期</option></select>
      <table>
        <thead>
          <tr><th>序号</th><th>新课程序号</th><th>课程序号</th><th>课程名称</th><th>考试时间</th><th>考试地点</th><th>考试情况</th><th>考试备注</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>1</td><td>E001</td><td>CS0001.01</td><td>软件工程实践</td>
            <td>2027年01月04日 第18周 星期一 08:30-10:30</td><td>四平路校区 综合楼 101</td>
            <td>正常</td><td>携带学生证</td><td><button>申请缓考</button></td>
          </tr>
          <tr>
            <td>2</td><td>E002</td><td>PE0001.01</td><td>体育项目考核</td>
            <td></td><td></td><td></td><td>随堂专项测试</td><td><button disabled>申请缓考</button></td>
          </tr>
        </tbody>
      </table>
    </body></html>
  `;
  const parsedHtmlExams = await tj1.parseExams(examsHtml);
  assert(parsedHtmlExams.length === 2, 'HTML 考试表解析出 2 条记录');
  assert(
    parsedHtmlExams[0].entryType === 'exam' &&
      parsedHtmlExams[0].date === '2027-01-04' &&
      parsedHtmlExams[0].week === 18 &&
      parsedHtmlExams[0].seatNumber === undefined &&
      parsedHtmlExams[0].term === '2026-2027-1',
    'HTML 考试行合并时间拆分正确、不编造座号且带所属学期'
  );
  assert(
    parsedHtmlExams[1].entryType === 'assessment' &&
      parsedHtmlExams[1].date === '' &&
      parsedHtmlExams[1].deferExamButtonEnabled === false,
    'HTML 非考试考核项按 assessment 呈现且无虚构时间地点'
  );

  const classroomsHtml = `
    <html><body>
      <div>共 1 条</div>
      <table>
        <thead>
          <tr>
            <th>学期</th><th>教室名称</th><th>教学楼</th><th>校区</th><th>周次</th><th>星期</th>
            <th>1</th><th>2</th><th>3</th><th>4</th><th>5</th><th>6</th><th>7</th><th>8</th><th>9</th><th>10</th><th>11</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>2026-2027学年第一学期</td><td>101</td><td>综合楼</td><td>四平路校区</td><td>10</td><td>1</td>
            <td style="background-color: orange;">--</td>
            <td style="background-color: #ff9800;">--</td>
            <td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td>
          </tr>
        </tbody>
      </table>
    </body></html>
  `;
  const parsedHtmlRooms = await tj1.parseClassrooms(classroomsHtml);
  assert(
    parsedHtmlRooms.length === 1 &&
      parsedHtmlRooms[0].meaningUnverified === false &&
      parsedHtmlRooms[0].highlightedSections?.join(',') === '1,2' &&
      parsedHtmlRooms[0].availableSections.length === 9,
    'HTML 教室报表橙色高亮=已占用解析精确（1-11 节）'
  );

  // Test 17: 教室使用情况真实接口形状（classroomUsageReportCountQuery，
  // 2026-12-12 前端 bundle 逆向；夹具为虚构值）
  console.log('\n--- 测试 17: 教室报表真实接口 timeBit 位图解析 ---');
  const realRooms = await tj1.parseClassrooms({
    code: 200,
    data: {
      total_: 2,
      list: [
        {
          calendarName: '2026-2027学年第一学期',
          classroomName: '测试101',
          towerName: '测试楼',
          campusI18n: '嘉定校区',
          weekAt: 13,
          weekDayStr: '星期六',
          // bit0+bit1 置位 = 第 1、2 节已占用
          timeBit: 0b11,
        },
        {
          calendarName: '2026-2027学年第一学期',
          classroomName: '测试102',
          towerName: '测试楼',
          campusI18n: '嘉定校区',
          weekAt: '13',
          weekDayStr: '1',
          // 第 5、6 节已占用（bit4+bit5）；timeBit 以字符串下发时同样解析
          timeBit: String(0b110000),
        },
      ],
    },
  });
  assert(realRooms.length === 2, '真实接口形状解析出 2 间教室');
  assert(
    realRooms[0].highlightedSections?.join(',') === '1,2' &&
      realRooms[0].availableSections.length === 9 &&
      !realRooms[0].availableSections.includes(1),
    'timeBit 位图：第 1、2 节已占用，其余空闲'
  );
  assert(
    realRooms[0].building === '测试楼' &&
      realRooms[0].roomName === '测试101' &&
      realRooms[0].campus === '嘉定校区' &&
      realRooms[0].week === 13 &&
      realRooms[0].dayOfWeek === 6 &&
      realRooms[0].pageTotal === 2,
    '真实行字段映射：教学楼/教室/校区/周次/星期（星期六）/total_'
  );
  assert(
    realRooms[1].highlightedSections?.join(',') === '5,6' &&
      realRooms[1].dayOfWeek === 1 &&
      realRooms[1].week === 13,
    'timeBit 字符串与数字星期同样解析（第 5、6 节占用，周一）'
  );

  // 单双周变体（2026-12-16 排查补）：位掩码/整体后缀/前缀/dash/全角/独立标记字段
  const pw = (raw: unknown) => tj1.parseWeeksExpression(raw);
  assert(JSON.stringify(pw('1010101010101010')) === JSON.stringify([1, 3, 5, 7, 9, 11, 13, 15]), '位掩码单周解析');
  assert(JSON.stringify(pw('0101010101010101')) === JSON.stringify([2, 4, 6, 8, 10, 12, 14, 16]), '位掩码双周解析');
  assert(pw('1-8,10-16(单)').every((w) => w % 2 === 1), '整体单后缀作用于全部段');
  assert(pw('单周1-16').every((w) => w % 2 === 1) && pw('单周1-16').length === 8, '单周前缀解析');
  assert(pw('2–16双').every((w) => w % 2 === 0), 'en dash 双周解析');
  assert(pw('１-１５单').every((w) => w % 2 === 1), '全角数字单周解析');
  assert(pw('1-16单/双').length === 16, '单/双同段视为每周');
  assert(tj1.parseParityFlag({ weekType: '单' }) === 'odd', '独立标记 weekType=单');
  assert(tj1.parseParityFlag({ dsz: 2 }) === 'even', '独立标记 dsz=2 为双');
  assert(tj1.parseParityFlag({}) === null, '无标记返回 null');

  console.log('\n====================================================');
  console.log('   🎉 所有端侧解析器抽象层与安全边界验证全部通过！');
  console.log('====================================================');
}

runTests().catch((err) => {
  console.error('测试运行异常:', err);
  process.exit(1);
});
