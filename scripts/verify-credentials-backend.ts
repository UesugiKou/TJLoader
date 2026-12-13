// CredentialsService.backend() 白屏回归测试（2026-12-09）。
// 根因：backend() 从 async 函数直接 return SecureStorage 插件代理对象，
// async 函数对 thenable 返回值做 Promise 同化，调 SecureStorage.then()，
// Capacitor 代理对任意属性都返回方法包装器，忽略 resolve/reject 且内部
// 抛错 → backend() 的 Promise 永不 settle → load() 永远挂起 → 路由守卫
// 挂起 → router.isReady() 永不 resolve → 应用永久白屏（见
// whitescreen-diagnose-2026-12-09.md）。
// 覆盖：backend() 返回的对象不是 thenable（Web 与 Electron 两个分支）、
// load() 在后端抛错时返回 null 而不是挂起（超时断言防回归）、
// save/load 往返（包装方法正确委托）。
// 全部用模拟数据跑，不启动应用、不含真实凭据（模拟身份 0000000）。
// 运行：npm run test:credentials-backend
if (typeof (globalThis as any).navigator === 'undefined') {
  (globalThis as any).navigator = { userAgent: 'node', appName: 'Netscape' };
}
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = globalThis;
}
// vite-node 下无 window.localStorage（Preferences 与 SecureStorage 的 Web
// 实现依赖它）；用内存版垫片，供 StorageService 与 SecureStorage 读写。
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
    get length() {
      return store.size;
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
  };
  (globalThis as any).localStorage = shim;
}

import { CredentialsService } from '../src/services/credentials';

let passed = 0;
function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ Assertion Failed: ${message}`);
    process.exit(1);
  }
  passed++;
  console.log(`✅ Passed: ${message}`);
}

/** 超时竞跑：被测 Promise 在 ms 内未 settle 即失败（防 backend() 挂起回归）。 */
async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`超时（${ms}ms）：${message}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type Backend = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

async function callBackend(): Promise<Backend> {
  return (CredentialsService as unknown as { backend: () => Promise<Backend> }).backend();
}

async function main() {
  // 1. Web 分支：backend() 返回普通对象，不是 thenable。
  const webBackend = await withTimeout(
    callBackend(),
    3000,
    'backend() 未在 3s 内返回（可能又挂起了）',
  );
  assert(
    typeof (webBackend as unknown as Record<string, unknown>).then === 'undefined',
    'backend()（Web 分支）返回的对象没有 then 属性，不是 thenable',
  );
  assert(!('then' in webBackend), 'backend()（Web 分支）返回的对象不含 then 键');
  assert(typeof webBackend.getItem === 'function', 'backend() 返回对象含 getItem 方法');
  assert(typeof webBackend.setItem === 'function', 'backend() 返回对象含 setItem 方法');
  assert(typeof webBackend.removeItem === 'function', 'backend() 返回对象含 removeItem 方法');

  // 2. Electron 分支：同样返回普通对象，不是 thenable。
  (globalThis as any).window.tjElectron = {
    secureStorage: {
      isAvailable: async () => true,
      getItem: async () => null,
      setItem: async () => {},
      removeItem: async () => {},
    },
  };
  try {
    const electronBackend = await withTimeout(
      callBackend(),
      3000,
      'backend()（Electron 分支）未在 3s 内返回',
    );
    assert(
      typeof (electronBackend as unknown as Record<string, unknown>).then === 'undefined',
      'backend()（Electron 分支）返回的对象没有 then 属性，不是 thenable',
    );
    assert(!('then' in electronBackend), 'backend()（Electron 分支）返回的对象不含 then 键');
  } finally {
    delete (globalThis as any).window.tjElectron;
  }

  // 3. 回归核心：load() 在未保存凭证时 3s 内 settle 并返回 null，而不是挂起。
  // 修复前 backend() 返回插件代理对象，await 永远挂起，本断言会超时失败。
  const empty = await withTimeout(
    CredentialsService.load(),
    3000,
    'load() 未在 3s 内 settle（backend() 可能又返回了 thenable 导致挂起）',
  );
  assert(empty === null, 'load() 未保存凭证时返回 null（且未挂起）');

  // 4. 后端抛错时 load() 返回 null 而不是挂起：模拟 Electron 钥匙串不可用。
  (globalThis as any).window.tjElectron = {
    secureStorage: {
      isAvailable: async () => false,
      getItem: async () => null,
      setItem: async () => {},
      removeItem: async () => {},
    },
  };
  try {
    const onError = await withTimeout(
      CredentialsService.load(),
      3000,
      '钥匙串不可用时 load() 未在 3s 内 settle',
    );
    assert(onError === null, '钥匙串不可用时 load() 返回 null（登录仍可继续）');
  } finally {
    delete (globalThis as any).window.tjElectron;
  }

  // 5. save/load 往返：包装方法正确委托到底层存储（模拟身份 0000000）。
  await withTimeout(
    CredentialsService.save({ username: '0000000', password: 'FakeTest123', autoSubmit: true }),
    3000,
    'save() 未在 3s 内完成',
  );
  const saved = await withTimeout(CredentialsService.load(), 3000, 'save 后 load() 未在 3s 内完成');
  assert(saved !== null, 'save 后 load() 能读回凭证');
  assert(saved?.username === '0000000', '读回的用户名与保存一致');
  assert(saved?.password === 'FakeTest123', '读回的密码与保存一致');
  assert(saved?.autoSubmit === true, '读回的 autoSubmit 与保存一致');
  await withTimeout(CredentialsService.clear(), 3000, 'clear() 未在 3s 内完成');
  const cleared = await withTimeout(
    CredentialsService.load(),
    3000,
    'clear 后 load() 未在 3s 内完成',
  );
  assert(cleared === null, 'clear 后 load() 返回 null');

  console.log(`\n🎉 All ${passed} assertions passed.`);
}

main().catch((err) => {
  console.error('❌ Test failed with error:', err);
  process.exit(1);
});
