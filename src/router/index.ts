import { createRouter, createWebHistory } from '@ionic/vue-router';
import { RouteRecordRaw } from 'vue-router';
import TabsPage from '@/views/TabsPage.vue';
import { useAuthStore } from '@/stores/auth';
import {
  loadTabVisibility,
  tabVisibilityState,
  tabOrderState,
  firstVisibleTabPath,
  resolveTabFallback,
} from '@/services/tabVisibility';

const routes: Array<RouteRecordRaw> = [
  {
    path: '/',
    redirect: '/guest',
  },
  {
    path: '/guest',
    component: () => import('@/views/GuestHomeView.vue'),
  },
  {
    path: '/guest/catalog',
    component: () => import('@/views/CampusServicesView.vue'),
  },
  {
    path: '/guest/settings',
    component: () => import('@/views/SettingsView.vue'),
  },
  {
    path: '/tabs/',
    component: TabsPage,
    children: [
      {
        path: '',
        // 重定向目标若被隐藏，路由守卫会再回退到第一个可见选项卡。
        redirect: '/tabs/schedule',
      },
      {
        path: 'schedule',
        component: () => import('@/views/ScheduleView.vue'),
      },
      {
        path: 'grades',
        component: () => import('@/views/GradesView.vue'),
      },
      {
        path: 'classrooms',
        component: () => import('@/views/ClassroomsView.vue'),
      },
      {
        path: 'canvas',
        component: () => import('@/views/CanvasView.vue'),
      },
      {
        path: 'canvas/course/:courseId',
        component: () => import('@/views/CanvasCourseView.vue'),
      },
      {
        path: 'canvas/assignment/:courseId/:assignmentId',
        component: () => import('@/views/CanvasDetailView.vue'),
      },
      {
        path: 'canvas/topic/:courseId/:topicId',
        component: () => import('@/views/CanvasDetailView.vue'),
      },
      {
        // 服务目录已合并进校园服务页，旧路径重定向到目录分区。
        path: 'catalog',
        redirect: { path: '/tabs/services', query: { section: 'catalog' } },
      },
      {
        path: 'services',
        component: () => import('@/views/CampusServicesView.vue'),
      },
      {
        path: 'settings',
        component: () => import('@/views/SettingsView.vue'),
      },
    ],
  },
];

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
});

/** auth 初始化超时（毫秒）：超过即按未登录降级继续导航，不阻塞渲染。 */
const AUTH_INIT_TIMEOUT_MS = 5000;

router.beforeEach(async (to) => {
  const authStore = useAuthStore();
  if (!authStore.initialized) {
    // 降级：init() 抛错或超时（如钥匙串/存储调用挂起）时不阻塞导航，
    // 按未登录/无已保存凭证继续，应用能正常进入 /guest，登录流程可后续重试。
    try {
      await Promise.race([
        authStore.init(),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error(`authStore.init() 超时（${AUTH_INIT_TIMEOUT_MS}ms）`)),
            AUTH_INIT_TIMEOUT_MS,
          ),
        ),
      ]);
    } catch (err) {
      console.warn('[router] auth 初始化失败或超时，按未登录降级继续:', err);
    }
  }

  // 底部选项卡自定义开关：入口路径落到第一个仍可见的选项卡，
  // 直达被隐藏选项卡的路由回退到第一个可见项（全部隐藏则设置）。
  await loadTabVisibility();
  const tabVisibility = tabVisibilityState.value;

  if (to.path === '/') {
    return authStore.canEnterFullTabs ? firstVisibleTabPath(tabVisibility, tabOrderState.value) : '/guest';
  }

  if (to.path.startsWith('/tabs') && !authStore.canEnterFullTabs) {
    return '/guest';
  }

  if (to.path === '/guest' && authStore.canEnterFullTabs) {
    return firstVisibleTabPath(tabVisibility, tabOrderState.value);
  }

  const tabFallback = resolveTabFallback(to.path, tabVisibility, tabOrderState.value);
  if (tabFallback) {
    return tabFallback;
  }

  return true;
});

export default router;
