/**
 * 功能大批第二批验证（2026-12-21）：选课只读解析、全校课表筛选、
 * 培养方案进度、劳动学时封顶、班车下一班与转录抽查。
 * 用法：npm run test:batch2
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  parseRounds,
  parseSelectedCourses,
  parseTeachClasses,
  parseArrangementRow,
  filterArrangements,
  computeSchemeProgress,
  countedLabourTotal,
  parseLabourResult,
} from '../src/services/academic';
import { SHUTTLE_LINES, nextBus, todayTimes, shuttleMode } from '../src/services/shuttle';
import { resolveSelectedTermLabel } from '../src/utils/termOptions';

let passed = 0;
function check(name: string, cond: boolean) {
  if (!cond) throw new Error(`断言失败：${name}`);
  passed += 1;
  console.log(`  ✅ ${name}`);
}
const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

const rounds = parseRounds({
  data: [
    {
      id: 5638,
      name: '第一轮',
      calendarId: 123,
      calendarName: '2026-2027-2',
      openFlag: 1,
      beginTime: '2026-12-21 09:00',
      endTime: '2026-12-22 13:30',
    },
  ],
});
check('轮次解析', rounds.length === 1 && rounds[0].open && rounds[0].calendarId === '123');

const selected = parseSelectedCourses({
  selectedCourses: [
    { course: { courseCode: '190206', courseName: '电动化动力系统技术', credits: 2 }, labelName: '专业选修课' },
  ],
});
check('已选解析', selected[0].courseCode === '190206' && selected[0].credits === 2);
check('已选为空', parseSelectedCourses({ selectedCourses: [] }).length === 0);

const classes = parseTeachClasses({
  data: [
    {
      teachClassId: '19020601',
      teachClassCode: '19020601',
      teacherName: '李华',
      maxNumber: 30,
      currentNumber: 17,
      times: [{ dayOfWeek: 1, timeStart: '13:30', timeEnd: '15:05' }],
      campus: '嘉定校区',
    },
  ],
});
check('教学班余量', classes[0].remaining === 13 && classes[0].timeText.includes('周一'));

const rows = [
  parseArrangementRow({
    newCourseCode: '080310',
    courseName: '太阳能材料与技术',
    credits: 2,
    faculty: '材料科学与工程学院',
    campus: '嘉定校区',
    teacherName: '李华',
    maxNumber: 60,
    currentNumber: 40,
    timeAndRoom: '星期三1-2节 [1-16] 博楼 B110',
  }),
  parseArrangementRow({
    newCourseCode: '000001',
    courseName: '高等数学',
    teacherName: '王五',
    timeAndRoom: '星期五5-7节 [1-16] 彰武北大楼 301',
  }),
];
check('全校课表关键词筛选', filterArrangements(rows, { keyword: '太阳能' }).length === 1);
check('全校课表教师筛选', filterArrangements(rows, { teacher: '王五' })[0].courseName === '高等数学');
check('全校课表星期筛选', filterArrangements(rows, { weekday: 3 }).length === 1);
check('全校课表节次筛选', filterArrangements(rows, { section: 6 }).length === 1);
check('全校课表节次不命中', filterArrangements(rows, { section: 3 }).length === 0);

const progress = computeSchemeProgress(
  [
    { labelName: '专业选修课', course: { courseCode: '190206', credits: 2 } },
    { labelName: '专业选修课', course: { courseCode: '080310', credits: 2 } },
    { labelName: '专业必修', course: { courseCode: '000002', credits: 3 } },
  ],
  new Set(['190206', '000002']),
);
check(
  '培养方案进度',
  progress.find((p) => p.label === '专业选修课')?.earnedCredits === 2 &&
    progress.find((p) => p.label === '专业必修')?.requiredCredits === 3,
);

check('劳动学时封顶折算满', countedLabourTotal(18, 20, true) === 32);
check('劳动学时未满', countedLabourTotal(4, 8, false) === 12);
// queryFinalResult 分页响应：按 studentId 找本人行（旧实现把分页对象当单行显示 0）
const labourParsed = parseLabourResult(
  { data: { total_: 1, list: [{ studentId: '0000000', theoryScore: 100, necessaryHour: 8, electiveHour: 20, finalResult: '优' }] } },
  '0000000',
);
check('劳动学时分页解析 32/32 优', labourParsed.countedTotal === 32 && labourParsed.finalResult === '优' && labourParsed.theoryScore === 100);
check('劳动学时非本人行不取', parseLabourResult({ data: { list: [{ studentId: '9999999', necessaryHour: 8 }] } }, '0000000').countedTotal === 0);
// 学期行标签生成
check('学期标签归一化', resolveSelectedTermLabel({ term: '2026-2027-1', label: '' }) === '2026-2027 第1学期');
check('学期标签 cal- 键按起始日推导', resolveSelectedTermLabel({ term: 'cal-122', label: '' }, '2026-09-14') === '2026-2027 第1学期');
check('学期标签无选项按起始日推导', resolveSelectedTermLabel(undefined, '2027-02-22') === '2026-2027 第2学期');

/* 班车转录抽查（对照 VER 15.6 图片） */
const line = (id: string) => SHUTTLE_LINES.find((l) => l.id === id)!;
check('DZ1 学校出发首末班', line('dz1').directions[0].schedules[0].times.join(',') === '6:50,8:10,9:50,16:10,17:35,19:10');
check('北安封浜返回末班 22:00', line('beian').directions[1].schedules[0].times.at(-1) === '22:00');
const bus822 = line('822').directions[0];
check('822 工作日首班 5:05', bus822.schedules[0].times[0] === '5:05');
check('822 双休日末班 20:48', bus822.schedules[1].times.at(-1) === '20:48');
check('汽车城 16:00 标仅周五', line('autocity').directions[0].timeTags?.['16:00'] === '仅周五');
check('周一汽车城无 16:00', !todayTimes(line('autocity').directions[0], new Date('2026-12-21T07:00:00')).includes('16:00'));
check('周五汽车城有 16:00', todayTimes(line('autocity').directions[0], new Date('2026-12-25T07:00:00')).includes('16:00'));
check('周日定班车无仅周六班次', !todayTimes(line('dingban').directions[0], new Date('2026-12-27T07:00:00')).includes('15:30'));
check('周六定班车有仅周六班次', todayTimes(line('dingban').directions[0], new Date('2026-12-26T07:00:00')).includes('15:30'));
check('教师班车内环标签', line('teacher-siping').directions[0].timeTags?.['17:20'] === '内环');
check('班车备注无颜色指代', !SHUTTLE_LINES.some((l) => /黑色班次|蓝色|红色/.test(l.note)));
check('112 安亭返回首班 5:38', line('112').directions[2].schedules[0].times[0] === '5:38');
check('132 双休学校末班 20:23', line('132').directions[0].schedules[1].times.at(-1) === '20:23');
check('定班车分组名', line('dingban').group === '定班车');
check('班车方式分类', shuttleMode(line('dingban')) === '定班车' && shuttleMode(line('teacher-siping')) === '教师班车' && shuttleMode(line('dz1')) === '公交短驳');
check('大润发黄渡线已删除', !SHUTTLE_LINES.some((l) => l.id === 'rtmart' || l.name.includes('大润发')));
check('定班车工作日嘉定三班', line('dingban').directions[0].schedules[0].times.join(',') === '6:30,12:15,16:30');
check('教师班车四平双休嘉定 16:30', line('teacher-siping').directions[0].schedules[1].times.join(',') === '16:30');
check('教师班车沪西工作日返回含 6:50', line('teacher-huxi').directions[1].schedules[0].times.includes('6:50'));

// 2026-12-21 是周一
const monday = new Date('2026-12-21T07:00:00');
check('周一 DZ1 下一班 8:10', nextBus(line('dz1').directions[0], monday)?.time === '8:10');
check('周一 DZ1 倒计时 70 分钟', nextBus(line('dz1').directions[0], monday)?.minutesLeft === 70);
const lateNight = new Date('2026-12-21T23:00:00');
const nb = nextBus(line('dz1').directions[0], lateNight);
check('深夜下一班为次日首班', nb?.nextDay === true && nb?.time === '6:50');
// 双休日 822 用双休表
check(
  '周六 822 双休表首班后',
  nextBus(bus822, new Date('2026-12-26T05:10:00'))?.time === '5:36',
);

/* 接线与红线 */
const academic = read('src/services/academic.ts');
check('选课不实现提交', !academic.includes("student/elect'") && !academic.includes('withdrawClassList'));
const campus = read('src/views/CampusServicesView.vue');
check('校园服务教务入口', campus.includes('showAcademic'));
check('校园服务班车入口', campus.includes('showShuttle'));
check('校园服务单页折叠结构', campus.includes('应用内功能') && campus.includes('网址导航') && campus.includes('服务导航') && !campus.includes('handleSectionChange'));
check('服务导航分段不溢出', campus.includes('width: calc(100% - 32px)') && campus.includes('.catalog-segment ion-segment-button'));
check('服务条目描述不裁切', campus.includes('--min-height: auto') && campus.includes('text-overflow: clip'));
check('教务查询无全校课表页签', !read('src/components/campus/AcademicModal.vue').includes('全校课表'));
check('设置缓存无全校课表行', !read('src/services/dataCache.ts').includes('全校课表'));
const shuttleModal = read('src/components/campus/ShuttleModal.vue');
check('班车公众号提示可关闭', shuttleModal.includes('不再提示') && shuttleModal.includes('baoziyue-qr'));
check('班车原文链接', shuttleModal.includes('mp.weixin.qq.com/s/DmQemIbf995hr13fmhIlnQ'));
const links = read('src/services/campusLinks.ts');
check('zzfw 深链修正', links.includes('wec-self-print-app-console/mobile.html'));

check('课表页班车/日程/周次为页内弹层（sheet）',
  read('src/views/ScheduleView.vue').includes('sheet @dismiss="onShuttleDismiss"') &&
  shuttleModal.includes('sheet?: boolean') &&
  read('src/components/schedule/CustomEventEditorModal.vue').includes(':initial-breakpoint="0.92"') &&
  read('src/views/ScheduleView.vue').includes('class="week-picker-modal"'));
check('校园服务班车入口保持整页', !campus.includes('sheet @dismiss'));

check('专业排名已从应用移除',
  !read('src/components/campus/AcademicModal.vue').includes('专业排名') &&
  !read('src/views/GradesView.vue').includes('专业排名'));
check('培养方案 PDF 下载接线',
  read('src/services/academic.ts').includes('exportCultureSchemePdf') &&
  read('src/components/campus/AcademicModal.vue').includes('下载培养方案 PDF'));
check('校历卡片组件与位置偏好',
  read('src/views/CampusServicesView.vue').includes("placement === 'services'") &&
  read('src/views/ScheduleView.vue').includes("placement === 'schedule'") &&
  read('src/services/schoolCalendar.ts').includes('normalizeCalendarCardPrefs'));

console.log(`\nbatch2 全部 ${passed} 条断言通过`);
