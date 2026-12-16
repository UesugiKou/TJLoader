/**
 * 空教室筛选排序：校区固定顺序四平路 → 嘉定 → 沪西 → 其他校区，
 * 教学楼按所属校区同序分组，组内按楼名拼音序。
 *
 * 「其他校区」为新建归组：楼名含其他/其它，或校区无法归入三校区的教学楼归入此处，
 * 不再混在三校区分组里。
 */

/** 校区排序键（名称含关键词即命中，如「四平路校区」）。 */
const CAMPUS_ORDER = ['四平路', '嘉定', '沪西'];

/** 新建归组校区名（排在三校区之后）。 */
export const OTHER_CAMPUS = '其他校区';

export function campusRank(campus: string): number {
  const idx = CAMPUS_ORDER.findIndex((key) => campus.includes(key));
  return idx === -1 ? CAMPUS_ORDER.length : idx;
}

/** 楼名是否属「其他」类（其他/其它）。 */
export function isOtherBuilding(building: string): boolean {
  return /其他|其它/.test(building ?? '');
}

/**
 * 教室的有效校区：其他类楼、或校区无法归入四平路/嘉定/沪西的，归「其他校区」；
 * 其余保留原校区名。筛选、排序、卡片展示统一用有效校区。
 */
export function effectiveCampus(campus: string, building: string): string {
  if (isOtherBuilding(building)) return OTHER_CAMPUS;
  return campusRank(campus ?? '') < CAMPUS_ORDER.length ? campus : OTHER_CAMPUS;
}

/** 校区列表按固定顺序排序（其他校区排最后，保持原相对序）。 */
export function sortCampuses(campuses: string[]): string[] {
  return campuses
    .map((campus, i) => ({ campus, i }))
    .sort((a, b) => campusRank(a.campus) - campusRank(b.campus) || a.i - b.i)
    .map(({ campus }) => campus);
}

/**
 * 教学楼按所属校区顺序分组排序：四平的楼在前、嘉定次之、沪西再次、其他校区最后；
 * 同名楼跨校区时按最靠前的校区归组（其他类楼恒归其他校区）；
 * 组内按楼名拼音序。campuses 应传有效校区集合。
 */
export function sortBuildingsByCampus<T extends { building: string; campuses: Iterable<string> }>(
  entries: T[]
): T[] {
  const rankOf = (entry: T) =>
    isOtherBuilding(entry.building)
      ? CAMPUS_ORDER.length
      : Math.min(...Array.from(entry.campuses, (c) => campusRank(c)), CAMPUS_ORDER.length);
  return [...entries].sort(
    (a, b) =>
      rankOf(a) - rankOf(b) || a.building.localeCompare(b.building, 'zh-Hans-CN')
  );
}
