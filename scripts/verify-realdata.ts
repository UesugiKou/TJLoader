import fs from 'node:fs';
import { Tongji1SystemParser } from '../src/parsers/tongji1';
import { generateScheduleIcs, TONGJI_MAX_SECTION } from '../src/utils/calendar';

const CAPTURE_FILE_PATH = '/tmp/real-data-capture.json';

interface SectionStats {
  passed: number;
  failed: number;
}

const sectionStats: Record<string, SectionStats> = {};

function check(section: string, condition: boolean, message: string): void {
  if (!sectionStats[section]) {
    sectionStats[section] = { passed: 0, failed: 0 };
  }
  if (condition) {
    sectionStats[section].passed++;
    console.log(`  ✅ [${section}] ${message}`);
  } else {
    sectionStats[section].failed++;
    console.error(`  ❌ [${section}] ${message}`);
  }
}

async function runRealDataVerification() {
  console.log('====================================================');
  console.log('   🧪 1.tongji.edu.cn 真实采集数据结构验证 (运行时读取)');
  console.log('====================================================\n');

  if (!fs.existsSync(CAPTURE_FILE_PATH)) {
    console.error(`❌ 找不到采集文件: ${CAPTURE_FILE_PATH}`);
    process.exit(1);
  }

  const rawText = fs.readFileSync(CAPTURE_FILE_PATH, 'utf8');
  const capture = JSON.parse(rawText);
  const parser = new Tongji1SystemParser();

  // 1. 课表 weekGrid 验证
  console.log('--- 1. 课表 weekGrid 解析验证 ---');
  const courses = await parser.parseSchedule(capture.timetable);
  check('weekGrid', Array.isArray(courses), 'parseSchedule 返回数组');
  check('weekGrid', courses.length === 28, `解析出 28 条排课记录 (实际: ${courses.length})`);
  check(
    'weekGrid',
    courses.every((c) => c.dayOfWeek >= 1 && c.dayOfWeek <= 5),
    '所有 weekGrid 记录 weekday 落在星期一至星期五 (1..5)'
  );
  check(
    'weekGrid',
    courses.every(
      (c) =>
        c.startSection >= 1 &&
        c.endSection <= TONGJI_MAX_SECTION &&
        c.startSection <= c.endSection
    ),
    `所有节次均在 1-${TONGJI_MAX_SECTION} 节范围内`
  );
  check(
    'weekGrid',
    courses.every((c) => Array.isArray(c.weeks) && c.weeks.length > 0 && Boolean(c.startTime) && Boolean(c.endTime)),
    '所有排课记录均有非空周次列表与作息起止时间'
  );

  // 检验 5 种 weekRange 语法解析结果与原始数据一致（不硬编码真实课程内容）
  const evenCourseIdx = (capture.timetable.weekGrid as any[]).findIndex((r) =>
    String(r.weekRange).includes('双')
  );
  check(
    'weekGrid',
    evenCourseIdx >= 0 &&
      courses[evenCourseIdx].weeks.length === 8 &&
      courses[evenCourseIdx].weeks.every((w) => w % 2 === 0),
    '双周格式 [a-b双] 解析正确'
  );

  const mixedIdx = (capture.timetable.weekGrid as any[]).findIndex((r) =>
    /\[\d+-\d+,\s*\d+\]/.test(String(r.weekRange))
  );
  check(
    'weekGrid',
    mixedIdx >= 0 && courses[mixedIdx].weeks.length === 5 && courses[mixedIdx].weeks.includes(16),
    '混合周次格式 [a-b,c] 解析正确'
  );

  const discreteIdx = (capture.timetable.weekGrid as any[]).findIndex((r) =>
    /^\[\d+(?:,\s*\d+){3,}\]$/.test(String(r.weekRange))
  );
  check(
    'weekGrid',
    discreteIdx >= 0 &&
      courses[discreteIdx].weeks.length === 5 &&
      courses[discreteIdx].weeks.every((w) => w % 2 === 1),
    '离散单周列表 [1,3,5,7,9] 解析正确'
  );

  const singleIdx = (capture.timetable.weekGrid as any[]).findIndex((r) =>
    /^\[\d+\]$/.test(String(r.weekRange))
  );
  check(
    'weekGrid',
    singleIdx >= 0 && courses[singleIdx].weeks.length === 1,
    '单周格式 [N] 解析正确'
  );

  const ics = generateScheduleIcs(courses, { termStartDate: '2026-09-07' });
  check(
    'weekGrid',
    ics.includes('BEGIN:VCALENDAR') && ics.includes('BEGIN:VEVENT'),
    '课表解析结果可正常生成 RFC 5545 .ics 日历'
  );

  // 2. 课表 selectedCourses 验证
  console.log('\n--- 2. 课表 selectedCourses 解析验证 ---');
  const selectedCourses = parser.parseSelectedCourses(capture.timetable);
  check('selectedCourses', selectedCourses.length === 9, `解析出 9 门已选课程 (实际: ${selectedCourses.length})`);
  check(
    'selectedCourses',
    selectedCourses.every(
      (s) =>
        Boolean(s.courseNumber) &&
        Boolean(s.courseName) &&
        s.timeSlots.length > 0 &&
        s.timeSlots.every(
          (slot) =>
            slot.dayOfWeek >= 1 &&
            slot.dayOfWeek <= 5 &&
            slot.startSection >= 1 &&
            slot.endSection <= TONGJI_MAX_SECTION &&
            slot.weeks.length > 0
        )
    ),
    '每门已选课程的多段 time 字符串均完整解析（含括号内逗号保留）'
  );
  const totalSelectedSlots = selectedCourses.reduce((sum, s) => sum + s.timeSlots.length, 0);
  check(
    'selectedCourses',
    totalSelectedSlots === 28,
    `已选课程分段总时间槽数为 28（与 weekGrid 行数一致，实际: ${totalSelectedSlots}）`
  );

  // 3. 成绩验证
  console.log('\n--- 3. 成绩 summary + termGroups 解析验证 ---');
  const grades = await parser.parseGrades(capture.grades);
  const gradesSummary = parser.parseGradesSummary(capture.grades);
  const distinctTerms = new Set(grades.map((g) => g.term));
  check('grades', grades.length === 57, `解析出 57 条成绩记录 (实际: ${grades.length})`);
  check('grades', distinctTerms.size === 4, `包含 4 个归一化后的学期 (实际: ${distinctTerms.size})`);
  check(
    'grades',
    gradesSummary.termSummaries.length === 4 &&
      gradesSummary.termSummaries.every((t) => t.termGPA > 0 && t.courseCount > 0),
    '4 个学期分组均有非零 termGPA 与课程计数'
  );
  check(
    'grades',
    Boolean(gradesSummary.overall) &&
      gradesSummary.overall!.gpa > 0 &&
      gradesSummary.overall!.earnedCredits > 0 &&
      (gradesSummary.overall!.failedCredits ?? 0) >= 0 &&
      (gradesSummary.overall!.failedCourseCount ?? 0) >= 0 &&
      gradesSummary.overall!.courseCount === 57,
    '成绩总汇总 4 项指标及总门数 (57) 解析正确'
  );
  check(
    'grades',
    grades.some((g) => g.isPassed === false) && grades.some((g) => g.isPassed === true),
    '同时正确识别通过(是)与未通过(否)状态'
  );
  check(
    'grades',
    grades.every((g) => typeof g.point === 'number' && g.point > 0),
    '所有成绩记录保留了原始绩点数值'
  );

  // 4. 考试与非考试考核项验证
  console.log('\n--- 4. 考试日程与考核项解析验证 ---');
  const exams = await parser.parseExams(capture.exams);
  const timedExams = exams.filter((e) => e.entryType === 'exam');
  const assessmentItems = exams.filter((e) => e.entryType === 'assessment');
  check('exams', exams.length === 9, `解析出 9 条记录 (实际: ${exams.length})`);
  check('exams', timedExams.length === 6, `其中 6 条为有时间地点的考试 (实际: ${timedExams.length})`);
  check('exams', assessmentItems.length === 3, `其中 3 条为非考试考核项 (实际: ${assessmentItems.length})`);
  check(
    'exams',
    timedExams.every(
      (e) =>
        /^\d{4}-\d{2}-\d{2}$/.test(e.date) &&
        typeof e.week === 'number' &&
        e.week > 0 &&
        typeof e.dayOfWeek === 'number' &&
        e.dayOfWeek >= 1 &&
        e.dayOfWeek <= 7 &&
        /^\d{2}:\d{2}$/.test(e.startTime) &&
        /^\d{2}:\d{2}$/.test(e.endTime) &&
        Boolean(e.location)
    ),
    '6 条考试均成功拆分日期/周次/星期/起止时间并保留考场地点'
  );
  check(
    'exams',
    assessmentItems.every(
      (e) =>
        e.date === '' &&
        e.startTime === '' &&
        e.endTime === '' &&
        e.location === '' &&
        Boolean(e.remarks) &&
        e.deferExamButtonEnabled === false
    ),
    '3 条考核项无虚构时间地点，且保留 remarks 与 deferExamButtonEnabled=false'
  );
  check(
    'exams',
    exams.every((e) => e.seatNumber === undefined),
    '所有 9 条记录均未解析或编造 seatNumber'
  );

  // 5. 教室使用情况报表验证
  console.log('\n--- 5. 教室使用情况报表解析验证 ---');
  const classrooms = await parser.parseClassrooms(capture.classroomUsageReport);
  check(
    'classroomUsageReport',
    classrooms.length === 20,
    `解析出第 1 页 20 条教室行 (实际: ${classrooms.length})`
  );
  check(
    'classroomUsageReport',
    classrooms.every((r) => r.meaningUnverified === false),
    '所有教室行均标注 meaningUnverified=false（橙色=已占用，用户 2026-11-25 确认）'
  );
  check(
    'classroomUsageReport',
    classrooms.every(
      (r) =>
        Array.isArray(r.highlightedSections) &&
        r.highlightedSections.length > 0 &&
        r.highlightedSections.every((s) => s >= 1 && s <= TONGJI_MAX_SECTION)
    ),
    '所有教室行均提取到 1-11 节范围内的 highlightedSections（已占用节次）'
  );
  check(
    'classroomUsageReport',
    classrooms.every(
      (r) =>
        r.availableSections.length + (r.highlightedSections?.length ?? 0) === TONGJI_MAX_SECTION &&
        r.availableSections.every((s) => !(r.highlightedSections ?? []).includes(s)) &&
        r.isAvailable === r.availableSections.length > 0
    ),
    '空闲节次 = 1-11 节中除橙色高亮（已占用）外的节次，isAvailable 与空闲节次一致'
  );
  check(
    'classroomUsageReport',
    classrooms.every((r) => r.pageTotal === 374),
    '正确记录分页总数 pageTotal=374'
  );

  // 汇总报告
  console.log('\n====================================================');
  console.log('   📊 分段验证计数汇总');
  console.log('====================================================');
  let totalPassed = 0;
  let totalFailed = 0;
  for (const [section, stats] of Object.entries(sectionStats)) {
    totalPassed += stats.passed;
    totalFailed += stats.failed;
    console.log(`  - ${section}: 通过 ${stats.passed} / 失败 ${stats.failed}`);
  }
  console.log(`\n总计: 通过 ${totalPassed} / 失败 ${totalFailed}`);

  if (totalFailed > 0) {
    process.exit(1);
  }
}

runRealDataVerification().catch((err) => {
  console.error('❌ 验证脚本执行异常:', err);
  process.exit(1);
});
