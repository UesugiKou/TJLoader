import { createRouter, createWebHistory } from '@ionic/vue-router';
import { RouteRecordRaw } from 'vue-router';
import TabsPage from '@/views/TabsPage.vue';
import { useAuthStore } from '@/stores/auth';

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
        path: 'canvas',
        component: () => import('@/views/CanvasView.vue'),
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

  if (to.path === '/') {
    return authStore.canEnterFullTabs ? '/tabs/schedule' : '/guest';
  }

  if (to.path.startsWith('/tabs') && !authStore.canEnterFullTabs) {
    return '/guest';
  }

  if (to.path === '/guest' && authStore.canEnterFullTabs) {
    return '/tabs/schedule';
  }

  return true;
});

export default router;
