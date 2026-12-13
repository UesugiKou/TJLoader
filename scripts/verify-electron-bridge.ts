// Electron 直连桥验证：内存 Cookie Jar 与手动重定向跟随。
// 用本地 HTTP 服务器模拟登录链的两跳（Set-Cookie → 302 → 带 Cookie 的下一跳），
// 不依赖 Tongji 直连、不含真实凭据。
// 运行：npm run test:electron-bridge
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MemoryCookieJar } from '../electron/cookieJar';
import { createDirectFetcher, isTongjiHost } from '../electron/directFetch';
import { isAllowedExternalUrl } from '../electron/externalOpen';
import { sanitizeWindowState } from '../electron/windowState';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ Assertion Failed: ${message}`);
    process.exit(1);
  }
  console.log(`✅ Passed: ${message}`);
}

async function runBridgeTests() {
  console.log('====================================================');
  console.log('   🌉 运行 Electron 直连桥验证');
  console.log('====================================================\n');

  // ---------- 1. Cookie Jar 单元测试 ----------
  console.log('--- 测试 1: Jar 基本存取 ---');
  const jar = new MemoryCookieJar();
  jar.ingest(['session=mock-session-123; Path=/; HttpOnly'], 'http://127.0.0.1/');
  assert(
    jar.getCookieHeader('http://127.0.0.1/check') === 'session=mock-session-123',
    '同域请求带上 Cookie',
  );
  assert(jar.getCookieHeader('http://127.0.0.1:8080/check') === 'session=mock-session-123', '端口不影响匹配');
  assert(jar.getCookieHeader('http://example.com/') === null, '外域不带 Cookie');

  console.log('--- 测试 2: Domain 属性允许子域 ---');
  jar.ingest(['parent=1; Domain=example.com; Path=/'], 'http://example.com/');
  assert(
    jar.getCookieHeader('http://sub.example.com/')?.includes('parent=1') ?? false,
    'Domain 属性的 Cookie 可用于子域',
  );
  assert(
    jar.getCookieHeader('http://other.com/') === null,
    'Domain 属性的 Cookie 不用于无关域',
  );

  console.log('--- 测试 3: Path 前缀与过期 ---');
  jar.ingest(['scoped=dark; Path=/app'], 'http://127.0.0.1/');
  assert(
    jar.getCookieHeader('http://127.0.0.1/app/page')?.includes('scoped=dark') ?? false,
    'Path 前缀匹配的请求带上 Cookie',
  );
  assert(
    !(jar.getCookieHeader('http://127.0.0.1/other')?.includes('scoped=dark') ?? false),
    'Path 不匹配的请求不带该 Cookie',
  );
  jar.ingest(['gone=1; Max-Age=0'], 'http://127.0.0.1/');
  assert(
    !(jar.getCookieHeader('http://127.0.0.1/')?.includes('gone=1') ?? false),
    'Max-Age=0 的 Cookie 立即失效',
  );
  jar.ingest(['old=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT'], 'http://127.0.0.1/');
  assert(
    !(jar.getCookieHeader('http://127.0.0.1/')?.includes('old=1') ?? false),
    '已过期的 Cookie 不生效',
  );

  console.log('--- 测试 4: 白名单判定 ---');
  assert(isTongjiHost('iam.tongji.edu.cn'), 'iam.tongji.edu.cn 在白名单内');
  assert(isTongjiHost('tongji.edu.cn'), 'tongji.edu.cn 本身在白名单内');
  assert(!isTongjiHost('evil-tongji.edu.cn'), 'evil-tongji.edu.cn 不在白名单内');
  assert(!isTongjiHost('tongji.edu.cn.evil.com'), 'tongji.edu.cn.evil.com 不在白名单内');
  assert(!isTongjiHost('example.com'), 'example.com 不在白名单内');

  // ---------- 2. 本地服务器集成测试 ----------
  console.log('--- 测试 5: 本地服务器集成（重定向 + Cookie 透传） ---');
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/set') {
      res.writeHead(302, {
        Location: '/check',
        'Set-Cookie': [
          'session=mock-session-123; Path=/; HttpOnly',
          'prefs=dark; Path=/app',
        ],
      });
      res.end();
      return;
    }
    if (url === '/login') {
      res.writeHead(303, { Location: '/done' });
      res.end();
      return;
    }
    if (url === '/keep') {
      res.writeHead(307, { Location: '/keep2' });
      res.end();
      return;
    }
    if (url === '/keep2') {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf-8');
      });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ method: req.method, body }));
      });
      return;
    }
    // /check、/done、/app/page：回显收到的 Cookie 与方法
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ method: req.method, cookie: req.headers.cookie ?? null }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const testJar = new MemoryCookieJar();
  const fetchLocal = createDirectFetcher({
    isAllowedHost: (host) => host === '127.0.0.1',
    jar: testJar,
  });

  try {
    // 302 跟随 + Cookie 透传：/set 下发两条 Cookie，/check 应收到 session（Path=/），
    // 不应收到 prefs（Path=/app）。
    const r1 = await fetchLocal(`${base}/set`);
    assert(r1.status === 200, '302 跟随后最终状态 200');
    assert(r1.finalUrl === `${base}/check`, 'finalUrl 为重定向目标');
    assert(r1.redirectCount === 1, 'redirectCount=1');
    const checkBody = JSON.parse(r1.body) as { cookie: string | null };
    assert(
      checkBody.cookie?.includes('session=mock-session-123') ?? false,
      '重定向后的请求带上了上一跳的 Cookie',
    );
    assert(
      !(checkBody.cookie?.includes('prefs=dark') ?? false),
      'Path=/app 的 Cookie 不发给 /check',
    );
    assert(!('set-cookie' in r1.headers), '返回头里不含 Set-Cookie 值');
    assert(testJar.size === 2, 'Jar 里存了两条 Cookie');

    // Path 匹配：/app/page 应收到 prefs。
    const r2 = await fetchLocal(`${base}/app/page`);
    const appBody = JSON.parse(r2.body) as { cookie: string | null };
    assert(appBody.cookie?.includes('prefs=dark') ?? false, '/app/page 收到 Path=/app 的 Cookie');

    // 303 转 GET。
    const r3 = await fetchLocal(`${base}/login`, { method: 'POST', body: 'user=x' });
    const doneBody = JSON.parse(r3.body) as { method: string };
    assert(r3.finalUrl === `${base}/done`, '303 跟随到 /done');
    assert(doneBody.method === 'GET', '303 后方法转为 GET');

    // 307 保持 POST + body。
    const r4 = await fetchLocal(`${base}/keep`, { method: 'POST', body: 'keep-me' });
    const keepBody = JSON.parse(r4.body) as { method: string; body: string };
    assert(r4.finalUrl === `${base}/keep2`, '307 跟随到 /keep2');
    assert(keepBody.method === 'POST', '307 保持 POST');
    assert(keepBody.body === 'keep-me', '307 保持请求体');

    // 显式 Cookie 头与 jar 合并（2026-12-09 Electron 接线新增：此前显式头存在时
    // jar 的 Cookie 会被整条丢弃，回种旧会话时会丢掉主进程 jar 的新鲜会话）。
    testJar.ingest(['shared=jar-value; Path=/'], `${base}/`);
    const r5 = await fetchLocal(`${base}/check`, {
      headers: { Cookie: 'shared=explicit-value; extra=1' },
    });
    const mergeBody = JSON.parse(r5.body) as { cookie: string | null };
    assert(
      mergeBody.cookie?.includes('shared=explicit-value') ?? false,
      '显式 Cookie 头里的同名值优先于 jar',
    );
    assert(
      !(mergeBody.cookie?.includes('shared=jar-value') ?? false),
      '同名 Cookie 不出现 jar 里的旧值',
    );
    assert(mergeBody.cookie?.includes('extra=1') ?? false, '显式头里的其他 Cookie 正常发出');
    assert(
      mergeBody.cookie?.includes('session=mock-session-123') ?? false,
      '显式头存在时 jar 里的其他 Cookie 不丢失',
    );

    // 白名单拒绝。
    let rejected = false;
    try {
      await fetchLocal('http://example.com/');
    } catch (e) {
      rejected = String((e as Error).message).includes('白名单');
    }
    assert(rejected, '非白名单域名被拒绝');
  } finally {
    server.close();
  }

  // ---------- 3. 会话持久化 / 外部打开 / 窗口状态 ----------
  console.log('--- 测试 6: Jar 序列化往返 ---');
  const jarA = new MemoryCookieJar();
  jarA.ingest(
    ['sess=mock-1; Path=/; HttpOnly', 'pref=dark; Domain=tongji.edu.cn; Path=/; Max-Age=86400'],
    'https://iam.tongji.edu.cn/'
  );
  const serialized = jarA.serialize();
  assert(serialized.length === 2, '序列化含会话 Cookie 与持久 Cookie');
  const jarB = new MemoryCookieJar();
  const restored = jarB.restore(
    JSON.parse(JSON.stringify(serialized)) as unknown,
    isTongjiHost
  );
  assert(restored === 2, '恢复条数正确');
  assert(
    jarB.getCookieHeader('https://iam.tongji.edu.cn/')?.includes('sess=mock-1') ?? false,
    '恢复后会话 Cookie 可用（重启免重登）'
  );
  assert(
    jarB.getCookieHeader('https://1.tongji.edu.cn/')?.includes('pref=dark') ?? false,
    '恢复后 Domain Cookie 子域可用'
  );
  const jarC = new MemoryCookieJar();
  const restoredFiltered = jarC.restore(
    [
      { name: 'evil', value: 'x', domain: 'example.com', hostOnly: true, path: '/', expiresAt: null, secure: false },
      { name: 'old', value: 'x', domain: 'iam.tongji.edu.cn', hostOnly: true, path: '/', expiresAt: Date.now() - 1000, secure: false },
      { name: 'ok', value: 'y', domain: 'iam.tongji.edu.cn', hostOnly: true, path: '/', expiresAt: null, secure: true },
      'garbage',
      null,
    ],
    isTongjiHost
  );
  assert(restoredFiltered === 1, '恢复过滤外域/过期/坏形状，只留白名单未过期');
  assert(jarC.restore('not-array', isTongjiHost) === 0, '恢复非数组输入返回 0');
  jarB.clear();
  assert(jarB.size === 0 && jarB.serialize().length === 0, 'clear 后序列化为空（登出清除）');

  console.log('--- 测试 7: 外部打开白名单 ---');
  assert(isAllowedExternalUrl('https://look.tongji.edu.cn/coursevideo?id=1'), 'Look 回放深链可外开');
  assert(isAllowedExternalUrl('http://v.tongji.edu.cn/Client/CourseVideo'), 'V 云媒体 http 可外开');
  assert(isAllowedExternalUrl('https://tjloader.uesugikou.uk/downloads/nightly/'), '自托管下载页可外开');
  assert(!isAllowedExternalUrl('https://example.com/'), '外域拒绝外开');
  assert(!isAllowedExternalUrl('https://tongji.edu.cn.evil.com/'), '后缀伪造域拒绝');
  assert(!isAllowedExternalUrl('file:///etc/passwd'), 'file 协议拒绝');
  assert(!isAllowedExternalUrl('javascript:alert(1)'), 'javascript 协议拒绝');
  assert(!isAllowedExternalUrl('not a url'), '非法 URL 拒绝');

  console.log('--- 测试 8: 窗口状态校验 ---');
  assert(sanitizeWindowState(null).width === 1280, '无状态回退默认尺寸');
  const clamped = sanitizeWindowState({ width: 100, height: 99999, x: 10.6, y: 'bad', maximized: true });
  assert(clamped.width === 960 && clamped.height === 10000, '尺寸钳制到合理范围');
  assert(clamped.x === 11 && clamped.y === undefined && clamped.maximized === true, '位置校验与最大化标记');
  assert(sanitizeWindowState('garbage').height === 800, '坏形状回退默认');

  console.log('\n====================================================');
  console.log('   🎉 Electron 直连桥验证全部通过！');
  console.log('====================================================');
}

runBridgeTests().catch((e: unknown) => {
  console.error('❌ 验证异常：', e);
  process.exit(1);
});
