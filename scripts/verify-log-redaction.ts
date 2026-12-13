// 日志脱敏单元测试：redactLogMessage 遮蔽敏感值、其余内容保留。
// 全部使用虚构模拟值，不含真实凭据、令牌或个人信息。
// 运行：npm run test:log-redaction
import { redactLogMessage } from '../src/services/logger';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ Assertion Failed: ${message}`);
    process.exit(1);
  }
  console.log(`✅ Passed: ${message}`);
}

function assertNotContains(haystack: string, needle: string, message: string) {
  assert(!haystack.includes(needle), `${message}（原文 "${needle}" 不应出现）`);
}

function runLogRedactionTests() {
  console.log('====================================================');
  console.log('   🧹 运行日志脱敏验证');
  console.log('====================================================\n');

  const mockLcKey = '11111111-2222-3333-4444-555555555555';
  const mockState = '1796707171076';
  const mockSessionToken = '93c97afef9fd430397259e3a69264d81';
  const mockCode = 'AbC123XyZ';
  const mockSessionId = 'a1b2c3d4e5f6';

  // 1. hop 行：authnLcKey 遮蔽，entityId 保留
  console.log('--- 测试 1: hop 行 authnLcKey ---');
  const hop =
    `GET https://iam.tongji.edu.cn/idp/AuthnEngine?authnLcKey=${mockLcKey}&entityId=SYS20230075 -> 302`;
  const hopOut = redactLogMessage(hop);
  assertNotContains(hopOut, mockLcKey, 'authnLcKey 值被遮蔽');
  assert(hopOut.includes('authnLcKey=[已脱敏]'), 'authnLcKey 键名保留并标记脱敏');
  assert(hopOut.includes('entityId=SYS20230075'), 'entityId 保留');

  // 2. authorize 行：state 与编码串里的 sessionToken 遮蔽，client_id 与 response_type=code 保留
  console.log('--- 测试 2: authorize 行 state / sessionToken（编码） ---');
  const authorize =
    `GET https://iam.tongji.edu.cn/idp/oauth2/authorize?client_id=SYS20230075&response_type=code` +
    `&state=${mockState}&redirect_uri=https%3A%2F%2Fall.tongji.edu.cn%2Fauth-protocol-core%2FloginSuccess` +
    `%3FsessionToken%3D${mockSessionToken}%26idsProxyAppUrl%3Dhttps%3A%2F%2Fall.tongji.edu.cn%2Flogin`;
  const authOut = redactLogMessage(authorize);
  assertNotContains(authOut, mockState, 'state 值被遮蔽');
  assertNotContains(authOut, mockSessionToken, '编码串里的 sessionToken 值被遮蔽');
  assert(authOut.includes('state=[已脱敏]'), 'state 键名保留并标记脱敏');
  assert(authOut.includes('sessionToken%3D[已脱敏]'), '编码 sessionToken 标记脱敏');
  assert(authOut.includes('client_id=SYS20230075'), 'client_id 保留');
  assert(authOut.includes('response_type=code'), 'response_type=code（code 作值）保留');

  // 3. post-authn 行：location 与 finalUrl 里的 authnLcKey 遮蔽，status 与 outcome 保留
  console.log('--- 测试 3: post-authn 行 location / finalUrl ---');
  const postAuthn =
    `[登录/post-authn] status=302 location=https://iam.tongji.edu.cn:443/idp/profile/OAUTH2/AuthorizationCode/SSO?authnLcKey=${mockLcKey} ` +
    `finalUrl=https://iam.tongji.edu.cn/idp/profile/OAUTH2/AuthorizationCode/SSO?authnLcKey=${mockLcKey}&entityId=SYS20230001 outcome=authenticated`;
  const postOut = redactLogMessage(postAuthn);
  assertNotContains(postOut, mockLcKey, 'location/finalUrl 里的 authnLcKey 值被遮蔽');
  assert(postOut.includes('status=302'), 'status 保留');
  assert(postOut.includes('outcome=authenticated'), 'outcome 保留');

  // 4. 授权码 code：查询串遮蔽，JSON 字符串遮蔽，JSON 数值保留
  console.log('--- 测试 4: code（查询串 / JSON 字符串 / JSON 数值） ---');
  assertNotContains(
    redactLogMessage(`GET https://1.tongji.edu.cn/api/ssoservice/system/loginIn?code=${mockCode}`),
    mockCode,
    '查询串 code 值被遮蔽'
  );
  const jsonCode = redactLogMessage(`{"code": "${mockCode}", "status": 200}`);
  assertNotContains(jsonCode, mockCode, 'JSON 字符串 code 值被遮蔽');
  assert(jsonCode.includes('"status": 200'), 'JSON 数值 status 保留');
  const jsonNumericCode = redactLogMessage(`{"code": 200, "data": {}}`);
  assert(jsonNumericCode.includes('"code": 200'), 'JSON 数值 code（业务状态码）保留');

  // 5. JSON 响应体：uid / name / studentCode / sessionid 遮蔽，其余字段保留
  console.log('--- 测试 5: JSON 响应体个人字段 ---');
  const body =
    `{"sessionid": "${mockSessionId}", "uid": "1234567", "name": "李华", ` +
    `"studentCode": "7654321", "status": 200, "message": "ok"}`;
  const bodyOut = redactLogMessage(body);
  assertNotContains(bodyOut, mockSessionId, 'JSON sessionid 值被遮蔽');
  assertNotContains(bodyOut, '1234567', 'JSON uid 值被遮蔽');
  assertNotContains(bodyOut, '李华', 'JSON name 值被遮蔽');
  assertNotContains(bodyOut, '7654321', 'JSON studentCode 值被遮蔽');
  assert(bodyOut.includes('"status": 200'), 'JSON status 保留');
  assert(bodyOut.includes('"message": "ok"'), 'JSON message 保留');

  // 6. 截断后的残值：JSON 闭合引号缺失时同样遮蔽
  console.log('--- 测试 6: 截断残值 ---');
  const truncated = redactLogMessage(`{"uid": "12345`);
  assertNotContains(truncated, '12345', '截断后的 uid 残值被遮蔽');
  assert(truncated.includes('"uid": "[已脱敏]'), '截断后的 uid 仍标记脱敏');

  // 7. 密码与 Cookie 原始值
  console.log('--- 测试 7: 密码 / Cookie 原始值 ---');
  const form = redactLogMessage('j_username=7654321&j_password=AbC123%2B%2F&op=login');
  assertNotContains(form, 'AbC123', 'j_password 值被遮蔽');
  assertNotContains(form, '7654321', 'j_username 值被遮蔽');
  assert(form.includes('op=login'), 'op 保留');
  const cookie = redactLogMessage('Cookie: JSESSIONID=abc123; SESSION=xyz789');
  assertNotContains(cookie, 'abc123', 'Cookie 头 JSESSIONID 值被遮蔽');
  assertNotContains(cookie, 'xyz789', 'Cookie 头 SESSION 值被遮蔽');
  const setCookie = redactLogMessage('Set-Cookie: JSESSIONID=abc123; Path=/; HttpOnly');
  assertNotContains(setCookie, 'abc123', 'Set-Cookie 头值被遮蔽');

  // 8. Authorization 头
  console.log('--- 测试 8: Authorization 头 ---');
  const authz = redactLogMessage('GET /api/x Authorization: Bearer abc123token');
  assertNotContains(authz, 'abc123token', 'Authorization 值被遮蔽');

  // 9. jar 名字列表与普通文本原样保留
  console.log('--- 测试 9: 名字列表与普通文本 ---');
  const jar = 'jar=[all.tongji.edu.cn:gwroute-casp-portal | iam.tongji.edu.cn:SESSION]';
  assert(redactLogMessage(jar) === jar, 'jar 名字列表（含 SESSION 键名）原样保留');
  const plain = '[同步/sync] 结果：课表=0条 考试=0项 成绩=0条 errors=[无]';
  assert(redactLogMessage(plain) === plain, '不含敏感值的普通日志原样保留');
  assert(redactLogMessage('') === '', '空串原样返回');

  // 10. 含 "code" 的普通词不受影响
  console.log('--- 测试 10: 含 code 的普通词 ---');
  const misc = 'response_type=code&postcode=200000&zipcode=10001';
  assert(redactLogMessage(misc) === misc, 'response_type=code / postcode / zipcode 保留');

  console.log('\n====================================================');
  console.log('   🎉 运行日志脱敏验证全部通过！');
  console.log('====================================================');
}

runLogRedactionTests();
