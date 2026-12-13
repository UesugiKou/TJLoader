#!/usr/bin/env node
/**
 * 版本地基工具断言：generate-version-json（清单生成/合并）+ bump-version
 * （纯变换/防降级/格式保留）+ 三处版本号一致性。纯离线，CI 与本地共用。
 * 运行：npm run test:version-tools
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildManifest,
  buildPreviewSection,
  buildStableSection,
  compareVersions,
  mergeManifest,
} from './generate-version-json.mjs';
import { bumpBuildGradle, bumpPackageJson, bumpPbxproj, planBump } from './bump-version.mjs';
import { decideNightlyBuild } from './ci/decide-nightly-build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    passed++;
    console.log(`✅ Passed: ${message}`);
  } else {
    failed++;
    console.error(`❌ Failed: ${message}`);
  }
}

function assertThrows(fn, message) {
  try {
    fn();
    assert(false, `${message}（应抛错但未抛）`);
  } catch {
    assert(true, message);
  }
}

// --- compareVersions ---
assert(compareVersions('0.2.0', '0.1.0') === 1, 'compareVersions: 0.2.0 > 0.1.0');
assert(compareVersions('0.1.0', '0.1.0') === 0, 'compareVersions: 相等为 0');
assert(compareVersions('v1.0.0', '0.9.9') === 1, 'compareVersions: 带 v 前缀可比较');

// --- preview 一节 ---
const preview = buildPreviewSection({
  commit: '75669a1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  builtAt: '2026-12-12T01:02:03+08:00',
  url: 'https://tjloader.uesugikou.uk/downloads/nightly/',
});
assert(preview.shortCommit === '75669a1', 'preview: shortCommit 取前 7 位');
assert(preview.builtAt === '2026-12-11T17:02:03Z', 'preview: builtAt 规整为 UTC ISO');
assertThrows(
  () => buildPreviewSection({ commit: 'not-a-sha!', builtAt: '2026-12-12T00:00:00Z', url: 'https://x.example/' }),
  'preview: 非法 commit 拒绝'
);
assertThrows(
  () => buildPreviewSection({ commit: 'abcdef1', builtAt: 'bad', url: 'https://x.example/' }),
  'preview: 非法 builtAt 拒绝'
);
assertThrows(
  () => buildPreviewSection({ commit: 'abcdef1', builtAt: '2026-12-12T00:00:00Z', url: 'http://x.example/' }),
  'preview: 非 https url 拒绝'
);

// --- stable 一节 ---
const stable = buildStableSection({
  version: '0.2.0',
  publishedAt: '2026-12-12T00:00:00Z',
  url: 'https://tjloader.uesugikou.uk/downloads/v0.2.0/',
  notes: '中文要点',
  minVersion: '0.1.0',
});
assert(stable.tag === 'v0.2.0', 'stable: tag 缺省补 v 前缀');
assert(stable.notes === '中文要点' && stable.minVersion === '0.1.0', 'stable: notes/minVersion 透传');
assert(stable.mandatory === false, 'stable: mandatory 缺省 false（预留字段）');
const stableBare = buildStableSection({
  version: '0.2.0',
  publishedAt: '2026-12-12T00:00:00Z',
  url: 'https://tjloader.uesugikou.uk/downloads/v0.2.0/',
});
assert(!('notes' in stableBare) && !('minVersion' in stableBare), 'stable: 可选字段缺省时不出现（向后兼容）');
assertThrows(
  () => buildStableSection({ version: '0.2', publishedAt: '2026-12-12T00:00:00Z', url: 'https://x.example/' }),
  'stable: 非 x.y.z 版本拒绝'
);
assertThrows(
  () =>
    buildStableSection({
      version: '0.2.0',
      publishedAt: '2026-12-12T00:00:00Z',
      url: 'https://x.example/',
      minVersion: '0.3.0',
    }),
  'stable: minVersion 高于 version 拒绝'
);

// --- 合并：只换本通道，另一通道保留；无底稿时另一通道为 null ---
const merged = mergeManifest({ stable, preview: null }, 'preview', preview);
assert(merged.stable.version === '0.2.0' && merged.preview.shortCommit === '75669a1', 'merge: 保留另一通道');
const fresh = buildManifest({
  channel: 'preview',
  commit: 'abcdef1234567890',
  builtAt: '2026-12-12T00:00:00Z',
  url: 'https://tjloader.uesugikou.uk/downloads/nightly/',
});
assert(fresh.stable === null && fresh.preview.commit === 'abcdef1234567890', 'merge: 无底稿时另一通道为 null');
assertThrows(() => mergeManifest(null, 'beta', preview), 'merge: 非法通道拒绝');

// --- bump 纯变换 ---
const pkgSample = '{\n  "name": "tjloader",\n  "version": "0.1.0",\n  "scripts": {\n    "build": "vite build"\n  }\n}\n';
const pkgAfter = bumpPackageJson(pkgSample, '0.2.0');
assert(JSON.parse(pkgAfter).version === '0.2.0', 'bump package.json: version 已更新');
assert(
  pkgAfter.replace('"version": "0.2.0"', '"version": "0.1.0"') === pkgSample,
  'bump package.json: 除 version 一行外格式原样保留'
);
assertThrows(() => bumpPackageJson('{"name":"x"}', '0.2.0'), 'bump package.json: 缺 version 拒绝');

const gradleSample = '        versionCode tjBuildNumber ? tjBuildNumber.toInteger() : 1\n        versionName tjVersionName ?: "0.1.0"\n';
const gradleAfter = bumpBuildGradle(gradleSample, '0.2.0');
assert(gradleAfter.includes('versionName tjVersionName ?: "0.2.0"'), 'bump gradle: 注入优先写法只换字面量');
assert(gradleAfter.includes('versionCode tjBuildNumber'), 'bump gradle: versionCode 不动（CI 注入 build 号）');
assert(
  bumpBuildGradle('versionName "1.0"', '0.2.0') === 'versionName "0.2.0"',
  'bump gradle: 旧式纯字面量写法兼容'
);
assertThrows(() => bumpBuildGradle('no version here', '0.2.0'), 'bump gradle: 缺 versionName 拒绝');

const pbxSample = '\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tMARKETING_VERSION = 0.1.0;\n\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tMARKETING_VERSION = 0.1.0;\n';
const pbxAfter = bumpPbxproj(pbxSample, '0.2.0');
assert(pbxAfter.count === 2 && !pbxAfter.content.includes('0.1.0'), 'bump pbxproj: 两处 MARKETING_VERSION 全换');
assert(pbxAfter.content.includes('CURRENT_PROJECT_VERSION = 1;'), 'bump pbxproj: build 号不动（CI 注入）');

// --- planBump 防降级/防重复 ---
const planInput = { packageJson: pkgSample, buildGradle: gradleSample, pbxproj: pbxSample };
assert(planBump(planInput, '0.2.0').oldVersion === '0.1.0', 'planBump: 正常递增');
assertThrows(() => planBump(planInput, '0.1.0'), 'planBump: 同版本拒绝（防重复跑）');
assertThrows(() => planBump(planInput, '0.0.9'), 'planBump: 降级拒绝');
assertThrows(() => planBump(planInput, '0.2'), 'planBump: 非 x.y.z 拒绝');

// --- 仓库三处版本号一致性（package.json 为单一事实源） ---
const pkgVersion = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf-8')).version;
const gradleText = readFileSync(resolve(root, 'android/app/build.gradle'), 'utf-8');
const gradleName = gradleText.match(/versionName\s+(?:tjVersionName\s*\?:\s*)?"([^"]*)"/)?.[1];
assert(gradleName === pkgVersion, `一致性: Android versionName 字面量 (${gradleName}) == package.json (${pkgVersion})`);
const pbxText = readFileSync(resolve(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf-8');
const marketing = [...pbxText.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((m) => m[1].trim());
assert(
  marketing.length === 2 && marketing.every((v) => v === pkgVersion),
  `一致性: iOS MARKETING_VERSION 两处 (${marketing.join(', ')}) == package.json (${pkgVersion})`
);

// --- 签名/密钥防误提交的静态检查 ---
const gitignore = readFileSync(resolve(root, '.gitignore'), 'utf-8');
for (const pattern of ['*.jks', '*.keystore', 'key.properties']) {
  assert(gitignore.includes(pattern), `.gitignore: 已忽略 ${pattern}`);
}
assert(
  gradleText.includes('TJLOADER_RELEASE_KEYSTORE_PATH') && gradleText.includes('signingConfigs.release'),
  'gradle: 正式签名经环境变量注入'
);

// --- nightly gating 判定（标记 commit 比对，防产物静默滞后） ---
const HEAD = 'd7e1783aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OLD = '75669a1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const mainPush = { eventName: 'push', ref: 'refs/heads/main', headSha: HEAD };
assert(decideNightlyBuild({ ...mainPush, markerCommit: OLD }).shouldBuild === true, 'gating: 标记滞后必构建（修复提交只改 scripts/ 也不跳过）');
assert(decideNightlyBuild({ ...mainPush, markerCommit: HEAD }).shouldBuild === false, 'gating: 标记 == HEAD 才跳过');
assert(decideNightlyBuild({ ...mainPush, markerCommit: '' }).shouldBuild === true, 'gating: 标记缺失无法确认必构建');
assert(decideNightlyBuild({ ...mainPush, markerCommit: 'not-a-sha' }).shouldBuild === true, 'gating: 标记非法必构建');
assert(decideNightlyBuild({ ...mainPush, markerCommit: ` ${HEAD.toUpperCase()}\n` }).shouldBuild === false, 'gating: 标记大小写/空白规整后比对');
assert(decideNightlyBuild({ eventName: 'push', ref: 'refs/tags/v0.2.0', headSha: HEAD, markerCommit: HEAD }).shouldBuild === true, 'gating: 标签永远构建');
assert(decideNightlyBuild({ eventName: 'workflow_dispatch', ref: 'refs/heads/main', headSha: HEAD, markerCommit: HEAD }).shouldBuild === true, 'gating: 手动永远构建');
assert(decideNightlyBuild({ eventName: 'pull_request', ref: 'refs/pull/1/merge', headSha: HEAD, markerCommit: HEAD }).shouldBuild === true, 'gating: PR 永远构建');

// --- 两工作流对称接线静态检查 ---
for (const [file, marker] of [
  ['.github/workflows/build-ipa.yml', 'nightly-commit-ios.txt'],
  ['.github/workflows/build-apk.yml', 'nightly-commit-android.txt'],
]) {
  const wf = readFileSync(resolve(root, file), 'utf-8');
  assert(wf.includes('scripts/ci/decide-nightly-build.mjs'), `${file}: 使用共享 gating 判定脚本`);
  assert(wf.includes(`gh release download nightly --pattern ${marker}`), `${file}: gating 读取 ${marker} 标记`);
  assert(wf.includes(`gh release upload nightly ${marker} --clobber`), `${file}: 发布后上传 ${marker} 标记`);
}

// --- macOS bash 3.2 兼容：$VAR 紧跟全角标点会被并入变量名（set -u 报错） ---
for (const file of [
  '.github/workflows/build-ipa.yml',
  '.github/workflows/build-apk.yml',
  '.github/actions/deploy-selfhosted/action.yml',
]) {
  const text = readFileSync(resolve(root, file), 'utf-8');
  assert(!/\$[A-Za-z_][A-Za-z0-9_]*(?=[^\x00-\x7F])/.test(text), `${file}: 无 $VAR 紧跟非 ASCII 字符（须用 \${VAR}）`);
}

console.log(`\n====================================================`);
if (failed === 0) {
  console.log(`   🎉 版本工具验证全部通过！（${passed} 个断言）`);
} else {
  console.log(`   ❌ ${failed} 个断言失败，共 ${passed + failed} 个`);
  process.exit(1);
}
console.log(`====================================================`);
