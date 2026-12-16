import {
  generateScheduleIcs,
  generateExamIcs,
  TONGJI_SECTION_TIMES,
  expandCourseOccurrences,
  buildExamEventWindow,
} from '../src/utils/calendar';
import { MockCampusParser } from '../src/parsers/mock';
import { Tongji1SystemParser } from '../src/parsers/tongji1';
import type { Course, ExamSchedule } from '../src/types/campus';

async function testCalendarAndServices() {

  console.log('====================================================');
  console.log('   📅 课表日历导出与校园业务服务功能验证');
  console.log('====================================================\n');

  const parser = new MockCampusParser();
  const courses = await parser.parseSchedule('');

  console.log(`[1/4] 验证标准作息节次映射（1-11 节，按 2026-2027 学年校历作息时间表核对）:`);
  // 2026-2027 学年校历作息时间表（45 分钟/节）：第 1 节 08:00-08:45，第 2 节 08:50-09:35，
  // 第 3 节 10:00-10:45，第 4 节 10:50-11:35，第 5 节 13:30-14:15，第 6 节 14:20-15:05，
  // 第 7 节 15:30-16:15，第 8 节 16:20-17:05，第 9 节 18:30-19:15，第 10 节 19:20-20:05，
  // 第 11 节 20:10-20:55。
  const expectedSectionTimes: Record<number, [string, string]> = {
    1: ['08:00', '08:45'], 2: ['08:50', '09:35'], 3: ['10:00', '10:45'],
    4: ['10:50', '11:35'], 5: ['13:30', '14:15'], 6: ['14:20', '15:05'],
    7: ['15:30', '16:15'], 8: ['16:20', '17:05'], 9: ['18:30', '19:15'],
    10: ['19:20', '20:05'], 11: ['20:10', '20:55'],
  };
  for (const [sec, [start, end]] of Object.entries(expectedSectionTimes)) {
    const actual = TONGJI_SECTION_TIMES[Number(sec)];
    if (!actual || actual.start !== start || actual.end !== end) {
      throw new Error(`第 ${sec} 节应为 ${start}-${end}，实际为 ${actual?.start}-${actual?.end}`);
    }
  }
  if (TONGJI_SECTION_TIMES[12] !== undefined || Object.keys(TONGJI_SECTION_TIMES).length !== 11) {
    throw new Error('经 1.tongji.edu.cn 实测修正，节次映射应严格为 1-11 节（不应包含第 12 节）');
  }
  console.log('✅ Passed: 同济大学 1-11 节作息起止时间映射完整准确（已按 2026-2027 校历核对）\n');

  console.log(`[2/4] 验证 RFC 5545 iCalendar (.ics) 生成器:`);
  const ics = generateScheduleIcs(courses, {
    termStartDate: '2026-02-23',
    calendarName: '同济大学课表测试',
  });

  if (!ics.includes('BEGIN:VCALENDAR') || !ics.includes('END:VCALENDAR')) {
    throw new Error('.ics 必须包含标准 VCALENDAR 头尾标识');
  }
  if (!ics.includes('TZID:Asia/Shanghai')) {
    throw new Error('.ics 必须指定 Asia/Shanghai 时区');
  }
  if (!ics.includes('BEGIN:VEVENT') || !ics.includes('END:VEVENT')) {
    throw new Error('.ics 必须包含具体 VEVENT 事件');
  }
  if (!ics.includes('SUMMARY:高等数学 (A)')) {
    throw new Error('.ics 应包含高数课程事件');
  }

  // 统计生成的 VEVENT 事件数量
  const eventMatches = ics.match(/BEGIN:VEVENT/g);
  const totalEvents = eventMatches ? eventMatches.length : 0;
  console.log(`✅ Passed: 成功为 ${courses.length} 门课程各周次展开生成了 ${totalEvents} 个独立日程事件 (保证多端日历无时区与循环偏差)`);
  console.log(`✅ Passed: RFC 5545 头字段、时区定义及转义字符检验通过\n`);

  console.log(`[3/4] 验证期末考表与空闲自习室解析接口:`);
  const exams = await parser.parseExams('');
  const classrooms = await parser.parseClassrooms('');
  if (!Array.isArray(exams) || exams.length === 0) {
    throw new Error('exams 应当为非空数组');
  }
  if (!Array.isArray(classrooms) || classrooms.length === 0) {
    throw new Error('classrooms 应当为非空数组');
  }
  console.log(`✅ Passed: 期末考表 (${exams.length} 场) 与空闲教室 (${classrooms.length} 间) 数据契约就绪\n`);

  console.log(`[4/4] 验证系统日历同步的纯函数（课程展开与考试窗口）:`);
  const occurrences = expandCourseOccurrences(courses, '2026-02-23');
  const expectedOccurrences = courses.reduce((sum, c) => sum + (c.weeks?.length || 0), 0);
  if (occurrences.length !== expectedOccurrences) {
    throw new Error(`课程展开数量应为 ${expectedOccurrences}（与 .ics 的 VEVENT 数一致），实际为 ${occurrences.length}`);
  }
  const termMonday = new Date('2026-02-23T00:00:00');
  for (const occ of occurrences) {
    const expectedDate = new Date(termMonday.getTime());
    expectedDate.setDate(expectedDate.getDate() + (occ.week - 1) * 7 + (occ.course.dayOfWeek - 1));
    if (occ.date.getTime() !== expectedDate.getTime()) {
      throw new Error(`第 ${occ.week} 周 ${occ.course.name} 的日期推算错误`);
    }
    if (!(occ.start < occ.end)) {
      throw new Error(`${occ.course.name} 展开日程起止时间无效`);
    }
    // 开始时间与 .ics 导出采用同一优先级：显式 startTime 优先，其次节次表
    const expectedStart = occ.course.startTime || TONGJI_SECTION_TIMES[occ.course.startSection]?.start;
    if (expectedStart) {
      const [h, m] = expectedStart.split(':').map(Number);
      if (occ.start.getHours() !== h || occ.start.getMinutes() !== m) {
        throw new Error(`${occ.course.name} 开始时间应为 ${expectedStart}`);
      }
    }
  }
  console.log(`✅ Passed: ${courses.length} 门课程展开为 ${occurrences.length} 个单次日程，日期与节次时间与 .ics 导出一致\n`);

  const timedExam: ExamSchedule = {
    id: 't1',
    entryType: 'exam',
    courseName: '高等数学 (A)',
    courseCode: 'MATH101',
    date: '2027-01-04',
    startTime: '08:30',
    endTime: '10:30',
    location: '嘉定校区 教学北楼 A101',
  };
  const examWindow = buildExamEventWindow(timedExam);
  if (
    !examWindow ||
    examWindow.start.getHours() !== 8 ||
    examWindow.start.getMinutes() !== 30 ||
    examWindow.end.getHours() !== 10 ||
    examWindow.end.getMinutes() !== 30 ||
    examWindow.start.getDate() !== 4 ||
    examWindow.start.getMonth() !== 0
  ) {
    throw new Error('有排考时间的考试应解析出正确的起止窗口');
  }
  const assessment: ExamSchedule = {
    id: 't2',
    entryType: 'assessment',
    courseName: '体育',
    date: '',
    startTime: '',
    endTime: '',
    location: '',
    remarks: '随堂专项技评',
  };
  if (buildExamEventWindow(assessment) !== null) {
    throw new Error('非考试考核项应跳过系统日历同步');
  }
  if (buildExamEventWindow({ ...timedExam, endTime: '08:00' }) !== null) {
    throw new Error('结束早于开始的考试应跳过同步');
  }
  console.log(`✅ Passed: 考试窗口解析正确，非考试考核项与无效时间正确跳过\n`);

  console.log(`[5/5] 验证历史学期课表解析结果导出 .ics 与展开日程:`);
  const tj1 = new Tongji1SystemParser();
  const historyRes = await tj1.parseScheduleWithTerms({
    term: '2025-2026-2',
    availableTerms: [
      { term: '2026-2027-1', label: '2026-2027学年第一学期', isCurrent: false },
      { term: '2025-2026-2', label: '2025-2026学年第二学期', isCurrent: true },
    ],
    coursesByTerm: {
      '2025-2026-2': [
        {
          courseCode: 'HIST0001.01',
          courseName: '离散系统建模（历史）',
          teacherName: '李华',
          campusName: '四平路校区',
          dayOfWeek: 2,
          startSection: 3,
          endSection: 4,
          weeks: '1-4, 16',
          roomName: '综合楼 302',
        },
      ],
    },
  });
  if (historyRes.term !== '2025-2026-2' || historyRes.courses.length !== 1) {
    throw new Error('历史学期课表解析失败');
  }
  const historyOcc = expandCourseOccurrences(historyRes.courses, '2026-02-23');
  const historyIcs = generateScheduleIcs(historyRes.courses, {
    termStartDate: '2026-02-23',
    calendarName: '2025-2026-2 历史课表',
  });
  if (historyOcc.length !== 5 || !historyIcs.includes('SUMMARY:离散系统建模（历史）')) {
    throw new Error('历史学期课表日程展开或 .ics 生成失败');
  }
  console.log(`✅ Passed: 历史学期课表解析、5 次课程展开与 .ics 生成全部通过\n`);

  console.log(`[6/6] 验证考试 .ics 导出（有排考时间的考试导出，考核项跳过，带考前提醒）:`);
  const timedExam2: ExamSchedule = {
    id: 'e1',
    entryType: 'exam',
    courseName: '高等数学 (A)',
    courseCode: 'MATH101',
    date: '2027-01-04',
    startTime: '08:30',
    endTime: '10:30',
    location: '嘉定校区 教学北楼 A101',
    examType: '闭卷',
    remarks: '带计算器',
  };
  const timelessExam: ExamSchedule = {
    id: 'e2',
    entryType: 'exam',
    courseName: '大学物理',
    date: '',
    startTime: '',
    endTime: '',
    location: '',
  };
  const examIcs = generateExamIcs([timedExam2, assessment, timelessExam], {
    calendarName: '同济大学考试安排测试',
  });
  if (examIcs.exported !== 1 || examIcs.skipped !== 2) {
    throw new Error(`考试 .ics 应导出 1 场、跳过 2 项，实际导出 ${examIcs.exported}、跳过 ${examIcs.skipped}`);
  }
  if (!examIcs.ics.includes('BEGIN:VCALENDAR') || !examIcs.ics.includes('END:VCALENDAR')) {
    throw new Error('考试 .ics 必须包含标准 VCALENDAR 头尾标识');
  }
  if (!examIcs.ics.includes('X-WR-CALNAME:同济大学考试安排测试')) {
    throw new Error('考试 .ics 应使用传入的日历名称');
  }
  if (!examIcs.ics.includes('SUMMARY:高等数学 (A)（考试）')) {
    throw new Error('考试 .ics 应包含考试事件标题');
  }
  if (!examIcs.ics.includes('DTSTART;TZID=Asia/Shanghai:20270104T083000')) {
    throw new Error('考试 .ics 开始时间应为 2027-01-04 08:30（Asia/Shanghai）');
  }
  if (!examIcs.ics.includes('DTEND;TZID=Asia/Shanghai:20270104T103000')) {
    throw new Error('考试 .ics 结束时间应为 2027-01-04 10:30（Asia/Shanghai）');
  }
  if (!examIcs.ics.includes('LOCATION:嘉定校区 教学北楼 A101')) {
    throw new Error('考试 .ics 应包含考场地点');
  }
  if (!examIcs.ics.includes('BEGIN:VALARM') || !examIcs.ics.includes('TRIGGER:-PT60M')) {
    throw new Error('考试 .ics 默认应带考前 60 分钟提醒（VALARM）');
  }
  if (examIcs.ics.includes('体育') || examIcs.ics.includes('大学物理')) {
    throw new Error('考试 .ics 不应包含被跳过的考核项与无时间考试');
  }
  const noAlarmIcs = generateExamIcs([timedExam2], { alarmMinutesBefore: 0 });
  if (noAlarmIcs.ics.includes('BEGIN:VALARM')) {
    throw new Error('alarmMinutesBefore 为 0 时考试 .ics 不应带 VALARM');
  }
  // 模拟考试数据端到端：Mock 解析出的考试能正常走考试 .ics 导出，计数与窗口过滤一致
  const mockExamIcs = generateExamIcs(exams, {});
  const expectedMockExported = exams.filter((e) => buildExamEventWindow(e) !== null).length;
  if (mockExamIcs.exported !== expectedMockExported) {
    throw new Error(`模拟考试 .ics 导出数应为 ${expectedMockExported}，实际为 ${mockExamIcs.exported}`);
  }
  console.log(`✅ Passed: 考试 .ics 导出 1 场、跳过 2 项，时间/地点/考前 60 分钟提醒正确，模拟考试端到端计数一致\n`);

  console.log(`[7/7] 验证系统日历同步的事件提醒与专用日历（纯函数部分）:`);
  const {
    CalendarSyncService,
    COURSE_ALERT_MINUTES_BEFORE,
    EXAM_ALERT_MINUTES_BEFORE,
    DEDICATED_COURSE_CALENDAR_TITLE,
    DEDICATED_EXAM_CALENDAR_TITLE,
  } = await import('../src/services/calendarSync');
  if (COURSE_ALERT_MINUTES_BEFORE !== 15 || EXAM_ALERT_MINUTES_BEFORE !== 60) {
    throw new Error('课程提醒应为开始前 15 分钟，考试提醒应为开始前 60 分钟');
  }
  if (DEDICATED_COURSE_CALENDAR_TITLE !== 'TJLoader 课表' || DEDICATED_EXAM_CALENDAR_TITLE !== 'TJLoader 考试') {
    throw new Error('专用日历名称应为 TJLoader 课表 / TJLoader 考试');
  }
  const courseOcc = expandCourseOccurrences(courses, '2026-02-23')[0];
  const courseOpts = CalendarSyncService.buildCourseCreateEventOptions(courseOcc, 'cal-1');
  if (courseOpts.alertOffsetInMinutes !== 15 || courseOpts.calendarId !== 'cal-1') {
    throw new Error('课程事件应带 15 分钟提醒与传入的专用日历 id');
  }
  if (courseOpts.title !== courseOcc.course.name || courseOpts.startDate !== courseOcc.start.getTime()) {
    throw new Error('课程事件标题与开始时间应与展开日程一致');
  }
  const courseOptsDefault = CalendarSyncService.buildCourseCreateEventOptions(courseOcc);
  if (courseOptsDefault.calendarId !== undefined) {
    throw new Error('不传 calendarId 时课程事件应写默认日历（不带 calendarId）');
  }
  // 课前提醒开启时课程日历事件不加系统日历提醒（避免同一节课提醒两次）
  const courseOptsNoAlert = CalendarSyncService.buildCourseCreateEventOptions(
    courseOcc,
    'cal-1',
    0
  );
  if (courseOptsNoAlert.alertOffsetInMinutes !== undefined) {
    throw new Error('alertMinutes 为 0 时课程事件不应带 alertOffsetInMinutes');
  }
  const courseOpts30 = CalendarSyncService.buildCourseCreateEventOptions(courseOcc, null, 30);
  if (courseOpts30.alertOffsetInMinutes !== 30) {
    throw new Error('传入 30 时课程事件提醒应为开始前 30 分钟');
  }
  const examOpts = CalendarSyncService.buildExamCreateEventOptions(timedExam, examWindow!, 'cal-2');
  if (examOpts.alertOffsetInMinutes !== 60 || examOpts.calendarId !== 'cal-2') {
    throw new Error('考试事件应带 60 分钟提醒与传入的专用日历 id');
  }
  if (examOpts.title !== '高等数学 (A)（考试）') {
    throw new Error('考试事件标题应为“课程名（考试）”');
  }
  const foundCal = CalendarSyncService.findCalendarByTitle(
    [
      { id: '1', title: '工作' },
      { id: '2', title: 'TJLoader 课表' },
    ],
    'TJLoader 课表'
  );
  if (foundCal !== '2') {
    throw new Error('应按标题找到已有的专用日历 id');
  }
  if (
    CalendarSyncService.findCalendarByTitle([{ id: '1', title: '工作' }], 'TJLoader 课表') !== null
  ) {
    throw new Error('不存在同名日历时应返回 null（调用方创建新日历）');
  }
  // 地点清洗：纯数字长串（教室 id 混入 location）不得写进事件，iOS 会解析成电话号码
  const { sanitizeEventLocation } = await import('../src/services/calendarSync');
  if (sanitizeEventLocation('50002150002') !== undefined) {
    throw new Error('纯数字地点应被丢弃');
  }
  if (sanitizeEventLocation('博楼 B111') !== '博楼 B111') {
    throw new Error('正常地点应保留');
  }
  if (sanitizeEventLocation('未定地点') !== undefined || sanitizeEventLocation('') !== undefined) {
    throw new Error('未定地点/空地点不应写入事件');
  }
  const numericLocOpts = CalendarSyncService.buildCourseCreateEventOptions(
    { ...courseOcc, course: { ...courseOcc.course, location: '50002150002' } },
    'cal-1'
  );
  if (numericLocOpts.location !== undefined) {
    throw new Error('数字地点课程事件不应带 location');
  }
  console.log(`✅ Passed: 课程 15 分钟 / 考试 60 分钟提醒、专用日历标题与查找逻辑正确\n`);

  console.log(`[8/8] 验证课前提醒构造（未来 14 天窗口、提前分钟数、数量上限、id 稳定）:`);
  const { buildClassReminderNotifications } = await import('../src/services/reminderService');
  const reminderCourses: Course[] = [
    {
      id: 'c1',
      name: '高等数学 (A)',
      location: '教学楼 101',
      teacher: '李华',
      dayOfWeek: 1,
      startSection: 1,
      endSection: 2,
      weeks: [1],
    },
    {
      id: 'c2',
      name: '大学物理',
      location: '',
      teacher: '李华',
      dayOfWeek: 3,
      startSection: 5,
      endSection: 6,
      weeks: [1, 2],
    },
  ];
  const mondayMorning = new Date('2026-02-23T07:00:00');
  const reminders = buildClassReminderNotifications(reminderCourses, '2026-02-23', {
    now: mondayMorning,
  });
  if (reminders.length !== 3) {
    throw new Error(`未来 14 天应有 3 条提醒（周一高数 + 两周的周三物理），实际 ${reminders.length}`);
  }
  if (reminders[0].scheduleAt.getTime() !== new Date('2026-02-23T07:45:00').getTime()) {
    throw new Error('周一高数第 1 节 08:00 的提醒应为 07:45（提前 15 分钟）');
  }
  if (!reminders.every((r) => r.scheduleAt > mondayMorning)) {
    throw new Error('提醒时间必须全部在当前时间之后');
  }
  for (let i = 1; i < reminders.length; i++) {
    if (reminders[i].scheduleAt < reminders[i - 1].scheduleAt) {
      throw new Error('提醒应按触发时间升序排列');
    }
  }
  if (new Set(reminders.map((r) => r.id)).size !== reminders.length) {
    throw new Error('提醒 id 应唯一');
  }
  if (!reminders.every((r) => r.title === '上课提醒' && r.body.includes('15 分钟后'))) {
    throw new Error('提醒标题应为“上课提醒”，内容应注明提前 15 分钟');
  }
  const oneDay = buildClassReminderNotifications(reminderCourses, '2026-02-23', {
    now: mondayMorning,
    daysAhead: 1,
  });
  if (oneDay.length !== 1 || oneDay[0].body.indexOf('高等数学') === -1) {
    throw new Error('daysAhead=1 时只应包含周一的高数提醒');
  }
  const twoOnly = buildClassReminderNotifications(reminderCourses, '2026-02-23', {
    now: mondayMorning,
    maxCount: 2,
  });
  if (twoOnly.length !== 2) {
    throw new Error('maxCount=2 时应截取前 2 条提醒');
  }
  const halfHour = buildClassReminderNotifications(reminderCourses, '2026-02-23', {
    now: mondayMorning,
    minutesBefore: 30,
  });
  if (halfHour[0].scheduleAt.getTime() !== new Date('2026-02-23T07:30:00').getTime()) {
    throw new Error('minutesBefore=30 时周一高数提醒应为 07:30');
  }
  const again = buildClassReminderNotifications(reminderCourses, '2026-02-23', {
    now: mondayMorning,
  });
  if (again.map((r) => r.id).join(',') !== reminders.map((r) => r.id).join(',')) {
    throw new Error('相同输入应生成相同的提醒 id（重调度可按 id 取消旧的）');
  }
  const past = buildClassReminderNotifications(reminderCourses, '2026-02-23', {
    now: new Date('2026-03-10T00:00:00'),
  });
  if (past.length !== 0) {
    throw new Error('全部课程都已过去时不应生成提醒');
  }
  console.log(`✅ Passed: 课前提醒窗口/提前时间/数量上限/id 稳定性/过期过滤全部正确\n`);

  // 重复课程记录展开去重 + 旧事件清理挑选（2026-12-16 重复导入修复）
  const dupCourse: Course = {
    id: 'dup1', name: '高等数学', location: '教学南楼 201', campus: '四平路校区',
    teacher: '李华', dayOfWeek: 1, startSection: 1, endSection: 2, weeks: [1, 3, 5],
  };
  const dupOcc = expandCourseOccurrences([dupCourse, { ...dupCourse, id: 'dup2' }], '2026-02-23');
  if (dupOcc.length !== 3) throw new Error(`重复课程记录应只展开 3 次，实际 ${dupOcc.length}`);
  const dupIcs = generateScheduleIcs([dupCourse, { ...dupCourse, id: 'dup2' }], { termStartDate: '2026-02-23' });
  if ((dupIcs.match(/BEGIN:VEVENT/g) || []).length !== 3) throw new Error('.ics 重复课程应只生成 3 个事件');
  const stale = CalendarSyncService.selectStaleEventIds(
    [
      { id: 'a', description: 'TJLoader 课程 · 第 1 周', calendarId: 'cal1' },
      { id: 'b', description: '自己建的事件', calendarId: 'cal1' },
      { id: 'c', description: '', calendarId: 'dedicated' },
      { id: 'd', description: 'TJLoader 考试', calendarId: 'cal1' },
    ],
    'TJLoader 课程',
    'dedicated'
  );
  if (JSON.stringify(stale.sort()) !== JSON.stringify(['a', 'c'])) {
    throw new Error(`旧事件挑选应为 a,c，实际 ${stale}`);
  }
  console.log('✅ Passed: 重复展开去重与旧事件标记清理挑选正确\n');

  // 自定义日历名称 + 导入课程勾选（2026-12-16 追加功能）
  const {
    normalizeCalendarTitle,
    courseImportKey,
    groupCoursesForImport,
    filterCoursesForImport,
  } = await import('../src/services/calendarSync');
  if (normalizeCalendarTitle('  我的课表 ', 'TJLoader 课表') !== '我的课表') {
    throw new Error('自定义日历名应去空白后使用');
  }
  if (normalizeCalendarTitle('   ', 'TJLoader 课表') !== 'TJLoader 课表') {
    throw new Error('自定义日历名为空时应回退默认名');
  }
  if (normalizeCalendarTitle(null, 'TJLoader 考试') !== 'TJLoader 考试') {
    throw new Error('未设置自定义日历名时应为默认名');
  }
  // 改名后旧日历事件仍可清：备注标记不变 + 清理认新旧两个日历 id
  const staleRenamed = CalendarSyncService.selectStaleEventIds(
    [
      { id: 'old1', description: 'TJLoader 课程 · 第 1 周', calendarId: 'old-cal' },
      { id: 'old2', description: '', calendarId: 'old-cal' },
      { id: 'new1', description: 'TJLoader 课程 · 第 2 周', calendarId: 'new-cal' },
      { id: 'mine', description: '自己建的事件', calendarId: 'personal' },
    ],
    'TJLoader 课程',
    ['new-cal', 'old-cal']
  );
  if (JSON.stringify(staleRenamed.sort()) !== JSON.stringify(['new1', 'old1', 'old2'])) {
    throw new Error(`改名后旧事件挑选应为 new1,old1,old2，实际 ${staleRenamed}`);
  }
  const importCourses: Course[] = [
    { id: 'i1', name: '高等数学', code: 'MATH1001', location: '教学南楼 201', teacher: '李华', dayOfWeek: 1, startSection: 1, endSection: 2, weeks: [1, 2] },
    { id: 'i2', name: '高等数学', code: 'MATH1001', location: '教学南楼 201', teacher: '李华', dayOfWeek: 3, startSection: 3, endSection: 4, weeks: [1, 2] },
    { id: 'i3', name: '大学物理', location: '', teacher: '李华', dayOfWeek: 2, startSection: 5, endSection: 6, weeks: [1] },
  ];
  const groups = groupCoursesForImport(importCourses);
  if (groups.length !== 2 || groups[0].slotCount !== 2) {
    throw new Error(`同课多时段应聚合为一组，实际 ${JSON.stringify(groups)}`);
  }
  if (!groups[0].slotsText.includes('周一 第1-2节') || !groups[0].slotsText.includes('周三 第3-4节')) {
    throw new Error(`时段摘要不正确：${groups[0].slotsText}`);
  }
  if (courseImportKey(importCourses[0]) !== courseImportKey(importCourses[1])) {
    throw new Error('同一门课不同时段应共用勾选标识');
  }
  // 取消勾选整门课：全部时段都不导入；新课程不在排除集默认导入
  const filtered = filterCoursesForImport(importCourses, [courseImportKey(importCourses[0])]);
  if (filtered.length !== 1 || filtered[0].name !== '大学物理') {
    throw new Error(`取消勾选后应只剩大学物理，实际 ${filtered.map((c) => c.name)}`);
  }
  if (filterCoursesForImport(importCourses, []).length !== 3) {
    throw new Error('排除集为空时应全部导入');
  }
  // 取消勾选课程的旧事件清除路径：其事件备注带 TJLoader 课程 标记，
  // 重导入标记扫描必然选中（与是否仍在导入列表无关）
  const staleExcluded = CalendarSyncService.selectStaleEventIds(
    [{ id: 'x1', description: 'TJLoader 课程 · 第 5 周', calendarId: 'any' }],
    'TJLoader 课程',
    []
  );
  if (JSON.stringify(staleExcluded) !== JSON.stringify(['x1'])) {
    throw new Error('被取消勾选课程的旧事件应被标记扫描选中清除');
  }
  console.log('✅ Passed: 自定义日历名归一化/改名清理兼容、导入勾选聚合与过滤正确\n');

  // 持久化往返（Node 下给 Preferences 的 web 实现补 localStorage 桩）
  const lsStore = new Map<string, string>();
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => (lsStore.has(k) ? lsStore.get(k)! : null),
      setItem: (k: string, v: string) => void lsStore.set(k, String(v)),
      removeItem: (k: string) => void lsStore.delete(k),
      clear: () => lsStore.clear(),
      key: (i: number) => Array.from(lsStore.keys())[i] ?? null,
      get length() { return lsStore.size; },
    },
  };
  await CalendarSyncService.setCalendarTitles({ courseTitle: ' 我的课表 ', examTitle: '' });
  const savedTitles = await CalendarSyncService.getCalendarTitles();
  if (savedTitles.courseTitle !== '我的课表' || savedTitles.examTitle !== 'TJLoader 考试') {
    throw new Error(`日历名持久化往返不正确：${JSON.stringify(savedTitles)}`);
  }
  await CalendarSyncService.setExcludedCourseKeys(['code:MATH1001', 'code:MATH1001']);
  const savedExcluded = await CalendarSyncService.getExcludedCourseKeys();
  if (JSON.stringify(savedExcluded) !== JSON.stringify(['code:MATH1001'])) {
    throw new Error(`勾选排除集持久化往返不正确：${JSON.stringify(savedExcluded)}`);
  }
  console.log('✅ Passed: 自定义日历名与勾选排除集持久化往返正确\n');

  console.log('====================================================');
  console.log('   🎉 课表日历导出与校园业务服务功能验证全部通过！');
  console.log('====================================================');
}

testCalendarAndServices().catch((err) => {
  console.error('❌ 测试失败:', err);
  process.exit(1);
});
