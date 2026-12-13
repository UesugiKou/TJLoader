import { generateKeyPairSync } from 'node:crypto';
import JSEncrypt from 'jsencrypt';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// 在导入依赖 jsencrypt 的模块前保证 Node 环境具备最小 navigator/window 兼容垫片
if (typeof (globalThis as any).navigator === 'undefined') {
  (globalThis as any).navigator = { userAgent: 'node', appName: 'Netscape' };
}
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = globalThis;
}

import {
  parseSetCookieHeaders,
  SessionCookieJar,
  parseIamLoginPage,
  extractSpAuthChainCode,
  extractRsaPublicKeyFromCryptJs,
  encryptPasswordWithRsa,
  buildAuthnEngineFormBody,
  classifyAuthnEngineResponse,
  classifyAuthnEngineHttpResponse,
  classifyPreAuthXhrResponse,
  isCaptchaRequiredByDisplayVerificationCode,
  parseSsoTokenFromUrl,
  classifySessionLoginResponse,
  classifySessionUserResponse,
  isSsoAuthorizationComplete,
  isCookieExpiredNow,
  isIamOrCasLoginResponse,
  generateAuthnLcKey,
} from '../src/services/casLogin';
import { pruneExpiredCookies } from '../src/services/cookieStorage';
import { upgradeHttpToHttpsForCampus } from '../src/services/campusHost';
import { HttpClient, ensureJsonContentType } from '../src/services/http';
import {
  CampusSyncService,
  describeSyncPayload,
  extractServerErrorMessage,
} from '../src/services/campusSync';
import { TongjiApiSession } from '../src/services/tongjiApiSession';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ Assertion Failed: ${message}`);
    process.exit(1);
  }
  console.log(`✅ Passed: ${message}`);
}

function assertThrows(fn: () => unknown, expectedSubstring: string, message: string) {
  try {
    fn();
  } catch (err: any) {
    const text = String(err?.message || err);
    assert(text.includes(expectedSubstring), `${message} (捕获异常: "${text}")`);
    return;
  }
  console.error(`❌ Assertion Failed: 预期抛出包含 "${expectedSubstring}" 的异常 - ${message}`);
  process.exit(1);
}

function runCasLoginTests() {
  console.log('====================================================');
  console.log('   🔐 IAM / CAS 程序化登录与安全约束自动化验证');
  console.log('====================================================\n');

  // 1. IAM 登录页 HTML 解析测试（使用虚构模拟值，不含真实凭据或密钥）
  console.log('--- 测试 1: IAM 登录页 HTML 解析 (#authen1Form / 隐藏字段 / 验证码状态) ---');
  const mockUuid = '00000000-0000-4000-8000-000000000001';
  const mockEntityId = 'SYS00000000';
  const loginPageUrl = `https://iam.tongji.edu.cn:443/idp/authcenter/ActionAuthChain?entityId=${mockEntityId}&authnLcKey=${mockUuid}`;

  const mockLoginHtml = `
<!DOCTYPE html>
<html>
<head>
  <base href="https://iam.tongji.edu.cn:443/idp/">
  <title>系统登录</title>
  <script src="themes/default/js/main/crypt.js"></script>
</head>
<body>
  <form id="authen1Form" action="/idp/AuthnEngine" method="post">
    <input type="text" name="j_username" placeholder="请输入工号/学号" />
    <input type="password" name="j_password" />
    <div id="yzm1Bar" style="display:none">
      <input type="text" name="j_checkcode" />
    </div>
    <input type="hidden" name="op" value="login" />
    <input type="hidden" name="spAuthChainCode" value="" />
    <input type="hidden" name="authnLcKey" value="${mockUuid}" />
    <input type="hidden" name="entityId" value="${mockEntityId}" />
    <input type="hidden" name="authenTypes" value="BAMUsernamePassword" />
    <input type="hidden" name="spAuthentication" value="2" />
    <input type="hidden" name="authMethodIDs" value="1" />
  </form>
</body>
</html>
`;

  const parsedPage = parseIamLoginPage(mockLoginHtml, loginPageUrl);
  assert(parsedPage.authnLcKey === mockUuid, `成功提取 authnLcKey=${mockUuid}`);
  assert(parsedPage.entityId === mockEntityId, `成功提取 entityId=${mockEntityId}`);
  assert(parsedPage.fields.op === 'login', '提取隐藏字段 op=login');
  assert(parsedPage.fields.spAuthChainCode === '', '提取隐藏字段 spAuthChainCode 空值');
  assert(parsedPage.fields.spAuthentication === '2', '提取隐藏字段 spAuthentication=2');
  assert(parsedPage.fields.authMethodIDs === '1', '提取隐藏字段 authMethodIDs=1');
  assert(parsedPage.captchaRequired === false, '#yzm1Bar display:none 时识别为无需验证码');
  assert(
    parsedPage.actionUrl ===
      `https://iam.tongji.edu.cn/idp/AuthnEngine?currentAuth=urn_oasis_names_tc_SAML_2.0_ac_classes_BAMUsernamePassword&authnLcKey=${mockUuid}&entityId=${mockEntityId}`,
    `正确构造 AuthnEngine POST 地址: ${parsedPage.actionUrl}`
  );
  assert(
    parsedPage.cryptJsUrl === 'https://iam.tongji.edu.cn/idp/themes/default/js/main/crypt.js',
    `正确解析 crypt.js 地址: ${parsedPage.cryptJsUrl}`
  );

  const captchaVisibleHtml = mockLoginHtml.replace('style="display:none"', 'style="display:block"');
  const parsedCaptchaPage = parseIamLoginPage(captchaVisibleHtml, loginPageUrl);
  assert(parsedCaptchaPage.captchaRequired === true, '#yzm1Bar 可见时识别为需要验证码');

  assertThrows(
    () => parseIamLoginPage('<html><body>无登录认证用户信息，请联系管理员</body></html>', loginPageUrl),
    '无登录认证用户信息',
    '遇到 IAM 会话污染报错页时明确抛出异常'
  );

  // 1b. spAuthChainCode 提取（32 位 hex 常量）：登录页内联脚本 #5 写死
  //（`$("#spAuthChainCode1").val('<32-hex>')`），不是 getLoginPageData 响应
  //（其 data 为空数组）。同一常量也预填在 authen4Form 的 spAuthChainCode24
  // 输入框中。勿取微信方式的 spAuthChainCode12（另一常量）。
  console.log('\n--- 测试 1b: spAuthChainCode 提取（内联脚本常量 / spAuthChainCode24） ---');
  const mockChainCode = 'abcdef0123456789abcdef0123456789';
  const mockChainCodeHtml = `
<html><body>
<script>$("#spAuthChainCode"+authMethodIDs).val('${mockChainCode}'); $("#spAuthChainCode1").val('${mockChainCode}');</script>
<script>$("#spAuthChainCode12").val('11111111111111111111111111111111');</script>
<form id="authen4Form"><input type="text" name="spAuthChainCode24" value="${mockChainCode}" /></form>
</body></html>
`;
  assert(
    extractSpAuthChainCode(mockChainCodeHtml) === mockChainCode,
    '从内联脚本 $("#spAuthChainCode1").val(...) 提取 32 位 hex 常量'
  );
  const mockChainCodeHtmlFallback = `
<html><body>
<form id="authen4Form"><input type="text" name="spAuthChainCode24" value="${mockChainCode}" /></form>
</body></html>
`;
  assert(
    extractSpAuthChainCode(mockChainCodeHtmlFallback) === mockChainCode,
    '无内联脚本时从 spAuthChainCode24 输入框预填值提取同一常量'
  );
  const mockChainCodeHtmlWechatOnly = `
<html><body>
<script>$("#spAuthChainCode12").val('11111111111111111111111111111111');</script>
</body></html>
`;
  assertThrows(
    () => extractSpAuthChainCode(mockChainCodeHtmlWechatOnly),
    '未能从 IAM 登录页提取 spAuthChainCode',
    '只有微信方式 spAuthChainCode12 时不误取，明确抛错'
  );
  assertThrows(
    () => extractSpAuthChainCode('<html><body>无脚本</body></html>'),
    '未能从 IAM 登录页提取 spAuthChainCode',
    '登录页无 chain code 来源时明确抛错，不发空值登录'
  );

  // 2. crypt.js 提取未注释掉的 RSA 公钥测试
  console.log('\n--- 测试 2: crypt.js 提取未注释 RSA 公钥 ---');
  const { publicKey: testPubKey, privateKey: testPrivKey } = generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const fakeCommentKey = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEACOMMENTEDOUTKEY1234567890';
  const escapedPubKey = testPubKey.replace(/\n/g, '\\n');

  const mockCryptJs = `
// encrypt.setPublicKey("${fakeCommentKey}");
/*
  var oldEncrypt = new JSEncrypt();
  oldEncrypt.setPublicKey('${fakeCommentKey}');
*/
function encryptByRSA(message) {
  var encrypt = new JSEncrypt();
  encrypt.setPublicKey("${escapedPubKey}");
  return encrypt.encrypt(message);
}
`;
  const extractedKey = extractRsaPublicKeyFromCryptJs(mockCryptJs);
  assert(extractedKey.trim() === testPubKey.trim(), '仅提取未注释的 setPublicKey 参数并忽略注释中的密钥');

  assertThrows(
    () =>
      extractRsaPublicKeyFromCryptJs(
        `// encrypt.setPublicKey("${fakeCommentKey}");\nfunction encryptByRSA(m){ return m; }`
      ),
    '未能从 crypt.js 提取有效的未注释 RSA 公钥',
    '所有 setPublicKey 均被注释时明确抛错，绝不猜或使用硬编码备用密钥'
  );

  // 3. RSA (PKCS#1 v1.5) 加密与 AuthnEngine 表单序列化替换测试
  console.log('\n--- 测试 3: JSEncrypt RSA 加密与 namepass_post 表单序列化替换 ---');
  const mockPasswordSameAsUser = '0000000';
  const encryptedPwd = encryptPasswordWithRsa(mockPasswordSameAsUser, extractedKey);
  assert(encryptedPwd.length > 20, `生成 Base64 RSA 密文 (len=${encryptedPwd.length})`);

  // 用 JSEncrypt（纯 JS）解密验证往返：Node crypto 的 RSA_PKCS1_PADDING 私钥
  // 解密自 CVE-2023-46809 修复后在 Node 20 上被禁用，CI 会直接抛错。
  const decryptor = new JSEncrypt();
  decryptor.setPrivateKey(testPrivKey);
  const decrypted = decryptor.decrypt(encryptedPwd);
  assert(
    decrypted === mockPasswordSameAsUser,
    '密文可被测试私钥按 PKCS#1 v1.5 完整解密还原为明文'
  );

  const formBody = buildAuthnEngineFormBody(
    parsedPage.fields,
    '0000000',
    mockPasswordSameAsUser,
    encryptedPwd
  );
  assert(formBody.includes('j_username=0000000&'), '用户名保持明文（未误替换为密文）');
  assert(
    formBody.includes(`&j_password=${encodeURIComponent(encryptedPwd)}&`),
    'j_password 替换为 URL 编码后的 RSA 密文（Base64 的 + / = 必须编码）'
  );
  // 确定性回归：含 + / = 的密文必须被 percent-encode，否则服务端
  // 把字面 + 解码为空格，RSA 解密失败、登录被拒（2026-11-26 根因）。
  const fixedCipherBody = buildAuthnEngineFormBody(
    parsedPage.fields,
    '0000000',
    mockPasswordSameAsUser,
    'AbC+dEf/gHi=='
  );
  assert(
    fixedCipherBody.includes('j_password=AbC%2BdEf%2FgHi%3D%3D'),
    '含 + / = 的密文被编码为 %2B %2F %3D，不以原文出现在请求体中'
  );
  assert(
    !fixedCipherBody.includes('j_password=AbC+dEf/gHi=='),
    '请求体中不存在未编码的密文原文'
  );
  // JSEncrypt 密文按标准 Base64（含 = 填充）输出：1024 位密钥密文 128 字节，
  // 标准 Base64 为 172 字符（含 1 个 =），浏览器实测同为 172 字符；
  // JSEncrypt 原输出 171 字符（缺尾部 =），已补齐（HAR 对照：差异 6）。
  assert(
    encryptedPwd.length === 172 && encryptedPwd.endsWith('='),
    `JSEncrypt 密文补齐到标准 Base64：1024 位密钥应为 172 字符且以 = 结尾，实际 len=${encryptedPwd.length}`
  );
  // 预认证 XHR 形态：密文原文（浏览器 XHR [12] 即如此，172 字符含字面 + / =）。
  const rawCipherBody = buildAuthnEngineFormBody(
    parsedPage.fields,
    '0000000',
    mockPasswordSameAsUser,
    'AbC+dEf/gHi==',
    '',
    { encodePassword: false }
  );
  assert(
    rawCipherBody.includes('j_password=AbC+dEf/gHi=='),
    'encodePassword=false 时 j_password 为原文密文（预认证 XHR 形态）'
  );
  assert(
    !rawCipherBody.includes('j_password=AbC%2BdEf%2FgHi%3D%3D'),
    'encodePassword=false 时请求体中不存在编码后的密文'
  );
  // 表单体不含 entityId：浏览器表单体与 Node 忠实探针均不含它，
  // entityId 只在 POST URL 查询参数中（HAR 对照：已证伪/非差异）。
  assert(
    !formBody.includes('entityId=') && !rawCipherBody.includes('entityId='),
    '表单请求体不含 entityId（只在 POST URL 查询参数中）'
  );
  assert(formBody.includes(`authnLcKey=${mockUuid}`), '保留表单隐藏字段 authnLcKey');

  // 4. 多条 Set-Cookie 解析（含 Expires 逗号与数组/合并字符串两种形态）
  console.log('\n--- 测试 4: 多条 Set-Cookie 解析与 SessionCookieJar ---');
  const mergedSetCookieHeader =
    'SESSION=sess-aaa; Path=/idp; HttpOnly; Secure, _idp_authn_lc_key=lc-bbb; Expires=Fri, 31 Dec 2027 23:59:59 GMT; Path=/idp; HttpOnly, EXPIRED_C=old; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/';

  const parsedMerged = parseSetCookieHeaders(mergedSetCookieHeader, 'iam.tongji.edu.cn');
  assert(parsedMerged.length === 3, `合并 Set-Cookie 字符串正确拆分为 3 条，实际: ${parsedMerged.length}`);
  assert(parsedMerged[0].name === 'SESSION' && parsedMerged[0].path === '/idp', '解析第 1 条 SESSION Cookie 与 /idp 路径');
  assert(
    parsedMerged[1].name === '_idp_authn_lc_key' &&
      parsedMerged[1].expires === 'Fri, 31 Dec 2027 23:59:59 GMT' &&
      !parsedMerged[1].isExpired,
    'Expires 中的逗号未错误拆断 _idp_authn_lc_key'
  );
  assert(parsedMerged[2].name === 'EXPIRED_C' && parsedMerged[2].isExpired, '准确识别已过期的 Expires Cookie');

  const jar = new SessionCookieJar();
  jar.ingestHeaders(
    { 'set-cookie': mergedSetCookieHeader },
    {
      'set-cookie': [
        'SESSION=sess-aaa; Path=/idp; HttpOnly; Secure',
        '_idp_authn_lc_key=lc-bbb; Expires=Fri, 31 Dec 2027 23:59:59 GMT; Path=/idp; HttpOnly',
        'EXPIRED_C=old; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/',
      ],
    },
    'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain'
  );
  jar.ingestHeaders(
    {},
    { 'set-cookie': ['JSESSIONID=wb-123; Path=/; HttpOnly', 'route=node1; Path=/'] },
    'https://1.tongji.edu.cn/ssologin'
  );

  const iamIdpCookies = jar.getCookieHeaderForUrl('https://iam.tongji.edu.cn/idp/AuthnEngine');
  assert(
    iamIdpCookies.includes('SESSION=sess-aaa') &&
      iamIdpCookies.includes('_idp_authn_lc_key=lc-bbb') &&
      !iamIdpCookies.includes('EXPIRED_C'),
    'IAM /idp 请求匹配到有效 Cookie 且自动剔除过期 Cookie'
  );
  assert(
    jar.getCookieHeaderForUrl('https://iam.tongji.edu.cn/other') === '',
    '路径为 /idp 的 Cookie 不泄露到根路径 /other'
  );
  assert(
    jar.getCookieHeaderForUrl('https://1.tongji.edu.cn/workbench') ===
      'JSESSIONID=wb-123; route=node1',
    '1.tongji.edu.cn 独立收集工作台会话 Cookie'
  );
  // 发 POST 前把 jar 里的 IAM 会话写回原生容器：iOS URLSession 会用共享
  // 容器覆盖手动 Cookie 头，而 Capacitor 自身按 "," 切分会把带 Expires 的
  // _idp_authn_lc_key 存错域，所以必须从 jar 取回带 /idp 路径的完整条目。
  const iamEntries = jar.getDomainCookieEntries('iam.tongji.edu.cn');
  assert(
    iamEntries.length === 2 &&
      iamEntries.some((c) => c.name === 'SESSION' && c.value === 'sess-aaa' && c.path === '/idp') &&
      iamEntries.some((c) => c.name === '_idp_authn_lc_key' && c.value === 'lc-bbb' && c.path === '/idp'),
    '按域名取回 IAM 会话条目：SESSION 与 _idp_authn_lc_key 均保留 /idp 路径，可写回原生容器'
  );
  // 原生 Cookie 容器回捕：响应头拿不到 Set-Cookie 时的兜底渠道
  const nativeJar = new SessionCookieJar();
  nativeJar.put({
    name: 'SESSION',
    value: 'native-sess',
    domain: 'iam.tongji.edu.cn',
    hostOnly: true,
    path: '/',
    httpOnly: true,
    secure: true,
    isExpired: false,
  });
  nativeJar.put({
    name: 'EVIL',
    value: 'x',
    domain: 'evil.example.com',
    hostOnly: true,
    path: '/',
    httpOnly: false,
    secure: false,
    isExpired: false,
  });
  assert(
    nativeJar.getCookieHeaderForUrl('https://iam.tongji.edu.cn/idp/AuthnEngine') ===
      'SESSION=native-sess',
    '原生回捕的 Cookie 能进入 jar 并随登录请求发出'
  );
  assert(
    nativeJar.getCookieHeaderForUrl('https://evil.example.com/') === '',
    '非校内域名的回捕 Cookie 不进入 jar'
  );

  // 回捕的旧 Cookie（path='/'）不得覆盖响应头给出的新鲜 /idp 会话：jar 按路径长度优先取 Cookie
  const precedenceJar = new SessionCookieJar();
  precedenceJar.ingestHeaders(
    { 'set-cookie': 'SESSION=fresh-sess; Path=/idp; HttpOnly; Secure' },
    { 'set-cookie': ['SESSION=fresh-sess; Path=/idp; HttpOnly; Secure'] },
    'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain'
  );
  precedenceJar.put({
    name: 'SESSION',
    value: 'stale-sess',
    domain: 'iam.tongji.edu.cn',
    hostOnly: true,
    path: '/',
    httpOnly: false,
    secure: true,
    isExpired: false,
  });
  assert(
    precedenceJar.getCookieHeaderForUrl('https://iam.tongji.edu.cn/idp/AuthnEngine') ===
      'SESSION=fresh-sess',
    '回捕的 / 路径旧 SESSION 不覆盖响应头 /idp 新鲜 SESSION（登录 POST 只带新鲜会话）'
  );

  // 5. AuthnEngine JSON 响应与会话有效性判定测试
  console.log('\n--- 测试 5: AuthnEngine 响应分类与会话失效检测 ---');
  assert(
    classifyAuthnEngineResponse({ view: 'none' }).status === 'authenticated',
    'view==="none" 判定为主认证通过'
  );
  const mfaOutcome = classifyAuthnEngineResponse({ view: '2' });
  assert(mfaOutcome.status === 'needs_mfa', 'view 非 none 时判定为需要二次认证');
  assertThrows(
    () =>
      classifyAuthnEngineResponse({
        LoginHandlerAUTHENTICATIONERRORTIPKEY: true,
        LoginHandlerAUTHENTICATIONINFOKEY: '用户名或密码错误',
      }),
    '用户名或密码错误',
    '包含错误键时带服务端原文抛出异常'
  );
  assert(
    classifyAuthnEngineResponse({
      LoginHandlerAUTHENTICATIONERRORTIPKEY: true,
      LoginHandlerAUTHENTICATIONINFOKEY: '请输入正确的验证码',
    }).status === 'needs_captcha',
    '服务端提示验证码时返回 needs_captcha 走手动兜底'
  );
  // 服务端对认证失败返回 3xx 重定向到错误页（实测：错误凭证 POST 后 302 到 OAuth2 SSO 错误页），
  // 而非 JSON——此时应直接判定为凭证未通过，而不是报“空响应/非 JSON”
  const redirectOutcome = classifyAuthnEngineHttpResponse(302, '');
  assert(
    redirectOutcome.status === 'rejected' && redirectOutcome.message.includes('账号密码'),
    'AuthnEngine POST 返回 302 时判定为凭证未通过（附账号密码提示）'
  );
  // 认证通过时服务端同样返回 3xx——跳向业务系统（桌面浏览器实测：正确凭证
  // POST 后跨域 302 到 1.tongji.edu.cn）。3xx 必须看 Location 才能定性，
  // 不能一律判失败，否则修好了密文也永远报“账密不对”。
  assert(
    classifyAuthnEngineHttpResponse(302, '', {
      location: 'https://1.tongji.edu.cn/api/ssoservice/system/loginIn',
    }).status === 'authenticated',
    'AuthnEngine POST 返回 302 且 Location 跳向 1.tongji.edu.cn 时判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(302, '', {
      location: 'https://all.tongji.edu.cn/',
    }).status === 'authenticated',
    'AuthnEngine POST 返回 302 且 Location 跳向 all.tongji.edu.cn 时判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(302, '', {
      location: 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain',
    }).status === 'rejected',
    'AuthnEngine POST 返回 302 且 Location 跳回 IAM 时仍判定为未通过'
  );
  // 一网通办（SYS20230075）走 OAuth2：真机诊断证实，正确凭证 POST 后 302 到
  // IAM 的 OAuth2 授权码 SSO 端点（/idp/profile/OAUTH2/AuthorizationCode/SSO），
  // 由它发 code 再回业务系统。注意：POST 的 302 只说明表单被接受——上海直连实测
  // 证实，假凭证（完整会话）POST 后同样 302 到该端点，但 SSO 端点返回 200 IAM
  // 错误页、不签发 code。所以该 Location 只能作为“进入 SSO 流程”的判定，
  // 真正的通过与否要看 SSO 跟随终点（isSsoAuthorizationComplete），见下。
  assert(
    classifyAuthnEngineHttpResponse(302, '', {
      location: 'https://iam.tongji.edu.cn:443/idp/profile/OAUTH2/AuthorizationCode/SSO?authnLcKey=ee4fa3d5-6399-4436-8d5d-8dd19eb54335',
    }).status === 'authenticated',
    'AuthnEngine POST 返回 302 且 Location 为 IAM OAuth2 SSO 端点（/idp/profile/OAUTH2/...）时判定为通过'
  );
  // SSO 跟随终点判定（isSsoAuthorizationComplete）：POST 302 到 SSO 端点后，
  // 真凭证跟随终点落在业务系统（loginSuccess/工作台），假凭证跟随终点仍停在
  // IAM 域内（SSO 端点返回 200 错误页）。此前 submitAuthnEngineLogin 跟随
  // SSO 后不校验终点，假凭证会被误报成已认证，直到 getSessionUser 401 才暴露。
  assert(
    isSsoAuthorizationComplete(
      'https://iam.tongji.edu.cn:443/idp/profile/OAUTH2/AuthorizationCode/SSO?authnLcKey=ee4fa3d5-6399-4436-8d5d-8dd19eb54335&entityId=SYS20230075'
    ) === false,
    'SSO 跟随终点仍在 IAM 域内（假凭证：SSO 端点返回 200 错误页）时判定授权未完成'
  );
  assert(
    isSsoAuthorizationComplete(
      'https://all.tongji.edu.cn/auth-protocol-core/loginSuccess;http://allt.tongji.edu.cn'
    ) === true,
    'SSO 跟随终点落在 all.tongji.edu.cn loginSuccess 时判定授权完成'
  );
  assert(
    isSsoAuthorizationComplete('https://1.tongji.edu.cn/workbench') === true,
    'SSO 跟随终点落在 1.tongji.edu.cn 工作台时判定授权完成'
  );
  assert(
    isSsoAuthorizationComplete('https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?entityId=SYS20230075') === false,
    'SSO 跟随终点打回 IAM 登录页时判定授权未完成'
  );
  assert(
    isSsoAuthorizationComplete('not-a-url') === false,
    'SSO 跟随终点 URL 非法时判定授权未完成（fail-closed）'
  );
  const errorPageOutcome = classifyAuthnEngineHttpResponse(
    200,
    '<html><head><title>错误信息</title></head><body>提示：无登录认证用户信息，请联系管理员。</body></html>'
  );
  assert(
    errorPageOutcome.status === 'rejected' && errorPageOutcome.message.includes('账号密码'),
    'AuthnEngine 返回 IAM 错误页（含“无登录认证用户信息”）时判定为凭证未通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(200, { view: 'none' }).status === 'authenticated',
    '整条响应判定仍把 view==="none" 的 JSON 判定为主认证通过'
  );
  // Web 端 fetch 使用 redirect:'follow' 后，POST 跟随重定向拿到最终页（status 200），按 finalUrl 判定
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>OAuth2 SSO</body></html>',
      {},
      'https://iam.tongji.edu.cn/idp/profile/OAUTH2/AuthorizationCode/SSO?authnLcKey=00000000-0000-4000-8000-000000000001'
    ).status === 'authenticated',
    'Web 端跟随重定向后 finalUrl 为 IAM OAuth2 SSO 端点（/idp/profile/...）判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>workbench</body></html>',
      {},
      'https://1.tongji.edu.cn/workbench'
    ).status === 'authenticated',
    'Web 端跟随重定向后 finalUrl 为 1.tongji.edu.cn 判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>portal</body></html>',
      {},
      'https://all.tongji.edu.cn/'
    ).status === 'authenticated',
    'Web 端跟随重定向后 finalUrl 为 all.tongji.edu.cn 判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>success</body></html>',
      {},
      'https://portal.tongji.edu.cn/auth-protocol-core/loginSuccess'
    ).status === 'authenticated',
    'Web 端跟随重定向后 finalUrl 含 loginSuccess 判定为通过'
  );
  const webRejectedLoginPage = classifyAuthnEngineHttpResponse(
    200,
    '<html><body><form id="authen1Form"></form></body></html>',
    {},
    'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?entityId=SYS00000000'
  );
  assert(
    webRejectedLoginPage.status === 'rejected' && webRejectedLoginPage.message.includes('账号密码'),
    'Web 端跟随重定向后 finalUrl 仍在 ActionAuthChain 登录页时判定为未通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body><form id="authen1Form"></form></body></html>',
      {},
      'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?service=https://all.tongji.edu.cn/auth-protocol-core/loginSuccess'
    ).status === 'rejected',
    'ActionAuthChain 登录页 query 参数含 loginSuccess 时不被误判，仍判定为未通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>AuthnEngine</body></html>',
      {},
      'https://iam.tongji.edu.cn/idp/AuthnEngine'
    ).status === 'rejected',
    'Web 端跟随重定向后 finalUrl 为 AuthnEngine HTML 页时判定为未通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>error</body></html>',
      {},
      'https://iam.tongji.edu.cn/idp/error'
    ).status === 'rejected',
    'Web 端跟随重定向后 finalUrl 为 IAM 错误路径时判定为未通过'
  );
  // 容忍 ;http://allt.tongji.edu.cn 后缀（不截断会导致 new URL 抛错或误判）
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>success</body></html>',
      {},
      'https://all.tongji.edu.cn/auth-protocol-core/loginSuccess;http://allt.tongji.edu.cn'
    ).status === 'authenticated',
    'finalUrl 带 ;http://allt.tongji.edu.cn 后缀时仍能正常解析并判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>ok</body></html>',
      {},
      'https://all.tongji.edu.cn;http://allt.tongji.edu.cn'
    ).status === 'authenticated',
    '主机名后直接拼 ;http://allt.tongji.edu.cn 时容忍后缀不抛错且判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>sso</body></html>',
      {},
      'https://iam.tongji.edu.cn/idp/profile/OAUTH2/AuthorizationCode/SSO;http://allt.tongji.edu.cn'
    ).status === 'authenticated',
    'OAuth2 SSO 端点带 ;http://allt.tongji.edu.cn 后缀时仍判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(302, '', {
      location: 'https://all.tongji.edu.cn/auth-protocol-core/loginSuccess;http://allt.tongji.edu.cn',
    }).status === 'authenticated',
    '302 Location 带 ;http://allt.tongji.edu.cn 后缀时仍判定为通过'
  );
  // Web 端跟随重定向后最终页可能是 JSON 错误页（如 loginSuccess 落到 /404 的 500 JSON）。
  // 若最终 URL 已不在 AuthnEngine/ActionAuthChain（发生了重定向），应先按最终 URL 判定，
  // 而不是先走 JSON 判定抛“未预期的认证状态”（回归：debug 日志只到 [登录/pre-post] 就中断，
  // 没有 [登录/post-authn] 行，就是因为抛错在 recordLoginDiag 之前）。
  assert(
    classifyAuthnEngineHttpResponse(
      500,
      { status: 500, path: '/auth-protocol-core/404' },
      {},
      'https://all.tongji.edu.cn/auth-protocol-core/loginSuccess'
    ).status === 'authenticated',
    '最终页为 500 JSON 错误对象且 finalUrl 已重定向到 all.tongji.edu.cn 时按 finalUrl 判定为通过，不抛未预期的认证状态'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      500,
      { status: 500, path: '/auth-protocol-core/404' },
      {},
      'https://all.tongji.edu.cn/auth-protocol-core/loginSuccess;http://allt.tongji.edu.cn'
    ).status === 'authenticated',
    '最终页为 500 JSON 错误对象且 finalUrl 带 ; 后缀时仍按 finalUrl 判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      500,
      '{"status":500,"path":"/auth-protocol-core/404"}',
      {},
      'https://all.tongji.edu.cn/auth-protocol-core/loginSuccess'
    ).status === 'authenticated',
    '最终页为 500 JSON 错误字符串且 finalUrl 已重定向时按 finalUrl 判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      { view: 'none' },
      {},
      'https://all.tongji.edu.cn/auth-protocol-core/loginSuccess'
    ).status === 'authenticated',
    '重定向后的 JSON 对象即使带 view 字段也优先按 finalUrl 判定'
  );
  assertThrows(
    () =>
      classifyAuthnEngineHttpResponse(
        200,
        { status: 500, path: '/auth-protocol-core/404' },
        {},
        'https://iam.tongji.edu.cn/idp/AuthnEngine'
      ),
    'AuthnEngine 返回了未预期的认证状态',
    'finalUrl 仍是 AuthnEngine 本身（未重定向）时保持 JSON 优先，缺字段的 JSON 仍抛错，MFA/验证码路径不受影响'
  );
  // SSO 端点误判：finalUrl 落在 /idp/profile/ 时不能只看 URL 就判通过——
  // 假凭证时该端点返回 200 HTML 错误页（<title>错误信息</title>），
  // 不看 body 会误判为通过，失败要到后面的 getSessionUser 403 才暴露。
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><head><title>错误信息</title></head><body>认证失败，请重试。</body></html>',
      {},
      'https://iam.tongji.edu.cn/idp/profile/OAUTH2/AuthorizationCode/SSO?authnLcKey=00000000-0000-4000-8000-000000000001'
    ).status === 'rejected',
    'finalUrl 为 IAM OAuth2 SSO 端点但 body 是 HTML 错误页（含“错误信息”）时判定为未通过，不被误判为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '<html><body>OAuth2 SSO</body></html>',
      {},
      'https://iam.tongji.edu.cn/idp/profile/OAUTH2/AuthorizationCode/SSO?authnLcKey=00000000-0000-4000-8000-000000000001'
    ).status === 'authenticated',
    'finalUrl 为 IAM OAuth2 SSO 端点且 body 不是错误页时仍按 finalUrl 判定为通过'
  );
  // loginIn JSON 错误误判：finalUrl 落在 1 系统 loginIn 回调且最终页是 JSON 错误
  // （如 code 校验失败的 404 {"status":404,...}）时认证并未成功，
  // 不能按 finalUrl 的 1.tongji.edu.cn 主机名判通过。
  assert(
    classifyAuthnEngineHttpResponse(
      404,
      { status: 404, error: 'Not Found', message: 'JSP file [/WEB-INF/jsp/userList.jsp] not found', path: '/api/ssoservice/system/loginIn' },
      {},
      'https://1.tongji.edu.cn/api/ssoservice/system/loginIn'
    ).status === 'rejected',
    'finalUrl 为 loginIn 且最终页是 404 JSON 错误对象（status>=400）时判定为未通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      500,
      { status: 500, path: '/auth-protocol-core/404' },
      {},
      'https://all.tongji.edu.cn/auth-protocol-core/loginSuccess'
    ).status === 'authenticated',
    'loginSuccess 的 /404 500 JSON 仍按 finalUrl 判定为通过（认证已成功、只是落地页加载失败，不受 loginIn JSON 错误判定影响）'
  );
  // JSON 优先于 finalUrl，且无 finalUrl 的空响应保持抛错
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      { view: 'none' },
      {},
      'https://iam.tongji.edu.cn/idp/AuthnEngine'
    ).status === 'authenticated',
    'JSON 对象响应即使传入 AuthnEngine finalUrl 仍优先走 JSON 判定为通过'
  );
  assert(
    classifyAuthnEngineHttpResponse(
      200,
      '{"view":"none"}',
      {},
      'https://iam.tongji.edu.cn/idp/AuthnEngine'
    ).status === 'authenticated',
    'JSON 字符串响应即使传入 AuthnEngine finalUrl 仍优先走 JSON 判定为通过'
  );
  assertThrows(
    () => classifyAuthnEngineHttpResponse(200, ''),
    'AuthnEngine 返回了空响应',
    '未传 finalUrl 且响应为空时保持原有抛错行为'
  );
  assert(
    isIamOrCasLoginResponse(
      'https://1.tongji.edu.cn/workbench',
      302,
      { location: 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain' },
      ''
    ),
    '工作台 302 跳转 IAM 判定为会话失效'
  );
  assert(
    !isIamOrCasLoginResponse('https://1.tongji.edu.cn/workbench', 200, {}, '<html><body>工作台</body></html>'),
    '工作台 200 真实内容判定为会话有效'
  );

  // 5b. 预认证 XHR 响应判定（POST /idp/authcenter/ActionAuthChain）：
  // 浏览器登录第一步，响应 200 JSON，键 loginFailed。loginFailed 为真 =
  // 凭证被拒（浏览器式拒绝点）；为假 = 校验通过、会话已建立，随后提交表单。
  console.log('\n--- 测试 5b: 预认证 XHR 响应判定（loginFailed） ---');
  assert(
    classifyPreAuthXhrResponse({ loginFailed: false }).loginFailed === false,
    '预认证 XHR loginFailed=false 时判定校验通过、会话已建立'
  );
  assert(
    classifyPreAuthXhrResponse({ loginFailed: true }).loginFailed === true,
    '预认证 XHR loginFailed=true 时判定凭证被拒（浏览器式拒绝点）'
  );
  // 服务端类型不一致：成功时 loginFailed 为布尔值 false，失败时为字符串 "true"
  //（上海实测：失败响应为 {"loginFailed":"true","authnErrorTip":"图形验证码错误…"}）。
  assert(
    classifyPreAuthXhrResponse({ loginFailed: 'true' }).loginFailed === true,
    '预认证 XHR loginFailed="true"（字符串）时同样判定凭证被拒'
  );
  assert(
    classifyPreAuthXhrResponse({ loginFailed: 'false' }).loginFailed === false,
    '预认证 XHR loginFailed="false"（字符串）时同样判定校验通过'
  );
  assert(
    classifyPreAuthXhrResponse({ loginFailed: 'true', authnErrorTip: '图形验证码错误，请重新输入' })
      .errorTip === '图形验证码错误，请重新输入',
    '预认证 XHR 失败时带回服务端的 authnErrorTip（供区分验证码错误与账密错误）'
  );
  assert(
    classifyPreAuthXhrResponse('{"loginFailed":false}').loginFailed === false,
    '预认证 XHR 字符串 JSON 同样解析 loginFailed'
  );
  assert(
    classifyPreAuthXhrResponse({ loginFailed: false, extra: 1 }).loginFailed === false,
    '预认证 XHR 响应含多余字段时仍按 loginFailed 判定'
  );
  assertThrows(
    () => classifyPreAuthXhrResponse({}),
    '缺少 loginFailed',
    '预认证 XHR 响应缺 loginFailed 字段时明确抛错'
  );
  assertThrows(
    () => classifyPreAuthXhrResponse('not json'),
    '不是有效的 JSON',
    '预认证 XHR 响应非 JSON 时明确抛错'
  );
  assertThrows(
    () => classifyPreAuthXhrResponse(''),
    '空响应',
    '预认证 XHR 响应为空时明确抛错'
  );

  // 5c. displayVerificationCode.do 响应判定：服务端返回裸 JSON 布尔值，
  // false=无需验证码，true=需要验证码。非布尔/未知响应按需要验证码处理
  //（fail-closed，避免在实际需要验证码时白白提交一次凭证）。
  console.log('\n--- 测试 5c: displayVerificationCode.do 响应判定 ---');
  assert(
    isCaptchaRequiredByDisplayVerificationCode(false) === false,
    'displayVerificationCode 返回 false 时判定无需验证码，继续提交'
  );
  assert(
    isCaptchaRequiredByDisplayVerificationCode(true) === true,
    'displayVerificationCode 返回 true 时判定需要验证码，不提交凭证'
  );
  assert(
    isCaptchaRequiredByDisplayVerificationCode('false') === false,
    'displayVerificationCode 返回字符串 "false" 时同样判定无需验证码'
  );
  assert(
    isCaptchaRequiredByDisplayVerificationCode('true') === true,
    'displayVerificationCode 返回字符串 "true" 时同样判定需要验证码'
  );
  assert(
    isCaptchaRequiredByDisplayVerificationCode(null) === true &&
      isCaptchaRequiredByDisplayVerificationCode({}) === true,
    'displayVerificationCode 响应非布尔/未知时按需要验证码处理（fail-closed）'
  );

  // 5d. ssologin URL 的 SSO token 三参数解析：loginIn 落到
  // /ssologin?token=...&uid=...&ts=...，三者齐全才能 POST /session/login 换 sessionid。
  console.log('\n--- 测试 5d: ssologin URL 的 SSO token 三参数解析 ---');
  const mockSsoUrl =
    'https://1.tongji.edu.cn/ssologin?token=abc123&uid=67ce1c10-28c5-44a2-abb6-000000000001&ts=1765270000000';
  const parsedToken = parseSsoTokenFromUrl(mockSsoUrl);
  assert(
    parsedToken !== null &&
      parsedToken.uid === '67ce1c10-28c5-44a2-abb6-000000000001' &&
      parsedToken.token === 'abc123' &&
      parsedToken.ts === '1765270000000',
    'ssologin URL 含完整 uid/token/ts 时解析出三参数'
  );
  assert(
    parseSsoTokenFromUrl('https://1.tongji.edu.cn/ssologin?token=abc123&uid=x') === null,
    'ssologin URL 缺 ts 时返回 null，不换 sessionid'
  );
  assert(
    parseSsoTokenFromUrl('https://1.tongji.edu.cn/ssologin') === null,
    'ssologin URL 无查询参数时返回 null'
  );
  assert(
    parseSsoTokenFromUrl('not a url') === null,
    '非法 URL 时返回 null'
  );

  // 5e. token 换 sessionid 响应判定：POST /api/sessionservice/session/login，
  // 服务端返回 {code:200, data:{sessionid, uid, aesKey, aesIv, ...}}。
  console.log('\n--- 测试 5e: token 换 sessionid 响应判定 ---');
  const mockSessionLogin = classifySessionLoginResponse({
    code: 200,
    data: { sessionid: 'sid-123', uid: 'uid-456', aesKey: 'k', aesIv: 'v' },
  });
  assert(
    mockSessionLogin.code === 200 &&
      mockSessionLogin.sessionId === 'sid-123' &&
      mockSessionLogin.uid === 'uid-456' &&
      mockSessionLogin.aesKey === 'k' &&
      mockSessionLogin.aesIv === 'v',
    'token 换 sessionid 成功时解析出 code/sessionId/uid/aesKey/aesIv'
  );
  assert(
    classifySessionLoginResponse({ code: '200', data: { sessionid: 'sid-9' } }).code === 200 &&
      classifySessionLoginResponse({ code: '200', data: { sessionid: 'sid-9' } }).sessionId === 'sid-9',
    'token 换 sessionid 的 code 为字符串 "200" 时同样解析'
  );
  assert(
    classifySessionLoginResponse({ code: 401, data: {} }).sessionId === undefined,
    'token 换 sessionid code 非 200 且无 sessionid 时不返回 sessionId'
  );
  assert(
    Object.keys(classifySessionLoginResponse(null)).length === 0 &&
      Object.keys(classifySessionLoginResponse('not json')).length === 0,
    'token 换 sessionid 响应为空/非对象时返回空对象，不抛错'
  );

  // 5f. parseIamLoginPage 从登录页内联脚本提取 spAuthChainCode（32 字符常量）。
  // #authen1Form 里的 input 原值为空，真正的值由页面 JS 加载后填入；表单体与
  // 预认证 XHR 都要带这个已填的值，空值提交会被服务端拒绝。
  console.log('\n--- 测试 5f: 登录页解析提取 spAuthChainCode（内联脚本常量） ---');
  const mockChainPageHtml = `<!DOCTYPE html><html><head><base href="https://iam.tongji.edu.cn/idp/"></head><body>
<script>$("#spAuthChainCode1").val('${mockChainCode}');</script>
<form id="authen1Form" action="/idp/AuthnEngine?currentAuth=x&authnLcKey=${mockUuid}&entityId=SYS20230075" method="post">
<input type="text" name="j_username" value="">
<input type="password" name="j_password" value="">
<input type="text" name="j_checkcode" value="请输入验证码">
<input type="text" name="op" id="op1" value="login">
<input type="text" name="spAuthChainCode" id="spAuthChainCode1" value="">
<input type="text" name="authnLcKey" value="${mockUuid}">
</form>
<script src="/idp/js/crypt.js"></script>
</body></html>`;
  const parsedChainPage = parseIamLoginPage(mockChainPageHtml, 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?entityId=SYS20230075&authnLcKey=' + mockUuid);
  assert(
    parsedChainPage.fields.spAuthChainCode === mockChainCode,
    'parseIamLoginPage 从内联脚本提取 spAuthChainCode（32 字符），覆盖表单空值'
  );
  assert(
    parsedChainPage.fields.j_checkcode === '请输入验证码',
    'parseIamLoginPage 保留 j_checkcode 的 HTML 原值 6 字符占位（提交时 URL 编码后为 54 字符）'
  );

  // 5g. 表单体 j_checkcode 编码：HTML 原值 6 字符占位经 URL 编码后为 54 字符
  //（每个汉字 3 字节 → %XX×3 = 9 字符，6×9=54），与浏览器提交形态一致。
  console.log('\n--- 测试 5g: 表单体 j_checkcode 编码（HTML 原值 → 54 字符） ---');
  const mockFieldsForCheckcode: Record<string, string> = {
    j_username: '0000000',
    j_password: 'x',
    j_checkcode: '请输入验证码',
    op: 'login',
    spAuthChainCode: mockChainCode,
    authnLcKey: mockUuid,
  };
  const checkcodeBody = buildAuthnEngineFormBody(
    mockFieldsForCheckcode,
    '0000000',
    'FakeTest123',
    'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejEyMzQ1Njc4OTA9',
    '请输入验证码'
  );
  const checkcodeMatch = checkcodeBody.match(/(?:^|&)j_checkcode=([^&]*)/);
  assert(
    checkcodeMatch !== null && checkcodeMatch[1].length === 54,
    '表单体 j_checkcode 为 HTML 原值 URL 编码后的 54 字符（与浏览器一致）'
  );
  assert(
    !checkcodeBody.includes('entityId='),
    '表单体不含 entityId（只在 POST URL 查询参数中）'
  );

  // 5h. 源码级断言：submitAuthnEngineLogin 真的走新流程（预认证 XHR →
  // 表单导航 POST），且 runLogin 在 loginIn 后做 token 换 sessionid。
  console.log('\n--- 测试 5h: 登录流程源码级断言（预认证 XHR / 表单导航 / token 换取） ---');
  const casLoginSrcNew = readFileSync(resolve(process.cwd(), 'src/services/casLogin.ts'), 'utf-8');
  assert(
    casLoginSrcNew.includes('ACTION_AUTH_CHAIN_XHR_BASE_URL') &&
      casLoginSrcNew.includes("?authnLcKey=${encodeURIComponent(parsedPage.fields.authnLcKey)}") &&
      casLoginSrcNew.includes('classifyPreAuthXhrResponse(xhrRes.data)') &&
      casLoginSrcNew.includes('loginFailed=false：服务端认证会话已建立'),
    'submitAuthnEngineLogin 在表单 POST 前先 POST ActionAuthChain 预认证 XHR（原文密文），并按 loginFailed 判定是否继续'
  );
  assert(
    casLoginSrcNew.includes('DISPLAY_VERIFICATION_CODE_URL') &&
      casLoginSrcNew.includes('isCaptchaRequiredByDisplayVerificationCode(vcRes.data)') &&
      casLoginSrcNew.includes('j_authMethodID=1'),
    'submitAuthnEngineLogin 在预认证前调 displayVerificationCode.do 检查验证码，返回 true 时不提交凭证'
  );
  assert(
    casLoginSrcNew.includes("'Content-Type': 'application/x-www-form-urlencoded',") &&
      casLoginSrcNew.includes("Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'"),
    'AuthnEngine 表单 POST 按表单导航形态：Content-Type 无 charset、Accept 为导航形态'
  );
  // 表单 POST 的 authHeaders 对象里无 X-Requested-With（XHR 头只留在预认证与验证码检查上）。
  const authHeadersMatch = casLoginSrcNew.match(
    /const authHeaders: Record<string, string> = \{[\s\S]*?\};/
  );
  assert(
    authHeadersMatch !== null && !authHeadersMatch[0].includes('X-Requested-With'),
    'AuthnEngine 表单 POST 的请求头里无 X-Requested-With（表单导航形态）'
  );
  assert(
    casLoginSrcNew.includes('exchangeSsoTokenForApiSession') &&
      casLoginSrcNew.includes('SESSION_LOGIN_URL') &&
      casLoginSrcNew.includes('parseSsoTokenFromUrl(ssologinUrl)') &&
      casLoginSrcNew.includes("ssoFinalUrl.includes('/ssologin')") &&
      casLoginSrcNew.includes('TongjiApiSession.adoptSession(exchanged)'),
    'runLogin 在 loginIn 落到 ssologin 后，用 uid/token/ts POST /session/login 换 sessionid 并写入 TongjiApiSession'
  );
  assert(
    casLoginSrcNew.includes('/^[0-9a-f]{32}$/i.test(chainCode)') &&
      casLoginSrcNew.includes('未能从登录页提取认证链码'),
    'submitAuthnEngineLogin 在预认证前校验 spAuthChainCode 为 32 字符常量，缺失时 fail-fast 不提交凭证'
  );
  const apiSessionSrcNew = readFileSync(resolve(process.cwd(), 'src/services/tongjiApiSession.ts'), 'utf-8');
  assert(
    apiSessionSrcNew.includes('static async adoptSession') &&
      apiSessionSrcNew.includes('HttpClient.setApiSessionId(data.sessionId)'),
    'TongjiApiSession.adoptSession 直接采用 token 换来的 sessionid（缓存 + 持久化 + 交 HttpClient 当 X-Token）'
  );

  // 6. Web 端同源代理改写：浏览器里直接请求 *.tongji.edu.cn 会被 CORS 拦掉，
  // 部署了反代的站点用 /__tjproxy__/iam|one|all/… 转发，原生端不受影响。
  console.log('\n--- 测试 6: Web 端同源代理 URL 改写与还原 ---');
  // 浏览器分支：模拟 window.document 存在时改写生效（本文件顶部为 jsencrypt
  // 把 window 垫为 globalThis，但不设 document；这里临时补一个再删掉）。
  (globalThis as any).window.document = {};
  assert(
    HttpClient.rewriteCampusUrlForWebProxy(
      'https://iam.tongji.edu.cn/idp/AuthnEngine?currentAuth=x&authnLcKey=y'
    ) === '/__tjproxy__/iam/idp/AuthnEngine?currentAuth=x&authnLcKey=y',
    '浏览器里 IAM 绝对 URL 改写为 /__tjproxy__/iam/…（保留路径与查询）'
  );
  assert(
    HttpClient.rewriteCampusUrlForWebProxy('https://1.tongji.edu.cn/workbench') ===
      '/__tjproxy__/one/workbench',
    '浏览器里 1 系统 URL 改写为 /__tjproxy__/one/…'
  );
  assert(
    HttpClient.rewriteCampusUrlForWebProxy('https://all.tongji.edu.cn/') ===
      '/__tjproxy__/all/',
    '浏览器里一网通办 URL 改写为 /__tjproxy__/all/…'
  );
  // Node 分支：去掉 window.document 后不改写（2026-12-09 上海直连探针：
  // Node 下改写出的相对路径 fetch 无法解析，HttpClient 无法直连 Tongji）。
  delete (globalThis as any).window.document;
  assert(
    HttpClient.rewriteCampusUrlForWebProxy('https://iam.tongji.edu.cn/idp/AuthnEngine?x=1') ===
      'https://iam.tongji.edu.cn/idp/AuthnEngine?x=1',
    'Node 下校内 URL 不改写（无 web origin，改写后 fetch 解析失败）'
  );
  assert(
    HttpClient.rewriteCampusUrlForWebProxy('https://example.com/a') ===
      'https://example.com/a',
    '非 Tongji URL 不改写'
  );
  assert(
    HttpClient.unrewriteProxyUrlToCampusUrl(
      'https://tjloader.uesugikou.uk/__tjproxy__/iam/idp/authcenter/ActionAuthChain'
    ) === 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain',
    '代理绝对 URL 还原为 IAM 真实地址'
  );
  assert(
    HttpClient.unrewriteProxyUrlToCampusUrl('/__tjproxy__/one/workbench') ===
      'https://1.tongji.edu.cn/workbench',
    '代理相对路径还原为 1 系统真实地址'
  );
  assert(
    HttpClient.unrewriteProxyUrlToCampusUrl('https://1.tongji.edu.cn/workbench') ===
      'https://1.tongji.edu.cn/workbench',
    '非代理 URL 还原时原样返回'
  );
  const httpSrcWebFix = readFileSync(resolve(process.cwd(), 'src/services/http.ts'), 'utf-8');
  assert(
    httpSrcWebFix.includes("options.disableRedirects ? (isBrowserRuntime() ? 'follow' : 'manual') : options.redirect") &&
      httpSrcWebFix.includes("isCampus ? 'include' : options.skipStoredCookies ? 'omit' : 'same-origin'"),
    'HttpClient disableRedirects 在浏览器里设为 follow（避 opaqueredirect）、Node 里设为 manual（逐跳返回真实 3xx），且校内域名一律使用 credentials:include'
  );
  const casLoginSrcWebFix = readFileSync(resolve(process.cwd(), 'src/services/casLogin.ts'), 'utf-8');
  assert(
    casLoginSrcWebFix.includes('authRes.url') &&
      casLoginSrcWebFix.includes('finalUrl=${authRes.url') &&
      casLoginSrcWebFix.includes('const effectiveUrl = res.url || nextRequest.url;') &&
      casLoginSrcWebFix.includes('effectiveUrl.includes(options.stopAtUrlSubstring)'),
    'casLogin.ts 接入 Web 端最终 URL 判定、post-authn finalUrl 诊断日志与 followRedirectsManually 最终 URL 返回'
  );
  assert(
    casLoginSrcWebFix.includes('const redirectedOutcome = classifyAuthnEngineFinalUrl(finalUrl);') &&
      casLoginSrcWebFix.includes("!lowerFinal.includes('authnengine')") &&
      casLoginSrcWebFix.includes("!lowerFinal.includes('actionauthchain')"),
    'classifyAuthnEngineHttpResponse 在 JSON 判定之前先按重定向后的 finalUrl 判定（finalUrl 不在 AuthnEngine/ActionAuthChain 时），避免最终页 JSON 错误对象抛未预期的认证状态'
  );
  assert(
    casLoginSrcWebFix.includes("lowerFinal.includes('/idp/profile/')") &&
      casLoginSrcWebFix.includes("data.includes('错误信息')"),
    'SSO 端点误判修复：finalUrl 落在 /idp/profile/ 时先看 body 是 HTML 错误页（含“错误信息”）就判未通过，不只看 URL 判通过'
  );
  assert(
    casLoginSrcWebFix.includes("lowerFinal.includes('loginin')") &&
      casLoginSrcWebFix.includes("!lowerFinal.includes('loginsuccess')") &&
      casLoginSrcWebFix.includes('errStatus >= 400'),
    'loginIn JSON 错误误判修复：finalUrl 为 loginIn 且最终页 JSON 错误（status>=400）时判未通过；loginSuccess 的 /404 JSON 不受影响'
  );
  assert(
    casLoginSrcWebFix.includes('contentType=${respContentType} body=${respBodySummary}') &&
      casLoginSrcWebFix.includes("respBodySummary") &&
      casLoginSrcWebFix.includes('compact.slice(0, 500)'),
    'post-authn 诊断行记录最终响应的 content-type 与 body 前 500 字符摘要，供真账号 1 系统回调失败时定性服务端返回'
  );
  assert(
    httpSrcWebFix.includes('function isBrowserRuntime()') &&
      httpSrcWebFix.includes("typeof g.window.document !== 'undefined'") &&
      httpSrcWebFix.includes('if (!isBrowserRuntime()) return url;') &&
      httpSrcWebFix.includes("key.toLowerCase() === 'cookie' && isBrowserRuntime()"),
    'HttpClient 的浏览器专属行为只在浏览器里生效：Cookie 头丢弃与校内 URL 代理改写都按 isBrowserRuntime() 设防，Node / Electron 主进程下直连 Tongji 不丢会话、不改写 URL（2026-12-09 上海直连探针实测）'
  );
  assert(
    httpSrcWebFix.includes("options.disableRedirects ? (isBrowserRuntime() ? 'follow' : 'manual') : options.redirect"),
    'HttpClient 的 disableRedirects 只在浏览器里映射为 follow（避 opaqueredirect），Node 下映射为 manual 才能逐跳返回真实 3xx、逐跳收集 Set-Cookie（2026-12-09 上海直连实测：follow 时入口链走完 jar 只有 SESSION，缺 _idp_authn_lc_key）'
  );
  assert(
    HttpClient.rewriteCampusUrlForWebProxy('https://iam.tongji.edu.cn/idp/AuthnEngine?x=1') ===
      'https://iam.tongji.edu.cn/idp/AuthnEngine?x=1' &&
      HttpClient.rewriteCampusUrlForWebProxy('https://all.tongji.edu.cn/') ===
        'https://all.tongji.edu.cn/',
    'Node 下 rewriteCampusUrlForWebProxy 原样返回校内 URL（不改写为 /__tjproxy__/，否则 fetch 解析相对路径直接 Invalid URL）'
  );

  // 6b. 直接 IAM 登录页兜底：一网通办入口在某些网络下很慢/不可达时，
  // 登录改为直接构造 IAM ActionAuthChain URL（entityId 已知，authnLcKey 用 fresh UUID）。
  const lcKey1 = generateAuthnLcKey();
  const lcKey2 = generateAuthnLcKey();
  assert(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(lcKey1),
    'generateAuthnLcKey 生成合法 UUID v4'
  );
  assert(lcKey1 !== lcKey2, '每次生成的 authnLcKey 都不同');
  const casLoginSrcFallback = readFileSync(resolve(process.cwd(), 'src/services/casLogin.ts'), 'utf-8');
  assert(
    casLoginSrcFallback.includes("IAM_ENTITY_ID_ALL = 'SYS20230075'") &&
      casLoginSrcFallback.includes('falling back to direct IAM URL'),
    '登录入口失败时有直接 IAM URL 兜底（entityId SYS20230075 + fresh authnLcKey）'
  );
  assert(
    casLoginSrcFallback.includes("if (!postCookie && Capacitor.isNativePlatform())"),
    '登录会话前置校验只在原生端生效（Web 端 fetch 不暴露 Set-Cookie，jar 为空不代表无会话，浏览器会凭 credentials 自动带 Cookie）'
  );
  const cookieStorageSrcForExpires = readFileSync(resolve(process.cwd(), 'src/services/cookieStorage.ts'), 'utf-8');
  assert(
    cookieStorageSrcForExpires.includes("expires: entry.expires || 'Wed, 01 Jan 2031 00:00:00 GMT'") &&
      casLoginSrcFallback.includes('expires: c.expires,'),
    '原生 Cookie 同步必须带有效 expires（iOS Capacitor setCookie 不传 expires 会拼出空 expires=; 导致 HTTPCookie 丢掉会话；会话 Cookie 补远期日期）'
  );
  // 登录诊断：真机三种报错轮换，必须记录每步的 HTTP 状态与 Set-Cookie 捕获情况才能定位
  assert(
    casLoginSrcFallback.includes('getLastLoginDiagnosticsText') &&
      casLoginSrcFallback.includes("recordLoginDiag(") &&
      casLoginSrcFallback.includes("'hop'") &&
      casLoginSrcFallback.includes("'post-authn'") &&
      casLoginSrcFallback.includes("'workbench'") &&
      casLoginSrcFallback.includes('Set-Cookie='),
    '登录流程记录诊断：每跳、POST、跟随工作台都记状态与 Set-Cookie 有无、jar 内容，供真机截图定位'
  );
  const settingsViewSrc = readFileSync(resolve(process.cwd(), 'src/views/SettingsView.vue'), 'utf-8');
  // 统一运行日志已取代登录/同步两个模块诊断卡片：登录诊断行（[登录/...]）写入统一日志，
  // 设置页只有一张运行日志卡片（debug 构建），可刷新与复制；不再有独立的诊断卡片
  // （无 loginDiagnostics/syncDiagnostics 展示变量与刷新/复制函数）。
  assert(
    settingsViewSrc.includes('统一运行日志') &&
      settingsViewSrc.includes('refreshRunLog') &&
      settingsViewSrc.includes('copyRunLog') &&
      !settingsViewSrc.includes('refreshLoginDiagnostics') &&
      !settingsViewSrc.includes('refreshSyncDiagnostics') &&
      !settingsViewSrc.includes('loginDiagnostics') &&
      !settingsViewSrc.includes('syncDiagnostics'),
    '设置页只有统一运行日志一张卡片（debug 构建）：登录/同步诊断行写入统一日志，可刷新与复制；原来的两张模块卡片已移除'
  );
  assert(
    casLoginSrcFallback.includes("pathname.startsWith('/idp/profile/')") &&
      casLoginSrcFallback.includes('跟随 OAuth2 SSO 端点完成授权码流程'),
    'POST 通过后先跟随 IAM OAuth2 SSO 端点完成授权码流程，再去 1.tongji.edu.cn 工作台'
  );
  // 1.tongji.edu.cn 自有会话 Cookie 由 SSO 入口（loginIn）下发（见 sso-1系统步骤）；
  // 但登录成功不强制要求它（loginIn 失败时同步侧会再试），工作台就绪且 IAM 会话已保存即算成功。
  assert(
    casLoginSrcFallback.includes("if (!savedDomains.includes('iam.tongji.edu.cn'))") &&
      !casLoginSrcFallback.includes('未能捕获到 1.tongji.edu.cn 的有效会话 Cookie'),
    '登录成功不再强制要求 jar 有 1.tongji.edu.cn Cookie；工作台就绪且 IAM 会话已保存即算成功'
  );
  // Web 端保存步骤：fetch 不暴露 Set-Cookie，jar 永远为空，savedDomains 永远为空，
  // 不能因此判登录失败；IAM 会话校验只在原生端强制，Web 端走到这步即视为浏览器已持有会话。
  assert(
    casLoginSrcFallback.includes("if (!savedDomains.includes('iam.tongji.edu.cn') && Capacitor.isNativePlatform())") &&
      casLoginSrcFallback.includes('Web 端跳过 jar 校验'),
    '保存会话步骤的 IAM 会话校验只在原生端强制（Web 端 jar 为空是 fetch 不暴露 Set-Cookie 导致，会话由浏览器持有，跳过校验不判失败）'
  );
  // Web 端会话校验：verifyWorkbenchSession 的“本地无 1.tongji.edu.cn 会话”前置检查
  // 只在原生端生效；Web 端本地永远没有已保存域，必须实测 getSessionUser 才能判定有效性。
  assert(
    casLoginSrcFallback.includes('Web 端跳过这步前置检查') &&
      casLoginSrcFallback.includes("const session = await CookieStorageService.getDomainSession('1.tongji.edu.cn')"),
    'verifyWorkbenchSession 的本地已保存域前置检查只在原生端生效（Web 端跳过，直接实测 getSessionUser 判定会话有效性）'
  );
  // 诊断行同时写入统一运行日志（[同步/...]），设置页只展示统一日志。
  const campusSyncSrc = readFileSync(resolve(process.cwd(), 'src/services/campusSync.ts'), 'utf-8');
  assert(
    campusSyncSrc.includes('getLastSyncDiagnosticsText') &&
      campusSyncSrc.includes('recordSyncDiag') &&
      campusSyncSrc.includes("'fetch-课表'") &&
      campusSyncSrc.includes("'parse-课表'") &&
      campusSyncSrc.includes("'fetch-考试'") &&
      campusSyncSrc.includes("'fetch-成绩'"),
    '同步流程记录诊断：课表/考试/成绩每步记请求状态、内容种类与长度、解析条数与失败原因，供真机定位'
  );
  assert(
    settingsViewSrc.includes('统一运行日志') &&
      !settingsViewSrc.includes('getLastSyncDiagnosticsText'),
    '同步诊断不再单独成卡：同步诊断行写入统一运行日志，设置页只展示统一日志'
  );
  // 课表走 JSON 接口：课表页是 Vue SPA 空壳（约 1096 字节），HTML 解析永远返回 0 条。
  // 真实数据来自 /api/electionservice/reportManagement/findStudentTimetab（本科）/
  // findSchoolTimetab2（研究生），calendarId 取自 currentTermCalendar 接口。
  assert(
    campusSyncSrc.includes('fetchScheduleFromApi') &&
      campusSyncSrc.includes('fetchCurrentTermCalendar') &&
      campusSyncSrc.includes('studentTimetableApi') &&
      campusSyncSrc.includes('graduateTimetableApi') &&
      campusSyncSrc.includes('currentTermCalendarApi'),
    '课表同步优先走 JSON 接口：先取 currentTermCalendar 的 calendarId，再调 findStudentTimetab（0 条时试 findSchoolTimetab2），失败才回退 HTML'
  );
  const parserSrc = readFileSync(resolve(process.cwd(), 'src/parsers/tongji1.ts'), 'utf-8');
  assert(
    parserSrc.includes("studentTimetableApi: '/api/electionservice/reportManagement/findStudentTimetab'") &&
      parserSrc.includes("graduateTimetableApi: '/api/electionservice/reportManagement/findSchoolTimetab2'") &&
      parserSrc.includes("currentTermCalendarApi: '/api/baseresservice/schoolCalendar/currentTermCalendar'"),
    'TONGJI1_ENDPOINTS 包含课表 JSON 接口路径（本科/研究生/当前学期）'
  );
  assert(
    parserSrc.includes("'timeTables'") &&
      parserSrc.indexOf("'timeTables'") < parserSrc.indexOf("'list',\n      'dataList'"),
    '解析器优先取研究生接口的 timeTables（findSchoolTimetab2 返回 {list, timeTables}，排课时间槽在 timeTables）'
  );
  // 1 系统 /api/ 需 X-Token：currentTermCalendar 曾返回 401（无 X-Token）。
  // SPA 的 axios 拦截器对 /api/ 请求加 X-Token: sessionid（取自 sessionStorage），
  // sessionid 由 GET /api/sessionservice/session/getSessionUser 返回。
  const apiSessionSrc = readFileSync(resolve(process.cwd(), 'src/services/tongjiApiSession.ts'), 'utf-8');
  const httpSrc = readFileSync(resolve(process.cwd(), 'src/services/http.ts'), 'utf-8');
  assert(
    apiSessionSrc.includes('sessionUserApi') &&
      apiSessionSrc.includes('getSessionUser') &&
      apiSessionSrc.includes('setApiSessionId') &&
      apiSessionSrc.includes('sessionid'),
    'TongjiApiSession 经 getSessionUser 建立 1 系统 API 会话（sessionid/uid/aesKey/aesIv），并交给 HttpClient'
  );
  assert(
    httpSrc.includes('setApiSessionId') &&
      httpSrc.includes("headers['X-Token']") &&
      httpSrc.includes("startsWith('/api/')"),
    'HttpClient 对 1.tongji.edu.cn 的 /api/ 请求自动附带 X-Token（sessionid）'
  );
  assert(
    campusSyncSrc.includes('ensureApiSession') &&
      campusSyncSrc.includes('getWithApiSessionRetry') &&
      campusSyncSrc.includes('401'),
    '课表同步调用 /api/ 前先建立 API 会话；遇 401 时清除 sessionid 重建后重试一次'
  );
  assert(
    parserSrc.includes("sessionUserApi: '/api/sessionservice/session/getSessionUser'"),
    'TONGJI1_ENDPOINTS 包含 getSessionUser 会话接口路径'
  );
  // Debug/Release 双版本：debug 详细日志（统一日志，不按模块分，info+）、允许调试性设置；
  // release 仅运行功能、无调试日志与调试设置、无额外后缀。
  const buildConfigSrc = readFileSync(resolve(process.cwd(), 'src/config/buildConfig.ts'), 'utf-8');
  const loggerSrc = readFileSync(resolve(process.cwd(), 'src/services/logger.ts'), 'utf-8');
  assert(
    buildConfigSrc.includes('VITE_APP_BUILD_TYPE') &&
      buildConfigSrc.includes('isDebugBuild') &&
      buildConfigSrc.includes("'debug'") &&
      buildConfigSrc.includes("'release'"),
    'buildConfig 由 VITE_APP_BUILD_TYPE 区分 debug/release 构建'
  );
  assert(
    loggerSrc.includes('isDebugBuild') &&
      loggerSrc.includes("'info'") &&
      loggerSrc.includes('getLogText'),
    '统一运行日志：debug 构建记 info 及以上，release 仅 warn 及以上，可导出日志文本'
  );
  assert(
    settingsViewSrc.includes('isDebugBuild') &&
      settingsViewSrc.includes('统一运行日志'),
    '设置页仅在 debug 构建显示统一运行日志卡片（release 构建不提供调试性设置）'
  );
  const apkWorkflow = readFileSync(resolve(process.cwd(), '.github/workflows/build-apk.yml'), 'utf-8');
  const ipaWorkflow = readFileSync(resolve(process.cwd(), '.github/workflows/build-ipa.yml'), 'utf-8');
  assert(
    apkWorkflow.includes('VITE_APP_BUILD_TYPE=debug') &&
      apkWorkflow.includes('VITE_APP_BUILD_TYPE=release') &&
      apkWorkflow.includes('assembleDebug') &&
      apkWorkflow.includes('assembleRelease'),
    'APK 工作流分别以 debug/release 构建 web 资源并产出两个版本'
  );
  assert(
    ipaWorkflow.includes('VITE_APP_BUILD_TYPE=debug') &&
      ipaWorkflow.includes('VITE_APP_BUILD_TYPE=release') &&
      ipaWorkflow.includes('tjloader-unsigned-debug.ipa') &&
      ipaWorkflow.includes('tjloader-unsigned.ipa') &&
      ipaWorkflow.includes('-configuration Debug') &&
      ipaWorkflow.includes('-configuration Release'),
    'IPA 工作流分别以 debug/release 构建 web 资源并产出 tjloader-unsigned-debug.ipa 与 tjloader-unsigned.ipa'
  );
  // 1 系统会话建立（getSessionUser 401 的根因）：工作台 GET 不下发 1 系统自有会话 Cookie，
  // /api/ 只认 1 系统会话。SSO 入口 GET /api/ssoservice/system/loginIn 会 302 到 IAM OAuth2
  // 授权（client_id=SYS20230001），IAM 凭已有会话发授权码回跳，1 系统据此下发会话 Cookie。
  const casLoginSrc = readFileSync(resolve(process.cwd(), 'src/services/casLogin.ts'), 'utf-8');
  assert(
    casLoginSrc.includes("ONE_SYSTEM_SSO_LOGIN_IN_URL = 'https://1.tongji.edu.cn/api/ssoservice/system/loginIn'") &&
      casLoginSrc.includes('followRedirectsManually(ONE_SYSTEM_SSO_LOGIN_IN_URL') &&
      casLoginSrc.includes("'sso-1系统'"),
    '登录流程在工作台就绪后走 1 系统 SSO 入口（loginIn）建立 1.tongji.edu.cn 自有会话，并记 sso-1系统 诊断'
  );
  // SYS20230075 的 IAM 会话不会自动授权 SYS20230001：真机证实 loginIn 授权停在
  // ActionAuthChain 登录页（200 + authen1Form），JSESSIONID 虽下发但会话未认证，
  // getSessionUser 仍 401。SSO 步必须在登录页再提交一次账号密码（复用 AuthnEngine POST），
  // 再跟随 POST 目标完成授权码交换，1 系统会话才真正认证。
  assert(
    casLoginSrc.includes('submitAuthnEngineLogin') &&
      casLoginSrc.includes('需为 1 系统单独认证') &&
      casLoginSrc.includes("ssoStep.data.includes('authen1Form')"),
    'SSO 入口停在 IAM 登录页时，为 1 系统（SYS20230001）再提交一次账号密码完成授权码交换'
  );
  assert(
    parserSrc.includes("ssoLoginInApi: '/api/ssoservice/system/loginIn'"),
    'TONGJI1_ENDPOINTS 包含 1 系统 SSO 登录入口路径'
  );
  assert(
    apiSessionSrc.includes('CasLoginService.login') &&
      apiSessionSrc.includes('重跑程序化登录后重试') &&
      apiSessionSrc.includes('getSessionUser 未返回 sessionid'),
    'getSessionUser 401/无 sessionid 时，TongjiApiSession 重跑程序化登录（带 1 系统 SSO 账号密码提交）后重试一次，而非单纯 GET loginIn（那会停在 IAM 登录页）'
  );
  // getSessionUser 必须不带缓存的 X-Token：它凭 1 系统会话 Cookie 识别本人、返回新 sessionid；
  // Preferences 里残留的 sessionid 可能已过期，带上它反而被服务端 401（原生真机 2026-12-08 日志：
  // 登录成功、三域全保存，但 getSessionUser 401）。与 verifyWorkbenchSession 同理（B 块的
  // skipApiSession 正是为防这种假 401），fetchSession() 的两次调用（首次与重跑登录后重试）都必须传。
  // 注意：skipApiSession 是 HttpRequestOptions 字段，必须经 HttpClient.request
  // 的 options 传；曾误传进 HttpClient.get 的 params（变成查询参数、X-Token
  // 仍附带），2026-12-12 修正。fetchSession 两次 + refreshProfile 一次。
  const noTokenCallCount = apiSessionSrc.split('skipApiSession: true').length - 1;
  assert(
    noTokenCallCount >= 3 &&
      !apiSessionSrc.includes('HttpClient.get<string | object>(url, { t: Date.now(), skipApiSession'),
    'TongjiApiSession 调 getSessionUser 都经 request options 传 skipApiSession: true，不带缓存的过期 X-Token（否则服务端 401 假失败）'
  );
  // 真机 ATS 修复（2026-12-10 日志）：1 系统 loginIn 302 到明文
  // http://1.tongji.edu.cn/ssologin?token=...&uid=...（服务端行为），iOS ATS
  // 拒绝明文 http，Node 则放行。信任域内的 http 重定向目标一律先升级为
  // https 再跟随；上海已证实 https://1.tongji.edu.cn/ssologin 返回 200。
  assert(
    upgradeHttpToHttpsForCampus('http://1.tongji.edu.cn/ssologin?token=abc&uid=123&ts=456') ===
      'https://1.tongji.edu.cn/ssologin?token=abc&uid=123&ts=456',
    'upgradeHttpToHttpsForCampus：http ssologin 重定向升级为 https，查询串原样保留'
  );
  assert(
    upgradeHttpToHttpsForCampus('http://all.tongji.edu.cn/index.html') ===
      'https://all.tongji.edu.cn/index.html' &&
      upgradeHttpToHttpsForCampus('http://sub.1.tongji.edu.cn/x') ===
        'https://sub.1.tongji.edu.cn/x',
    'upgradeHttpToHttpsForCampus：信任域内任意子域的 http 都升级为 https'
  );
  assert(
    upgradeHttpToHttpsForCampus('https://1.tongji.edu.cn/ssologin') ===
      'https://1.tongji.edu.cn/ssologin' &&
      upgradeHttpToHttpsForCampus('http://1.tongji.edu.cn:80/ssologin') ===
        'https://1.tongji.edu.cn/ssologin' &&
      upgradeHttpToHttpsForCampus('http://1.tongji.edu.cn:8080/x') ===
        'https://1.tongji.edu.cn:8080/x',
    'upgradeHttpToHttpsForCampus：https 原样返回；http 默认端口 80 随升级清掉，非默认端口保留'
  );
  assert(
    upgradeHttpToHttpsForCampus('http://example.com/x') === 'http://example.com/x' &&
      upgradeHttpToHttpsForCampus('http://tongji.edu.cn.evil.com/x') ===
        'http://tongji.edu.cn.evil.com/x' &&
      upgradeHttpToHttpsForCampus('http://1.tongji.edu.cn.attacker.com/x') ===
        'http://1.tongji.edu.cn.attacker.com/x',
    'upgradeHttpToHttpsForCampus：非信任域与后缀仿冒域名绝不升级'
  );
  assert(
    upgradeHttpToHttpsForCampus('') === '' &&
      upgradeHttpToHttpsForCampus('not a url') === 'not a url' &&
      upgradeHttpToHttpsForCampus('javascript:alert(1)') === 'javascript:alert(1)',
    'upgradeHttpToHttpsForCampus：空串/非法输入/非 HTTP(S) 协议原样返回，不抛错'
  );
  assert(
    casLoginSrc.includes('upgradeHttpToHttpsForCampus(nextRequest.url)') &&
      casLoginSrc.includes('upgradeHttpToHttpsForCampus(') &&
      casLoginSrc.includes('new URL(res.headers.location, nextRequest.url)') &&
      casLoginSrc.includes('upgradeHttpToHttpsForCampus(effectiveUrl)'),
    'followRedirectsManually 在循环入口、重定向目标、提前返回处都经 upgradeHttpToHttpsForCampus（初始 URL、重定向、SAML 表单、meta refresh 全覆盖）'
  );
  assert(
    apiSessionSrc.includes('FULL_LOGIN_RETRY_COOLDOWN_MS') &&
      apiSessionSrc.includes('lastFullLoginAttemptAt') &&
      apiSessionSrc.includes('跳过重复登录'),
    'TongjiApiSession.fetchSession() 有完整登录重跑冷却窗：短时间内已重跑过一次仍未建会时跳过重复登录，不烧凭证提交'
  );
  assert(
    casLoginSrc.includes('inFlightLoginPromise') &&
      casLoginSrc.includes('private static async runLogin') &&
      casLoginSrc.includes('if (this.inFlightLoginPromise)') &&
      casLoginSrc.includes('await this.inFlightLoginPromise'),
    'login() 防并发重入：已有登录在进行时复用其结果，不再开第二次登录（避免第二次清空清掉第一次刚建好的 1 系统会话）'
  );
  // 统一运行日志取代两个模块日志：登录/同步诊断写入统一日志，设置页只有一张日志卡片，
  // 带“开启日志记录”开关（可点击暂停/恢复，持久化；debug 默认开启以便抓启动诊断）。
  assert(
    loggerSrc.includes('setRecordingEnabled') &&
      loggerSrc.includes('isRecordingEnabled') &&
      loggerSrc.includes('restoreRecordingEnabled') &&
      loggerSrc.includes('RECORDING_ENABLED_KEY') &&
      loggerSrc.includes('if (!recordingEnabled) return;'),
    '统一运行日志提供记录开关（开启/关闭/恢复，持久化），关闭时不写入缓冲'
  );
  assert(
    casLoginSrc.includes("logger.info(`[登录/${step}]") &&
      campusSyncSrc.includes("logger.info(`[同步/${step}]"),
    '登录诊断与同步诊断同时写入统一运行日志（[登录/...]、[同步/...]），供单张日志卡片展示与复制'
  );
  assert(
    settingsViewSrc.includes('logRecordingEnabled') &&
      settingsViewSrc.includes('onLogRecordingToggle') &&
      settingsViewSrc.includes('开启日志记录') &&
      settingsViewSrc.includes('ion-toggle') &&
      !settingsViewSrc.includes('loginDiagnostics') &&
      !settingsViewSrc.includes('syncDiagnostics'),
    '设置页只有统一运行日志一张卡片，带“开启日志记录”开关；原来的登录诊断/同步诊断两张模块卡片已移除'
  );

  // 8. B 块：会话失效识别（getSessionUser 判定）、SSO 验证码路径、过期 Cookie 清理
  console.log('\n--- 测试 8: B 块：getSessionUser 会话判定、过期 Cookie 清理、SSO 验证码路径 ---');

  // 8a. getSessionUser 响应分类：只有真正返回 sessionid 才算 1 系统会话有效。
  // 工作台是 Vue SPA 壳，未登录也返回 200，GET 工作台 200 不能再当作会话有效。
  const validCheck = classifySessionUserResponse(200, {
    code: 200,
    data: { sessionid: 'sess-0000000' },
  });
  assert(
    validCheck.outcome === 'valid' && validCheck.sessionId === 'sess-0000000',
    'getSessionUser 200 且返回 sessionid 时判定会话有效，并带回 sessionid'
  );
  assert(
    classifySessionUserResponse(200, { data: { sessionId: 'sess-0000000' } }).outcome ===
      'valid',
    'getSessionUser 返回驼峰 sessionId 同样判定有效'
  );
  assert(
    classifySessionUserResponse(200, { code: 200, data: {} }).outcome === 'invalid',
    'getSessionUser 200 但无 sessionid 时判定会话失效（不是网络问题）'
  );
  assert(
    classifySessionUserResponse(200, '<html><body>工作台</body></html>').outcome ===
      'invalid',
    'getSessionUser 返回 HTML（SPA 壳/登录页）而无 sessionid 时判定会话失效'
  );
  assert(
    classifySessionUserResponse(401, { code: 401, message: 'Unauthorized' }).outcome ===
      'invalid',
    'getSessionUser 401 时判定会话失效'
  );
  assert(
    classifySessionUserResponse(403, {}).outcome === 'invalid',
    'getSessionUser 403 时判定会话失效'
  );
  assert(
    classifySessionUserResponse(500, {}).outcome === 'unknown',
    'getSessionUser 500 时判定为未知（不能证明失效，不触发清空重登）'
  );
  assert(
    classifySessionUserResponse(502, {}).outcome === 'unknown',
    'getSessionUser 502 时判定为未知（不触发清空重登）'
  );
  assert(
    classifySessionUserResponse(
      302,
      '',
      { location: 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain' }
    ).outcome === 'invalid',
    'getSessionUser 302 跳回 IAM 登录页时判定会话失效'
  );

  // 8b. Cookie 过期按当前时间重算（不只看解析时的旧标记）
  assert(
    isCookieExpiredNow({ expires: 'Thu, 01 Jan 1970 00:00:00 GMT' }),
    'Expires 已过期的 Cookie 判定为过期'
  );
  assert(
    !isCookieExpiredNow({ expires: 'Fri, 31 Dec 2027 23:59:59 GMT' }),
    'Expires 未到的 Cookie 判定为未过期'
  );
  assert(!isCookieExpiredNow({}), '无 expires 的会话 Cookie 不判定为过期');
  assert(isCookieExpiredNow({ maxAge: 0 }), 'Max-Age=0 判定为过期');
  assert(isCookieExpiredNow({ isExpired: true }), '解析时已标记过期的 Cookie 仍判定为过期');
  assert(
    !isCookieExpiredNow({ expires: 'not-a-date' }),
    '无法解析的 Expires 不误判为过期'
  );
  const soonExpiry = new Date(Date.now() + 60_000).toUTCString();
  assert(
    !isCookieExpiredNow({ expires: soonExpiry }),
    'Expires 在 60 秒后的 Cookie 当前未过期'
  );
  assert(
    isCookieExpiredNow({ expires: soonExpiry }, Date.now() + 61_000),
    '同一 Cookie 在过期时间点之后判定为过期（按当前时间重算）'
  );
  // jar 读取时按 expires 重算：解析时未标记过期、但 Expires 已过的 Cookie 不再发出
  const staleFlagJar = new SessionCookieJar();
  staleFlagJar.put({
    name: 'JSESSIONID',
    value: 'stale',
    domain: '1.tongji.edu.cn',
    hostOnly: true,
    path: '/',
    httpOnly: true,
    secure: true,
    expires: 'Thu, 01 Jan 1970 00:00:00 GMT',
    isExpired: false,
  });
  assert(
    staleFlagJar.getCookieHeaderForUrl('https://1.tongji.edu.cn/workbench') === '',
    'jar 发请求时剔除 Expires 已过的 Cookie（即使解析时未标记过期）'
  );
  assert(
    staleFlagJar.getDomainCookieEntries('1.tongji.edu.cn').length === 0,
    'jar 按域取条目时同样剔除已过期的 Cookie'
  );
  assert(
    Object.keys(staleFlagJar.getDomainCookieMaps()).length === 0,
    'jar 取域 Cookie 映射时同样剔除已过期的 Cookie（不保存、不发出）'
  );

  // 8c. 加载/保存域会话时按原始 expires 丢弃过期 Cookie
  const pruned = pruneExpiredCookies(
    { JSESSIONID: 'wb-123', OLD: 'x', KEEP: 'y' },
    {
      JSESSIONID: 'Fri, 31 Dec 2027 23:59:59 GMT',
      OLD: 'Thu, 01 Jan 1970 00:00:00 GMT',
    }
  );
  assert(
    pruned.cookies.JSESSIONID === 'wb-123' &&
      !('OLD' in pruned.cookies) &&
      pruned.cookies.KEEP === 'y',
    '加载时丢弃已过期的 Cookie，保留未过期与无 expires 的会话 Cookie'
  );
  assert(
    pruned.dropped.length === 1 && pruned.dropped[0] === 'OLD',
    '过期清理返回被丢弃的 Cookie 名'
  );
  // 2031 远期补值本身不导致丢弃：过期判断以原始 expires 为准
  const padded = pruneExpiredCookies(
    { SESSION: 'sess-0000000' },
    { SESSION: 'Wed, 01 Jan 2031 00:00:00 GMT' }
  );
  assert(
    padded.cookies.SESSION === 'sess-0000000' && padded.dropped.length === 0,
    '远期 Expires（2031 补值）不被误判为过期'
  );
  assert(
    pruneExpiredCookies({ A: '1' }, undefined).dropped.length === 0,
    '无 expires 记录时不丢弃任何 Cookie'
  );

  // 8d. B 块接线（源码级断言：纯函数之上，流程必须真的走新路径）
  assert(
    casLoginSrc.includes('sessionUserApi') &&
      casLoginSrc.includes('classifySessionUserResponse'),
    'verifyWorkbenchSession 改调 getSessionUser（真正需要认证的接口）判定 1 系统会话有效，不再只看工作台 200'
  );
  assert(
    casLoginSrc.includes("check.outcome === 'invalid'") &&
      casLoginSrc.includes('networkError: true') &&
      casLoginSrc.includes('未判定为失效'),
    '会话校验接口异常（非 401 的 HTTP 状态）时按网络问题处理，不清空、不重登'
  );
  assert(
    casLoginSrc.includes('ssoNeedsManualAuth') &&
      casLoginSrc.includes('1 系统授权需要图形验证码') &&
      casLoginSrc.includes('1 系统授权需要二次认证'),
    'SSO 步 1 系统授权需要验证码/二次认证时返回明确的 needs_captcha/needs_mfa 状态并给出手动完成提示，不再只记日志就当登录成功'
  );
  assert(
    casLoginSrc.includes("await import('./tongjiApiSession')") &&
      casLoginSrc.includes('TongjiApiSession.clear()'),
    'ensureValidSession 判定失效清空旧会话时，同时清除缓存的 1 系统 API 会话（sessionid）'
  );
  const cookieStorageSrcB = readFileSync(
    resolve(process.cwd(), 'src/services/cookieStorage.ts'),
    'utf-8'
  );
  assert(
    cookieStorageSrcB.includes('pruneExpiredCookies') &&
      cookieStorageSrcB.includes('cookieExpires'),
    'CookieStorageService 加载/保存域会话时按原始 expires 丢弃过期 Cookie'
  );
  const cookieStorageTypesSrc = readFileSync(
    resolve(process.cwd(), 'src/services/cookieStorage.ts'),
    'utf-8'
  );
  assert(
    cookieStorageTypesSrc.includes('cookieExpires'),
    'DomainSession 记录每条 Cookie 的原始 Expires（会话 Cookie 无此项；2031 补值不写入此处）'
  );
  assert(
    casLoginSrc.includes('cookieExpires') && casLoginSrc.includes('expires: c.expires'),
    '登录保存会话时把 jar 里的原始 expires 写入存储并同步到原生容器（会话 Cookie 由同步函数补远期值，原始记录不变）'
  );
  // MFA/验证码链路：同步中途重建会话撞上验证码/二次认证时，状态要带回 TabsPage 提示用户
  assert(
    apiSessionSrc.includes('authStatus') &&
      apiSessionSrc.includes("loginRes.status === 'needs_captcha'") &&
      apiSessionSrc.includes("caughtAuthStatus === 'needs_captcha'"),
    '重跑登录撞上验证码/二次认证时，把 needs_captcha/needs_mfa 状态带回同步流程，且不被重建失败的 catch 吞掉'
  );
  assert(
    campusSyncSrc.includes('needs_captcha') &&
      campusSyncSrc.includes("authStatus === 'needs_mfa'"),
    '同步流程把模块失败中的 needs_captcha/needs_mfa 置为 authStatus，TabsPage 随即提示验证码/二次认证（沙箱已下线，无应用内手动登录）'
  );

  // 7. 静态安全与 UI 约束检查
  console.log('\n--- 测试 7: 静态检查（无密码回显、无复制按钮、无开放平台 API） ---');
  const settingsSrc = readFileSync(resolve(process.cwd(), 'src/views/SettingsView.vue'), 'utf-8');
  assert(
    !settingsSrc.includes('saved?.password') && !settingsSrc.includes('saved.password'),
    'SettingsView.vue 不存在从已保存凭证读取并回填 password 的代码'
  );
  assert(
    settingsSrc.includes('formPassword.value = \'\''),
    'SettingsView.vue 打开弹窗时强制清空密码输入框'
  );
  assert(
    settingsSrc.includes('已保存'),
    'SettingsView.vue 密码框占位文案标明已保存状态'
  );

  // 内嵌沙箱已下线（2026-12-12）：模态组件与沙箱服务目录整体删除，
  // 校园服务改为关键网址导航 + 外部浏览器打开；无复制账号/密码按钮的约束不变。
  assert(
    !existsSync(resolve(process.cwd(), 'src/components/sandbox/EmbeddedSandboxModal.vue')) &&
      !existsSync(resolve(process.cwd(), 'src/services/sandbox')),
    '内嵌沙箱组件与 services/sandbox 目录已删除'
  );
  const campusServicesSrc = readFileSync(
    resolve(process.cwd(), 'src/views/CampusServicesView.vue'),
    'utf-8'
  );
  assert(
    !campusServicesSrc.includes('copyCredential') &&
      !campusServicesSrc.includes('复制账号') &&
      !campusServicesSrc.includes('复制密码'),
    '校园服务页无复制账号/密码按钮'
  );
  assert(
    campusServicesSrc.includes('openExternalUrl'),
    '校园服务页关键网址点击走外部浏览器打开'
  );

  assert(!casLoginSrc.includes('api.tongji.edu.cn'), 'casLogin.ts 未引用开放平台 api.tongji.edu.cn');
  assert(
    casLoginSrc.includes('syncNativeCookiesIntoJar'),
    'casLogin.ts 每跳重定向后从原生 Cookie 容器回捕会话（响应头拿不到 Set-Cookie 时的兜底）'
  );
  assert(
    casLoginSrc.includes('未能获取统一身份认证的登录会话'),
    'casLogin.ts 登录前校验会话 Cookie：无会话时直接失败，不发无会话登录请求'
  );
  assert(
    casLoginSrc.includes('syncCookieEntriesToNativeStore') &&
      casLoginSrc.indexOf('syncCookieEntriesToNativeStore') <
        casLoginSrc.indexOf('const authRes = await HttpClient.request'),
    'casLogin.ts 发 AuthnEngine POST 前先把 jar 里的 IAM 会话写回原生容器（iOS URLSession 会覆盖手动 Cookie 头，共享容器缺 _idp_authn_lc_key 就会被拒）'
  );

  // 登录前清会话必须用 clearAllCookies：IAM SESSION 是 HttpOnly 且 path=/idp，
  // 按域名 clearCookies({ url }) 因路径筛选永远清不掉它，旧会话会残留并毒化后续登录
  const cookieStorageSrc = readFileSync(
    resolve(process.cwd(), 'src/services/cookieStorage.ts'),
    'utf-8'
  );
  const clearFnBody = cookieStorageSrc.slice(
    cookieStorageSrc.indexOf('static async clearDomainsAndNativeCookies')
  );
  assert(
    clearFnBody.includes('clearAllCookies()'),
    'clearDomainsAndNativeCookies 原生侧用 clearAllCookies 清理（/idp 路径 HttpOnly 会话才能清掉）'
  );
  assert(
    !clearFnBody.includes('CapacitorCookies.clearCookies('),
    'clearDomainsAndNativeCookies 不再调用按域名 clearCookies（它清不掉 /idp 路径 Cookie）'
  );

  console.log('\n====================================================');
  console.log('   🎉 IAM / CAS 程序化登录与安全约束验证全部通过！');
  console.log('====================================================');
}

/**
 * 2026-12-12 真机考试同步 400 修复回归：
 * fetchExams 传 JSON 对象 body 但未设 Content-Type，Capacitor 原生层在无
 * Content-Type 时静默丢弃请求体，服务端收到空 POST 返回 400 {message}；
 * 上海走 Node fetch 分支自动补 JSON 头，故上海 200、真机 400。
 * 修复：http.ts 原生分支对象 body 自动补 application/json
 * （ensureJsonContentType）；日志记录服务端错误 message；
 * fetchExams 非 200 抛错。SAML 自动表单 POST 经核查本就显式设表单
 * Content-Type（followRedirectsManually），此处以接线断言锁定。
 * 2026-12-12 续：fetchGrades 同型修复（非 200 抛错带状态码/message）。
 * 全部离线：纯函数 + 源码接线 + 桩替换 HttpClient.post/get，不联网、不登录。
 */
async function runExam400FixTests() {
  console.log('\n--- 测试：考试 400 修复（原生分支补 Content-Type + 日志 message + 非 200 抛错） ---');

  // ensureJsonContentType 纯函数行为
  const objBody = { pageNum_: 1, condition: { calendarId: 'TEST-CAL', examType: 1 } };
  const filled = ensureJsonContentType({ Cookie: 'TEST=1' }, objBody);
  assert(
    filled['Content-Type'] === 'application/json' && filled.Cookie === 'TEST=1',
    'ensureJsonContentType：对象 body 无 Content-Type 时补 application/json 且保留原有头'
  );
  const original: Record<string, string> = {};
  ensureJsonContentType(original, objBody);
  assert(
    !('Content-Type' in original),
    'ensureJsonContentType：不修改入参 headers（纯函数）'
  );
  assert(
    ensureJsonContentType({}, [{ a: 1 }])['Content-Type'] === 'application/json',
    'ensureJsonContentType：数组 body 同样补 application/json'
  );
  assert(
    ensureJsonContentType({ 'Content-Type': 'text/plain' }, objBody)['Content-Type'] ===
      'text/plain',
    'ensureJsonContentType：已有 Content-Type 不覆盖'
  );
  assert(
    ensureJsonContentType({ 'content-type': 'text/plain' }, objBody)['content-type'] ===
      'text/plain' &&
      !('Content-Type' in ensureJsonContentType({ 'content-type': 'text/plain' }, objBody)),
    'ensureJsonContentType：小写 content-type 同样视为已设，不重复补'
  );
  assert(
    !('Content-Type' in ensureJsonContentType({}, 'a=1&b=2')),
    'ensureJsonContentType：字符串 body 不猜类型（调用方显式设，如登录链表单头）'
  );
  assert(
    !('Content-Type' in ensureJsonContentType({}, undefined)) &&
      !('Content-Type' in ensureJsonContentType({}, null)),
    'ensureJsonContentType：无 body 不补 Content-Type'
  );
  assert(
    !('Content-Type' in ensureJsonContentType({}, new FormData())),
    'ensureJsonContentType：FormData body 不补（浏览器/原生自带 multipart 边界）'
  );

  // 接线：原生分支确实调用 ensureJsonContentType；SAML 自动表单 POST 带表单头
  const httpSrc = readFileSync(resolve(process.cwd(), 'src/services/http.ts'), 'utf-8');
  const nativeBranch = httpSrc.slice(httpSrc.indexOf('Capacitor.isNativePlatform()'));
  assert(
    nativeBranch.includes('ensureJsonContentType(headers, options.body)'),
    'http.ts 原生分支调用 ensureJsonContentType 补 JSON 头（考试 400 主修接线）'
  );
  const casLoginSrcExam = readFileSync(
    resolve(process.cwd(), 'src/services/casLogin.ts'),
    'utf-8'
  );
  const followFn = casLoginSrcExam.slice(
    casLoginSrcExam.indexOf('followRedirectsManually'),
    casLoginSrcExam.indexOf('followRedirectsManually') + 2000
  );
  assert(
    followFn.includes("nextRequest.method === 'POST'") &&
      followFn.includes("headers['Content-Type'] = 'application/x-www-form-urlencoded'"),
    'casLogin.ts followRedirectsManually 对 POST（含 SAML 自动表单）显式设表单 Content-Type，字符串 body 不会被原生层丢弃'
  );

  // extractServerErrorMessage / describeSyncPayload 日志 message
  assert(
    extractServerErrorMessage({ message: 'Required request body is missing' }) ===
      'Required request body is missing',
    'extractServerErrorMessage：取 message 字段'
  );
  assert(
    extractServerErrorMessage({ msg: '参数错误' }) === '参数错误',
    'extractServerErrorMessage：message 缺失时取 msg 字段'
  );
  assert(
    extractServerErrorMessage({ message: 400 }) === null &&
      extractServerErrorMessage({ message: '   ' }) === null &&
      extractServerErrorMessage(null) === null &&
      extractServerErrorMessage('text') === null,
    'extractServerErrorMessage：非字符串/空白/非对象一律返回 null'
  );
  assert(
    (extractServerErrorMessage({ message: 'x'.repeat(500) }) ?? '').length === 200,
    'extractServerErrorMessage：错误文案截断到 200 字'
  );
  const diag400 = describeSyncPayload({ message: 'Required request body is missing' }, 400);
  assert(
    diag400.includes('keys=[message]') &&
      diag400.includes('message="Required request body is missing"'),
    'describeSyncPayload：非 2xx 时日志附带服务端错误 message（不再只有 keys）'
  );
  const diagBizErr = describeSyncPayload({ code: 590, msg: '业务异常' }, 200);
  assert(
    diagBizErr.includes('message="业务异常"'),
    'describeSyncPayload：HTTP 200 但业务 code!=200 时同样附带 message'
  );
  const diagOk = describeSyncPayload({ code: 200, message: 'success', data: {} }, 200);
  assert(
    !diagOk.includes('message='),
    'describeSyncPayload：成功响应不附带 message，避免日志噪声'
  );
  const diagRedacted = describeSyncPayload(
    { message: 'bad sessionid=TEST-SECRET-VALUE retry' },
    400
  );
  assert(
    !diagRedacted.includes('TEST-SECRET-VALUE') && diagRedacted.includes('[已脱敏]'),
    'describeSyncPayload：错误文案中的敏感键值经 redactLogMessage 脱敏后才记录'
  );

  // fetchExams 非 200 抛错（桩替换 HttpClient.post 与会话建立，不联网）
  const origPost = HttpClient.post;
  const origEnsure = TongjiApiSession.ensureApiSession;
  const mockTerm = { term: 'TEST-TERM', label: '测试学期', calendarId: 'TEST-CAL' };
  try {
    (TongjiApiSession as any).ensureApiSession = async () => ({});
    (HttpClient as any).post = async () => ({
      status: 400,
      data: { message: 'Required request body is missing' },
      headers: {},
    });
    let examErr: Error | null = null;
    try {
      await CampusSyncService.fetchExams(mockTerm, true);
    } catch (err: any) {
      examErr = err;
    }
    assert(
      examErr !== null &&
        examErr.message.includes('400') &&
        examErr.message.includes('Required request body is missing'),
      'fetchExams：非 200 抛错并带上状态码与服务端 message（不再解析 0 条当成功）'
    );

    (HttpClient as any).post = async () => ({
      status: 200,
      data: { code: 200, data: { data: { list: [], total_: 0 }, switchRrmark: null } },
      headers: {},
    });
    const exams = await CampusSyncService.fetchExams(mockTerm, true);
    assert(
      Array.isArray(exams) && exams.length === 0,
      'fetchExams：200 空列表正常返回 0 条，不抛错'
    );
  } finally {
    (HttpClient as any).post = origPost;
    (TongjiApiSession as any).ensureApiSession = origEnsure;
  }

  // fetchGrades 非 200 抛错（与 fetchExams 同型修复；桩替换 HttpClient.get
  // 与会话/uid，不联网；uid 用模拟身份 0000000）
  const origGet = HttpClient.get;
  const origGetUid = TongjiApiSession.getUid;
  try {
    (TongjiApiSession as any).ensureApiSession = async () => ({});
    (TongjiApiSession as any).getUid = () => '0000000';
    (HttpClient as any).get = async () => ({
      status: 500,
      data: { message: 'TEST server error' },
      headers: {},
    });
    let gradeErr: Error | null = null;
    try {
      await CampusSyncService.fetchGrades(true);
    } catch (err: any) {
      gradeErr = err;
    }
    assert(
      gradeErr !== null &&
        gradeErr.message.includes('500') &&
        gradeErr.message.includes('TEST server error'),
      'fetchGrades：非 200 抛错并带上状态码与服务端 message（不再解析 0 条当成功）'
    );

    (HttpClient as any).get = async () => ({
      status: 200,
      data: { code: 200, data: {} },
      headers: {},
    });
    const gradeResult = await CampusSyncService.fetchGrades(true);
    assert(
      Array.isArray(gradeResult.grades) && gradeResult.grades.length === 0,
      'fetchGrades：200 空列表正常返回 0 条，不抛错'
    );
  } finally {
    (HttpClient as any).get = origGet;
    (TongjiApiSession as any).getUid = origGetUid;
    (TongjiApiSession as any).ensureApiSession = origEnsure;
  }

  // fetchClassrooms 真实接口（classroomUsageReportCountQuery）：桩替换
  // HttpClient.get（当前学期）/post（报表）与会话建立，不联网。
  try {
    (TongjiApiSession as any).ensureApiSession = async () => ({});
    (HttpClient as any).get = async () => ({
      status: 200,
      data: {
        code: 200,
        data: { schoolCalendar: { id: 'TEST-CAL', beginDay: '2026-09-13' } },
      },
      headers: {},
    });
    (HttpClient as any).post = async () => ({
      status: 500,
      data: { message: 'TEST server error' },
      headers: {},
    });
    let roomErr: Error | null = null;
    try {
      await CampusSyncService.fetchClassrooms(13, true);
    } catch (err: any) {
      roomErr = err;
    }
    assert(
      roomErr !== null &&
        roomErr.message.includes('500') &&
        roomErr.message.includes('TEST server error'),
      'fetchClassrooms：非 200 抛错并带上状态码与服务端 message'
    );

    let postBody: any = null;
    (HttpClient as any).post = async (_url: string, body: any) => {
      postBody = body;
      return {
        status: 200,
        data: {
          code: 200,
          data: {
            total_: 1,
            list: [
              {
                calendarName: '2026-2027学年第一学期',
                classroomName: '测试101',
                towerName: '测试楼',
                campusI18n: '嘉定校区',
                weekAt: 13,
                weekDayStr: '星期六',
                timeBit: 0b11,
              },
            ],
          },
        },
        headers: {},
      };
    };
    const rooms = await CampusSyncService.fetchClassrooms(13, true);
    assert(
      rooms.length === 1 &&
        rooms[0].highlightedSections?.join(',') === '1,2' &&
        rooms[0].availableSections.length === 9,
      'fetchClassrooms：真实接口形状解析出教室与占用节次'
    );
    assert(
      postBody !== null &&
        postBody.calendarId === 'TEST-CAL' &&
        postBody.weekAt === '13' &&
        Array.isArray(postBody.weekDayList),
      'fetchClassrooms：请求体与页面 query 一致（calendarId/weekAt/weekDayList）'
    );
  } finally {
    (HttpClient as any).get = origGet;
    (HttpClient as any).post = origPost;
    (TongjiApiSession as any).ensureApiSession = origEnsure;
  }

  console.log('\n====================================================');
  console.log('   🎉 考试 400 修复 + 成绩非 200 抛错 + 教室真实接口验证全部通过！');
  console.log('====================================================');
}

runCasLoginTests();
runExam400FixTests().catch((err) => {
  console.error('❌ 考试 400 修复验证失败:', err);
  process.exit(1);
});
