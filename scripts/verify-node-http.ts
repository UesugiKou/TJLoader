/**
 * Node 下 HttpClient 直连行为验证（上海直连环境 2026-12-09 发现的问题回归测试）。
 *
 * 背景：HttpClient 的 fetch 分支原本把两处浏览器专属行为无条件应用到所有
 * 非原生平台——手动 Cookie 头一律丢弃、校内 URL 一律改写为 /__tjproxy__/。
 * 浏览器里这是对的（fetch 禁止手动 Cookie、代理绕 CORS），但 Node /
 * Electron 主进程下恰好相反：会话全靠手动 Cookie 头、又没有 web origin
 * 可做代理改写。上海探针实测：Cookie 头被丢、校内 URL 改写后 fetch 报
 * Invalid URL，HttpClient 无法直连 Tongji。修复：两处都按
 * isBrowserRuntime()（window.document 存在才算浏览器）设防。
 *
 * 本脚本用本地 HTTPS 回显服务器 + 直接 jar 调用验证行为，不依赖外网
 *（探针 C 除外：它只要求“即使失败也不得是 __tjproxy__ 解析错误”）。
 * 不含任何真实凭证。
 */
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { Capacitor } from '@capacitor/core';
import { HttpClient } from '../src/services/http';
import { SessionCookieJar } from '../src/services/casLogin';

// 自签名证书仅供本地回显服务器；必须在任何 fetch 发起前设置。
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

let passed = 0;
function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ Assertion Failed: ${message}`);
    process.exit(1);
  }
  passed++;
  console.log(`✅ Passed: ${message}`);
}

function startEchoServer(): Promise<{
  port: number;
  close: () => void;
  lastCookie: () => string | undefined;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tjloader-echo-'));
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  execSync(
    `openssl req -x509 -newkey rsa:2048 -keyout "${keyPath}" -out "${certPath}" -days 2 -nodes -subj "/CN=127.0.0.1"`,
    { stdio: 'ignore' },
  );
  let lastCookie: string | undefined;
  const server = https.createServer(
    { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
    (req, res) => {
      lastCookie = req.headers.cookie;
      if (req.url === '/redirect') {
        res.setHeader('Set-Cookie', ['HOP_COOKIE=hop1; Path=/; HttpOnly']);
        res.writeHead(302, { Location: '/echo' });
        res.end();
        return;
      }
      res.end(`cookie-received:${lastCookie ?? '(none)'}`);
    },
  );
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ port: addr.port, close: () => server.close(), lastCookie: () => lastCookie });
    });
  });
}

async function main() {
  console.log('====================================================');
  console.log('   🔌 Node 下 HttpClient 直连行为验证');
  console.log('====================================================\n');

  assert(!Capacitor.isNativePlatform(), 'Node 下 Capacitor.isNativePlatform() 为 false（走 fetch 分支）');

  // 探针 A：手动 Cookie 头必须发出去（Node 下 fetch 允许，HttpClient 不得丢弃）
  try {
    const echo = await startEchoServer();
    const res = await HttpClient.request<string>(`https://127.0.0.1:${echo.port}/echo`, {
      method: 'GET',
      headers: { Cookie: 'SESSION=abc123; _idp_authn_lc_key=key456' },
      skipStoredCookies: true,
      disableRedirects: true,
    });
    assert(res.status === 200, '本地回显服务器可达');
    assert(
      echo.lastCookie() === 'SESSION=abc123; _idp_authn_lc_key=key456',
      'Node 下 HttpClient 会发出手动 Cookie 头（浏览器专属丢弃逻辑不得在 Node 生效）',
    );
    echo.close();
  } catch (err: any) {
    if (String(err?.message ?? '').includes('openssl')) {
      console.log('⚠️ 跳过探针 A：本机无 openssl，无法生成本地回显证书');
    } else {
      throw err;
    }
  }

  // 探针 B：SessionCookieJar 对 *.tongji.edu.cn 的收/发（不依赖网络）
  const jar = new SessionCookieJar();
  jar.ingestHeaders(
    {},
    {
      'set-cookie': [
        'SESSION=iam-sess-1; Path=/idp; HttpOnly',
        '_idp_authn_lc_key=lc-key-1; Path=/idp; HttpOnly',
      ],
    },
    'https://iam.tongji.edu.cn/idp/AuthnEngine?authnLcKey=x',
  );
  jar.ingestHeaders(
    {},
    { 'set-cookie': ['JSESSIONID=one-jsess-1; Path=/; HttpOnly'] },
    'https://1.tongji.edu.cn/api/ssoservice/system/loginIn',
  );
  const iamHeader = jar.getCookieHeaderForUrl('https://iam.tongji.edu.cn/idp/AuthnEngine?authnLcKey=x');
  const oneHeader = jar.getCookieHeaderForUrl('https://1.tongji.edu.cn/api/sessionservice/session/getSessionUser');
  assert(
    iamHeader.includes('SESSION=iam-sess-1') && iamHeader.includes('_idp_authn_lc_key=lc-key-1'),
    'jar 收到 IAM 会话 Cookie 后能按 URL 取回（SESSION + _idp_authn_lc_key）',
  );
  assert(
    oneHeader.includes('JSESSIONID=one-jsess-1'),
    'jar 收到 1 系统 JSESSIONID 后能按 URL 取回',
  );

  // 探针 D：disableRedirects 在 Node 下返回真实 3xx（逐跳跟随才能收集中间跳的 Set-Cookie）
  {
    const echo = await startEchoServer();
    const res = await HttpClient.request<string>(`https://127.0.0.1:${echo.port}/redirect`, {
      method: 'GET',
      skipStoredCookies: true,
      disableRedirects: true,
    });
    assert(res.status === 302, 'Node 下 disableRedirects 返回真实 3xx（不是自动跟随后的 200）');
    assert(
      typeof res.headers.location === 'string' && res.headers.location === '/echo',
      'Node 下 3xx 响应带 Location 头（上层可逐跳跟随）',
    );
    const sc = res.rawHeaders?.['set-cookie'];
    assert(
      (Array.isArray(sc) && sc.some((c) => String(c).includes('HOP_COOKIE=hop1'))) ||
        (typeof sc === 'string' && sc.includes('HOP_COOKIE=hop1')),
      'Node 下 3xx 响应的 Set-Cookie 可见（jar 能逐跳收集会话）',
    );
    echo.close();
  }

  // 探针 C：校内 URL 在 Node 下不得被改写为 /__tjproxy__/。
  // 能直连的环境（上海）会返回 302；不能直连的环境会报网络错误——两种都算过，
  // 只要错误不是“解析 /__tjproxy__/ 相对路径失败”。
  try {
    const res = await HttpClient.request<string>('https://all.tongji.edu.cn/', {
      method: 'GET',
      skipStoredCookies: true,
      disableRedirects: true,
      timeout: 10000,
    });
    assert(res.status >= 200 && res.status < 400, `Node 下直连 all.tongji.edu.cn 有响应（status=${res.status}）`);
  } catch (err: any) {
    const msg = String(err?.message ?? err);
    assert(
      !msg.includes('__tjproxy__'),
      `Node 下直连 all.tongji.edu.cn 不得因 /__tjproxy__/ 改写失败（实际错误: ${msg.slice(0, 120)}）`,
    );
    console.log(`ℹ️ 直连请求未完成（本机网络受限，属预期）：${msg.slice(0, 120)}`);
  }

  console.log('\n====================================================');
  console.log(`   🎉 Node 下 HttpClient 直连行为验证全部通过！（${passed} 个断言）`);
  console.log('====================================================');
}

main().catch((err) => {
  console.error('❌ verify-node-http failed:', err);
  process.exit(1);
});
