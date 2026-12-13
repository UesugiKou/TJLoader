# TJLoader 版本分发部署：签名、清单与自托管下载

> 2026-12-12 版本地基。本文是操作手册：
> 代码侧机制已就绪，**密钥与服务器配置必须由维护者本人完成**（见第 2 节清单）。
> 在清单完成前 CI 照常工作：Android release 回退 debug 签名并警告，
> 自托管部署跳过并警告，不会变红。

## 1. 机制总览

| 环节 | 机制 |
| --- | --- |
| 版本号 | 单一事实源 `package.json` version；`scripts/bump-version.mjs` 同步 Android `versionName` 字面量与 iOS `MARKETING_VERSION`（两处）。build 号 CI 注入 `10000 + git commit 数`（Android `versionCode` / iOS `CURRENT_PROJECT_VERSION` 同值、单调递增），本地默认 1 |
| 更新通道 | 构建时注入 `VITE_UPDATE_CHANNEL`，与 debug/release 功能开关解耦：`main` 的 nightly 构建（含 release 变体）为 `preview`，`v*` 标签构建为 `stable`；未注入时回退旧映射（debug→preview、release→stable） |
| Android 签名 | 正式 keystore 经 GitHub Secrets 注入 CI，gradle 读环境变量（见第 3 节）；四项全缺回退 debug 签名 + 醒目警告，只配一部分直接构建失败 |
| CI 门禁 | 两工作流先跑离线套件 + `vue-tsc`，红了不构建、不发 nightly；同 ref `concurrency` 串行，main 取消旧运行防覆盖；nightly Release 创建幂等（两工作流竞态安全）；gating 按 nightly 标记资产（`nightly-commit-ios.txt` / `nightly-commit-android.txt`，产物发布后写入构建 commit）比对 HEAD：滞后或无法确认必构建补齐，仅产物已是当前 commit 才跳过，标签/手动/PR 永远构建（判定见 `scripts/ci/decide-nightly-build.mjs`） |
| 产物 | nightly 固定名（`TJLoader-debug.apk`、`TJLoader-release.apk`、`tjloader-unsigned-debug.ipa`、`tjloader-unsigned.ipa`）；稳定版带版本号（`TJLoader-<版本>.apk`、`tjloader-<版本>-unsigned.ipa`）且**不含 debug 包**；附 `SHA256SUMS-android.txt` / `SHA256SUMS-ios.txt` |
| 更新清单 | CI 用 `scripts/generate-version-json.mjs` 生成本通道一节，经受限 SSH key 部署到 部署服务器；服务器接收端与现有清单合并另一节并防回退（旧版本/旧构建不覆盖新节）。清单 `url` 指向自托管 `https://tjloader.uesugikou.uk/downloads/` 下对应目录（nightly 或 `v<版本>/`） |
| 清单字段 | `stable{version,tag,url,publishedAt,notes?,minVersion?,mandatory}`、`preview{commit,shortCommit,builtAt,url}`，任一可为 null。`builtAt` 口径为该提交的提交时间。`notes` 来自可选文件 `docs/release-notes/v<版本>.md`。`minVersion`/`mandatory` 为预留：低于 `minVersion` 时 App 提示更醒目但不阻断；CI 目前不写 `minVersion` |

仓库内不再保留 `public/version.json` 副本：清单由 CI 独立部署，
Web 静态部署不会再覆盖线上清单。

## 2. 维护者操作清单（照顺序做）

### 2.1 生成正式 Android keystore 并备份（不可恢复资产）

1. 在自己电脑上运行（需 JDK 的 `keytool`）：
   ```bash
   keytool -genkeypair -v -keystore tjloader-release.keystore -alias tjloader \
     -keyalg RSA -keysize 4096 -validity 10000
   ```
   按提示设置 keystore 口令与 key 口令（可相同，但都要记牢）；姓名/组织等
   证书信息会公开在 APK 签名中，填通用值即可（如 `CN=TJLoader`），不要填个人信息。
2. **加密双备份**：keystore 文件 + 两个口令，至少存两处相互独立的位置
   （如密码管理器附件 + 离线 U 盘/移动硬盘上的加密压缩包），口令与文件分开保管。
3. **丢失后果**：keystore 或口令丢失 = 永远无法为同一包名发布可覆盖升级的版本，
   只能换包名让所有用户卸载重装、本地数据全丢。按不可恢复资产对待。
4. 把 keystore 转成 base64 文本备用（下一节粘贴进 Secret）：
   ```bash
   base64 -w0 tjloader-release.keystore   # Linux；macOS: base64 -i tjloader-release.keystore | tr -d '\n'
   ```
   粘贴后清理剪贴板；本地 keystore 原件只留在备份处，不要放进仓库目录
   （`.gitignore` 已忽略 `*.keystore`/`*.jks`/`key.properties`，但不要依赖它）。

### 2.2 生成 部署服务器 受限部署 key 并装接收端

1. 在自己电脑上生成专用部署密钥对（与日常 SSH key 分开）：
   ```bash
   ssh-keygen -t ed25519 -f tjloader-deploy -C "tjloader-ci-deploy" -N ""
   ```
   私钥 `tjloader-deploy` 只进 GitHub Secret（下一节），粘贴后本地副本可删；
   这把 key 丢失可重新生成换绑，不像 keystore 那样不可恢复。
2. 在 部署服务器 上安装接收端脚本（仓库内 `scripts/server/tjloader-deploy-receiver.sh`）：
   ```bash
   sudo install -m 755 tjloader-deploy-receiver.sh /usr/local/bin/tjloader-deploy-receiver.sh
   ```
3. 在 部署服务器 上建专用部署用户并给最小写权限（站点根目录、downloads、清单文件）：
   ```bash
   sudo useradd --create-home --shell /bin/bash tjloader-deploy
   sudo chown tjloader-deploy /var/www/tjloader
   sudo mkdir -p /var/www/tjloader/downloads
   sudo chown -R tjloader-deploy /var/www/tjloader/downloads
   sudo touch /var/www/tjloader/version.json
   sudo chown tjloader-deploy /var/www/tjloader/version.json
   ```
   （`version.json` 若已有线上内容不要覆盖，`touch` 不改内容；上面 `chown`
   站点根目录是给接收端的锁文件与临时目录用，Web 文件本身不受影响。）
4. 把部署公钥写入该用户的 `~tjloader-deploy/.ssh/authorized_keys`，
   **整行**如下（`command=` 强制只能跑接收端，`restrict` 关掉 pty/转发等一切）：
   ```
   command="/usr/local/bin/tjloader-deploy-receiver.sh",restrict ssh-ed25519 AAAA...（tjloader-deploy.pub 的内容） tjloader-ci-deploy
   ```
   并确保权限：`~/.ssh` 700、`authorized_keys` 600，属主为 `tjloader-deploy`。
5. 取服务器主机公钥行备用（下一节粘贴进 Secret），并核对指纹：
   ```bash
   ssh-keyscan -p <部署服务器的SSH端口> <部署服务器主机名或IP>
   ```
   在服务器上 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` 对比指纹一致后再用。

### 2.3 在 GitHub 仓库添加 Secrets

仓库 Settings → Secrets and variables → Actions → New repository secret，
逐个添加（名字必须与下表严格一致）：

| Secret 名 | 值 |
| --- | --- |
| `ANDROID_RELEASE_KEYSTORE_BASE64` | 2.1 第 4 步的 base64 文本 |
| `ANDROID_RELEASE_STORE_PASSWORD` | keystore 口令 |
| `ANDROID_RELEASE_KEY_ALIAS` | `tjloader`（生成时用的 alias） |
| `ANDROID_RELEASE_KEY_PASSWORD` | key 口令 |
| `DEPLOY_SSH_PRIVATE_KEY` | 2.2 第 1 步私钥文件全文（含 BEGIN/END 行） |
| `DEPLOY_HOST` | 部署服务器 主机名或 IP |
| `DEPLOY_USER` | `tjloader-deploy` |
| `DEPLOY_PORT` | 部署服务器 的 SSH 端口 |
| `DEPLOY_KNOWN_HOSTS` | 2.2 第 5 步 `ssh-keyscan` 的输出行 |

### 2.4 nginx 配置（部署服务器）

在 `tjloader.uesugikou.uk` 的 server 块内加入（清单不缓存、downloads 可列目录）：
```nginx
location = /version.json {
    add_header Cache-Control "no-cache";
    try_files $uri =404;
}

location /downloads/ {
    autoindex on;
    add_header Cache-Control "no-cache";
}
```
然后 `sudo nginx -t && sudo systemctl reload nginx`。
`autoindex` 是有意公开下载目录列表（更新清单的 `url` 就指向这里）。

### 2.5 首次验证

1. 推一次 main（或手动触发两个工作流），看 CI 日志：签名步骤显示「正式签名已注入」，
   部署步骤显示「自托管部署完成」而非跳过警告。
2. 打开 `https://tjloader.uesugikou.uk/version.json`：preview 一节应为最新提交；
   `https://tjloader.uesugikou.uk/downloads/nightly/` 应列出 APK/IPA 与 `SHA256SUMS`。
3. 真机装 nightly 的 release APK，再装下一版 nightly，确认可覆盖升级、数据保留
   （正式签名生效的标志；从旧 debug 签名包迁移过来需先卸载一次，属预期）。

## 3. 环境变量对照（CI 注入，本地构建可手动设）

| 用途 | 环境变量 |
| --- | --- |
| Android 版本名 / build 号 | `TJLOADER_VERSION_NAME` / `TJLOADER_BUILD_NUMBER` |
| Android 正式签名 | `TJLOADER_RELEASE_KEYSTORE_PATH`、`TJLOADER_RELEASE_STORE_PASSWORD`、`TJLOADER_RELEASE_KEY_ALIAS`、`TJLOADER_RELEASE_KEY_PASSWORD` |
| 更新通道 / 构建类型 / 提交 | `VITE_UPDATE_CHANNEL`（preview/stable）、`VITE_APP_BUILD_TYPE`（debug/release）、`VITE_APP_COMMIT_SHA` |

本地正式签名构建示例（keystore 放在仓库外）：
```bash
TJLOADER_RELEASE_KEYSTORE_PATH=/path/outside/repo/tjloader-release.keystore \
TJLOADER_RELEASE_STORE_PASSWORD=... TJLOADER_RELEASE_KEY_ALIAS=tjloader \
TJLOADER_RELEASE_KEY_PASSWORD=... \
  ./android/gradlew -p android assembleRelease
```

## 4. 运维说明

- **清单合并与防回退**：接收端只更新传入的一节；传入 `stable` 版本低于现有、
  或 `preview.builtAt` 早于现有时保留现有节。两个工作流并发部署安全。
- **撤回版本**：传入 null 不会清除现有节（防误清）。需要撤回时人工改服务器
  `/var/www/tjloader/version.json` 对应节为 null，并视需要删 `downloads/` 下文件。
- **手工改清单的字段会被覆盖**：同通道下一次 CI 部署会整节替换，手工加的
  `minVersion` 等会丢。正式启用 `minVersion` 时应改 CI 传参
  （`generate-version-json.mjs --min-version`），不要靠手工维护。
- **发布说明**：切稳定版前可写 `docs/release-notes/v<版本>.md`（中文要点），
  CI 自动带进清单 `notes` 并在 App 设置页展示；文件不存在则 notes 留空。
- **校验和**：GitHub Release 附分平台 `SHA256SUMS-*.txt`；自托管每个
  downloads 子目录有接收端重生成的合并版 `SHA256SUMS`，覆盖目录内全部产物。
- **部署失败排查**：Secrets 齐全但部署失败时 CI 会红（构建与 Release 本身已完成）。
  常见原因：authorized_keys 限制行写错、接收端脚本不可执行、部署用户对
  `/var/www/tjloader` 无写权限、known_hosts 与服务器主机 key 不符。
  本地可用 `TJLOADER_DEPLOY_ROOT=/tmp/某目录` 跑接收端脚本做沙盒验证。
- **切稳定版**流程见 `docs/release-channels.md`；首个 stable 的时机与版本号
  仍由维护者决定，本机制就绪不等于已切版。
