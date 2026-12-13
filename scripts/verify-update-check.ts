// 在导入依赖 Capacitor 的模块前保证 Node 环境具备最小 navigator/window 兼容垫片
if (typeof (globalThis as any).navigator === 'undefined') {
  (globalThis as any).navigator = { userAgent: 'node', appName: 'Netscape' };
}
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = globalThis;
}

import {
  compareSemver,
  parseUpdateManifest,
  isPreviewUpdateAvailable,
  isStableUpdateAvailable,
  isBelowMinVersion,
  UPDATE_MANIFEST_URL,
} from '../src/services/updateCheck';
import { resolveUpdateChannel } from '../src/config/appVersion';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`✅ Passed: ${message}`);
  } else {
    failed++;
    console.error(`❌ Failed: ${message}`);
  }
}

// --- semver 比较 ---
assert(compareSemver('0.2.0', '0.1.0') === 1, 'semver：0.2.0 > 0.1.0');
assert(compareSemver('0.1.0', '0.1.0') === 0, 'semver：0.1.0 == 0.1.0');
assert(compareSemver('0.1.0', '0.2.0') === -1, 'semver：0.1.0 < 0.2.0');
assert(compareSemver('1.0.0', '0.9.9') === 1, 'semver：1.0.0 > 0.9.9（跨大版本）');
assert(compareSemver('v0.2.0', '0.1.0') === 1, 'semver：带 v 前缀的版本号可比较');
assert(compareSemver('0.1', '0.1.0') === 0, 'semver：0.1 与 0.1.0 相等（缺段按 0 处理）');

// --- 清单解析 ---
const goodManifest = parseUpdateManifest({
  stable: {
    version: '0.2.0',
    tag: 'v0.2.0',
    publishedAt: '2026-12-07T00:00:00Z',
    url: 'https://github.com/UesugiKou/TJLoader/releases/tag/v0.2.0',
    notes: '测试说明',
  },
  preview: {
    commit: 'abcdef1234567890',
    shortCommit: 'abcdef1',
    builtAt: '2026-12-07T00:00:00Z',
    url: 'https://github.com/UesugiKou/TJLoader/releases/tag/nightly',
  },
});
assert(goodManifest !== null, '清单解析：完整清单可解析');
assert(goodManifest?.stable?.version === '0.2.0', '清单解析：稳定版版本号正确');
assert(goodManifest?.stable?.notes === '测试说明', '清单解析：发布说明保留');
assert(goodManifest?.preview?.shortCommit === 'abcdef1', '清单解析：预览提交短哈希正确');

const stableOnly = parseUpdateManifest({
  stable: { version: '0.2.0', url: 'https://example.com/v0.2.0' },
  stableNull: null,
});
assert(stableOnly !== null && stableOnly.stable?.tag === 'v0.2.0', '清单解析：缺 tag 时自动补 v 前缀');
assert(stableOnly?.preview === undefined, '清单解析：缺 preview 通道时不报错');

assert(parseUpdateManifest(null) === null, '清单解析：null 输入返回 null');
assert(parseUpdateManifest({}) === null, '清单解析：空对象返回 null（两通道都缺）');
assert(parseUpdateManifest({ stable: { version: '0.2.0' } }) === null, '清单解析：稳定版缺 url 时该通道无效，整体返回 null');
assert(
  parseUpdateManifest({ preview: { commit: 'abc', builtAt: 'bad-date' } }) !== null,
  '清单解析：预览版 builtAt 格式错误时解析仍通过（比较时再处理）'
);

// --- 预览通道比较（构建时间） ---
const preview = {
  commit: 'abcdef1234567890',
  shortCommit: 'abcdef1',
  builtAt: '2026-12-07T10:00:00Z',
  url: 'https://github.com/UesugiKou/TJLoader/releases/tag/nightly',
};
assert(
  isPreviewUpdateAvailable(preview, Date.parse('2026-12-07T09:00:00Z')),
  '预览比较：清单构建时间晚于本机 1 小时 → 有更新'
);
assert(
  !isPreviewUpdateAvailable(preview, Date.parse('2026-12-07T10:00:30Z')),
  '预览比较：清单只晚 30 秒（容差 60 秒内）→ 无更新，避免清单滞后误报'
);
assert(
  !isPreviewUpdateAvailable(preview, Date.parse('2026-12-07T11:00:00Z')),
  '预览比较：本机构建时间晚于清单 → 无更新'
);
assert(
  !isPreviewUpdateAvailable(preview, 0),
  '预览比较：本机构建时间未知（0）→ 不误报有更新'
);
assert(
  !isPreviewUpdateAvailable({ ...preview, builtAt: 'not-a-date' }, Date.parse('2026-12-07T09:00:00Z')),
  '预览比较：清单 builtAt 无效 → 不误报有更新'
);

// --- 稳定通道比较 ---
assert(
  isStableUpdateAvailable({ version: '0.2.0', tag: 'v0.2.0', publishedAt: '', url: '' }, '0.1.0'),
  '稳定比较：清单 0.2.0 > 当前 0.1.0 → 有更新'
);
assert(
  !isStableUpdateAvailable({ version: '0.1.0', tag: 'v0.1.0', publishedAt: '', url: '' }, '0.1.0'),
  '稳定比较：版本相等 → 无更新'
);
assert(
  !isStableUpdateAvailable({ version: '0.1.0', tag: 'v0.1.0', publishedAt: '', url: '' }, '0.2.0'),
  '稳定比较：当前版本高于清单 → 无更新'
);

// --- 通道解耦（VITE_UPDATE_CHANNEL 注入优先，未注入回退构建类型） ---
assert(
  resolveUpdateChannel('preview', 'release') === 'preview',
  '通道：nightly 的 release 变体注入 preview → 预览通道（与构建类型解耦）'
);
assert(
  resolveUpdateChannel('stable', 'debug') === 'stable',
  '通道：标签构建注入 stable → 稳定通道（与构建类型解耦）'
);
assert(resolveUpdateChannel(undefined, 'debug') === 'preview', '通道：未注入时 debug 回退预览（旧行为）');
assert(resolveUpdateChannel(undefined, 'release') === 'stable', '通道：未注入时 release 回退稳定（旧行为）');
assert(resolveUpdateChannel('bogus', 'release') === 'stable', '通道：注入值无效时回退构建类型映射');
assert(resolveUpdateChannel('', 'debug') === 'preview', '通道：注入空串时回退构建类型映射');

// --- minVersion / mandatory 预留字段 ---
const withReserved = parseUpdateManifest({
  stable: {
    version: '0.3.0',
    url: 'https://example.com/downloads/v0.3.0/',
    notes: '要点',
    minVersion: '0.2.0',
    mandatory: false,
  },
  preview: null,
});
assert(withReserved?.stable?.minVersion === '0.2.0', '清单解析：minVersion 预留字段保留');
assert(withReserved?.stable?.mandatory === false, '清单解析：mandatory 预留字段保留');
assert(
  withReserved?.stable !== undefined && isBelowMinVersion(withReserved.stable, '0.1.0'),
  'minVersion：当前 0.1.0 < 0.2.0 → 低于最低版本（仅提示不阻断）'
);
assert(
  withReserved?.stable !== undefined && !isBelowMinVersion(withReserved.stable, '0.2.0'),
  'minVersion：当前等于最低版本 → 不算低于'
);
assert(
  !isBelowMinVersion({ version: '0.3.0', tag: 'v0.3.0', publishedAt: '', url: '' }, '0.1.0'),
  'minVersion：清单未带该字段 → 不提示（向后兼容）'
);
const badReserved = parseUpdateManifest({
  stable: { version: '0.3.0', url: 'https://example.com/', minVersion: 2, mandatory: 'yes' },
});
assert(
  badReserved?.stable?.minVersion === undefined && badReserved?.stable?.mandatory === undefined,
  '清单解析：minVersion/mandatory 类型错误时丢弃字段而非整表失效'
);

// --- 预览通道 SHA 守卫 ---
assert(
  !isPreviewUpdateAvailable(preview, Date.parse('2026-12-07T09:00:00Z'), preview.commit),
  '预览比较：清单提交与本机相同 → 无更新（不对自己这一版反复提示）'
);
assert(
  isPreviewUpdateAvailable(preview, Date.parse('2026-12-07T09:00:00Z'), 'different-sha'),
  '预览比较：提交不同且清单更新 → 有更新'
);
assert(
  isPreviewUpdateAvailable(preview, Date.parse('2026-12-07T09:00:00Z'), 'dev'),
  '预览比较：本地 dev 构建不触发 SHA 守卫'
);

// --- 清单地址 ---
assert(
  UPDATE_MANIFEST_URL === 'https://tjloader.uesugikou.uk/version.json',
  '更新清单走官网公开地址（仓库私有，不能直接调 GitHub Releases API）'
);

console.log(`\n====================================================`);
if (failed === 0) {
  console.log(`   🎉 应用内更新检查验证全部通过！（${passed} 个断言）`);
} else {
  console.log(`   ❌ ${failed} 个断言失败，共 ${passed + failed} 个`);
  process.exit(1);
}
console.log(`====================================================`);
