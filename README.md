# TJLoader

[![License: GPL-3.0](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Build Android APK](https://github.com/UesugiKou/TJLoader/actions/workflows/build-apk.yml/badge.svg)](https://github.com/UesugiKou/TJLoader/actions/workflows/build-apk.yml)
[![Build unsigned IPA](https://github.com/UesugiKou/TJLoader/actions/workflows/build-ipa.yml/badge.svg)](https://github.com/UesugiKou/TJLoader/actions/workflows/build-ipa.yml)
[![Build desktop](https://github.com/UesugiKou/TJLoader/actions/workflows/build-desktop.yml/badge.svg)](https://github.com/UesugiKou/TJLoader/actions/workflows/build-desktop.yml)

同济大学校园服务聚合应用：课表、Canvas、考试、成绩、空教室、图书馆预约与校园服务入口收进一个 App。无后端，数据只在设备与 `*.tongji.edu.cn` 之间流动。

项目官网：[tjloader.uesugikou.uk](https://tjloader.uesugikou.uk/)（仅项目介绍与下载指引，不托管 Web 版应用；官网源码在 `website/`）。

当前稳定版 **v0.3.1**；`main` 分支滚动构建为 nightly 预览版。

## 功能

- **课表**：周视图/列表视图、历史学期、下一节课、自定义日程（重复/单双周/提醒）、同步到系统日历、导出 .ics 与图片
- **Canvas**：待办、课程、公告、日历，只读查看；课程详情含作业（含得分）、公告、模块、文件与讨论
- **考试与成绩**：考试安排（含周几）同步到系统日历；成绩查询、筛选与 GPA 试算（收在「其他工具」折叠区）
- **教务查询**：培养方案进度与 PDF 下载、劳动学时、选课只读追踪（不做选课/退课提交）
- **空教室**：按校区/教学楼/节次查占用与空闲；周数据缓存优先、后台静默刷新，常用教学楼置顶
- **图书馆预约**：座位与研习室原生预约、我的预约与取消（仅校内网络可用，代理需对 `space.tongji.edu.cn` 直连）
- **校园服务**：校历倒计时（可开关、可移到课表页）、应用内功能、网址导航与服务目录，外部浏览器打开；课程回放（Look / V 云媒体）快捷入口
- **嘉定校区班车**（附加功能）：各线路下一班与时刻表、乘车点、置顶班次提醒与预约码保存。时刻表数据来自微信公众号「包子曰」，见应用内「特别鸣谢」
- 底部选项卡可显隐与排序；设置分组默认折叠
- 每天自动同步（少通知）、新成绩提醒、上课提醒、应用内更新检查（稳定版/Nightly 通道可切换）、偏好备份导出/导入

## 下载

两个通道，日常使用选稳定版：

- **稳定版（Stable）**：[Releases](https://github.com/UesugiKou/TJLoader/releases) 中 `v*` 标签版本，当前 v0.3.1；产物带版本号（如 `TJLoader-0.3.1.apk`、`tjloader-0.3.1-unsigned.ipa`），不含 debug 包
- **预览版（Nightly）**：Releases 的 Nightly 预发布为滚动最新构建，固定文件名

| 平台 | 产物 | 说明 |
|---|---|---|
| Android | `TJLoader-release.apk` / 带版本号 APK | 直接安装；nightly 另有 `TJLoader-debug.apk` 调试版 |
| iOS | `tjloader-unsigned.ipa` / 带版本号 IPA | 未签名，需 SideStore / AltStore 等重签安装 |
| Linux | AppImage / rpm | 未签名 |
| Windows | NSIS 安装包 | 未签名，SmartScreen 会提示 |
| macOS | dmg（arm64 / x64） | 未签名未公证，需右键打开 |

请只从本仓库 Releases 或官网下载页获取安装包。通道与发版说明见 [docs/release-channels.md](docs/release-channels.md)。

## 技术栈

Vue 3 + TypeScript + Vite 6 + Ionic 8 + Pinia；Capacitor 6（Android/iOS/Web）；Electron（桌面端）。

## 安全边界

- 没有后端，不经过第三方服务器；不接同济开放平台 API，只替代浏览器访问校内系统并解析展示。
- 账号密码只存本机系统钥匙串级加密存储（iOS 钥匙串 / Android 密钥库 / 桌面 safeStorage），保存后不可查看；会话 Cookie 只存本机，均不上传、不进日志。
- 程序化登录在端侧完成；撞上验证码/二次认证时提示稍后重试，无应用内手动登录通道。
- 选课相关功能只读，不提交选课/退课。

## 开发

需要 Node.js 20+。

```bash
npm install
npm run dev        # Web 开发预览
npm run build      # 生产构建（含 vue-tsc）
npm run test:features
npm run cap:sync   # 同步产物到原生工程
```

发版与部署说明见 [docs/release-channels.md](docs/release-channels.md)、[docs/version-deploy.md](docs/version-deploy.md)；桌面端见 [docs/desktop-electron.md](docs/desktop-electron.md)。

## 说明

- 本项目不回应美化（UI/视觉）类需求，界面以功能可用为准。
- 桌面端未经真实系统测试，仅提供 Electron 打包产物，不做打包以外的维护。

## 鸣谢

- 班车时刻表与乘车点数据：微信公众号「包子曰」（方包子），应用内「设置 → 特别鸣谢」附公众号二维码与原文链接。

## 协议

[GPLv3](LICENSE)：可自由使用、分享与修改，衍生作品须以相同协议开源。
