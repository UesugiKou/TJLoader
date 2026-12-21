/**
 * 校园服务关键网址导航数据（2026-12-12 内嵌沙箱下线后改为网址导航）。
 *
 * 校园服务页只保留关键网址列表，点击经 openExternalUrl 在外部浏览器打开；
 * 全量服务检索仍走服务目录（serviceCatalog.ts）。此处只放纯数据，
 * 图标/颜色映射留在视图层，便于离线断言关键入口齐全。
 */

export interface CampusKeyLink {
  name: string;
  domain: string;
  url: string;
  desc: string;
  /** 仅校内网络可达时标注提示。 */
  campusNetworkOnly?: boolean;
}

/** 关键入口域名：网上办事大厅、教学管理信息系统、统一身份认证必须齐全。 */
export const REQUIRED_KEY_LINK_DOMAINS = [
  'all.tongji.edu.cn',
  '1.tongji.edu.cn',
  'iam.tongji.edu.cn',
] as const;

export const CAMPUS_KEY_LINKS: readonly CampusKeyLink[] = [
  {
    name: '网上办事大厅（一网通办）',
    domain: 'all.tongji.edu.cn',
    url: 'https://all.tongji.edu.cn/',
    desc: '办事大厅、特色服务与个人中心',
  },
  {
    name: '教学管理信息系统',
    domain: '1.tongji.edu.cn',
    url: 'https://1.tongji.edu.cn/',
    desc: '工作台、课表与选课',
  },
  {
    name: '统一身份认证',
    domain: 'iam.tongji.edu.cn',
    url: 'https://iam.tongji.edu.cn/',
    desc: '统一身份认证登录入口',
  },
  {
    // V云媒体课程回放：该站仅 HTTP（443 不通），不要改 https；
    // 外部浏览器打开无 ATS 问题。校外可达，IAM 登录门控。
    name: '课程回放（V云媒体）',
    domain: 'v.tongji.edu.cn',
    url: 'http://v.tongji.edu.cn/Client/CourseVideo',
    desc: '课程视频回放（统一身份认证登录）',
  },
  {
    name: '智慧教学回放（Look）',
    domain: 'look.tongji.edu.cn',
    url: 'https://look.tongji.edu.cn/',
    desc: '智慧教学课程回放（统一身份认证登录）',
  },
  {
    name: '图书馆空间预约',
    domain: 'space.tongji.edu.cn',
    url: 'https://space.tongji.edu.cn/',
    desc: '研习室与自习空间预约（应用内可直接预约）',
    // 2026-12-13 真机实测：外网访问被拦（“空间预约系统外网暂停使用”），
    // 仅校内环境可用；经代理出口访问同样会被判外网，需直连。
    campusNetworkOnly: true,
  },
  {
    name: '研究生管理系统',
    domain: 'yjs.tongji.edu.cn',
    url: 'https://yjs.tongji.edu.cn/',
    desc: '培养方案、选课与论文系统',
  },
  {
    name: '校园一卡通与缴费',
    domain: 'ecard.tongji.edu.cn',
    url: 'https://ecard.tongji.edu.cn/',
    desc: '充值与电费/网费消费账单',
  },
  {
    name: '同济大学图书馆',
    domain: 'lib.tongji.edu.cn',
    url: 'https://lib.tongji.edu.cn/',
    desc: '图书检索、借阅状态与续借',
  },
  {
    name: '正版化软件中心',
    domain: 'software.tongji.edu.cn',
    url: 'https://software.tongji.edu.cn/',
    desc: '正版化软件中心',
    campusNetworkOnly: true,
  },
  {
    name: '自助复印系统',
    domain: 'zzfw.tongji.edu.cn',
    url: 'https://zzfw.tongji.edu.cn/wec-self-print-app-console/mobile.html',
    desc: '自助复印 / 电子证明文件自助打印',
    campusNetworkOnly: true,
  },
];
