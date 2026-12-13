import { Preferences } from '@capacitor/preferences';

/**
 * 本地沙箱持久化存储服务
 * 基于 @capacitor/preferences，满足“零服务端依赖”架构：
 * 凭证（Token/Cookie）与本地数据仅存放在用户设备沙箱内。
 */
export class StorageService {
  /**
   * 存储键值
   */
  static async set(key: string, value: any): Promise<void> {
    const stringValue = typeof value === 'string' ? value : JSON.stringify(value);
    await Preferences.set({ key, value: stringValue });
  }

  /**
   * 获取键值
   */
  static async get<T = string>(key: string): Promise<T | null> {
    const { value } = await Preferences.get({ key });
    if (value === null) return null;

    try {
      return JSON.parse(value) as T;
    } catch {
      return value as unknown as T;
    }
  }

  /**
   * 删除键值
   */
  static async remove(key: string): Promise<void> {
    await Preferences.remove({ key });
  }

  /**
   * 清空所有本地存储（用于退出登录 / 隐私清理）
   */
  static async clear(): Promise<void> {
    await Preferences.clear();
  }
}
