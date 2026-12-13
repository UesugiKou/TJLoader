#!/usr/bin/env node
/**
 * 生成应用内更新清单 version.json（CI 与人工共用，见 docs/version-deploy.md）。
 *
 * 清单结构（向后兼容旧解析器，新增字段均为可选）：
 * {
 *   "stable":  {"version","tag","url","publishedAt","notes"?,"minVersion"?,"mandatory"} | null,
 *   "preview": {"commit","shortCommit","builtAt","url"} | null
 * }
 * url 指向自托管 downloads 目录（多平台产物并存），不指向单个文件。
 *
 * 用法（CI 每条通道各生成一份，服务器接收端负责与现有清单合并，见
 * scripts/server/tjloader-deploy-receiver.sh）：
 *   node scripts/generate-version-json.mjs --channel preview \
 *     --commit <full-sha> --built-at <iso8601> \
 *     --url https://tjloader.uesugikou.uk/downloads/nightly/ --out version.json
 *   node scripts/generate-version-json.mjs --channel stable \
 *     --version 0.2.0 --published-at <iso8601> \
 *     --url https://tjloader.uesugikou.uk/downloads/v0.2.0/ \
 *     [--notes "中文要点" | --notes-file docs/release-notes/v0.2.0.md] \
 *     [--min-version 0.1.0] [--mandatory] --out version.json
 *
 * 选项：
 *   --merge-from <path>  以已有清单为底稿，只替换本通道一节（人工本地生成时用；
 *                        CI 不需要，合并在服务器接收端做）。
 *   --out <path>         写到文件；缺省打印到 stdout（dry-run 查看）。
 *   --dry-run            只打印不写文件（与 --out 同给时以 dry-run 为准）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SEMVER_RE = /^\d+\.\d+\.\d+$/;

/** 比较两个 x.y.z 版本号，返回 1 / 0 / -1。 */
export function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

function requireField(value, name) {
  if (value === undefined || value === null || value === '') {
    throw new Error(`缺少必填参数 --${name}`);
  }
  return value;
}

function requireIso(value, name) {
  requireField(value, name);
  if (!Number.isFinite(Date.parse(value))) {
    throw new Error(`--${name} 不是有效时间: ${value}`);
  }
  return new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function requireUrl(value, name) {
  requireField(value, name);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`--${name} 不是有效 URL: ${value}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`--${name} 必须是 https URL: ${value}`);
  }
  return value;
}

/** 构建 preview 一节。builtAt 口径：该提交的提交时间（CI 传入），非部署时刻。 */
export function buildPreviewSection({ commit, builtAt, url }) {
  requireField(commit, 'commit');
  if (!/^[0-9a-f]{7,40}$/i.test(commit)) {
    throw new Error(`--commit 不是有效的 git SHA: ${commit}`);
  }
  return {
    commit,
    shortCommit: commit.slice(0, 7),
    builtAt: requireIso(builtAt, 'built-at'),
    url: requireUrl(url, 'url'),
  };
}

/** 构建 stable 一节。notes/minVersion 可选，mandatory 缺省 false（预留字段）。 */
export function buildStableSection({
  version,
  tag,
  publishedAt,
  url,
  notes,
  minVersion,
  mandatory,
}) {
  requireField(version, 'version');
  if (!SEMVER_RE.test(version)) {
    throw new Error(`--version 必须是 x.y.z: ${version}`);
  }
  const section = {
    version,
    tag: tag || `v${version}`,
    url: requireUrl(url, 'url'),
    publishedAt: requireIso(publishedAt, 'published-at'),
  };
  if (notes) section.notes = notes;
  if (minVersion) {
    if (!SEMVER_RE.test(minVersion)) {
      throw new Error(`--min-version 必须是 x.y.z: ${minVersion}`);
    }
    if (compareVersions(minVersion, version) > 0) {
      throw new Error(`--min-version ${minVersion} 不能高于 --version ${version}`);
    }
    section.minVersion = minVersion;
  }
  section.mandatory = mandatory === true;
  return section;
}

/**
 * 把一节合并进已有清单（纯函数）：本通道一节被替换，另一通道原样保留；
 * 无底稿时另一通道为 null。与服务器接收端的合并规则保持一致（接收端另有
 * 防回退守卫：旧版本/旧构建不会覆盖新的一节）。
 */
export function mergeManifest(existing, channel, section) {
  const base =
    existing && typeof existing === 'object'
      ? { stable: existing.stable ?? null, preview: existing.preview ?? null }
      : { stable: null, preview: null };
  if (channel !== 'stable' && channel !== 'preview') {
    throw new Error(`--channel 必须是 stable 或 preview: ${channel}`);
  }
  base[channel] = section;
  return base;
}

/** 按参数生成完整清单对象。 */
export function buildManifest({ channel, existing, ...fields }) {
  const section =
    channel === 'preview' ? buildPreviewSection(fields) : buildStableSection(fields);
  return mergeManifest(existing ?? null, channel, section);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error(`无法识别的参数: ${token}`);
    const key = token.slice(2);
    if (key === 'mandatory' || key === 'dry-run') {
      args[key] = true;
    } else {
      const value = argv[++i];
      if (value === undefined) throw new Error(`参数 --${key} 缺少取值`);
      args[key] = value;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const channel = requireField(args.channel, 'channel');
  if (channel !== 'stable' && channel !== 'preview') {
    throw new Error(`--channel 必须是 stable 或 preview: ${channel}`);
  }

  let existing = null;
  if (args['merge-from']) {
    existing = JSON.parse(readFileSync(resolve(args['merge-from']), 'utf-8'));
  }

  let notes = args.notes;
  if (args['notes-file']) {
    try {
      notes = readFileSync(resolve(args['notes-file']), 'utf-8').trim() || undefined;
    } catch {
      // 发布说明文件不存在不阻断清单生成（notes 本就是可选字段）。
      console.error(`提示: 未能读取 --notes-file ${args['notes-file']}，notes 留空`);
      notes = undefined;
    }
  }

  const manifest = buildManifest({
    channel,
    existing,
    commit: args.commit,
    builtAt: args['built-at'],
    version: args.version,
    tag: args.tag,
    publishedAt: args['published-at'],
    url: args.url,
    notes,
    minVersion: args['min-version'],
    mandatory: args.mandatory === true,
  });

  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  if (args.out && !args['dry-run']) {
    writeFileSync(resolve(args.out), text);
    console.error(`已写出 ${args.out}（${channel} 一节已更新）`);
  } else {
    process.stdout.write(text);
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`generate-version-json: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
