# 桌面端 Electron 套壳

> 状态：壳已搭好，渲染层已接线（`src/services/http.ts` 在
> `window.tjElectron` 存在时走直连桥；凭证/提醒/.ics/日志 shims 已补齐，
> 见下），无头冒烟与打包验证通过。桌面端登录/同步待各平台真机验证。

## 为什么要桌面端

浏览器里的应用受跨域策略限制，无法直连校内系统；原生端从用户自己的机器
直连。桌面端（Electron）复用同一思路：主进程用 Node fetch 直接连
`*.tongji.edu.cn`，不走代理。

## 结构

```
electron/
  main.ts         主进程：窗口、菜单、直连请求桥（IPC: tj-direct-fetch / tj-app-info）
  preload.ts      contextBridge：向渲染层暴露 window.tjElectron
  cookieJar.ts    内存 Cookie Jar（Set-Cookie 收集、请求时自动带 Cookie）
  renderer.d.ts   window.tjElectron 的类型声明（接线时复制到 src/types/electron.d.ts）
  tsconfig.json   Electron 专用的 TS 配置，编译到 electron-dist/
electron-builder.yml   打包配置（appId 与移动端一致：org.tjloader.app）
```

渲染层（`src/`）**已接线**（2026-12-09，见“接线”一节）：`Capacitor.isNativePlatform()`
在 Electron 里为 false，但 `src/services/http.ts` 在 `window.tjElectron`
存在时优先走直连桥，不再走 `/__tjproxy__/`；凭证存储、课前提醒、日历
.ics 导出、日志导出均有 Electron 分支（见下）。无 `window.tjElectron`
时网页与原生行为一律不变。

## 直连桥的设计

- 白名单：仅 `*.tongji.edu.cn`，其他域名与重定向目标一律拒绝。
- Cookie：主进程内存 Jar；每跳收集 `Set-Cookie`（Expires / Max-Age / Domain / Path），
  下一跳自动带上；会话 Cookie 只活在内存里，进程退出即丢弃。
- 重定向：`redirect: 'manual'` 手动跟随（最多 10 跳），与应用现有
  `followRedirectsManually` 逻辑一致；303 转 GET，301/302 的 POST 转 GET，
  307/308 保持方法与 body。
- 超时：默认 60 秒（与 `LOGIN_TIMEOUT_MS` 一致），可调。
- 返回：`{ status, statusText, headers, setCookieCount, body, finalUrl, redirectCount }`；
  响应头不含 Set-Cookie 值（只给条数），响应体上限 5 MB。
- 隐私：主进程日志只记方法 + 域名 + 状态码，不记查询串、请求/响应体、Cookie 值。
- 桥本身不做登录流程：它只提供“发请求 + 透传 Cookie”的能力，CAS 步骤仍由
  `src/services/casLogin.ts` 驱动（接线后）。

## 开发模式

```bash
npm run electron:dev
```

同时起 Vite 开发服务器（http://localhost:5173）与 Electron 窗口，窗口加载开发服务器。
改 `electron/` 下的文件后需重新 `npm run electron:compile` 再重启 Electron；
改 `src/` 的内容热更新即可。
（以 root 运行需加 `ELECTRON_DISABLE_SANDBOX=1`；Fedora 上普通用户不需要。）

## 打包

```bash
# 当前平台完整打包（先构建 web 再打包）
npm run electron:build

# 只打 Linux（AppImage + rpm）
npm run dist:linux

# 只生成解包目录，不打包（验证配置用）
npx electron-builder --linux --dir
```

- Linux：在 Fedora 上直接打 AppImage / `.rpm`。
- Windows / Mac：不能在 Linux 上交叉编译出可用的安装包。走 GitHub Actions
 （仓库已有 `.github/workflows/build-apk.yml` / `build-ipa.yml`，用 `ubuntu-latest`）：
  加 `macos-latest` / `windows-latest` 的 electron-builder 任务，跑 `npm run electron:build`。
- 签名/公证：Mac 公证与 Windows 代码签名证书另行处理；个人自用可先发未签名版。

## 冒烟测试（无头）

```bash
TJLOADER_ELECTRON_SMOKE_TEST=1 xvfb-run -a ./node_modules/.bin/electron --no-sandbox .
```

窗口加载完 `dist/index.html` 后自动退出；看到
`[electron-smoke-test] window loaded: dist/index.html` 即通过。
（以 root 运行需加 `--no-sandbox`；Fedora 上普通用户不需要。）

## 接线（已完成，2026-12-09）

接线改动与验证见 `scripts/verify-electron-wiring.ts`（`npm run test:electron-wiring`，69 项断言）：

1. **类型声明**：`electron/renderer.d.ts` → `src/types/electron.d.ts`
   （tsconfig 的 include 本就覆盖 `src/**/*.d.ts`；类型以
   `electron/preload.ts` 的 `TjElectronApi` 为单一来源）。
2. **请求接线**：`src/services/http.ts` 在 `window.tjElectron` 存在且目标为
   校内域名时走直连桥（`src/utils/electron.ts` 的 `isElectron()` 判定）。
   桥返回的 `{ status, headers, body, finalUrl, redirectCount }` 映射为
   `HttpResponse`（JSON 按 content-type 解析，失败抛 `PARSE_ERROR`，与
   fetch 分支一致）；`disableRedirects` 时桥以 `maxRedirects: 0` 返回真实
   3xx + Location，供 `casLogin.followRedirectsManually` 逐跳跟随。
   非校内 URL 不走桥（桥白名单只认 `*.tongji.edu.cn`）。网页与原生不变。
   附带修了一个桥侧 bug：显式 Cookie 头存在时 jar 的 Cookie 会被整条丢弃，
   现改为两者合并、同名以显式为准（`electron/directFetch.ts` 的
   `mergeCookieHeaders`，测试见 `test:electron-bridge` 新增 4 项断言）。
   注意：桥不回传 Set-Cookie 值，会话 Cookie 只活在主进程内存 Jar 里，
   渲染层 jar 在 Electron 下收不到 Set-Cookie；进程退出后会话丢失，
   需凭已保存凭证重登（`casLogin` 的登录后持久化在 Electron 下存不到 Cookie，
   属已知限制）。
3. **凭证存储 safeStorage**：主进程 `safeStorage` 加密 + `userData/
   secure-storage.json` 存密文（IPC：`tj-secure-storage-*`），
   `src/services/credentials.ts` 在 Electron 下走该分支，调用面与
   `SecureStorage`（getItem/setItem/removeItem）一致，旧版明文迁移逻辑保留。
   钥匙串不可用时（无桌面环境的服务器）**显式报错，不静默降级为明文**：
   保存抛错、读取返回 null（登录仍可继续）、清除不抛错。
4. **课前提醒 Notification**：主进程 `new Notification(...)`（IPC：
   `tj-show-notification`）。主进程 Notification 没有定时调度能力，
   Electron 下改为保存待触发清单，在调度时与回到前台续期时补触发已到时间
   的提醒（`ReminderService.fireDueElectronReminders`）；应用关闭期间的
   提醒无法弹出（与移动端本地通知的本质区别）。
5. **日历 .ics**：沿用 `generateScheduleIcs` / `generateExamIcs`，
   `downloadOrShareIcs` 在 Electron 下走主进程保存对话框 + Node fs
   写文件（IPC：`tj-save-text-file`）；用户取消抛“已取消保存”，
   对话框调不起来（无桌面环境）时抛明确错误，不静默失败。
6. **日志导出**：`src/services/logExport.ts` 增加 Electron 分支，同样走
   `tj-save-text-file`；成功返回 `'saved'`，用户取消返回 `'cancelled'`
  （设置页取消时不提示成功），失败抛明确错误。

## 上海真机验证（待做）

1. **无头跑 Electron**：上海服务器上 `TJLOADER_ELECTRON_SMOKE_TEST=1 xvfb-run -a
   ./node_modules/.bin/electron --no-sandbox .`，确认窗口加载 `dist/index.html`
   （本机已验证通过；上海无桌面环境，dbus 报错属噪音）。
2. **假凭证登录验证**：在 Electron 内用假凭证（0000000 / FakeTest123）走完整
   CAS 链（登录 + `getSessionUser` + 课表同步），验证接线后的渲染层 jar
   为空不影响登录（会话全靠主进程 Jar），以及 SSO 跟随终点校验对
   302 到 SSO 端点的处理与 `verify-shanghai-direct-login` 一致（假凭证应被拒，
   真凭证终点应落在业务系统）。**真凭证测试须用户授权。**
3. **shim 真机验证**：有桌面环境的机器上验证 safeStorage 保存/读取
   （钥匙串可用）、课前提醒弹出、.ics/日志保存对话框写盘；
   上海无桌面环境只能验证“明确报错”分支（已在单元测试里覆盖）。
4. **出包**：`npm run dist:linux` 打 AppImage/.rpm（本机 `electron-builder
   --linux --dir` 已验证通过；上海内存较小，打包若 OOM 改在 部署服务器 打）。

## 接线步骤（Fedora 接通后）——已由上海直连替代

1. **定性**：桌面浏览器打开 https://tjloader.uesugikou.uk/ 点同步课表，
   区分真实浏览器 vs 云端浏览器。
2. **直连实测**：Fedora 上跑 Electron 壳，在开发者工具或测试脚本里调
   `window.tjElectron.directFetch('https://all.tongji.edu.cn/', …)`，
   验证 Cookie 透传与重定向；再走完整 CAS 链（登录 + `getSessionUser` + 课表）。
   直连通了才有下一步；不通则桌面壳先放着，问题仍在服务端。
3. **接线**：`src/services/http.ts` 在 `window.tjElectron` 存在时走直连桥
   （把 `electron/renderer.d.ts` 复制为 `src/types/electron.d.ts`），
   替换掉 Electron 下的 `/__tjproxy__/` 改写分支；`Capacitor.isNativePlatform()`
   为 false 的其他分支按需补 Electron 判定。
4. **补 shims（按优先级）**：直连请求桥（已通）→ 凭证存储（`safeStorage`）→
   课前提醒（`Notification`）→ 日历（沿用 .ics 导出）→ 日志导出（Node `fs` + 保存对话框）。
5. **出包**：`npm run dist:linux` 打 AppImage；Windows/macOS 由 CI 构建。

## 与移动端的关系

- 共用同一份 `dist`（同一套 Vue + Ionic 界面），桌面只是多一个壳。
- 移动端（Capacitor iOS/Android）构建与配置不受影响；`capacitor.config.ts` 未动。
- `package.json` 只加了 `main` 入口、4 条 scripts 与 Electron 相关 devDependencies。

## 分发与未签名安装说明（2026-12-12）

CI 工作流 `.github/workflows/build-desktop.yml` 三平台构建
（Linux AppImage+rpm / Windows NSIS / macOS dmg arm64+x64），产物进
nightly Release 与自托管 downloads，附 `SHA256SUMS-desktop.txt`；
gating 标记 `nightly-commit-desktop.txt` 与 APK/IPA 同机制。
桌面包目前**未签名/未公证**（无 Windows 代码签名证书、无 Apple
开发者账号），首次安装各系统会拦截，按下面操作即可，属预期行为：

- **Windows**：运行 `TJLoader-windows-x64-setup.exe` 时 SmartScreen
  提示“Windows 已保护你的电脑 / 未知发布者”——点“更多信息” →
  “仍要运行”即可安装。
- **macOS**：打开 dmg 后把 TJLoader 拖入“应用程序”；首次启动若提示
  “无法验证开发者”或“已损坏，无法打开”，任选其一：
  1. 在“应用程序”里右键 TJLoader → “打开” → 弹窗里再点“打开”；
  2. 或终端执行 `xattr -dr com.apple.quarantine /Applications/TJLoader.app`
     后正常双击打开。
  Apple Silicon 选 arm64 包，Intel 选 x64 包。
- **Linux**：AppImage 需先加执行权限 `chmod +x TJLoader-linux-x86_64.AppImage`
  后直接运行；rpm 用 `sudo dnf install ./TJLoader-linux-x86_64.rpm`
  （Fedora）安装，桌面文件名为 `org.tjloader.app.desktop`。

桌面体验现状：外部链接（关键网址/回放深链）经白名单校验后走系统
浏览器；登录会话 Cookie Jar 经 safeStorage 加密持久化，重启免重登，
登出清除（钥匙串不可用时仅内存会话）；窗口尺寸/位置记忆。
未做：托盘、全局快捷键、electron-updater 自动更新（更新检查只提示，
下载走 Release/自托管目录手动安装）。
