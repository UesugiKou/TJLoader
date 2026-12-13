#!/usr/bin/env node
/**
 * 递增发版版本号（稳定通道发版用，见 docs/release-channels.md）。
 *
 * 用法：node scripts/bump-version.mjs <新版本> [--dry-run] [--allow-dirty]
 * 例如：node scripts/bump-version.mjs 0.2.0 --dry-run   # 先看会改什么
 *       node scripts/bump-version.mjs 0.2.0
 *
 * 单一事实源是 package.json 的 version；本脚本同步三处 marketing version：
 * - package.json 的 version（应用内显示与更新检查的比较基准）；
 * - android/app/build.gradle 的 versionName 字面量（CI 注入
 *   TJLOADER_VERSION_NAME 时以注入为准，字面量是本地构建兜底）；
 * - ios/App/App.xcodeproj/project.pbxproj 的 MARKETING_VERSION（Debug/Release 两处）。
 *
 * build 号（Android versionCode / iOS CURRENT_PROJECT_VERSION）不在此递增：
 * CI 统一注入 10000 + git commit 数（两平台同值、单调递增），本地默认 1。
 *
 * 安全约束：
 * - 新版本必须大于当前版本（防降级、防重复跑）；标签 v<新版本> 已存在则拒绝；
 * - 工作区不干净时拒绝（--allow-dirty 可显式放行；--dry-run 只警告不拒绝）；
 * - 全部新内容先在内存中算好并校验，再经临时文件 + rename 落盘，
 *   中途失败回滚已写文件，不留半 bump 状态；
 * - package.json 只替换 version 一行，不重排其余格式。
 *
 * 只改版本号，不提交、不打标签、不 push。提交与打标签仍由人工确认后执行
 * （脚本结尾会打印显式 add 版本文件的命令，不要用 git add -A）。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareVersions, SEMVER_RE } from './generate-version-json.mjs';

export const VERSION_FILES = [
  'package.json',
  'android/app/build.gradle',
  'ios/App/App.xcodeproj/project.pbxproj',
];

/** 替换 package.json 的 version 一行（保留其余格式），返回新内容。 */
export function bumpPackageJson(content, newVersion) {
  const pattern = /("version"\s*:\s*")[^"]*(")/;
  if (!pattern.test(content)) {
    throw new Error('未在 package.json 找到 "version" 字段');
  }
  const after = content.replace(pattern, `$1${newVersion}$2`);
  const parsed = JSON.parse(after);
  if (parsed.version !== newVersion) {
    throw new Error('package.json 替换后 version 校验失败');
  }
  return after;
}

/**
 * 替换 build.gradle 的 versionName 字面量。兼容两种写法：
 *   versionName tjVersionName ?: "0.1.0"   （现行：CI 注入优先，字面量兜底）
 *   versionName "0.1.0"                    （旧式纯字面量）
 * versionCode 不在此处理（CI 注入 build 号）。
 */
export function bumpBuildGradle(content, newVersion) {
  const pattern = /(versionName\s+(?:tjVersionName\s*\?:\s*)?")[^"]*(")/;
  if (!pattern.test(content)) {
    throw new Error('未在 android/app/build.gradle 找到 versionName');
  }
  return content.replace(pattern, `$1${newVersion}$2`);
}

/** 替换 project.pbxproj 全部 MARKETING_VERSION（应为 Debug/Release 两处）。 */
export function bumpPbxproj(content, newVersion) {
  const pattern = /MARKETING_VERSION = [^;]+;/g;
  const count = (content.match(pattern) || []).length;
  if (count === 0) {
    throw new Error('未在 project.pbxproj 找到 MARKETING_VERSION');
  }
  return {
    content: content.replace(pattern, `MARKETING_VERSION = ${newVersion};`),
    count,
  };
}

/**
 * 纯函数：由三份文件现内容算出 bump 后的新内容（不落盘），供 CLI 与断言共用。
 * 返回 { oldVersion, files: [{ path, before, after }] }。
 */
export function planBump({ packageJson, buildGradle, pbxproj }, newVersion) {
  if (!SEMVER_RE.test(newVersion)) {
    throw new Error(`新版本必须是 x.y.z（如 0.2.0）: ${newVersion}`);
  }
  const oldVersion = JSON.parse(packageJson).version;
  if (!oldVersion || !SEMVER_RE.test(oldVersion)) {
    throw new Error(`package.json 当前 version 异常: ${oldVersion}`);
  }
  if (compareVersions(newVersion, oldVersion) <= 0) {
    throw new Error(
      `新版本 ${newVersion} 必须大于当前版本 ${oldVersion}（防降级/防重复 bump）`
    );
  }
  const pbx = bumpPbxproj(pbxproj, newVersion);
  return {
    oldVersion,
    marketingCount: pbx.count,
    files: [
      { path: VERSION_FILES[0], before: packageJson, after: bumpPackageJson(packageJson, newVersion) },
      { path: VERSION_FILES[1], before: buildGradle, after: bumpBuildGradle(buildGradle, newVersion) },
      { path: VERSION_FILES[2], before: pbxproj, after: pbx.content },
    ],
  };
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf-8' }).trim();
}

/** 原子落盘：先全部写临时文件，再逐个 rename；失败时回滚已替换的文件。 */
function writeAllAtomically(root, files) {
  const temps = files.map((f) => ({
    ...f,
    abs: resolve(root, f.path),
    tmp: resolve(root, `${f.path}.bump-tmp`),
  }));
  const renamed = [];
  try {
    for (const f of temps) writeFileSync(f.tmp, f.after);
    for (const f of temps) {
      renameSync(f.tmp, f.abs);
      renamed.push(f);
    }
  } catch (err) {
    for (const f of temps) rmSync(f.tmp, { force: true });
    for (const f of renamed) {
      try {
        writeFileSync(f.abs, f.before);
      } catch {
        // 回滚失败只能靠 git 恢复，错误信息里会说明。
      }
    }
    throw new Error(
      `写入失败已回滚（${renamed.length} 个文件已恢复原内容）: ${err.message}`
    );
  }
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const allowDirty = argv.includes('--allow-dirty');
  const newVersion = argv.find((a) => !a.startsWith('--'));

  if (!newVersion || !SEMVER_RE.test(newVersion)) {
    console.error('用法: node scripts/bump-version.mjs <新版本> [--dry-run] [--allow-dirty]');
    console.error('例如: node scripts/bump-version.mjs 0.2.0 --dry-run');
    process.exit(1);
  }

  // 工作区干净检查（dry-run 只警告）。
  const dirty = git(root, ['status', '--porcelain']);
  if (dirty) {
    const lines = dirty.split('\n');
    const message =
      `工作区不干净（${lines.length} 处改动），bump 前请先提交或暂存无关改动:\n` +
      lines.map((l) => `  ${l}`).join('\n');
    if (dryRun || allowDirty) {
      console.error(`警告: ${message}\n（${dryRun ? '--dry-run' : '--allow-dirty'}，继续）`);
    } else {
      console.error(`${message}\n确认无关改动可共存时加 --allow-dirty。`);
      process.exit(1);
    }
  }

  // 标签不存在检查（dry-run 只警告）。
  const tag = `v${newVersion}`;
  if (git(root, ['tag', '-l', tag])) {
    if (dryRun) {
      console.error(`警告: 标签 ${tag} 已存在（--dry-run，继续预览）`);
    } else {
      console.error(`标签 ${tag} 已存在，拒绝重复发版；请换一个新版本号。`);
      process.exit(1);
    }
  }

  const plan = planBump(
    {
      packageJson: readFileSync(resolve(root, VERSION_FILES[0]), 'utf-8'),
      buildGradle: readFileSync(resolve(root, VERSION_FILES[1]), 'utf-8'),
      pbxproj: readFileSync(resolve(root, VERSION_FILES[2]), 'utf-8'),
    },
    newVersion
  );

  console.log(`版本: ${plan.oldVersion} -> ${newVersion}${dryRun ? '（dry-run，未写文件）' : ''}`);
  console.log(`  package.json version: ${plan.oldVersion} -> ${newVersion}`);
  console.log(`  Android versionName 字面量: -> ${newVersion}（versionCode 由 CI 注入 build 号）`);
  console.log(
    `  iOS MARKETING_VERSION: -> ${newVersion}（${plan.marketingCount} 处；CURRENT_PROJECT_VERSION 由 CI 注入 build 号）`
  );

  if (!dryRun) {
    writeAllAtomically(root, plan.files);
  }

  console.log('\n下一步（人工确认后执行，CI 将在标签上构建并发布稳定版）:');
  console.log(`  git add ${VERSION_FILES.join(' ')}`);
  console.log(`  git commit -m "release: ${tag}"`);
  console.log(`  git tag ${tag}`);
  console.log(`  git push origin main ${tag}`);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`bump-version: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
