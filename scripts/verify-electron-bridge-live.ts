/**
 * Electron 直连桥真实端点验证（上海直连）：用 electron/directFetch.ts +
 * electron/cookieJar.ts（vite-node 直接跑，不启动 Electron 窗口），
 * 对真实 Tongji 端点发起请求，验证 Cookie 透传与重定向跟随。
 *
 * 只做 GET（不提交任何凭证）：入口链 → 登录页；另验白名单拒绝非同济域名。
 */
import { createDirectFetcher, isTongjiHost } from '../electron/directFetch';
import { MemoryCookieJar } from '../electron/cookieJar';

async function main() {
  const jar = new MemoryCookieJar();
  const directFetch = createDirectFetcher({ isAllowedHost: isTongjiHost, jar });

  console.log('--- 1. 入口链 all.tongji.edu.cn（直连桥自动跟随） ---');
  const entry = await directFetch('https://all.tongji.edu.cn');
  console.log(`status=${entry.status} redirects=${entry.redirectCount} setCookieTotal=${entry.setCookieCount}`);
  console.log(`finalUrl=${entry.finalUrl.slice(0, 120)}`);
  console.log(`bodyHasLoginPage=${entry.body.includes('系统登录')} bodyHasError=${entry.body.includes('错误信息')}`);
  const iamCookieHeader = jar.getCookieHeader('https://iam.tongji.edu.cn/idp/') ?? '';
  const allCookieHeader = jar.getCookieHeader('https://all.tongji.edu.cn/') ?? '';
  console.log(`jar iam cookies: ${iamCookieHeader || '(无)'}`);
  console.log(`jar all cookies: ${allCookieHeader || '(无)'}`);
  const entryOk =
    entry.status === 200 &&
    entry.finalUrl.includes('ActionAuthChain') &&
    entry.body.includes('系统登录') &&
    iamCookieHeader.includes('_idp_authn_lc_key=');
  console.log(`[entry] ${entryOk ? '✅ 直连桥入口链通：跟随到登录页，_idp_authn_lc_key 已收' : '❌ 直连桥入口链异常'}`);

  console.log('\n--- 2. 白名单：非同济域名应被拒绝 ---');
  try {
    await directFetch('https://example.com/');
    console.log('[whitelist] ❌ 非同济域名未被拒绝');
  } catch (err) {
    console.log(`[whitelist] ✅ 非同济域名被拒绝: ${String(err).slice(0, 100)}`);
  }

  console.log('\n--- 3. crypt.js（直连桥 GET 静态资源） ---');
  const crypt = await directFetch(
    'https://iam.tongji.edu.cn/idp/themes/default/js/main/crypt.js?date=202506041109',
  );
  console.log(`status=${crypt.status} redirects=${crypt.redirectCount} bodyHasRSA=${crypt.body.includes('encryptByRSA')}`);
  console.log(`[crypt] ${crypt.status === 200 && crypt.body.includes('encryptByRSA') ? '✅ 直连桥取 crypt.js 正常' : '❌ 直连桥取 crypt.js 异常'}`);

  if (!entryOk) process.exit(1);
}

main().catch((err) => {
  console.error('bridge live probe failed:', err);
  process.exit(1);
});
