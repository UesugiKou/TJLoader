/**
 * 真实用户资料（姓名 / 院系 / 专业班级 / 年级）解析与占位清理。
 *
 * 来源（2026-12-12 上海一次批准登录验证，字段名实测）：
 * `GET /api/sessionservice/session/getSessionUser` 响应 data.user 含
 * name / facultyName / faculty / grade / extend{deptOrMajor,userName,
 * currentGrade,trainingLevel,...}。此前设置页院系与姓名是硬编码占位
 * （'同济大学' / '已认证用户'），从未取真实资料；本模块负责把真实值
 * 解析出来，并把旧持久化里的占位值清理掉，避免升级后继续显示假院系。
 *
 * deptOrMajor 的确切语义未实测（只确认字段存在），故以 majorOrClass
 * 保存、界面标注“专业/班级”，且与院系相同时不重复展示。
 */

/** 旧版本写入的占位姓名（不是真实姓名）。 */
export const PLACEHOLDER_NAME = '已认证用户';
/** 旧版本写入的占位院系（学校名，不是院系）。 */
export const PLACEHOLDER_DEPARTMENT = '同济大学';

export interface RealUserProfile {
  name?: string;
  department?: string;
  /** extend.deptOrMajor：专业或班级（语义未实测，见文件头）。 */
  majorOrClass?: string;
  grade?: string;
}

function cleanString(v: unknown): string | undefined {
  if (typeof v !== 'string') {
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    return undefined;
  }
  const t = v.trim();
  return t ? t : undefined;
}

/**
 * 从 getSessionUser 响应（或其 data / data.user）解析真实资料。
 * 兼容信封 {code,data:{user:{...}}}、data 本身、user 本身三种形状；
 * 解析不到的字段留空，绝不编造占位值。
 */
export function parseProfileFromSessionUser(payload: unknown): RealUserProfile {
  const profile: RealUserProfile = {};
  if (!payload || typeof payload !== 'object') return profile;
  const root = payload as Record<string, unknown>;
  const data =
    root.data && typeof root.data === 'object' ? (root.data as Record<string, unknown>) : root;
  const user =
    data.user && typeof data.user === 'object' ? (data.user as Record<string, unknown>) : data;
  const extend =
    user.extend && typeof user.extend === 'object' ? (user.extend as Record<string, unknown>) : {};

  profile.name = cleanString(user.name) ?? cleanString(extend.userName);
  profile.department = cleanString(user.facultyName) ?? cleanString(user.department);
  const deptOrMajor = cleanString(extend.deptOrMajor);
  // deptOrMajor 与院系相同时不重复存（避免界面两行同值）。
  if (deptOrMajor && deptOrMajor !== profile.department) {
    profile.majorOrClass = deptOrMajor;
  }
  profile.grade = cleanString(user.grade) ?? cleanString(extend.currentGrade);
  return profile;
}

/** 资料是否含旧占位值（升级清理判定）。 */
export function hasPlaceholderProfile(
  user:
    | {
        name?: string;
        department?: string;
      }
    | null
    | undefined
): boolean {
  if (!user) return false;
  return user.name === PLACEHOLDER_NAME || user.department === PLACEHOLDER_DEPARTMENT;
}

/**
 * 清理占位值：占位姓名 → ''，占位院系 → undefined；真实值原样保留。
 * 返回新对象（不改入参）与是否发生清理。
 */
export function stripPlaceholderProfile<T extends { name: string; department?: string }>(
  user: T
): { user: T; stripped: boolean } {
  let stripped = false;
  const next: T = { ...user };
  if (next.name === PLACEHOLDER_NAME) {
    next.name = '';
    stripped = true;
  }
  if (next.department === PLACEHOLDER_DEPARTMENT) {
    next.department = undefined;
    stripped = true;
  }
  return { user: next, stripped };
}

/**
 * 把新取到的真实资料合并进现有用户对象：新值非空才覆盖，
 * 取不到的字段保留旧真实值；占位值永远不写回。
 */
export function mergeRealProfile<
  T extends { name: string; department?: string; majorOrClass?: string; grade?: string },
>(existing: T, fetched: RealUserProfile): T {
  const { user: base } = stripPlaceholderProfile(existing);
  return {
    ...base,
    name: fetched.name ?? base.name,
    department: fetched.department ?? base.department,
    majorOrClass: fetched.majorOrClass ?? base.majorOrClass,
    grade: fetched.grade ?? base.grade,
  };
}
