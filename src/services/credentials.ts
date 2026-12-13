import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { StorageService } from './storage';
import {
  ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE,
  electronSecureGetItem,
  electronSecureRemoveItem,
  electronSecureSetItem,
  electronSecureStorageAvailable,
  isElectron,
} from '@/utils/electron';

/**
 * 本地保存的统一身份认证（CAS）登录凭证
 *
 * 存储后端：系统钥匙串级加密存储（@aparajita/capacitor-secure-storage 6.x）——
 * - iOS：系统钥匙串（Keychain），应用专属，不同步到 iCloud；默认仅设备解锁时可读。
 * - Android：AES-GCM 加密，密钥由 Android KeyStore 生成保管，密文存于应用专属存储。
 * - Electron 桌面端：主进程 safeStorage（系统钥匙串），密文存于 userData/
 *   secure-storage.json，与 SecureStorage 的 getItem/setItem/removeItem
 *   调用面一致；钥匙串不可用时（无桌面环境的服务器等）保存显式抛错，
 *   读取返回 null（登录仍可进行，只是不用已保存凭证），绝不静默降级为明文。
 * - 网页预览：浏览器没有安全的密钥存储，降级为本地存储（仅供调试，不作安全承诺）。
 * 凭证仅保存在本机，不会上传到任何服务器。
 *
 * 迁移：旧版曾以明文（Preferences）保存同一键名；首次读取时若加密存储为空而旧值
 * 仍在，会自动迁移到加密存储并删除旧明文值，调用方无需处理。
 *
 * 已知限制：
 * - iOS 钥匙串条目在删除 App 后仍可能残留于设备，需用户在设置中清除或重装后再次保存覆盖；
 * - Android 若更改/移除锁屏方式，KeyStore 密钥可能失效导致旧凭证无法解密，此时需重新保存。
 */
export interface SavedLoginCredentials {
  /** 学号 / 工号（CAS 登录用户名） */
  username: string;
  /** CAS 登录密码 */
  password: string;
  /** 填入后是否自动提交登录表单（默认关闭，需用户显式开启） */
  autoSubmit: boolean;
  /** 保存时间戳（毫秒） */
  savedAt: number;
}

export interface SavedCredentialsMetadata {
  username: string;
  autoSubmit: boolean;
  savedAt: number;
}

const CREDENTIALS_KEY = 'auth_login_credentials';

function isValidCredentials(value: unknown): value is SavedLoginCredentials {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as SavedLoginCredentials).username === 'string' &&
    !!(value as SavedLoginCredentials).username &&
    typeof (value as SavedLoginCredentials).password === 'string' &&
    !!(value as SavedLoginCredentials).password
  );
}

export class CredentialsService {
  /**
   * 当前平台的加密存储后端（与 SecureStorage 调用面一致）。
   * Electron 下走主进程 safeStorage；钥匙串不可用时抛明确错误（见
   * ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE），由调用方决定：
   * save() 直接抛给 UI 提示，load() 捕获后走旧版明文迁移/返回 null。
   *
   * 注意：返回的必须是普通对象，绝不能直接返回 SecureStorage 插件代理
   * 对象。async 函数对 thenable 返回值做 Promise 同化，会调用其 `then`
   * 方法；而 Capacitor 代理对任意属性（含 `then`）都返回方法包装器，
   * 该包装器忽略 resolve/reject 且内部抛错，导致 backend() 的 Promise
   * 永不 settle，load() 永远挂起，应用白屏（见
   * whitescreen-diagnose-2026-12-09）。因此这里返回普通对象包装方法。
   */
  private static async backend(): Promise<{
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
  }> {
    if (isElectron()) {
      if (!(await electronSecureStorageAvailable())) {
        throw new Error(ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE);
      }
      // electronSecure* 已是普通函数，字面量对象无 `then` 属性，不是 thenable。
      return {
        getItem: electronSecureGetItem,
        setItem: electronSecureSetItem,
        removeItem: electronSecureRemoveItem,
      };
    }
    // 同上：返回普通对象包装 SecureStorage 方法，不返回插件代理对象本身。
    return {
      getItem: (key: string) => SecureStorage.getItem(key),
      setItem: (key: string, value: string) => SecureStorage.setItem(key, value),
      removeItem: (key: string) => SecureStorage.removeItem(key),
    };
  }

  /**
   * 保存登录凭证（覆盖旧值）。
   * 若未传入新密码且本地已有已保存凭证，则在服务层内部复用原密码，避免表单回显或传输密码。
   * Electron 下钥匙串不可用时抛明确错误（凭证不保存，调用方提示用户）。
   */
  static async save(credentials: {
    username: string;
    password?: string;
    autoSubmit: boolean;
  }): Promise<void> {
    const username = (credentials.username || '').trim();
    let password = credentials.password || '';
    if (!password) {
      const existing = await this.load();
      if (existing?.password) {
        password = existing.password;
      }
    }
    if (!username || !password) {
      throw new Error('用户名与密码均不能为空');
    }
    const value: SavedLoginCredentials = {
      username,
      password,
      autoSubmit: !!credentials.autoSubmit,
      savedAt: Date.now(),
    };
    const store = await this.backend();
    await store.setItem(CREDENTIALS_KEY, JSON.stringify(value));
    // 旧版明文值若残留，一并清除，避免两份并存
    await StorageService.remove(CREDENTIALS_KEY);
  }

  /** 读取不含密码的凭证元数据（供设置页等 UI 展示，绝不返回密码） */
  static async loadMetadata(): Promise<SavedCredentialsMetadata | null> {
    const saved = await this.load();
    if (!saved) return null;
    return {
      username: saved.username,
      autoSubmit: saved.autoSubmit,
      savedAt: saved.savedAt,
    };
  }

  /** 读取已保存的登录凭证（未保存返回 null；解密失败时返回 null，需重新保存） */
  static async load(): Promise<SavedLoginCredentials | null> {
    try {
      const store = await this.backend();
      const raw = await store.getItem(CREDENTIALS_KEY);
      if (raw) {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (isValidCredentials(parsed)) return parsed;
        } catch {
          return null;
        }
      }
    } catch (err) {
      // Electron 下钥匙串不可用时不抛错：登录流程仍可继续（用户手动输入凭证），
      // 只是不用已保存凭证；其余后端错误同样返回 null，需重新保存。
      console.warn('[CredentialsService] 读取加密凭证失败（可能需重新保存）:', err);
      // 钥匙串不可用时旧版明文迁移也写不进去，直接返回旧值（若有）供本次登录使用。
      if (String((err as Error)?.message || '').includes('钥匙串不可用')) {
        try {
          const legacy = await StorageService.get<SavedLoginCredentials>(CREDENTIALS_KEY);
          if (isValidCredentials(legacy)) return legacy;
        } catch {
          // 忽略
        }
      }
      return null;
    }

    // 一次性迁移：旧版 Preferences 明文 → 加密存储，迁移后删除旧值
    try {
      const legacy = await StorageService.get<SavedLoginCredentials>(CREDENTIALS_KEY);
      if (isValidCredentials(legacy)) {
        const migrated: SavedLoginCredentials = {
          username: legacy.username,
          password: legacy.password,
          autoSubmit: !!legacy.autoSubmit,
          savedAt: legacy.savedAt || Date.now(),
        };
        try {
          const store = await this.backend();
          await store.setItem(CREDENTIALS_KEY, JSON.stringify(migrated));
          await StorageService.remove(CREDENTIALS_KEY);
        } catch {
          // 加密存储写不进去（如 Electron 钥匙串不可用）时不丢凭证：
          // 返回旧值供本次登录使用，下次读取时再试迁移。
          return migrated;
        }
        return migrated;
      }
    } catch (err) {
      console.warn('[CredentialsService] 迁移旧版凭证失败:', err);
    }
    return null;
  }

  /** 是否已保存登录凭证 */
  static async hasSaved(): Promise<boolean> {
    return (await this.load()) !== null;
  }

  /** 清除已保存的登录凭证（加密存储与旧版明文残留一并清除） */
  static async clear(): Promise<void> {
    try {
      const store = await this.backend();
      await store.removeItem(CREDENTIALS_KEY);
    } catch (err) {
      // Electron 下钥匙串不可用时不阻塞登出/清理流程，只记一条警告。
      console.warn('[CredentialsService] 清除加密凭证失败:', err);
    }
    await StorageService.remove(CREDENTIALS_KEY);
  }
}
