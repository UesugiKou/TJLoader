# TJLoader

[![License: GPL-3.0](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Build Android APK](https://github.com/UesugiKou/TJLoader/actions/workflows/build-apk.yml/badge.svg)](https://github.com/UesugiKou/TJLoader/actions/workflows/build-apk.yml)
[![Build unsigned IPA](https://github.com/UesugiKou/TJLoader/actions/workflows/build-ipa.yml/badge.svg)](https://github.com/UesugiKou/TJLoader/actions/workflows/build-ipa.yml)
[![Build desktop](https://github.com/UesugiKou/TJLoader/actions/workflows/build-desktop.yml/badge.svg)](https://github.com/UesugiKou/TJLoader/actions/workflows/build-desktop.yml)

同济大学校园服务聚合应用：课表、考试、成绩、空教室、图书馆预约与校园服务入口收进一个 App。无后端，数据只在设备与 `*.tongji.edu.cn` 之间流动。

项目官网：[tjloader.uesugikou.uk](https://tjloader.uesugikou.uk/)（仅项目介绍与下载指引，不托管 Web 版应用；官网源码在 `website/`）。

## 功能

- **课表**：周视图/列表视图、历史学期、下一节课、同步到系统日历、导出 .ics 与图片
- **考试与成绩**：考试安排同步到系统日历；成绩查询与 GPA 试算
- **空教室**：按校区/教学楼/节次查占用与空闲
- **图书馆预约**：座位与研习室原生预约、我的预约与取消（仅校内网络可用，代理需对 `space.tongji.edu.cn` 直连）
- **校园服务**：关键网址与服务目录，外部浏览器打开；课程回放（Look / V 云媒体）快捷入口
- 每周自动同步、上课提醒、应用内更新检查

## 下载

[Releases](https://github.com/UesugiKou/TJLoader/releases) 的 Nightly 预发布为滚动最新构建：

| 平台 | 产物 | 说明 |
|---|---|---|
| Android | `TJLoader-release.apk` | 直接安装；`TJLoader-debug.apk` 为调试版 |
| iOS | `tjloader-unsigned.ipa` | 未签名，需 SideStore / AltStore 等重签安装 |
| Linux | AppImage / rpm | 未签名 |
| Windows | NSIS 安装包 | 未签名，SmartScreen 会提示 |
| macOS | dmg（arm64 / x64） | 未签名未公证，需右键打开 |

请只从本仓库 Releases 获取安装包。

## 技术栈

Vue 3 + TypeScript + Vite 6 + Ionic 8 + Pinia；Capacitor 6（Android/iOS/Web）；Electron（桌面端）。

## 安全边界

- 没有后端，不经过第三方服务器；不接同济开放平台 API，只替代浏览器访问校内系统并解析展示。
- 账号密码只存本机系统钥匙串级加密存储（iOS 钥匙串 / Android 密钥库 / 桌面 safeStorage），保存后不可查看；会话 Cookie 只存本机，均不上传、不进日志。
- 程序化登录在端侧完成；撞上验证码/二次认证时提示稍后重试，无应用内手动登录通道。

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

## 协议

[GPLv3](LICENSE)：可自由使用、分享与修改，衍生作品须以相同协议开源。
