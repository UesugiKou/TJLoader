# TJLoader 发版通道：预览（Preview）与稳定（Stable）

> E 块。现状：2026-12-12，当前版本 0.1.0，尚无稳定版发布（只有 nightly 滚动版）。
> 版本地基（签名/CI/清单自动化/通道解耦）已实施，部署与密钥清单见
> `docs/version-deploy.md`；机制就绪不等于已切版，首个 stable 仍须维护者决定。

## 两个通道

| 通道 | 来源 | 发布位置 | 产物 | 面向谁 |
| --- | --- | --- | --- | --- |
| **预览（Preview）** | `main` 分支每次推送 | `nightly` 滚动预发布（`prerelease: true`）+ 自托管 `downloads/nightly/` | debug + release（APK/IPA 各两版，固定名）+ 分平台校验和 | 测试新功能、复现问题 |
| **稳定（Stable）** | `v*` 标签（如 `v0.2.0`） | 该版本 Release（`prerelease: false`）+ 自托管 `downloads/v<版本>/` | 仅 release（APK/IPA 各一版，带版本号）+ 分平台校验和，不含 debug 包 | 日常使用 |

构建与发布由 `.github/workflows/build-apk.yml` 与 `build-ipa.yml` 完成；两个通道共用同一套工作流，触发条件区分：推 `main` → 只更新 nightly；打 `v*` 标签 → 只发布该版本 Release。两工作流先跑离线套件 + `vue-tsc` 门禁，红了不发 nightly；同 ref 串行、main 取消旧运行；nightly 创建幂等防竞态；gating 按 nightly 标记资产记录的已构建 commit 比对 HEAD，产物滞后或无法确认必构建补齐、已是当前 commit 才跳过，标签/手动/PR 永远构建。

## 应用内如何识别通道

通道由分发来源决定、与 debug/release 功能开关解耦（`src/config/appVersion.ts`）：

- CI 构建时注入 `VITE_UPDATE_CHANNEL`：`main` 的 nightly 构建（含 release 变体）为 `preview`，`v*` 标签构建为 `stable`。
- 未注入（本地构建）时回退旧映射：debug → 预览，release → 稳定。
- 设置页“版本号”显示真实版本 + 提交短哈希 + 构建类型（例如 `v0.1.0（51a5216）· 预览版`）；注入失效时版本兜底为明显占位 `0.0.0-dev`。
- 构建时注入（`vite.config.ts` 的 `define`）：`__APP_VERSION__`（package.json）、`__APP_COMMIT_SHA__`（CI 传入 `github.sha`，本地为 `dev`）、`__APP_BUILD_TIME__`（构建时刻）。
- 版本号单一事实源是 `package.json`；Android `versionName` 字面量与 iOS `MARKETING_VERSION` 由 bump 脚本同步，CI 另注入版本名与 build 号（`10000 + commit 数`，两平台同值）。

## 切一个稳定版（人工确认后执行）

```bash
node scripts/bump-version.mjs 0.2.0 --dry-run   # 先预览（防降级/查标签/查工作区干净）
node scripts/bump-version.mjs 0.2.0             # 同步 package.json、Android、iOS 三处版本号
# 可选：写中文发布要点 docs/release-notes/v0.2.0.md，CI 会带进更新清单 notes
git add package.json android/app/build.gradle ios/App/App.xcodeproj/project.pbxproj
git commit -m "release: v0.2.0"
git tag v0.2.0
git push origin main v0.2.0           # 推送前需维护者确认；CI 自动发布该版本 Release
```

标签与 `package.json` 版本不一致时 CI 直接报错。发布后 CI 自动生成并部署
`version.json` 的 stable 一节到自托管站点（Secrets 未配置时跳过并警告，
见 `docs/version-deploy.md`），无需再手工维护清单。

## 应用内更新检查（E 块）

应用内不直接调 GitHub Releases API（避免客户端内嵌鉴权 token、也避免受 API 限流影响）。更新信息走公开渠道：官网静态清单 `https://tjloader.uesugikou.uk/version.json`（由 CI 生成部署，仓库内无副本；下载链接指向自托管 `downloads/` 目录，未登录可下）。

- `src/services/updateCheck.ts`：拉取清单（带时间戳参数防缓存），按通道比较。
  - 预览通道：比较构建时间（清单 `preview.builtAt` 为该提交的提交时间，晚于本机构建时间 60 秒以上才算有更新；提交 SHA 相同直接视为最新。用时间比较避免清单滞后误报）。
  - 稳定通道：比较 semver（清单 `stable.version` 高于当前版本才算有更新；尚无稳定版时返回 `no-stable`，不报错）。清单预留 `notes`/`minVersion`/`mandatory`：低于 `minVersion` 时提示更醒目但不阻断使用。
  - 检查失败（无网络、清单 404/格式错误、超时）一律静默返回，不弹窗报错。
- 入口：设置页“检查更新”卡片（手动检查 + 前往下载）；启动时每天最多自动检查一次，仅在发现新版本时提示一次，详情在设置页。
- 清单只含版本号/提交/发布时间与下载链接，不含任何凭证；请求不带 Cookie（HttpClient 仅对 `*.tongji.edu.cn` 注入会话 Cookie），不做追踪。
- 清单维护：CI 在 nightly/稳定构建成功后自动生成本通道一节并部署，服务器接收端合并另一节并防回退；不再手工编辑（撤回版本等特殊情况见 `docs/version-deploy.md` 第 4 节）。

## OTA 热更新：现阶段不做（2026-12-07 调研结论）

Ham 的 hot-updater 是 React Native 的，Capacitor 不能直接照搬。调研了 Capgo 与 Ionic Live Update（Appflow）后，结论是现阶段不采用：

- **Ionic Live Update 已无新用户入口**：Ionic 2025-02-11 公告停止所有商业产品的新客户销售，现有客户可用至 2027-12-31，之后终止。此路已断。
- **Capgo 可用，但与 TJLoader 的立项原则冲突**：无免费套餐（Solo $12/月起，14 天试用）；用 Cloud 要把应用级设备 ID 与 IP 交给第三方，与“不做追踪”冲突；自托管等于自己长期运维一套 Supabase 后端，与“无开发者服务器、完全独立”冲突。
- **收益小**：iOS 侧载用户用免费 Apple ID 签名，7 天过期必须重签，OTA 换不了签名到期的原生壳，只能让重签之间拿到最新网页层；用户量小、发版不频繁，重签时顺带装新版已能覆盖绝大多数更新需求。
- **风险未验证**：侧载 IPA + OTA 的组合无官方明确背书，需真机实测；坏 bundle 与回滚失败的排查成本由一人承担。

将来若发版频率或用户量真正成为痛点，优先考察 Capawesome 的 `@capawesome/capacitor-live-update`（MIT 协议，可从任意 URL 下载自托管 bundle，可用 GitHub Releases 静态托管 zip + RSA 签名，不立新服务器；Ionic 官方推荐的 Appflow 迁移伙伴），但仍需评估签名密钥管理、清单维护与回滚测试成本，届时再立项验证。
