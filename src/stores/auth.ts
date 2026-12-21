import { defineStore } from 'pinia';
import { StorageService } from '@/services/storage';
import { CredentialsService } from '@/services/credentials';
import { CookieStorageService, type DomainSession } from '@/services/cookieStorage';
import {
  hasPlaceholderProfile,
  mergeRealProfile,
  stripPlaceholderProfile,
  type RealUserProfile,
} from '@/services/userProfile';

export interface UserProfile {
  studentId: string;
  /** 真实姓名；未取到时为空字符串，绝不存占位名。 */
  name: string;
  /** 真实院系（getSessionUser data.user.facultyName）；未取到时不存。 */
  department?: string;
  /** 专业/班级（extend.deptOrMajor，语义未实测）。 */
  majorOrClass?: string;
  grade?: string;
}

const ONBOARDING_SKIPPED_KEY = 'onboarding_skipped';

export const useAuthStore = defineStore('auth', {
  state: () => ({
    initialized: false,
    isLoggedIn: false,
    user: null as UserProfile | null,
    cookies: '',
    token: '',
    casUrl: 'https://iam.tongji.edu.cn/',
    domainSessions: {} as Record<string, DomainSession>,
    hasSavedCredentials: false,
    savedUsername: '',
    onboardingSkipped: false,
    pendingAutoLogin: false,
    autoSyncStatus: 'idle' as 'idle' | 'authenticating' | 'syncing' | 'done' | 'error',
    autoSyncMessage: '',
  }),

  getters: {
    hasDomainSession: (state) => (domain: string) => {
      const normalized = CookieStorageService.extractDomainFromUrl(domain);
      return !!state.domainSessions[normalized]?.rawCookie;
    },
    savedSessionsList: (state) => {
      return Object.values(state.domainSessions);
    },
    /** 是否可进入完整 Tabs 主界面（已登录会话或已保存 CAS 凭证） */
    canEnterFullTabs: (state) => state.isLoggedIn || state.hasSavedCredentials,
    /** 是否应在首次启动时弹出凭证引导 */
    shouldShowFirstLaunchPrompt: (state) =>
      state.initialized &&
      !state.isLoggedIn &&
      !state.hasSavedCredentials &&
      !state.onboardingSkipped,
  },

  actions: {
    async init(force = false) {
      if (this.initialized && !force) return;

      try {
        const [savedUser, savedCookies, savedToken, savedCreds, skipped] = await Promise.all([
          StorageService.get<UserProfile>('user_profile'),
          StorageService.get<string>('auth_cookies'),
          StorageService.get<string>('auth_token'),
          CredentialsService.load(),
          StorageService.get<boolean>(ONBOARDING_SKIPPED_KEY),
        ]);

        this.hasSavedCredentials = !!savedCreds;
        this.savedUsername = savedCreds?.username || '';
        this.onboardingSkipped = skipped === true;

        // 从多域会话沙箱加载
        this.domainSessions = await CookieStorageService.getAllDomainSessions();

        if (savedUser && (savedCookies || savedToken)) {
          // 旧版本持久化里可能存了占位姓名/院系，升级后清理并回写，
          // 真实值由 refreshProfile() 取回覆盖（见 userProfile.ts）。
          const { user: cleanedUser, stripped } =
            stripPlaceholderProfile(savedUser);
          this.user = cleanedUser;
          if (stripped) {
            await StorageService.set('user_profile', cleanedUser);
          }
          this.cookies = savedCookies || '';
          this.token = savedToken || '';
          this.isLoggedIn = true;
        } else {
          // 如果沙箱中已拦截到教务或 CAS 会话，自动同步登录状态
          const mainSession =
            this.domainSessions['1.tongji.edu.cn'] ||
            this.domainSessions['iam.tongji.edu.cn'] ||
            this.domainSessions['ids.tongji.edu.cn'];

          if (mainSession && mainSession.rawCookie) {
            this.cookies = mainSession.rawCookie;
            this.isLoggedIn = true;
            if (!this.user && (mainSession.studentId || savedCreds?.username)) {
              // 已存资料（清理占位后）优先保留，避免真实姓名/院系被空值覆盖。
              this.user = savedUser
                ? stripPlaceholderProfile(savedUser).user
                : {
                    studentId:
                      mainSession.studentId || savedCreds?.username || '',
                    name: '',
                  };
              await StorageService.set('user_profile', this.user);
            }
          } else {
            this.user = null;
            this.cookies = '';
            this.token = '';
            this.isLoggedIn = false;
          }
        }
      } finally {
        // 失败也置 true：避免每次导航都重试 init() 而反复挂起；降级状态
        // 下应用仍可进入 /guest，登录流程可后续重试（init(true) 强制重跑）。
        this.initialized = true;
      }
    },

    async reloadDomainSessions() {
      this.domainSessions = await CookieStorageService.getAllDomainSessions();
      const mainSession =
        this.domainSessions['1.tongji.edu.cn'] ||
        this.domainSessions['iam.tongji.edu.cn'] ||
        this.domainSessions['ids.tongji.edu.cn'];

      if (mainSession && mainSession.rawCookie) {
        this.cookies = mainSession.rawCookie;
        this.isLoggedIn = true;
        if (!this.user) {
          const sid = mainSession.studentId || this.savedUsername;
          if (sid) {
            this.user = {
              studentId: sid,
              name: '',
            };
            await StorageService.set('user_profile', this.user);
          }
        }
      }
    },

    /** 是否还缺真实姓名/院系（或仍残留旧占位值），需要刷新资料。 */
    needsProfileRefresh(): boolean {
      return (
        !!this.user &&
        (hasPlaceholderProfile(this.user) ||
          !this.user.name ||
          !this.user.department)
      );
    },

    /** 把取到的真实资料合并进 user 并持久化（占位值永不写回）。 */
    async applyRealProfile(profile: RealUserProfile | null) {
      if (!profile || (!profile.name && !profile.department)) return;
      const base: UserProfile = this.user ?? {
        studentId: this.savedUsername,
        name: '',
      };
      this.user = mergeRealProfile(base, profile);
      await StorageService.set('user_profile', this.user);
    },

    /**
     * 经 1 系统 getSessionUser 刷新真实姓名/院系并持久化。
     * 未登录或取不到时静默保留现状（设置页显示“—”，不显示假院系）。
     */
    async refreshProfile() {
      if (!this.isLoggedIn && !this.hasSavedCredentials) return;
      try {
        const { TongjiApiSession } = await import(
          '@/services/tongjiApiSession'
        );
        const profile = await TongjiApiSession.refreshProfile();
        await this.applyRealProfile(profile);
      } catch {
        /* 资料刷新失败不阻断主流程 */
      }
    },

    async refreshSavedCredentials() {
      const saved = await CredentialsService.load();
      this.hasSavedCredentials = !!saved;
      this.savedUsername = saved?.username || '';
    },

    async skipOnboarding() {
      this.onboardingSkipped = true;
      await StorageService.set(ONBOARDING_SKIPPED_KEY, true);
    },

    async saveCredentialsAndEnter(credentials: {
      username: string;
      password?: string;
      autoSubmit: boolean;
    }) {
      await CredentialsService.save(credentials);
      this.hasSavedCredentials = true;
      this.savedUsername = credentials.username.trim();
      this.onboardingSkipped = false;
      this.pendingAutoLogin = true;
      await StorageService.remove(ONBOARDING_SKIPPED_KEY);
    },

    async clearCredentials() {
      await CredentialsService.clear();
      // “清理凭证”必须同时清掉已保存的会话，否则沙箱打开时仍会
      // 注入残缺旧会话，IAM 直接渲染“无登录认证用户信息”错误页。
      await CookieStorageService.clearAllSessions();
      this.domainSessions = {};
      this.hasSavedCredentials = false;
      this.savedUsername = '';
    },

    consumePendingAutoLogin(): boolean {
      const pending = this.pendingAutoLogin;
      this.pendingAutoLogin = false;
      return pending;
    },

    setAutoSyncState(
      status: 'idle' | 'authenticating' | 'syncing' | 'done' | 'error',
      message = ''
    ) {
      this.autoSyncStatus = status;
      this.autoSyncMessage = message;
    },

    async setAuthSession(user: UserProfile, cookies: string, token: string = '') {
      this.user = user;
      this.cookies = cookies;
      this.token = token;
      this.isLoggedIn = true;

      await StorageService.set('user_profile', user);
      await StorageService.set('auth_cookies', cookies);
      if (token) {
        await StorageService.set('auth_token', token);
      }

      // 同时保存为 1.tongji.edu.cn 会话
      await CookieStorageService.saveDomainSession(
        '1.tongji.edu.cn',
        cookies,
        '教务选课系统',
        user.studentId
      );
      await this.reloadDomainSessions();
    },

    async removeDomainSession(domain: string) {
      await CookieStorageService.removeDomainSession(domain);
      await this.reloadDomainSessions();
    },

    async logout() {
      this.user = null;
      this.cookies = '';
      this.token = '';
      this.isLoggedIn = false;
      this.domainSessions = {};
      this.hasSavedCredentials = false;
      this.savedUsername = '';
      this.pendingAutoLogin = false;
      this.autoSyncStatus = 'idle';
      this.autoSyncMessage = '';
      // 退出登录后不再重复弹出首次启动引导，而是进入未登录引导页
      this.onboardingSkipped = true;

      await CredentialsService.clear();
      await CookieStorageService.clearAllSessions();
      await StorageService.clear();
      await StorageService.set(ONBOARDING_SKIPPED_KEY, true);
      // 底部选项卡开关/排序与外观主题是界面偏好，退出登录后保留。
      try {
        const { tabPreferencesSnapshot, TAB_VISIBILITY_KEY } = await import(
          '@/services/tabVisibility'
        );
        await StorageService.set(TAB_VISIBILITY_KEY, tabPreferencesSnapshot());
        const { themeModeSnapshot, THEME_MODE_KEY } = await import('@/services/theme');
        await StorageService.set(THEME_MODE_KEY, themeModeSnapshot());
      } catch {
        /* 偏好恢复失败不阻断登出 */
      }

      const [{ useScheduleStore }, { useGradesStore }, { useCampusServiceStore }] =
        await Promise.all([
          import('@/stores/schedule'),
          import('@/stores/grades'),
          import('@/stores/campusService'),
        ]);
      useScheduleStore().reset();
      useGradesStore().reset();
      useCampusServiceStore().reset();
      try {
        const { LookReplayService } = await import('@/services/lookReplay');
        LookReplayService.resetSession();
      } catch {
        /* Look 会话清理失败不阻断登出 */
      }
      try {
        const { CanvasService } = await import('@/services/canvas');
        await CanvasService.clearLocalData();
      } catch {
        /* Canvas 数据清理失败不阻断登出 */
      }
      try {
        const { electronClearSessionCookies } = await import('@/utils/electron');
        await electronClearSessionCookies();
      } catch {
        /* 桌面会话清理失败不阻断登出 */
      }
    },
  },
});
