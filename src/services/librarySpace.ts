/**
 * 图书馆空间预约（space.tongji.edu.cn）原生接入。
 *
 * 已确认事实（2026-12-12/13 只读探针验证）：
 * - 入口 GET /api/Oauth3/login 302 到 IAM OAuth2（client_id=SYS20230204），
 *   IAM 已有会话时静默授权，回 /api/Oauth3/login?code= 后 302 到
 *   /h5/?cas=<32位>；POST /api/cas/user {cas} 换 member.token。
 * - 接口同域 /api/，JSON；鉴权头 Authorization: bearer <token>（小写
 *   bearer），请求体同时带 authorization 字段；code=1 成功，
 *   code=10001 未登录。
 * - 类别：座位预约/研习室预约/常用预约/研修座位/考研座位。
 *   研习室（Seminar）树/日期/占用时段已实测可用。
 * - 座位预约走新接口（2026-12-13 校内 VPN 容器只读探针实测）：
 *   POST /reserve/index/quickSelect {id:1, premisesIds?}（code=0 成功，
 *   缺 id 返回伪装 404）返回 premises/storey/area（各含 total_num/
 *   free_num，storey.parentId=馆舍、area.parentId=楼层）与 date[7]；
 *   POST /api/Seat/date {build_id:区域id}（code=1）返回
 *   [{day, times:[{id=segment,status,start,end}]}]（今明 2 天）；
 *   POST /api/Seat/seat {area,segment,day,startTime,endTime}（code=1）
 *   返回座位列表，status='1'/status_name='空闲' 为可约；
 *   提交 POST /api/Seat/confirm（AES，字段 {seat_id, segment}，
 *   取自官方前端，未做真实预约验证）；取消 POST /api/Space/cancel
 *   {id}（code=1）。旧 /api/Seat/tree 方法已被服务端删除。
 * - 研习室：POST /api/Seminar/tree（校区>楼层>房间，房间含 type_id）、
 *   /api/Seminar/date（可约日期数组）、/api/Seminar/seminar
 *   {room, area, day} 返回开放时段 startTime/endTime（秒）、
 *   minTime/maxTime（分钟）、minPerson/maxPerson 与占用 list。
 * - 预约提交：多人/通用 POST /api/Seminar/roomConfirm（明文），
 *   单人 POST /reserve/index/confirm（请求体 AES 加密，见下）；
 *   字段形状取自官方前端 bundle，未做真实预约验证，服务端 msg
 *   原样透传给用户。取消 POST /api/space/seminarCancel {id}。
 * - 我的预约：/api/Member/seminar、/api/Member/seat、/api/Member/room
 *   {page, limit}。
 * - 确认类接口加密：AES-128-CBC/PKCS7，key=当日 YYYYMMDD+其逆序，
 *   iv 为前端固定串，密文 base64 放 {aesjson}（官方前端同算法）。
 * - 该站 TLS 证书链不完整（只发叶子证书）：Node/curl 校验失败，
 *   原生端能否建连待真机验证；失败时明确报错并给外部打开入口。
 * - token 只存内存，不落日志、不持久化；绝不向 space 单独提交
 *   账号密码，IAM 会话失效走现有 ensureValidSession 重登。
 */
import { HttpClient, LOGIN_TIMEOUT_MS } from './http';
import { SessionCookieJar, CasLoginService } from './casLogin';
import { CookieStorageService } from './cookieStorage';
import { logger } from './logger';

export const LIBRARY_SPACE_BASE_URL = 'https://space.tongji.edu.cn';
const SPACE_OAUTH_ENTRY = `${LIBRARY_SPACE_BASE_URL}/api/Oauth3/login`;

/* ================= 纯逻辑 ================= */

export interface SpaceTreeNode {
  id: string;
  name: string;
  parentId: string;
  typeId?: string;
  nameMerge?: string;
  children: SpaceTreeNode[];
}

export function parseSpaceTree(raw: unknown): SpaceTreeNode[] {
  if (!Array.isArray(raw)) return [];
  const out: SpaceTreeNode[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id ?? '');
    const name = String(r.name ?? '');
    if (!id || !name) continue;
    out.push({
      id,
      name,
      parentId: String(r.parentId ?? ''),
      typeId: r.type_id != null ? String(r.type_id) : undefined,
      nameMerge: typeof r.nameMerge === 'string' ? r.nameMerge : undefined,
      children: parseSpaceTree(r.children),
    });
  }
  return out;
}

export interface OccupiedSlot {
  begin: number; // 秒
  end: number;
}

export interface SeminarDayInfo {
  openBegin: number;
  openEnd: number;
  minMinutes: number;
  maxMinutes: number;
  minPerson: number;
  maxPerson: number;
  occupied: OccupiedSlot[];
}

export function parseSeminarDay(raw: unknown): SeminarDayInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, d = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const occupied: OccupiedSlot[] = [];
  if (Array.isArray(r.list)) {
    for (const item of r.list) {
      if (!item || typeof item !== 'object') continue;
      const s = item as Record<string, unknown>;
      const begin = num(s.beginTime);
      const end = num(s.endTime);
      if (begin > 0 && end > begin) occupied.push({ begin, end });
    }
  }
  occupied.sort((a, b) => a.begin - b.begin);
  return {
    openBegin: num(r.startTime),
    openEnd: num(r.endTime),
    minMinutes: num(r.minTime, 60),
    maxMinutes: num(r.maxTime, 240),
    minPerson: num(r.minPerson, 1),
    maxPerson: num(r.maxPerson, 1),
    occupied,
  };
}

/** 空闲时段 = 开放时段减占用时段（合并重叠占用）。 */
export function freeSlots(info: SeminarDayInfo): OccupiedSlot[] {
  const out: OccupiedSlot[] = [];
  let cursor = info.openBegin;
  for (const slot of info.occupied) {
    const begin = Math.max(slot.begin, info.openBegin);
    const end = Math.min(slot.end, info.openEnd);
    if (end <= cursor) continue;
    if (begin > cursor) out.push({ begin: cursor, end: Math.min(begin, info.openEnd) });
    cursor = Math.max(cursor, end);
    if (cursor >= info.openEnd) break;
  }
  if (cursor < info.openEnd) out.push({ begin: cursor, end: info.openEnd });
  return out.filter((s) => s.end > s.begin);
}

export function formatClock(sec: number): string {
  const d = new Date(sec * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 官方前端确认接口加密 key：YYYYMMDD + 逆序（16 字符）。 */
export function spaceAesKey(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const ymd = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`;
  return ymd + ymd.split('').reverse().join('');
}

/* ================= 座位预约纯逻辑 ================= */

export interface SeatPlace {
  id: string;
  name: string;
  parentId: string;
  topId: string;
  total: number;
  free: number;
}

export interface SeatQuickSelect {
  premises: SeatPlace[];
  storey: SeatPlace[];
  area: SeatPlace[];
  dates: string[];
}

function parseSeatPlaces(raw: unknown): SeatPlace[] {
  if (!Array.isArray(raw)) return [];
  const out: SeatPlace[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id ?? '');
    const name = String(r.name ?? '');
    if (!id || !name) continue;
    out.push({
      id,
      name,
      parentId: String(r.parentId ?? ''),
      topId: String(r.topId ?? ''),
      total: Number(r.total_num) || 0,
      free: Number(r.free_num) || 0,
    });
  }
  return out;
}

export function parseSeatQuickSelect(raw: unknown): SeatQuickSelect {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    premises: parseSeatPlaces(r.premises),
    storey: parseSeatPlaces(r.storey),
    area: parseSeatPlaces(r.area),
    dates: Array.isArray(r.date) ? r.date.map(String) : [],
  };
}

export interface SeatSegment {
  id: string;
  day: string;
  start: string;
  end: string;
  status: number;
}

/** /api/Seat/date 返回 [{day, times:[{id,status,start,end}]}]，拍平为时段列表。 */
export function parseSeatSegments(raw: unknown): SeatSegment[] {
  if (!Array.isArray(raw)) return [];
  const out: SeatSegment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const day = String(r.day ?? '');
    if (!day || !Array.isArray(r.times)) continue;
    for (const t of r.times) {
      if (!t || typeof t !== 'object') continue;
      const s = t as Record<string, unknown>;
      const id = String(s.id ?? '');
      if (!id) continue;
      out.push({
        id,
        day,
        start: String(s.start ?? ''),
        end: String(s.end ?? ''),
        status: Number(s.status) || 0,
      });
    }
  }
  return out;
}

export interface SeatItem {
  id: string;
  no: string;
  name: string;
  status: string;
  statusName: string;
  free: boolean;
  /** 平面图坐标（百分比，官方 seat-map 组件同字段）；无坐标时为 null。 */
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  /** in_label=1 才可点选（官网同规则）；字段缺失按 1。 */
  inLabel: boolean;
}

/** 平面图各状态底图（POST /api/seat/map {id:区域id}，官网 seat-map 同接口）。 */
export interface SeatMapImages {
  free: string;
  book: string;
  use: string;
  close: string;
  leave: string;
  not: string;
  config: string;
}

export function parseSeatMapImages(raw: unknown): SeatMapImages | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const url = (v: unknown) => {
    const t = String(v ?? '').trim();
    if (!t) return '';
    return /^https?:\/\//.test(t) ? t : `${LIBRARY_SPACE_BASE_URL}${t.startsWith('/') ? '' : '/'}${t}`;
  };
  const out: SeatMapImages = {
    free: url(r.free), book: url(r.book), use: url(r.use), close: url(r.close),
    leave: url(r.leave), not: url(r.not), config: url(r.config),
  };
  return out.free ? out : null;
}

/** 状态码→底图（官网 seat-map k() 同映射）。 */
export function seatMapImageFor(seat: SeatItem, images: SeatMapImages, selected: boolean): string {
  if (selected) return images.config || images.free;
  if (!seat.inLabel) return images.not;
  const st = Number(seat.status);
  if (st === 1) return images.free;
  if (st === 7) return images.leave;
  if ([2, 10, 11].includes(st)) return images.book;
  if ([6, 8, 9].includes(st)) return images.use;
  if ([3, 4, 5].includes(st)) return images.close;
  return images.not;
}

export function parseSeatList(raw: unknown): SeatItem[] {
  if (!Array.isArray(raw)) return [];
  const out: SeatItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id ?? '');
    if (!id) continue;
    const status = String(r.status ?? '');
    const statusName = String(r.status_name ?? '');
    const num = (v: unknown) => {
      const n = Number(v);
      return v === '' || v == null || !Number.isFinite(n) ? null : n;
    };
    out.push({
      id,
      no: String(r.no ?? ''),
      name: String(r.name ?? r.no ?? id),
      status,
      statusName,
      free: (status === '1' || statusName === '空闲') && String(r.in_label ?? '1') === '1',
      x: num(r.point_x),
      y: num(r.point_y),
      w: num(r.width),
      h: num(r.height),
      inLabel: String(r.in_label ?? '1') === '1',
    });
  }
  return out;
}

const SPACE_AES_IV = 'ZZWBKJ_ZHIHUAWEI';

export async function encryptSpacePayload(payload: unknown): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(spaceAesKey()),
    { name: 'AES-CBC' },
    false,
    ['encrypt']
  );
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-CBC', iv: enc.encode(SPACE_AES_IV) },
    key,
    enc.encode(JSON.stringify(payload))
  );
  let bin = '';
  for (const b of new Uint8Array(cipher)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/* ================= 会话与接口 ================= */

interface SpaceResponse {
  code?: number;
  msg?: string;
  data?: unknown;
  member?: { token?: string; id?: string };
}

export interface MyBooking {
  id: string;
  name: string;
  status: string;
  statusName: string;
  beginText: string;
  endText: string;
  kind: 'seminar' | 'seat' | 'room';
}

export class LibrarySpaceService {
  private static token = '';
  private static memberId = '';
  private static jar: SessionCookieJar | null = null;
  private static inflight: Promise<void> | null = null;

  static resetSession(): void {
    this.token = '';
    this.memberId = '';
    this.jar = null;
  }

  private static async seedJar(): Promise<SessionCookieJar> {
    const jar = new SessionCookieJar();
    try {
      const sessions = await CookieStorageService.getAllDomainSessions();
      for (const session of Object.values(sessions)) {
        for (const [name, value] of Object.entries(session.cookies || {})) {
          jar.put({
            name,
            value,
            domain: session.domain,
            hostOnly: false,
            path: '/',
            httpOnly: false,
            secure: true,
            isExpired: false,
          });
        }
      }
    } catch {
      /* 无已存会话时靠重登流程 */
    }
    return jar;
  }

  /** 静默换取 space token：OAuth 入口跟随重定向，落点 cas 参数换 token。 */
  private static async exchangeSession(allowRelogin: boolean): Promise<void> {
    const jar = await this.seedJar();
    let url = SPACE_OAUTH_ENTRY;
    let cas = '';
    let landedOnLogin = false;
    for (let hop = 0; hop < 15; hop++) {
      if (url.startsWith('http://') && url.includes('.tongji.edu.cn')) {
        url = `https://${url.slice('http://'.length)}`;
      }
      const casMatch = url.match(/[?&#]cas=([^&#]+)/);
      if (casMatch) {
        cas = decodeURIComponent(casMatch[1]);
        break;
      }
      const cookie = jar.getCookieHeaderForUrl(url);
      const headers: Record<string, string> = {};
      if (cookie) headers.Cookie = cookie;
      const res = await HttpClient.request<unknown>(url, {
        method: 'GET',
        headers,
        disableRedirects: true,
        skipStoredCookies: true,
        skipApiSession: true,
        timeout: LOGIN_TIMEOUT_MS,
      });
      const effectiveUrl = res.url || url;
      jar.ingestHeaders(res.headers, res.rawHeaders, effectiveUrl);
      const loc = res.headers.location ? String(res.headers.location) : '';
      if (res.status >= 300 && res.status < 400 && loc) {
        url = new URL(loc, url).toString();
        continue;
      }
      landedOnLogin = effectiveUrl.includes('ActionAuthChain');
      const bodyCas =
        typeof res.data === 'string' ? res.data.match(/[?&#]cas=([^&#"']+)/) : null;
      if (bodyCas) cas = decodeURIComponent(bodyCas[1]);
      break;
    }
    if (!cas && landedOnLogin) {
      if (!allowRelogin) {
        throw new Error('统一身份认证会话已失效，请先重新登录后再预约。');
      }
      const authRes = await CasLoginService.ensureValidSession();
      if (authRes.status !== 'success') throw new Error(authRes.message);
      return this.exchangeSession(false);
    }
    if (!cas) {
      throw new Error('图书馆空间预约系统未返回登录凭据（cas），请稍后重试或在外部浏览器打开。');
    }
    const res = await HttpClient.request<SpaceResponse>(`${LIBRARY_SPACE_BASE_URL}/api/cas/user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: { cas },
      skipStoredCookies: true,
      skipApiSession: true,
      timeout: LOGIN_TIMEOUT_MS,
    });
    jar.ingestHeaders(res.headers, res.rawHeaders, `${LIBRARY_SPACE_BASE_URL}/api/cas/user`);
    const data = res.data;
    if (!data || data.code !== 1 || !data.member?.token) {
      throw new Error(data?.msg || '图书馆空间预约登录失败');
    }
    this.token = data.member.token;
    this.memberId = data.member.id ?? '';
    this.jar = jar;
    logger.info('[LibrarySpace] 会话换取完成（token 不记日志）');
  }

  private static async ensureSession(): Promise<void> {
    if (this.token) return;
    if (!this.inflight) {
      this.inflight = this.exchangeSession(true).finally(() => {
        this.inflight = null;
      });
    }
    await this.inflight;
  }

  private static async post(
    path: string,
    body: Record<string, unknown> = {},
    encrypt = false
  ): Promise<SpaceResponse> {
    await this.ensureSession();
    for (let round = 0; round < 2; round++) {
      const auth = `bearer ${this.token}`;
      // 官方前端拦截器：加密接口先对原 body 做 AES，再在外层补 authorization。
      const payload: Record<string, unknown> = encrypt
        ? { aesjson: await encryptSpacePayload(body), authorization: auth }
        : { ...body, authorization: auth };
      const cookie = this.jar?.getCookieHeaderForUrl(`${LIBRARY_SPACE_BASE_URL}${path}`);
      const res = await HttpClient.request<SpaceResponse>(`${LIBRARY_SPACE_BASE_URL}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: auth,
          lang: 'zh',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: payload,
        skipStoredCookies: true,
        skipApiSession: true,
        timeout: LOGIN_TIMEOUT_MS,
      });
      const data = res.data;
      if (data && data.code === 10001 && round === 0) {
        this.token = '';
        await this.ensureSession();
        continue;
      }
      if (!data || typeof data !== 'object') {
        throw new Error(`图书馆空间预约接口返回异常（${res.status}）`);
      }
      return data;
    }
    throw new Error('图书馆空间预约登录已失效，请重试。');
  }

  private static async postOk(
    path: string,
    body: Record<string, unknown> = {},
    encrypt = false,
    okCodes: number[] = [1]
  ): Promise<unknown> {
    const data = await this.post(path, body, encrypt);
    if (data.code == null || !okCodes.includes(data.code)) {
      throw new Error(data.msg || '图书馆空间预约接口返回失败');
    }
    return data.data;
  }

  static async fetchSeminarTree(): Promise<SpaceTreeNode[]> {
    return parseSpaceTree(await this.postOk('/api/Seminar/tree'));
  }

  static async fetchSeminarDates(): Promise<string[]> {
    const data = await this.postOk('/api/Seminar/date');
    return Array.isArray(data) ? data.map(String) : [];
  }

  static async fetchSeminarDay(roomId: string, campusId: string, day: string): Promise<SeminarDayInfo> {
    const info = parseSeminarDay(
      await this.postOk('/api/Seminar/seminar', { room: roomId, area: campusId, day })
    );
    if (!info) throw new Error('研习室时段数据异常');
    return info;
  }

  /**
   * 提交研习室预约。single=true 走单人加密接口，否则通用接口。
   * 字段形状取自官方前端；服务端拒绝时 msg 原样抛出。
   */
  static async bookSeminar(params: {
    roomId: string;
    day: string;
    startClock: string;
    endClock: string;
    title: string;
    content: string;
    mobile: string;
    single: boolean;
  }): Promise<string> {
    const { roomId, day, startClock, endClock, title, content, mobile, single } = params;
    if (single) {
      const data = await this.post(
        '/reserve/index/confirm',
        {
          id: 3,
          room: roomId,
          title,
          content,
          mobile,
          applyType: 2,
          open: 0,
          file_name: '',
          file_url: '',
          startDay: day,
          endDay: day,
          applyDate: [{ date: day }],
          applyTime: [{ startTime: startClock, endTime: endClock }],
        },
        true
      );
      if (data.code !== 1 && data.code !== 0) throw new Error(data.msg || '预约提交失败');
      return data.msg || '预约成功';
    }
    const data = await this.post('/api/Seminar/roomConfirm', {
      title,
      content,
      mobile,
      room: roomId,
      applyId: roomId,
      applyType: 5,
      open: 0,
      file_name: '',
      file_url: '',
      member_id: this.memberId,
      applyDate: [{ date: day }],
      applyTime: [{ startTime: startClock, endTime: endClock }],
    });
    if (data.code !== 1 && data.code !== 0) throw new Error(data.msg || '预约提交失败');
    return data.msg || '预约成功';
  }

  static async cancelSeminar(id: string): Promise<string> {
    const data = await this.post('/api/space/seminarCancel', { id });
    if (data.code !== 1) throw new Error(data.msg || '取消失败');
    return data.msg || '已取消';
  }

  /* ================= 座位预约 ================= */

  /** 馆舍/楼层/区域与空余数。premisesId 给定时只返回该馆舍的楼层/区域。 */
  static async fetchSeatQuickSelect(premisesId?: string): Promise<SeatQuickSelect> {
    const body: Record<string, unknown> = { id: 1 };
    if (premisesId) body.premisesIds = [premisesId];
    return parseSeatQuickSelect(
      await this.postOk('/reserve/index/quickSelect', body, false, [0])
    );
  }

  /** 某区域可约日期与时段（segment）。 */
  static async fetchSeatSegments(areaId: string): Promise<SeatSegment[]> {
    return parseSeatSegments(await this.postOk('/api/Seat/date', { build_id: areaId }));
  }

  static async fetchSeats(areaId: string, segment: SeatSegment): Promise<SeatItem[]> {
    return parseSeatList(
      await this.postOk('/api/Seat/seat', {
        area: areaId,
        segment: segment.id,
        day: segment.day,
        startTime: segment.start,
        endTime: segment.end,
      })
    );
  }

  /** 区域平面图底图（各状态一张整图，座位按坐标裁切显示）。 */
  static async fetchSeatMap(areaId: string): Promise<SeatMapImages | null> {
    try {
      return parseSeatMapImages(await this.postOk('/api/seat/map', { id: areaId }));
    } catch {
      return null;
    }
  }

  /**
   * 提交座位预约。字段 {seat_id, segment} 取自官方前端，
   * /api/Seat/confirm 为 AES 加密接口；服务端 msg 原样透传。
   */
  static async bookSeat(seatId: string, segmentId: string): Promise<string> {
    const data = await this.post(
      '/api/Seat/confirm',
      { seat_id: seatId, segment: segmentId },
      true
    );
    if (data.code !== 1 && data.code !== 0) throw new Error(data.msg || '座位预约提交失败');
    return data.msg || '预约成功';
  }

  static async cancelSeat(id: string): Promise<string> {
    const data = await this.post('/api/Space/cancel', { id });
    if (data.code !== 1) throw new Error(data.msg || '取消失败');
    return data.msg || '已取消';
  }

  static async fetchMyBookings(): Promise<MyBooking[]> {
    const kinds: Array<{ kind: MyBooking['kind']; path: string }> = [
      { kind: 'seminar', path: '/api/Member/seminar' },
      { kind: 'seat', path: '/api/Member/seat' },
      { kind: 'room', path: '/api/Member/room' },
    ];
    const out: MyBooking[] = [];
    for (const { kind, path } of kinds) {
      try {
        const data = await this.postOk(path, { page: 1, limit: 20 });
        const rows = Array.isArray(data)
          ? data
          : Array.isArray((data as { data?: unknown })?.data)
            ? ((data as { data: unknown[] }).data as unknown[])
            : [];
        for (const row of rows) {
          if (!row || typeof row !== 'object') continue;
          const r = row as Record<string, unknown>;
          out.push({
            id: String(r.id ?? ''),
            name: String(r.nameMerge ?? r.name ?? '预约'),
            status: String(r.status ?? ''),
            statusName: String(r.statusName ?? r.status ?? ''),
            beginText: String(r.beginTimestamp ?? r.start ?? r.day ?? ''),
            endText: String(r.endTimestamp ?? r.end ?? ''),
            kind,
          });
        }
      } catch (err) {
        logger.warn(`[LibrarySpace] 我的预约 ${kind} 拉取失败: ${err instanceof Error ? err.message : err}`);
      }
    }
    return out;
  }
}
