/**
 * 1.tongji.edu.cn JSON API 会话（X-Token）管理。
 *
 * 发现（2026-11-30，由 1 系统前端 JS 包逆向确认）：
 * - 1 系统 SPA 的 /api/ 请求一律带 `X-Token: <sessionid>` 请求头（axios 请求拦截器设置，
 *   取自 sessionStorage 的 sessionid）；没有它，/api/ 接口返回 401。
 * - sessionid 由 `GET /api/sessionservice/session/getSessionUser` 返回（无需请求体，
 *   凭 CAS/IAM 会话 Cookie 识别本人），响应 {code:200, data:{sessionid, uid, user, aesKey, aesIv, ...}}；
 *   前端同时把整份 sessiondata 存入 localStorage 供下次直接复用。
 * - sessionid 也用于 hpw7 加密 studentCode（aesKey/aesIv 为当次会话密钥），见课表接口。
 *
 * 因此：CAS 登录成功后，先调 getSessionUser 拿到 sessionid，再由 HttpClient 在 /api/ 请求上附带 X-Token。
 * sessionid 随 IAM 会话失效而失效；接口返回 401 时清除缓存并重建一次。
 *
 * 关键修正（2026-11-30，真机诊断 getSessionUser 401）：
 * - getSessionUser 本身也 401：它只认 1.tongji.edu.cn 自有会话 Cookie，而工作台 GET 不下发它。
 * - 1 系统自有会话由 SSO 登录入口 `GET /api/ssoservice/system/loginIn` 建立：它 302 到 IAM OAuth2
 *   授权（client_id=SYS20230001），IAM 凭已有会话发授权码回跳 loginIn 回调，1 系统据此下发会话 Cookie。
 *   登录时 CasLoginService 已走过一次；同步时若 getSessionUser 仍 401，这里再走一次后重试。
 *
 * 关键修正（2026-12-09，上海直连探针实测）：
 * - 只凭 loginIn 的 JSESSIONID 调 getSessionUser 仍 401：API 会话尚未建立。
 *   loginIn 落到 /ssologin?token=...&uid=...&ts=... 后，SPA 的 ssologin 组件会拿
 *   这三个参数 POST /api/sessionservice/session/login 换 sessionid（SPA app.js
 *   模块 uJl2 的 d 函数）。CasLoginService 在 runLogin 的 SSO 步后复现这一步，
 *   换取成功后经 adoptSession 直接写入本类；换取失败时这里的 getSessionUser
 *   + 重跑登录会再试一次（重跑登录同样会走 token 换取）。
 */
import { Preferences } from '@capacitor/preferences';
import { HttpClient } from '@/services/http';
import { logger } from '@/services/logger';
import { TONGJI1_ENDPOINTS } from '@/parsers/tongji1';
import { CasLoginService } from '@/services/casLogin';
import {
  parseProfileFromSessionUser,
  type RealUserProfile,
} from '@/services/userProfile';

const SESSION_ID_KEY = 'tjloader_api_sessionid';
const SESSION_UID_KEY = 'tjloader_api_session_uid';
const SESSION_AES_KEY = 'tjloader_api_session_aes_key';
const SESSION_AES_IV_KEY = 'tjloader_api_session_aes_iv';

export interface TongjiApiSessionData {
  sessionId: string;
  uid?: string;
  aesKey?: string;
  aesIv?: string;
}

export class TongjiApiSession {
  private static cached: TongjiApiSessionData | null = null;
  /** getSessionUser 顺带解析的真实资料（姓名/院系等，见 userProfile.ts）。 */
  private static cachedProfile: RealUserProfile | null = null;

  /** 最近一次 getSessionUser 解析到的真实资料（未取到为 null）。 */
  static getProfile(): RealUserProfile | null {
    return this.cachedProfile;
  }
  private static inflight: Promise<TongjiApiSessionData> | null = null;
  /** 上次重跑完整程序化登录的时间戳（冷却窗起点）。 */
  private static lastFullLoginAttemptAt = 0;
  /**
   * 完整登录重跑冷却窗（60 秒）。
   * 真机日志：确定性失败（iOS ATS 拦截明文 http）时一次同步内多个步骤
   * （fetch-会话/学期/课表）各调一次 ensureApiSession，各重跑一次完整登录，
   * 33 秒内烧掉 7 次登录、14 次凭证提交。窗内已重跑过一次仍未建会时不再
   * 重复提交凭证，快速失败，等下次同步（窗外）再试。用户主动再次点同步
   * 时一般已过窗，不影响正常重试。
   */
  private static readonly FULL_LOGIN_RETRY_COOLDOWN_MS = 60_000;

  /** 当前缓存的 sessionid（可能为空）。 */
  static getSessionId(): string | null {
    return this.cached?.sessionId ?? null;
  }

  /** 当前缓存的 uid（内部用户 ID，用于 studentCode 加密）。 */
  static getUid(): string | null {
    return this.cached?.uid ?? null;
  }

  /** 当前会话的 AES 密钥/IV（用于 hpw7 加密 studentCode）。 */
  static getAesParams(): { key?: string; iv?: string } {
    return { key: this.cached?.aesKey, iv: this.cached?.aesIv };
  }

  /** 清除缓存的 API 会话（登出、会话过期或接口 401 时调用）。 */
  static async clear(): Promise<void> {
    this.cached = null;
    this.cachedProfile = null;
    this.inflight = null;
    HttpClient.setApiSessionId(null);
    await Promise.all([
      Preferences.remove({ key: SESSION_ID_KEY }),
      Preferences.remove({ key: SESSION_UID_KEY }),
      Preferences.remove({ key: SESSION_AES_KEY }),
      Preferences.remove({ key: SESSION_AES_IV_KEY }),
    ]).catch(() => undefined);
  }

  /**
   * 直接采用已建立的 API 会话（SSO token 换取而来）。
   * loginIn 落到 /ssologin 后，CasLoginService 用 uid/token/ts 调
   * POST /api/sessionservice/session/login 换回 sessionid；这里把它缓存、
   * 持久化并交给 HttpClient 当 X-Token，同步时不再重复调 getSessionUser。
   */
  static async adoptSession(data: TongjiApiSessionData): Promise<void> {
    this.cached = data;
    HttpClient.setApiSessionId(data.sessionId);
    await Promise.all([
      Preferences.set({ key: SESSION_ID_KEY, value: data.sessionId }),
      data.uid
        ? Preferences.set({ key: SESSION_UID_KEY, value: data.uid })
        : Preferences.remove({ key: SESSION_UID_KEY }),
      data.aesKey
        ? Preferences.set({ key: SESSION_AES_KEY, value: data.aesKey })
        : Preferences.remove({ key: SESSION_AES_KEY }),
      data.aesIv
        ? Preferences.set({ key: SESSION_AES_IV_KEY, value: data.aesIv })
        : Preferences.remove({ key: SESSION_AES_IV_KEY }),
    ]).catch(() => undefined);
  }

  /**
   * 确保已建立 1 系统 API 会话。已有缓存直接返回；否则调 getSessionUser 获取。
   * getSessionUser 凭 CAS/IAM 会话 Cookie 识别本人，无需请求体。
   */
  static async ensureApiSession(): Promise<TongjiApiSessionData> {
    if (this.cached?.sessionId) {
      return this.cached;
    }
    if (this.inflight) {
      return this.inflight;
    }
    this.inflight = this.fetchSession();
    try {
      const data = await this.inflight;
      return data;
    } finally {
      this.inflight = null;
    }
  }

  /** 从持久化存储恢复上次会话（应用重启后复用；失效时接口 401 会触发重建）。 */
  static async restore(): Promise<void> {
    if (this.cached?.sessionId) return;
    try {
      const [id, uid, aesKey, aesIv] = await Promise.all([
        Preferences.get({ key: SESSION_ID_KEY }),
        Preferences.get({ key: SESSION_UID_KEY }),
        Preferences.get({ key: SESSION_AES_KEY }),
        Preferences.get({ key: SESSION_AES_IV_KEY }),
      ]);
      if (id.value) {
        this.cached = {
          sessionId: id.value,
          uid: uid.value ?? undefined,
          aesKey: aesKey.value ?? undefined,
          aesIv: aesIv.value ?? undefined,
        };
        HttpClient.setApiSessionId(id.value);
      }
    } catch {
      // 恢复失败不阻塞，后续 ensureApiSession 会重新获取
    }
  }

  /**
   * 主动刷新真实资料：确保 API 会话后调一次 getSessionUser 解析
   * data.user（姓名/院系/专业班级/年级）。失败返回已有缓存或 null，
   * 不抛错阻断同步/设置页。
   */
  static async refreshProfile(): Promise<RealUserProfile | null> {
    try {
      await this.ensureApiSession();
      if (this.cachedProfile?.name && this.cachedProfile?.department) {
        return this.cachedProfile;
      }
      const url = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.sessionUserApi}`;
      const res = await HttpClient.request<string | object>(url, {
        method: 'GET',
        params: { t: Date.now() },
        skipApiSession: true,
      });
      const profile = parseProfileFromSessionUser(res.data);
      if (profile.name || profile.department) {
        this.cachedProfile = profile;
      }
      return this.cachedProfile;
    } catch (err) {
      logger.info(
        `刷新真实资料失败（保留已有资料）：${err instanceof Error ? err.message : String(err)}`
      );
      return this.cachedProfile;
    }
  }

  private static async fetchSession(): Promise<TongjiApiSessionData> {
    const url = `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.sessionUserApi}`;
    // 不带缓存的 X-Token：getSessionUser 应凭 1 系统会话 Cookie 识别本人、返回新 sessionid；
    // Preferences 里残留的 sessionid 可能已过期，带上它反而被服务端 401（与 verifyWorkbenchSession
    // 同理，见 casLogin.ts 的会话校验——B 块加 skipApiSession 正是为防这种假 401）。
    let res = await HttpClient.request<string | object>(url, {
      method: 'GET',
      params: { t: Date.now() },
      skipApiSession: true,
    });
    let data: any =
      res.data && typeof res.data === 'object' ? (res.data as any).data ?? res.data : null;
    let sessionId = data?.sessionid ?? data?.sessionId ?? '';
    if (!sessionId) {
      // getSessionUser 401/无 sessionid：1 系统自有会话未建立或已过期。
      // 单纯 GET loginIn 走不通：它会停在 SYS20230001 的 IAM 登录页，
      // 必须提交账号密码才能完成授权码交换。这里直接重跑一次程序化登录
      // （login() 有防并发重入，正在进行的登录会被复用），再调一次 getSessionUser。
      // 冷却窗：短时间内已重跑过一次仍未建会时跳过重复登录（见类字段注释）。
      const now = Date.now();
      if (now - this.lastFullLoginAttemptAt < this.FULL_LOGIN_RETRY_COOLDOWN_MS) {
        logger.info('短时间内已重跑过完整登录仍未建会，跳过重复登录（确定性失败，不烧凭证提交）');
      } else {
        this.lastFullLoginAttemptAt = now;
        logger.info('getSessionUser 未返回 sessionid（可能 1 系统会话未建立），重跑程序化登录后重试');
        try {
          const loginRes = await CasLoginService.login({ syncAfterLogin: false });
          if (loginRes.status === 'success') {
            res = await HttpClient.request<string | object>(url, {
      method: 'GET',
      params: { t: Date.now() },
      skipApiSession: true,
    });
            data =
              res.data && typeof res.data === 'object' ? (res.data as any).data ?? res.data : null;
            sessionId = data?.sessionid ?? data?.sessionId ?? '';
          } else {
            logger.error(`重跑登录未成功（${loginRes.status}）：${loginRes.message}`);
            if (loginRes.status === 'needs_captcha' || loginRes.status === 'needs_mfa') {
              // B 块：重跑登录撞上验证码/二次认证时，把状态带回同步流程——
              // CampusSyncService 会把它置为本次同步的 authStatus，TabsPage 随即
              // 打开手动登录沙箱；否则这里只会丢出一条通用失败，看不到手动入口。
              const authErr = new Error(loginRes.message) as Error & {
                authStatus?: 'needs_captcha' | 'needs_mfa';
              };
              authErr.authStatus = loginRes.status;
              throw authErr;
            }
          }
        } catch (ssoErr) {
          // B 块：带 needs_captcha/needs_mfa 状态的错误必须原样抛出，不能被这里吞掉——
          // 否则调用方只能看到下面那条通用“未返回 sessionid”，手动沙箱打不开。
          const caughtAuthStatus = (ssoErr as { authStatus?: string } | null)?.authStatus;
          if (caughtAuthStatus === 'needs_captcha' || caughtAuthStatus === 'needs_mfa') {
            throw ssoErr;
          }
          logger.error(
            `重跑登录重建 1 系统会话失败：${ssoErr instanceof Error ? ssoErr.message : String(ssoErr)}`
          );
        }
      }
    }
    if (!sessionId) {
      logger.error('建立 1 系统 API 会话失败：getSessionUser 未返回 sessionid');
      throw new Error(
        `建立 1 系统 API 会话失败：getSessionUser 未返回 sessionid（status=${res.status}）`
      );
    }
    const session: TongjiApiSessionData = {
      sessionId: String(sessionId),
      uid: data?.uid !== undefined && data?.uid !== null ? String(data.uid) : undefined,
      aesKey: data?.aesKey ? String(data.aesKey) : undefined,
      aesIv: data?.aesIv ? String(data.aesIv) : undefined,
    };
    logger.info(
      `已建立 1 系统 API 会话（X-Token），uid=${session.uid ? '已获取' : '未返回'}，aesKey=${session.aesKey ? '已获取' : '未返回'}`
    );
    this.cached = session;
    // 顺带保存真实资料（姓名/院系），供 auth store 填入设置页；只记有无不记值。
    const profile = parseProfileFromSessionUser(res.data);
    if (profile.name || profile.department) {
      this.cachedProfile = profile;
      logger.info('已从 getSessionUser 获取真实姓名/院系资料');
    }
    HttpClient.setApiSessionId(session.sessionId);
    await Promise.all([
      Preferences.set({ key: SESSION_ID_KEY, value: session.sessionId }),
      session.uid
        ? Preferences.set({ key: SESSION_UID_KEY, value: session.uid })
        : Preferences.remove({ key: SESSION_UID_KEY }),
      session.aesKey
        ? Preferences.set({ key: SESSION_AES_KEY, value: session.aesKey })
        : Preferences.remove({ key: SESSION_AES_KEY }),
      session.aesIv
        ? Preferences.set({ key: SESSION_AES_IV_KEY, value: session.aesIv })
        : Preferences.remove({ key: SESSION_AES_IV_KEY }),
    ]).catch(() => undefined);
    return session;
  }
}
