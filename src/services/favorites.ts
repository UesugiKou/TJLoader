/**
 * 收藏/置顶偏好：空教室收藏教学楼、图书馆常用区域置顶。
 * 只存名称/id 列表，展示时收藏项排在最前。
 */
import { StorageService } from './storage';

export const FAVORITE_BUILDINGS_KEY = 'favorite_classroom_buildings';
export const PINNED_LIBRARY_AREAS_KEY = 'pinned_library_areas';

function normalizeList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.filter((v): v is string => typeof v === 'string' && !!v)));
}

export async function getFavoriteBuildings(): Promise<string[]> {
  return normalizeList(await StorageService.get(FAVORITE_BUILDINGS_KEY));
}

export async function toggleFavoriteBuilding(building: string): Promise<string[]> {
  const list = await getFavoriteBuildings();
  const next = list.includes(building)
    ? list.filter((b) => b !== building)
    : [...list, building];
  await StorageService.set(FAVORITE_BUILDINGS_KEY, next);
  return next;
}

export async function getPinnedLibraryAreas(): Promise<string[]> {
  return normalizeList(await StorageService.get(PINNED_LIBRARY_AREAS_KEY));
}

export async function togglePinnedLibraryArea(areaId: string): Promise<string[]> {
  const list = await getPinnedLibraryAreas();
  const next = list.includes(areaId)
    ? list.filter((a) => a !== areaId)
    : [...list, areaId];
  await StorageService.set(PINNED_LIBRARY_AREAS_KEY, next);
  return next;
}

/** 收藏项排最前（保持各自原有相对顺序，纯函数）。 */
export function sortFavoritesFirst<T>(
  items: T[],
  favorites: string[],
  keyOf: (item: T) => string,
): T[] {
  if (!favorites.length) return items;
  const favSet = new Set(favorites);
  const fav = items.filter((i) => favSet.has(keyOf(i)));
  const rest = items.filter((i) => !favSet.has(keyOf(i)));
  return [...fav, ...rest];
}
