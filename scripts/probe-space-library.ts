/**
 * 图书馆空间预约系统（space.tongji.edu.cn）只读探针（上海运行）。
 * 真凭证仅从 TJLOADER_TEST_USER/PASS 读；只登录 + 只读接口，
 * 不预约、不取消。绝不打印凭证/Cookie/token/cas 值，只报形状。
 * 用法：source ~/.tjloader-test-env && NODE_TLS_REJECT_UNAUTHORIZED=0 \
 *   npx vite-node scripts/probe-space-library.ts --real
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

  const dates = await post('/api/Seminar/date');
  console.log('seminar dates:', JSON.stringify(dates?.data));
  const day = Array.isArray(dates?.data) ? String(dates.data[0]) : '';
  const detail = await post('/api/Seminar/detail', { id: '44', day });
  console.log('seminar detail44:', JSON.stringify(detail?.data).slice(0, 1800));
  const sem = await post('/api/Seminar/seminar', { room: '44', area: '1', day });
  console.log('seminar slots44:', JSON.stringify(sem?.data).slice(0, 2200));
  const sem2 = await post('/api/Seminar/seminar', { room: '44', area: '37', day });
  console.log('seminar slots44/37 code:', sem2?.code, sem2?.msg);
  await post('/api/Seat/date', { build_id: '1' });
  await post('/api/Seat/tree', { date: day });
  const studyOpen = await post('/api/Study/StudyOpenTime', { area: '34' });
  console.log('studyOpen34:', JSON.stringify(studyOpen?.data).slice(0, 1200));
  const firstOpen = Array.isArray(studyOpen?.data) ? (studyOpen.data[0] as Record<string, unknown>) : null;
  if (firstOpen) {
    const area = await post('/api/Study/StudyArea', {
      area: '34',
      begdate: firstOpen.startDay,
      enddate: firstOpen.endDay,
    });
    console.log('studyArea34 seats:', Array.isArray(area?.data) ? area.data.length : area?.data,
      JSON.stringify(Array.isArray(area?.data) ? area.data[0] : area?.data).slice(0, 700));
  }
  const mySeat = await post('/api/Member/seat');
  const rows = (mySeat?.data as { data?: Record<string, unknown>[] })?.data ?? [];
  console.log('mySeat first keys/status:', rows[0] ? Object.keys(rows[0]).join(',') : '(none)',
    rows[0]?.status, rows[0]?.statusName);
}

main().catch((e) => {
  console.error('探针失败:', e instanceof Error ? e.message : String(e));
  process.exit(1);
});
