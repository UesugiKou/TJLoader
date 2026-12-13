/**
 * 图书馆空间预约系统（space.tongji.edu.cn）只读探针（上海运行）。
 * 真凭证仅从 TJLOADER_TEST_USER/PASS 读；只登录 + 只读接口，
 * 不预约、不取消。绝不打印凭证/Cookie/token/cas 值，只报形状。
 * 座位预约全流程只读探针（quickSelect/Seat/date/Seat/seat）。
 * 用法：source ~/.tjloader-test-env && NODE_TLS_REJECT_UNAUTHORIZED=0 \
 *   npx vite-node scripts/probe-seat-flow.ts --real
 * （space 站 TLS 证书链不完整，探针临时关校验；应用端另行处理。）
 */
import { HttpClient, LOGIN_TIMEOUT_MS } from '../src/services/http';
import { SessionCookieJar, parseIamLoginPage, CasLoginService } from '../src/services/casLogin';

const USE_REAL = process.argv.includes('--real');
const USERNAME = USE_REAL ? (process.env.TJLOADER_TEST_USER ?? '') : '0000000';
const PASSWORD = USE_REAL ? (process.env.TJLOADER_TEST_PASS ?? '') : 'FakeTest123';
if (USE_REAL && (!USERNAME || !PASSWORD)) {
  console.error('缺少测试凭证环境变量');
  process.exit(2);
}

const SPACE = 'https://space.tongji.edu.cn';
type Ported = {
  submitAuthnEngineLogin: (
    parsedPage: ReturnType<typeof parseIamLoginPage>,
    loginPageUrl: string,
    jar: SessionCookieJar,
    credentials: { username: string; password: string }
  ) => Promise<{ status: string; postLocation?: string; message?: string }>;
};

function shape(v: unknown, depth = 0): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `array(${v.length})${v.length && depth < 2 ? `[${shape(v[0], depth + 1)}]` : ''}`;
  if (typeof v === 'object') {
    const keys = Object.keys(v as object);
    if (depth >= 2) return `{${keys.join(',')}}`;
    return `{${keys.map((k) => `${k}:${shape((v as Record<string, unknown>)[k], depth + 1)}`).join(', ')}}`;
  }
  return typeof v;
}

async function follow(jar: SessionCookieJar, startUrl: string, maxHops = 15) {
  let url = startUrl;
  for (let hop = 1; hop <= maxHops; hop++) {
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
    jar.ingestHeaders(res.headers, res.rawHeaders, url);
    const loc = res.headers.location ? String(res.headers.location) : '';
    const u = new URL(url);
    console.log(
      `hop${hop} ${res.status} ${u.hostname}${u.pathname}${u.search ? '?…' : ''}` +
        (loc ? ` -> ${new URL(loc, url).hostname}${new URL(loc, url).pathname}${new URL(loc, url).search || new URL(loc, url).hash ? '?…' : ''}` : '')
    );
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url).toString();
      continue;
    }
    return { res, finalUrl: url };
  }
  throw new Error('重定向跳数超限');
}

async function main() {
  const jar = new SessionCookieJar();
  // 1) IAM 登录页（经 all 入口链拿到登录页 URL 后提交，与既有探针一致）
  const entry = await follow(jar, 'https://all.tongji.edu.cn');
  console.log('入口落点:', new URL(entry.finalUrl).hostname + new URL(entry.finalUrl).pathname);
  const html = typeof entry.res.data === 'string' ? entry.res.data : '';
  const parsed = parseIamLoginPage(html, entry.finalUrl);
  const svc = CasLoginService as unknown as Ported;
  const auth = await svc.submitAuthnEngineLogin(parsed, entry.finalUrl, jar, {
    username: USERNAME,
    password: PASSWORD,
  });
  console.log('IAM 登录结果:', auth.status, auth.message ?? '');
  if (auth.status !== 'authenticated') return;
  if (auth.postLocation) await follow(jar, auth.postLocation);

  // 2) space OAuth 入口：期望 IAM 静默授权后回 /api/Oauth3/login?code= 再跳 /h5/#/cas?cas=
  const landed = await follow(jar, `${SPACE}/api/Oauth3/login`);
  const finalUrl = landed.finalUrl;
  const casMatch = finalUrl.match(/[?&#]cas=([^&#]+)/);
  console.log('space 落点路径:', new URL(finalUrl).pathname, 'cas 参数:', casMatch ? `有(len=${casMatch[1].length})` : '无');
  if (!casMatch) {
    console.log('落点响应形状:', shape(landed.res.data).slice(0, 500));
    return;
  }

  // 3) cas 换 token
  const casRes = await HttpClient.request<unknown>(`${SPACE}/api/cas/user`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: { cas: decodeURIComponent(casMatch[1]) },
    skipStoredCookies: true,
    skipApiSession: true,
    timeout: LOGIN_TIMEOUT_MS,
  });
  jar.ingestHeaders(casRes.headers, casRes.rawHeaders, `${SPACE}/api/cas/user`);
  const casData = casRes.data as { code?: number; msg?: string; member?: Record<string, unknown> };
  console.log('cas/user:', casRes.status, 'code=', casData?.code, 'msg=', casData?.msg);
  console.log('member 形状:', shape(casData?.member).slice(0, 800));
  const token = typeof casData?.member?.token === 'string' ? (casData.member.token as string) : '';
  if (!token) return;
  console.log('token: 有 len=', token.length);

  // 4) 只读接口形状
  const post = async (path: string, body: Record<string, unknown> = {}) => {
    const cookie = jar.getCookieHeaderForUrl(`${SPACE}${path}`);
    const res = await HttpClient.request<unknown>(`${SPACE}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `bearer ${token}`,
        lang: 'zh',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: { ...body, authorization: `bearer ${token}` },
      skipStoredCookies: true,
      skipApiSession: true,
      timeout: LOGIN_TIMEOUT_MS,
    });
    const d = res.data as { code?: number; msg?: string; data?: unknown };
    console.log(`${path}: ${res.status} code=${d?.code} msg=${d?.msg ?? ''} data=${shape(d?.data).slice(0, 900)}`);
    return d;
  };

  const qs = await post('/reserve/index/quickSelect', { id: 1, premisesIds: ['1'] });
  const qd = (qs?.data ?? {}) as Record<string, any>;
  const day = String(qd.date?.[0] ?? '');
  const area = (qd.area ?? []).find((a:any)=>a.id==='116') ?? qd.area?.[0];
  console.log('day', day, 'area', area?.id, area?.nameMerge);

  const detail = await post('/reserve/index/detail', { id: 1, areaId: area.id, date: day });
  console.log('detail data:', JSON.stringify(detail?.data ?? null).slice(0, 2000));

  const sd = await post('/api/Seat/date', { build_id: area.id });
  console.log('Seat/date build_id=area:', JSON.stringify(sd?.data ?? null).slice(0, 1500));
  const times = Array.isArray(sd?.data) ? sd.data[0]?.times : null;
  console.log('times[0]:', JSON.stringify(times?.[0] ?? null), 'times count', Array.isArray(times)?times.length:times);

  const seg = Array.isArray(times) ? times.find((t:any)=>t.status==1) ?? times[0] : null;
  if (seg) {
    const seat = await post('/api/Seat/seat', { area: area.id, segment: seg.id, day, startTime: seg.start, endTime: seg.end });
    const rows = Array.isArray(seat?.data) ? seat.data : [];
    console.log('Seat/seat count:', rows.length, 'first:', JSON.stringify(rows[0] ?? null).slice(0,700));
    console.log('seat status values:', [...new Set(rows.map((r:any)=>JSON.stringify(r.status ?? r.state ?? r.is_free)))].join(','));
    const map = await post('/api/seat/map', { area: area.id, segment: seg.id, day });
    console.log('seat/map:', JSON.stringify(map?.data ?? null).slice(0,500));
  }
}
main().catch((e) => {
  console.error('探针失败:', e instanceof Error ? e.message : String(e));
  process.exit(1);
});
