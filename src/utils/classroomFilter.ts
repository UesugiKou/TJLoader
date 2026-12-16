/**
 * 空教室筛选排序：校区固定顺序四平路 → 嘉定 → 沪西，
 * 教学楼按所属校区同序分组，组内按楼名拼音序。
 */

/** 校区排序键（名称含关键词即命中，如「四平路校区」）。 */
const CAMPUS_ORDER = ['四平路', '嘉定', '沪西'];

export function campusRank(campus: string): number {
  const idx = CAMPUS_ORDER.findIndex((key) => campus.includes(key));
  return idx === -1 ? CAMPUS_ORDER.length : idx;
}

/** 校区列表按固定顺序排序（未知校区排最后，保持原相对序）。 */
export function sortCampuses(campuses: string[]): string[] {
  return campuses
    .map((campus, i) => ({ campus, i }))
    .sort((a, b) => campusRank(a.campus) - campusRank(b.campus) || a.i - b.i)
    .map(({ campus }) => campus);
}

/**
 * 教学楼按所属校区顺序分组排序：四平的楼在前、嘉定次之、沪西最后；
 * 同名楼跨校区时按最靠前的校区归组；组内按楼名拼音序。
 */
export function sortBuildingsByCampus<T extends { building: string; campuses: Iterable<string> }>(
  entries: T[]
): T[] {
  const rankOf = (entry: T) =>
    Math.min(...Array.from(entry.campuses, (c) => campusRank(c)), CAMPUS_ORDER.length);
  return [...entries].sort(
    (a, b) =>
      rankOf(a) - rankOf(b) || a.building.localeCompare(b.building, 'zh-Hans-CN')
  );
}
