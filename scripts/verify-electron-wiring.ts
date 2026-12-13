// Electron 渲染层接线与桌面 shim 验证（2026-12-09 接线迭代）。
// 覆盖：http.ts 直连桥接线（映射、disableRedirects、非校内不走桥）、
// safeStorage 凭证分支（含钥匙串不可用显式报错）、Notification 提醒 Electron
// 分支、.ics 导出与日志导出的保存对话框分支。
// 全部用模拟 window.tjElectron 跑，不启动 Electron 窗口、不含真实凭据。
// 运行：npm run test:electron-wiring
if (typeof (globalThis as any).navigator === 'undefined') {
  (globalThis as any).navigator = { userAgent: 'node', appName: 'Netscape' };
}
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = globalThis;
}
// vite-node 下无 window.localStorage（Preferences Web 实现依赖它）；
// 用内存版垫片，供 StorageService 在测试里读写。
{
  const store = new Map<string, string>();
  const shim = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  (globalThis as any).localStorage = shim;
}

import { Capacitor } from '@capacitor/core';
import { HttpClient, HttpClientError } from '../src/services/http';
import {
  ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE,
  electronSecureGetItem,
  electronSecureRemoveItem,
  electronSecureSetItem,
  electronSecureStorageAvailable,
  getElectronApi,
  isElectron,
} from '../src/utils/electron';
import { CredentialsService } from '../src/services/credentials';
import { ReminderService } from '../src/services/reminderService';
import { StorageService } from '../src/services/storage';
import { downloadOrShareIcs } from '../src/utils/calendar';
import { exportRunLog } from '../src/services/logExport';
import type { Course } from '../src/types/campus';

let passed = 0;
function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ Assertion Failed: ${message}`);
    process.exit(1);
  }
  passed++;
  console.log(`✅ Passed: ${message}`);
}

async function assertThrowsAsync(
  fn: () => Promise<unknown>,
  expectedSubstring: string,
  message: string
) {
  try {
    await fn();
  } catch (err: any) {
    const text = String(err?.message || err);
    assert(text.includes(expectedSubstring), `${message} (捕获异常: "${text.slice(0, 120)}")`);
    return;
  }
  console.error(`❌ Assertion Failed: 预期抛出包含 "${expectedSubstring}" 的异常 - ${message}`);
  process.exit(1);
}

// ---------- 模拟 window.tjElectron ----------
interface BridgeCall {
  url: string;
  options: Record<string, unknown>;
}
const bridgeCalls: BridgeCall[] = [];
let bridgeImpl: (url: string, options: Record<string, unknown>) => Promise<unknown> = async () => ({
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'text/html' },
  setCookieCount: 0,
  body: '<html>ok</html>',
  finalUrl: 'https://all.tongji.edu.cn/',
  redirectCount: 0,
});
const secureStore = new Map<string, string>();
let secureAvailable = true;
const shownNotifications: Array<{ title: string; body: string }> = [];
let saveFileImpl: (options: {
  defaultPath: string;
  content: string;
}) => Promise<{ saved: boolean; path?: string; error?: string }> = async (options) => ({
  saved: true,
  path: `/tmp/${options.defaultPath}`,
});

const mockApi: Record<string, unknown> = {
  directFetch: async (url: string, options: Record<string, unknown> = {}) => {
    bridgeCalls.push({ url, options });
    return bridgeImpl(url, options);
  },
  getAppInfo: async () => ({
    version: '0.1.0',
    platform: 'linux',
    arch: 'x64',
    electronVersion: '45.0.0',
    isDev: false,
  }),
  secureStorage: {
    getItem: async (key: string) => secureStore.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      secureStore.set(key, value);
    },
    removeItem: async (key: string) => {
      secureStore.delete(key);
    },
    isAvailable: async () => secureAvailable,
  },
  showNotification: async (options: { title: string; body: string }) => {
    shownNotifications.push(options);
    return { shown: true };
  },
  saveTextFile: async (options: { defaultPath: string; content: string }) =>
    saveFileImpl(options),
};

function setMockElectron(enabled: boolean) {
  if (enabled) {
    (globalThis as any).tjElectron = mockApi;
    // 模拟浏览器运行时（Electron 渲染层是 Chromium，有 document）。
    (globalThis as any).document = {};
  } else {
    delete (globalThis as any).tjElectron;
    delete (globalThis as any).document;
  }
}

async function main() {
  console.log('====================================================');
  console.log('   🔌 Electron 渲染层接线与桌面 shim 验证');
  console.log('====================================================\n');

  assert(!Capacitor.isNativePlatform(), 'vite-node 下 Capacitor.isNativePlatform() 为 false');

  // ---------- 1. Electron 环境判定 ----------
  console.log('--- 测试 1: isElectron / getElectronApi 分支判定 ---');
  setMockElectron(false);
  assert(!isElectron(), '无 window.tjElectron 时 isElectron() 为 false（走网页/原生原有逻辑）');
  assert(getElectronApi() === undefined, '无 window.tjElectron 时 getElectronApi() 为 undefined');
  assert((await electronSecureStorageAvailable()) === false, '无 tjElectron 时安全存储可用性为 false');
  setMockElectron(true);
  assert(isElectron(), '有 window.tjElectron 时 isElectron() 为 true');
  assert(getElectronApi() === (mockApi as unknown), 'getElectronApi() 返回 window.tjElectron');
  assert((await electronSecureStorageAvailable()) === true, '模拟钥匙串可用时 isAvailable 为 true');

  // ---------- 2. HttpClient 直连桥接线 ----------
  console.log('\n--- 测试 2: HttpClient 校内请求走直连桥（映射 + 不改写） ---');
  bridgeCalls.length = 0;
  bridgeImpl = async (_url, _options) => ({
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-foo': 'bar' },
    setCookieCount: 2,
    body: JSON.stringify({ ok: true }),
    finalUrl: 'https://all.tongji.edu.cn/index.html',
    redirectCount: 3,
  });
  const res = await HttpClient.request<{ ok: boolean }>('https://all.tongji.edu.cn/', {
    method: 'GET',
    skipStoredCookies: true,
  });
  assert(bridgeCalls.length === 1, '校内请求调用直连桥一次');
  assert(
    bridgeCalls[0].url === 'https://all.tongji.edu.cn/',
    '桥收到原始绝对 URL，未被改写为 /__tjproxy__/'
  );
  assert(
    !String(bridgeCalls[0].url).includes('__tjproxy__'),
    '桥 URL 里不含 /__tjproxy__/'
  );
  assert((bridgeCalls[0].options as any).method === 'GET', '桥收到 GET 方法');
  assert((bridgeCalls[0].options as any).timeoutMs === 15000, '桥收到默认 15 秒超时');
  assert((bridgeCalls[0].options as any).maxRedirects === 10, '不禁用重定向时桥最多跟随 10 跳');
  assert(res.status === 200, '桥 status 映射为 HttpResponse.status');
  assert(res.data.ok === true, 'JSON 响应体按 content-type 解析为对象');
  assert(res.url === 'https://all.tongji.edu.cn/index.html', '桥 finalUrl 映射为 HttpResponse.url');
  assert(res.redirectCount === 3, '桥 redirectCount 映射到 HttpResponse');
  assert(res.headers['x-foo'] === 'bar', '桥响应头映射（键小写）');

  console.log('--- 测试 3: disableRedirects 时桥返回真实 3xx ---');
  bridgeCalls.length = 0;
  bridgeImpl = async (url) => ({
    status: 302,
    statusText: 'Found',
    headers: { location: 'https://iam.tongji.edu.cn/idp/AuthnEngine' },
    setCookieCount: 1,
    body: '',
    finalUrl: url,
    redirectCount: 0,
  });
  const redir = await HttpClient.request<string>('https://all.tongji.edu.cn/', {
    method: 'GET',
    skipStoredCookies: true,
    disableRedirects: true,
  });
  assert((bridgeCalls[0].options as any).maxRedirects === 0, 'disableRedirects 时桥 maxRedirects=0');
  assert(redir.status === 302, 'disableRedirects 时返回真实 302（不是自动跟随后的 200）');
  assert(
    redir.headers.location === 'https://iam.tongji.edu.cn/idp/AuthnEngine',
    '3xx 响应带 Location 头（followRedirectsManually 可逐跳跟随）'
  );

  console.log('--- 测试 4: 请求体序列化（字符串 / 对象 / FormData） ---');
  bridgeCalls.length = 0;
  bridgeImpl = async (url) => ({
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/html' },
    setCookieCount: 0,
    body: 'ok',
    finalUrl: url,
    redirectCount: 0,
  });
  await HttpClient.request<string>('https://iam.tongji.edu.cn/idp/AuthnEngine', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'a=1&b=2',
    skipStoredCookies: true,
  });
  assert(
    (bridgeCalls[0].options as any).body === 'a=1&b=2',
    '字符串请求体原样传给桥（登录表单体）'
  );
  await HttpClient.request<string>('https://1.tongji.edu.cn/api/test', {
    method: 'POST',
    body: { a: 1 },
    skipStoredCookies: true,
  });
  assert(
    (bridgeCalls[1].options as any).body === JSON.stringify({ a: 1 }),
    '对象请求体 JSON 序列化后传给桥'
  );
  assert(
    ((bridgeCalls[1].options as any).headers as Record<string, string>)['Content-Type'] ===
      'application/json',
    '对象请求体自动补 Content-Type: application/json'
  );
  await assertThrowsAsync(
    () =>
      HttpClient.request<string>('https://1.tongji.edu.cn/api/test', {
        method: 'POST',
        body: new FormData(),
        skipStoredCookies: true,
      }),
    'FormData',
    'FormData 请求体显式抛错（桥只接受字符串体，不静默丢弃）'
  );

  console.log('--- 测试 5: 显式 Cookie 头与桥错误映射 ---');
  bridgeCalls.length = 0;
  await HttpClient.request<string>('https://all.tongji.edu.cn/', {
    method: 'GET',
    headers: { Cookie: 'SESSION=abc123' },
    skipStoredCookies: true,
  });
  assert(
    ((bridgeCalls[0].options as any).headers as Record<string, string>).Cookie === 'SESSION=abc123',
    '渲染层 jar 的显式 Cookie 头透传给桥（主进程侧与 jar 合并）'
  );
  bridgeImpl = async () => {
    throw new Error('直连桥拒绝非白名单域名：example.com');
  };
  await assertThrowsAsync(
    () =>
      HttpClient.request<string>('https://all.tongji.edu.cn/', {
        method: 'GET',
        skipStoredCookies: true,
      }),
    '白名单',
    '桥抛白名单错误时 HttpClient 抛 NETWORK_ERROR（保留原因）'
  );
  try {
    await HttpClient.request<string>('https://all.tongji.edu.cn/', {
      method: 'GET',
      skipStoredCookies: true,
    });
    assert(false, '桥抛错时应抛出 HttpClientError');
  } catch (err: any) {
    assert(err instanceof HttpClientError, '桥错误映射为 HttpClientError');
    assert(err.code === 'NETWORK_ERROR', '桥白名单错误映射为 NETWORK_ERROR');
  }
  bridgeImpl = async () => {
    throw new Error('The operation was aborted due to timeout');
  };
  try {
    await HttpClient.request<string>('https://all.tongji.edu.cn/', {
      method: 'GET',
      skipStoredCookies: true,
    });
    assert(false, '桥超时应抛出 HttpClientError');
  } catch (err: any) {
    assert(err.code === 'TIMEOUT', '桥超时映射为 TIMEOUT');
  }
  bridgeImpl = async (url) => ({
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json' },
    setCookieCount: 0,
    body: 'not-json{',
    finalUrl: url,
    redirectCount: 0,
  });
  await assertThrowsAsync(
    () =>
      HttpClient.request<string>('https://all.tongji.edu.cn/', {
        method: 'GET',
        skipStoredCookies: true,
      }),
    '无法解析',
    'JSON 声明但内容非法时抛 PARSE_ERROR（与 fetch 分支一致）'
  );
  bridgeImpl = async (url) => ({
    status: 500,
    statusText: 'Internal Server Error',
    headers: { 'content-type': 'text/html' },
    setCookieCount: 0,
    body: 'err',
    finalUrl: url,
    redirectCount: 0,
  });
  await assertThrowsAsync(
    () =>
      HttpClient.request<string>('https://all.tongji.edu.cn/', {
        method: 'GET',
        skipStoredCookies: true,
        throwOnHttpError: true,
      }),
    '500',
    'throwOnHttpError 时桥 500 抛 HTTP_ERROR'
  );

  console.log('--- 测试 6: 非校内 URL 不走桥 ---');
  bridgeCalls.length = 0;
  try {
    await HttpClient.request<string>('https://127.0.0.1:1/version.json', {
      method: 'GET',
      skipStoredCookies: true,
      timeout: 5000,
    });
    assert(false, '不可达地址应抛错');
  } catch (err: any) {
    assert(err instanceof HttpClientError, '非校内不可达地址抛 HttpClientError');
    assert(bridgeCalls.length === 0, '非校内 URL 不调用直连桥（桥白名单只认 *.tongji.edu.cn）');
  }

  // ---------- 3. safeStorage 凭证分支 ----------
  console.log('\n--- 测试 7: Electron 安全存储 round-trip ---');
  secureStore.clear();
  secureAvailable = true;
  await electronSecureSetItem('k1', 'v1');
  assert((await electronSecureGetItem('k1')) === 'v1', 'electronSecureSet/Get round-trip');
  await electronSecureRemoveItem('k1');
  assert((await electronSecureGetItem('k1')) === null, 'electronSecureRemove 后读到 null');

  console.log('--- 测试 8: CredentialsService 经 safeStorage 保存/读取 ---');
  secureStore.clear();
  await CredentialsService.save({ username: '0000000', password: 'FakeTest123', autoSubmit: false });
  const loaded = await CredentialsService.load();
  assert(loaded?.username === '0000000', 'Electron 下凭证经 safeStorage 保存后可读回');
  assert(loaded?.password === 'FakeTest123', 'Electron 下凭证密码可读回（仅内存模拟值）');
  assert((await CredentialsService.hasSaved()) === true, 'hasSaved 在 Electron 下为 true');
  const meta = await CredentialsService.loadMetadata();
  assert(meta?.username === '0000000' && meta?.autoSubmit === false, '元数据不含密码');
  await CredentialsService.clear();
  assert((await CredentialsService.load()) === null, 'clear 后凭证读不到');

  console.log('--- 测试 9: 旧版明文凭证迁移到 safeStorage ---');
  secureStore.clear();
  await StorageService.set(
    'auth_login_credentials',
    JSON.stringify({ username: '0000000', password: 'FakeTest123', autoSubmit: true, savedAt: 1 })
  );
  const migrated = await CredentialsService.load();
  assert(migrated?.username === '0000000', '旧版明文凭证在 Electron 下迁移后可读');
  assert(secureStore.has('auth_login_credentials'), '迁移后凭证已写入 safeStorage');
  assert(
    (await StorageService.get('auth_login_credentials')) === null,
    '迁移后旧版明文值被清除'
  );

  console.log('--- 测试 10: 钥匙串不可用时显式报错、不静默降级 ---');
  secureAvailable = false;
  assert(
    (await electronSecureStorageAvailable()) === false,
    '钥匙串不可用时 isAvailable 为 false'
  );
  await assertThrowsAsync(
    () => electronSecureSetItem('k2', 'v2'),
    '钥匙串不可用',
    '钥匙串不可用时安全存储写操作抛明确错误'
  );
  assert(
    ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE.includes('钥匙串不可用'),
    '统一报错文案含“钥匙串不可用”'
  );
  await assertThrowsAsync(
    () =>
      CredentialsService.save({ username: '0000000', password: 'FakeTest123', autoSubmit: false }),
    '钥匙串不可用',
    '钥匙串不可用时保存凭证抛明确错误（不写明文）'
  );
  assert(
    (await CredentialsService.load()) === null,
    '钥匙串不可用时读取凭证返回 null（登录仍可继续，不抛错）'
  );
  await CredentialsService.clear();
  assert(true, '钥匙串不可用时清除凭证不抛错（不阻塞登出）');
  secureAvailable = true;

  // ---------- 4. Notification 提醒 ----------
  console.log('\n--- 测试 11: ReminderService Electron 分支 ---');
  assert(ReminderService.isSupported(), 'Electron 下课前提醒 isSupported() 为 true');
  assert(
    (await ReminderService.checkPermissionGranted()) === true,
    'Electron 下权限检查直接为 true（系统首次弹出时授权）'
  );
  assert(
    (await ReminderService.ensurePermission()) === true,
    'Electron 下 ensurePermission 直接为 true'
  );
  const course: Course = {
    id: 'test-1',
    name: '高等数学 (A)',
    location: '教学楼 101',
    teacher: '张教授',
    dayOfWeek: 1,
    startSection: 1,
    endSection: 2,
    weeks: [1, 2, 3, 4],
  };
  shownNotifications.length = 0;
  const scheduled = await ReminderService.scheduleClassReminders([course], '2026-02-23', {
    now: new Date(2026, 1, 23, 7, 30, 0),
  });
  assert(scheduled.scheduled === 2, 'Electron 下按课表调度未来 14 天内提醒（2 条）');
  assert(scheduled.fired === 0, '调度时刻（07:30）无已到时间的提醒，不立即弹出');
  const planned = await StorageService.get<Array<{ id: number; scheduleAt: string }>>(
    'class_reminder_electron_planned'
  );
  assert(Array.isArray(planned) && planned.length === 2, 'Electron 待触发清单已持久化');
  const fired1 = await ReminderService.fireDueElectronReminders(new Date(2026, 1, 23, 7, 50, 0));
  assert(fired1.fired === 1, '07:50 补触发 07:45 的课前提醒 1 条');
  assert(shownNotifications.length === 1, '主进程 showNotification 被调 1 次');
  assert(
    shownNotifications[0].title === '上课提醒' && shownNotifications[0].body.includes('高等数学'),
    '提醒标题/内容正确（课名在正文里）'
  );
  const fired2 = await ReminderService.fireDueElectronReminders(new Date(2026, 1, 23, 7, 55, 0));
  assert(fired2.fired === 0, '已触发过的提醒不再重复弹出');
  const fired3 = await ReminderService.fireDueElectronReminders(new Date(2026, 2, 2, 7, 50, 0));
  assert(fired3.fired === 1, '下一周同一时间的提醒到时触发');
  await ReminderService.cancelAllReminders();
  const plannedAfterCancel = await StorageService.get('class_reminder_electron_planned');
  assert(plannedAfterCancel === null, '取消提醒后 Electron 待触发清单被清除');
  setMockElectron(false);
  assert(!ReminderService.isSupported(), '无 tjElectron 且非原生时课前提醒不支持');
  setMockElectron(true);

  // ---------- 5. .ics 导出 ----------
  console.log('\n--- 测试 12: .ics 导出走保存对话框 ---');
  saveFileImpl = async (options) => ({ saved: true, path: `/tmp/${options.defaultPath}` });
  assert(
    (await downloadOrShareIcs('Tongji_Schedule.ics', 'BEGIN:VCALENDAR')) === true,
    'Electron 下 .ics 导出经保存对话框写盘成功'
  );
  saveFileImpl = async () => ({ saved: false });
  await assertThrowsAsync(
    () => downloadOrShareIcs('Tongji_Schedule.ics', 'BEGIN:VCALENDAR'),
    '已取消保存',
    '用户取消保存对话框时抛“已取消保存”（不静默返回 false）'
  );
  saveFileImpl = async () => ({ saved: false, error: 'dialog failed: no display' });
  await assertThrowsAsync(
    () => downloadOrShareIcs('Tongji_Schedule.ics', 'BEGIN:VCALENDAR'),
    'dialog failed',
    '无桌面环境导致对话框失败时抛明确错误（含主进程原因）'
  );

  // ---------- 6. 日志导出 ----------
  console.log('\n--- 测试 13: 日志导出 Electron 分支 ---');
  saveFileImpl = async (options) => ({ saved: true, path: `/tmp/${options.defaultPath}` });
  assert((await exportRunLog()) === 'saved', 'Electron 下日志导出返回 saved');
  saveFileImpl = async () => ({ saved: false });
  assert((await exportRunLog()) === 'cancelled', '用户取消保存对话框时日志导出返回 cancelled');
  saveFileImpl = async () => ({ saved: false, error: 'dialog failed: no display' });
  await assertThrowsAsync(
    () => exportRunLog(),
    '保存日志失败',
    '无桌面环境导致对话框失败时日志导出抛明确错误'
  );

  setMockElectron(false);
  console.log('\n====================================================');
  console.log(`   🎉 Electron 渲染层接线与桌面 shim 验证全部通过！（${passed} 个断言）`);
  console.log('====================================================');
}

main().catch((err) => {
  console.error('❌ verify-electron-wiring failed:', err);
  process.exit(1);
});
