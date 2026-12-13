import { BaseCampusParser } from './base';
import type { Course, Grade, ExamSchedule, EmptyClassroom } from '@/types/campus';

/**
 * 本地 Mock 校园解析器 (MockCampusParser)
 * 供开发、调试阶段以及离线模式下无缝使用。
 *
 * 1. 若传入特定格式的 rawData (JSON)，则解析该数据；
 * 2. 若传入空或缺省数据，则自动返回精心构造的同济大学场景数据集。
 */
export class MockCampusParser extends BaseCampusParser {
  readonly id = 'mock-parser';
  readonly name = '本地 Mock 解析器 (同济大学场景)';
  readonly version = '1.0.0';
  override readonly description = '内置同济大学课表、各学期成绩单、排考日程与空余自习室的端侧模拟解析器。';

  /**
   * 解析课表数据
   */
  async parseSchedule(rawData?: string | object): Promise<Course[]> {
    if (rawData) {
      const parsed = this.safeJsonParse<any>(rawData);
      if (parsed) {
        const rawList = Array.isArray(parsed) ? parsed : (parsed.courses || parsed.data || parsed.schedule);
        if (Array.isArray(rawList) && rawList.length > 0) {
          return rawList.map((item, idx) => {
            const location = this.cleanText(item.location || item.classroom || '未定地点');
            const campus = item.campus || (location.includes('嘉定') ? '嘉定校区' : '四平路校区');
            return {
              id: item.id || `mock-course-${idx + 1}`,
              name: this.cleanText(item.name || item.courseName || '未命名课程'),
              code: item.code || item.courseCode || `TJ${1000 + idx}`,
              location,
              campus,
              teacher: this.cleanText(item.teacher || item.teacherName || '任课教师'),
              dayOfWeek: Number(item.dayOfWeek || item.day || 1),
              startSection: Number(item.startSection || 1),
              endSection: Number(item.endSection || (item.startSection ? item.startSection + 1 : 2)),
              weeks: Array.isArray(item.weeks) ? item.weeks : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
              credits: item.credits ? Number(item.credits) : 3.0,
              category: item.category || item.type || '专业课',
              color: item.color || this.generateCourseColor(item.name || `C${idx}`),
              remark: item.remark,
              startTime: item.startTime,
              endTime: item.endTime,
            };
          });
        }
      }
    }

    // 默认高拟真同济课表数据
    return [
      {
        id: 'c-tj-1',
        name: '高等数学 (A)',
        code: 'MATH10001.01',
        location: '四平校区 教学南楼 201',
        campus: '四平路校区',
        teacher: '张教授',
        dayOfWeek: 1,
        startSection: 1,
        endSection: 2,
        weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
        credits: 5.0,
        category: '公共必修',
        color: '#005bac',
        startTime: '08:00',
        endTime: '09:35',
        remark: '同济经典高数课程',
      },
      {
        id: 'c-tj-2',
        name: '大学物理实验 (一)',
        code: 'PHYS10005.03',
        location: '四平校区 物理馆 305',
        campus: '四平路校区',
        teacher: '李老师',
        dayOfWeek: 2,
        startSection: 3,
        endSection: 4,
        weeks: [1, 2, 3, 4, 5, 6, 7, 8],
        credits: 2.5,
        category: '专业必修',
        color: '#2dd36f',
        startTime: '09:55',
        endTime: '11:30',
        remark: '请佩戴实验手套',
      },
      {
        id: 'c-tj-3',
        name: '软件工程导论',
        code: 'SE10002.01',
        location: '嘉定校区 济事楼 102',
        campus: '嘉定校区',
        teacher: '王副教授',
        dayOfWeek: 3,
        startSection: 5,
        endSection: 7,
        weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
        credits: 3.5,
        category: '专业核心',
        color: '#5260ff',
        startTime: '13:30',
        endTime: '15:55',
        remark: '大作业团队协作',
      },
      {
        id: 'c-tj-4',
        name: '操作系统原理与设计',
        code: 'CS20004.02',
        location: '嘉定校区 智信馆 308',
        campus: '嘉定校区',
        teacher: '陈教授',
        dayOfWeek: 4,
        startSection: 1,
        endSection: 2,
        weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
        credits: 4.0,
        category: '专业必修',
        color: '#ff8b3d',
        startTime: '08:00',
        endTime: '09:35',
      },
      {
        id: 'c-tj-5',
        name: '体育 (IV) - 羽毛球',
        code: 'PE10004.12',
        location: '嘉定校区 体育馆 二楼羽毛球馆',
        campus: '嘉定校区',
        teacher: '赵教练',
        dayOfWeek: 4,
        startSection: 7,
        endSection: 8,
        weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
        credits: 1.0,
        category: '通识必修',
        color: '#0cd1e8',
        startTime: '15:10',
        endTime: '16:45',
      },
      {
        id: 'c-tj-6',
        name: '人工智能基础与实战',
        code: 'AI30001.01',
        location: '四平校区 综合楼 402',
        campus: '四平路校区',
        teacher: '林博导',
        dayOfWeek: 5,
        startSection: 3,
        endSection: 4,
        weeks: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
        credits: 3.0,
        category: '专业前沿选修',
        color: '#7044ff',
        startTime: '09:55',
        endTime: '11:30',
      },
    ];
  }

  /**
   * 解析成绩数据
   */
  async parseGrades(rawData?: string | object): Promise<Grade[]> {
    if (rawData) {
      const parsed = this.safeJsonParse<any>(rawData);
      if (parsed) {
        const rawList = Array.isArray(parsed) ? parsed : (parsed.grades || parsed.data || parsed.list);
        if (Array.isArray(rawList) && rawList.length > 0) {
          return rawList.map((item, idx) => ({
            id: item.id || `grade-${idx + 1}`,
            name: this.cleanText(item.name || item.courseName || '未知课程'),
            code: item.code || item.courseCode,
            credits: Number(item.credits || item.credit || 1.0),
            score: item.score ?? 0,
            point: Number(item.point || item.gradePoint || 0),
            term: item.term || item.semester || '2025-2026-1',
            type: item.type || item.category || '专业课',
            examType: item.examType || '正常考试',
            isPassed: item.isPassed ?? (Number(item.point || 0) > 0),
            gradeLevel: item.gradeLevel,
          }));
        }
      }
    }

    // 默认高拟真同济多学期成绩单
    return [
      // 2025-2026-1 学期
      { id: 'g-101', name: '离散数学', code: 'CS10001', credits: 4.0, score: 94, point: 4.4, term: '2025-2026-1', type: '专业必修', examType: '正常考试', isPassed: true },
      { id: 'g-102', name: '面向对象程序设计 (C++)', code: 'SE10001', credits: 3.5, score: 91, point: 4.1, term: '2025-2026-1', type: '专业必修', examType: '正常考试', isPassed: true },
      { id: 'g-103', name: '大学英语 (四)', code: 'EN10004', credits: 2.0, score: 88, point: 3.8, term: '2025-2026-1', type: '通识公共', examType: '正常考试', isPassed: true },
      { id: 'g-104', name: '中国近现代史纲要', code: 'POLI10002', credits: 3.0, score: 86, point: 3.6, term: '2025-2026-1', type: '思想政治', examType: '正常考试', isPassed: true },
      { id: 'g-105', name: '计算机系统基础', code: 'CS10002', credits: 4.0, score: 92, point: 4.2, term: '2025-2026-1', type: '专业核心', examType: '正常考试', isPassed: true },

      // 2024-2025-2 学期
      { id: 'g-201', name: '高等数学 (下)', code: 'MATH10002', credits: 5.0, score: 96, point: 4.6, term: '2024-2025-2', type: '公共必修', examType: '正常考试', isPassed: true },
      { id: 'g-202', name: '大学物理 (A)', code: 'PHYS10001', credits: 4.0, score: 89, point: 3.9, term: '2024-2025-2', type: '公共必修', examType: '正常考试', isPassed: true },
      { id: 'g-203', name: '数据结构与算法', code: 'CS20001', credits: 4.5, score: 95, point: 4.5, term: '2024-2025-2', type: '专业必修', examType: '正常考试', isPassed: true },
      { id: 'g-204', name: '线性代数', code: 'MATH10003', credits: 3.0, score: 87, point: 3.7, term: '2024-2025-2', type: '公共必修', examType: '正常考试', isPassed: true },

      // 2024-2025-1 学期
      { id: 'g-301', name: '高等数学 (上)', code: 'MATH10001', credits: 5.0, score: 90, point: 4.0, term: '2024-2025-1', type: '公共必修', examType: '正常考试', isPassed: true },
      { id: 'g-302', name: '计算机导论', code: 'CS10000', credits: 2.0, score: 93, point: 4.3, term: '2024-2025-1', type: '专业必修', examType: '正常考试', isPassed: true },
      { id: 'g-303', name: '思想道德与法治', code: 'POLI10001', credits: 3.0, score: 85, point: 3.5, term: '2024-2025-1', type: '思想政治', examType: '正常考试', isPassed: true },
      { id: 'g-304', name: '大学英语 (三)', code: 'EN10003', credits: 2.0, score: 84, point: 3.4, term: '2024-2025-1', type: '通识公共', examType: '正常考试', isPassed: true },
    ];
  }

  /**
   * 解析考试日程数据
   */
  override async parseExams(rawData?: string | object): Promise<ExamSchedule[]> {
    if (rawData) {
      const parsed = this.safeJsonParse<any>(rawData);
      if (parsed) {
        const rawList = Array.isArray(parsed) ? parsed : (parsed.exams || parsed.data);
        if (Array.isArray(rawList) && rawList.length > 0) {
          return rawList.map((item, idx) => ({
            id: item.id || `exam-${idx + 1}`,
            courseName: this.cleanText(item.courseName || item.name || '考试科目'),
            courseCode: item.courseCode || item.code,
            date: item.date || '2025-01-10',
            startTime: item.startTime || '08:30',
            endTime: item.endTime || '10:30',
            location: this.cleanText(item.location || item.classroom || '待定考场'),
            seatNumber: item.seatNumber ? String(item.seatNumber) : undefined,
            examType: item.examType || '闭卷笔试',
            status: item.status || 'upcoming',
          }));
        }
      }
    }

    return [
      {
        id: 'exam-1',
        courseName: '软件工程导论 (期末)',
        courseCode: 'SE10002.01',
        date: '2025-01-12',
        startTime: '08:30',
        endTime: '10:30',
        location: '嘉定校区 济事楼 101',
        seatNumber: '28',
        examType: '闭卷考试 (携带签字笔与黑色水笔)',
        status: 'upcoming',
      },
      {
        id: 'exam-2',
        courseName: '操作系统原理与设计 (期末)',
        courseCode: 'CS20004.02',
        date: '2025-01-15',
        startTime: '13:30',
        endTime: '15:30',
        location: '嘉定校区 智信馆 205',
        seatNumber: '15',
        examType: '闭卷考试',
        status: 'upcoming',
      },
      {
        id: 'exam-3',
        courseName: '高等数学 (A) 期中模拟',
        courseCode: 'MATH10001.01',
        date: '2024-11-08',
        startTime: '18:00',
        endTime: '20:00',
        location: '四平校区 教学南楼 201',
        seatNumber: '42',
        examType: '阶段测试',
        status: 'finished',
      },
    ];
  }

  /**
   * 解析空闲自习教室数据
   */
  override async parseClassrooms(rawData?: string | object): Promise<EmptyClassroom[]> {
    if (rawData) {
      const parsed = this.safeJsonParse<any>(rawData);
      if (parsed) {
        const rawList = Array.isArray(parsed) ? parsed : (parsed.classrooms || parsed.data);
        if (Array.isArray(rawList) && rawList.length > 0) {
          return rawList.map((item, idx) => ({
            id: item.id || `room-${idx + 1}`,
            campus: item.campus || '四平路校区',
            building: item.building || '教学楼',
            roomName: item.roomName || `${item.building || ''} ${idx + 101}`,
            capacity: item.capacity ? Number(item.capacity) : 100,
            availableSections: Array.isArray(item.availableSections) ? item.availableSections : [1, 2, 3, 4],
            highlightedSections: Array.isArray(item.highlightedSections)
              ? item.highlightedSections
              : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].filter(
                  (s) =>
                    !(Array.isArray(item.availableSections) ? item.availableSections : [1, 2, 3, 4]).includes(s)
                ),
            isAvailable: item.isAvailable ?? true,
            date: item.date,
            dayOfWeek: item.dayOfWeek,
          }));
        }
      }
    }

    return [
      {
        id: 'room-sp-101',
        campus: '四平路校区',
        building: '教学南楼',
        roomName: '南 101',
        capacity: 120,
        availableSections: [1, 2, 5, 6, 7, 8, 9, 10],
        highlightedSections: [3, 4, 11],
        isAvailable: true,
      },
      {
        id: 'room-sp-205',
        campus: '四平路校区',
        building: '综合楼',
        roomName: '综 205',
        capacity: 80,
        availableSections: [3, 4, 7, 8, 11],
        highlightedSections: [1, 2, 5, 6, 9, 10],
        isAvailable: true,
      },
      {
        id: 'room-jd-102',
        campus: '嘉定校区',
        building: '济事楼',
        roomName: '济事 102',
        capacity: 150,
        availableSections: [1, 2, 3, 4, 9, 10, 11],
        highlightedSections: [5, 6, 7, 8],
        isAvailable: true,
      },
      {
        id: 'room-jd-304',
        campus: '嘉定校区',
        building: '智信馆',
        roomName: '智信 304',
        capacity: 60,
        availableSections: [5, 6, 7, 8, 9, 10],
        highlightedSections: [1, 2, 3, 4, 11],
        isAvailable: true,
      },
    ];
  }
}
