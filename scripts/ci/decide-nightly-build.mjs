#!/usr/bin/env node
/**
 * nightly 构建 gating 判定（IPA/APK 两工作流共用）。
 *
 * 背景（2026-12-12 漏洞）：旧 gating 按“本次推送变更路径”决定是否构建。
 * 含 src 改动的推送若 test 门禁失败没构建，紧接着只改 scripts/ 的修复提交
 * 会被判定为“无相关路径”而跳过构建，nightly 产物静默滞后于 main。
 *
 * 新机制：每次成功发布 nightly 产物后，工作流把构建 commit 写入标记资产
 * nightly-commit-<platform>.txt 一并上传（产物先上传、标记后上传，标记
 * 存在即代表该 commit 的产物已完整发布）。gating 时比对标记与当前 HEAD：
 *   - 标签 / 手动 / PR 等非 main 推送：永远构建；
 *   - main 推送且标记缺失、非法或与 HEAD 不一致（滞后或无法确认）：构建补齐；
 *   - main 推送且标记 == HEAD（产物已是当前 commit）：才跳过省构建。
 *
 * CLI 输入（环境变量）：EVENT_NAME、GITHUB_REF、HEAD_SHA、MARKER_COMMIT。
 * 输出：stdout 打印原因；若设置了 GITHUB_OUTPUT，追加 should_build=true|false。
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA_RE = /^[0-9a-f]{40}$/i;

/**
 * @param {{eventName?: string, ref?: string, headSha?: string, markerCommit?: string}} input
 * @returns {{shouldBuild: boolean, reason: string}}
 */
export function decideNightlyBuild({ eventName, ref, headSha, markerCommit } = {}) {
  if (eventName !== 'push') {
    return { shouldBuild: true, reason: `非推送事件（${eventName || '未知'}，含手动触发）：构建` };
  }
  if ((ref || '').startsWith('refs/tags/')) {
    return { shouldBuild: true, reason: '标签推送：构建' };
  }
  if (ref !== 'refs/heads/main') {
    return { shouldBuild: true, reason: `非 main 分支推送（${ref || '未知'}）：构建` };
  }
  const marker = (markerCommit || '').trim().toLowerCase();
  const head = (headSha || '').trim().toLowerCase();
  if (!SHA_RE.test(marker)) {
    return { shouldBuild: true, reason: 'nightly 标记缺失或非法，无法确认产物 commit：构建补齐' };
  }
  if (!SHA_RE.test(head)) {
    return { shouldBuild: true, reason: '当前 HEAD 非法，无法比对：保守构建' };
  }
  if (marker === head) {
    return { shouldBuild: false, reason: `nightly 产物已是当前 commit（${head.slice(0, 7)}）：跳过构建` };
  }
  return {
    shouldBuild: true,
    reason: `nightly 产物滞后（标记 ${marker.slice(0, 7)} != HEAD ${head.slice(0, 7)}）：构建补齐`,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { shouldBuild, reason } = decideNightlyBuild({
    eventName: process.env.EVENT_NAME,
    ref: process.env.GITHUB_REF,
    headSha: process.env.HEAD_SHA || process.env.GITHUB_SHA,
    markerCommit: process.env.MARKER_COMMIT,
  });
  console.log(reason);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `should_build=${shouldBuild}\n`);
  }
}
