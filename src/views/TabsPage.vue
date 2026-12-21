<template>
  <ion-page>
    <ion-tabs>
      <ion-router-outlet></ion-router-outlet>
      <!-- 底部托盘：开关用 v-if、排序用 flex order，设置固定最后。
           按钮必须是 ion-tab-bar 的静态直接子节点：IonTabBar 靠遍历子 vnode
           给 tab-button 注入 _getTabState（getTabs 只递归 children>1 的节点），
           <template v-for> 的单子 Fragment 不会被注册，点击无响应
           （2026-12-21 真机 bug：只有静态的设置与普通按钮空教室能点）。 -->
      <ion-tab-bar slot="bottom">
        <ion-tab-button
          v-if="tabVisibility.schedule"
          tab="schedule"
          href="/tabs/schedule"
          :style="tabStyle('schedule')"
          @click="handleTabClick"
        >
          <ion-icon :icon="calendarOutline" />
          <ion-label>课表</ion-label>
        </ion-tab-button>

        <ion-tab-button
          v-if="tabVisibility.grades"
          tab="grades"
          href="/tabs/grades"
          :style="tabStyle('grades')"
          @click="handleTabClick"
        >
          <ion-icon :icon="statsChartOutline" />
          <ion-label>成绩</ion-label>
        </ion-tab-button>

        <ion-tab-button
          v-if="tabVisibility.canvas"
          tab="canvas"
          href="/tabs/canvas"
          :style="tabStyle('canvas')"
          @click="handleTabClick"
        >
          <ion-icon :icon="clipboardOutline" />
          <ion-label>Canvas</ion-label>
        </ion-tab-button>

        <!-- 空教室是弹窗动作而非路由页，用普通按钮避免 Ionic 把它当选中 tab -->
        <button
          v-if="tabVisibility.classrooms"
          type="button"
          class="classrooms-tab-btn"
          :style="tabStyle('classrooms')"
          @click="openClassrooms"
        >
          <ion-icon :icon="schoolOutline" />
          <ion-label>空教室</ion-label>
        </button>

        <ion-tab-button
          v-if="tabVisibility.services"
          tab="services"
          href="/tabs/services"
          :style="tabStyle('services')"
          @click="handleTabClick"
        >
          <ion-icon :icon="gridOutline" />
          <ion-label>校园服务</ion-label>
        </ion-tab-button>

        <ion-tab-button
          tab="settings"
          href="/tabs/settings"
          :style="{ order: 99 }"
          @click="handleTabClick"
        >
          <ion-icon :icon="settingsOutline" />
          <ion-label>设置</ion-label>
        </ion-tab-button>
      </ion-tab-bar>
    </ion-tabs>

    <!-- 教室使用情况 / 自习室（底部托盘中间入口，任意页可开） -->
    <empty-classrooms-modal
      :is-open="showClassroomsModal"
      @dismiss="showClassroomsModal = false"
    />

    <ion-toast
      :is-open="showSyncToast"
      :message="syncToastMessage"
      :duration="6000"
      :color="syncToastColor"
      @didDismiss="showSyncToast = false"
    ></ion-toast>
  </ion-page>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { App } from '@capacitor/app';
import {
  IonTabBar,
  IonTabButton,
  IonTabs,
  IonLabel,
  IonIcon,
  IonPage,
  IonRouterOutlet,
  IonToast,
} from '@ionic/vue';
import {
  calendarOutline,
  statsChartOutline,
  clipboardOutline,
  schoolOutline,
  gridOutline,
  settingsOutline,
} from 'ionicons/icons';
import EmptyClassroomsModal from '@/components/campus/EmptyClassroomsModal.vue';
import { NativeService } from '@/services/native';
import { useAuthStore } from '@/stores/auth';
import { CampusSyncService } from '@/services/campusSync';
import { CasLoginService } from '@/services/casLogin';
import { TongjiApiSession } from '@/services/tongjiApiSession';
import { ReminderService } from '@/services/reminderService';
import { DndReminderService } from '@/services/dndReminder';
import { CanvasService } from '@/services/canvas';
import { UpdateCheckService } from '@/services/updateCheck';
import { useScheduleStore } from '@/stores/schedule';
import {
  shouldAutoSyncNow,
  recordAutoSyncAttempt,
  recordAutoSyncSuccess,
} from '@/services/autoSyncThrottle';
import { logger } from '@/services/logger';
import {
  tabVisibilityState as tabVisibility,
  tabOrderState as tabOrder,
  loadTabVisibility,
  resolveTabFallback,
  type ToggleableTabId,
} from '@/services/tabVisibility';

const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();

// 底部选项卡自定义开关：恢复持久化显隐；当前所在选项卡被关掉时
// 自动切到仍可见的第一个（全部关掉则去设置，设置常驻）。
void loadTabVisibility();
/** 排序靠 flex order（按钮须静态直挂 ion-tab-bar，见模板注释）。 */
const tabOrderIndex = computed(() => {
  const index = {} as Record<ToggleableTabId, number>;
  tabOrder.value.forEach((id, i) => {
    index[id] = i;
  });
  return index;
});
const tabStyle = (id: ToggleableTabId) => ({ order: tabOrderIndex.value[id] ?? 0 });
watch(tabVisibility, (visibility) => {
  const fallback = resolveTabFallback(route.path, visibility, tabOrder.value);
  if (fallback) void router.replace(fallback);
});
const showSyncToast = ref(false);
const syncToastMessage = ref('');
const syncToastColor = ref<'success' | 'warning' | 'danger'>('success');
const isSyncingNow = ref(false);
const isAuthenticatingNow = ref(false);

const handleTabClick = () => {
  NativeService.selectionChanged();
};

const showClassroomsModal = ref(false);
const openClassrooms = () => {
  NativeService.selectionChanged();
  showClassroomsModal.value = true;
};

// 程序化登录撞上验证码/二次认证时的处理：内嵌沙箱已下线（2026-12-12），
// 没有应用内手动登录通道，外部浏览器登录也无法把会话带回应用；
// 如实提示并保留已同步数据，稍后重试同步通常可恢复（验证码多为临时风控）。
const reportManualAuthNeeded = (message: string) => {
  const guidance = '请稍后重试同步，或在外部浏览器确认账号状态。';
  authStore.setAutoSyncState('error', message);
  syncToastMessage.value = `${message} ${guidance}`;
  syncToastColor.value = 'warning';
  showSyncToast.value = true;
};

const runCampusSync = async (options: { skipSessionCheck?: boolean } = {}) => {
  if (isSyncingNow.value) return;
  isSyncingNow.value = true;
  // 记录尝试时刻：失败时自动同步退避 30 分钟（见 autoSyncThrottle）。
  // 本函数只被自动触发与刚登录成功后调用，手动单模块刷新不走这里、不受节流。
  await recordAutoSyncAttempt().catch(() => undefined);
  authStore.setAutoSyncState('syncing', '正在自动同步课表、考试与成绩...');
  try {
    const res = await CampusSyncService.syncAllAfterLogin(options);
    if (res.authStatus === 'needs_captcha' || res.authStatus === 'needs_mfa') {
      reportManualAuthNeeded(res.errors[0] || '需要完成验证码或二次认证');
      return;
    }

    if (res.authStatus && res.authStatus !== 'success') {
      authStore.setAutoSyncState('error', res.errors[0] || '认证未完成，未能同步数据');
      syncToastMessage.value = res.errors[0] || '未能建立有效校园会话，暂无法同步数据。';
      syncToastColor.value = res.authStatus === 'web_unsupported' ? 'warning' : 'danger';
      showSyncToast.value = true;
      return;
    }

    // 通知收敛（Kou 2026-12-21）：同步成功/部分成功不弹提示，
    // 只保留认证类错误（上方分支）与成绩新出汇总通知。
    if (res.errors.length === 0) {
      // 三模块全部成功才记成功时刻；部分成功/失败不更新，靠失败退避控制重试。
      await recordAutoSyncSuccess().catch(() => undefined);
      authStore.setAutoSyncState('done', '同步完成');
    } else if (res.scheduleCount > 0 || res.examsCount > 0 || res.gradesCount > 0) {
      authStore.setAutoSyncState('done', res.errors[0]);
    } else {
      authStore.setAutoSyncState('error', res.errors[0]);
    }
  } finally {
    isSyncingNow.value = false;
  }
};

/** 自动同步入口（启动/回前台）：节流判定通过才全量同步。 */
const maybeAutoSync = async (trigger: string) => {
  if (!authStore.isLoggedIn || isSyncingNow.value || isAuthenticatingNow.value) return;
  if (!(await shouldAutoSyncNow().catch(() => true))) {
    logger.info(`[同步/节流] ${trigger}：距上次成功同步未满 1 天或失败退避中，跳过自动同步`);
    return;
  }
  logger.info(`[同步/自动] ${trigger}：距上次成功同步已满 1 天，刷新课表/考试/成绩`);
  await runCampusSync();
};

/**
 * Canvas 作业追踪自动同步：日级节流（canvas.ts 内判定），静默执行，
 * 同步成功后截止提醒已在服务内重排；Electron 补触发已到时间的截止提醒。
 */
const maybeCanvasAutoSync = async (trigger: string) => {
  if (!authStore.isLoggedIn) return;
  try {
    await CanvasService.maybeAutoSync(trigger);
    await CanvasService.fireDueElectronReminders();
  } catch {
    // Canvas 自动同步失败不打扰（退避由节流判定控制）
  }
};

const startAutoLoginFlow = async (forceWhenMissingSession = false) => {
  const pending = authStore.consumePendingAutoLogin();
  const shouldLogin =
    pending || (forceWhenMissingSession && authStore.hasSavedCredentials && !authStore.isLoggedIn);

  if (!shouldLogin || isAuthenticatingNow.value) return;

  isAuthenticatingNow.value = true;
  authStore.setAutoSyncState('authenticating', '正在后台执行同济统一身份认证...');

  try {
    const loginRes = await CasLoginService.login({ syncAfterLogin: false });
    if (loginRes.status === 'success') {
      await authStore.reloadDomainSessions();
      // 复用上次持久化的 1 系统 API 会话（sessionid）；失效时同步流程的 401 重试会重建。
      await TongjiApiSession.restore();
      await runCampusSync({ skipSessionCheck: true });
      return;
    }

    if (loginRes.status === 'needs_captcha' || loginRes.status === 'needs_mfa') {
      reportManualAuthNeeded(loginRes.message);
      return;
    }

    authStore.setAutoSyncState(
      loginRes.status === 'no_credentials' ? 'idle' : 'error',
      loginRes.message
    );
    syncToastMessage.value = loginRes.message;
    syncToastColor.value = loginRes.status === 'web_unsupported' ? 'warning' : 'danger';
    showSyncToast.value = true;
  } finally {
    isAuthenticatingNow.value = false;
  }
};

let resumeListener: Awaited<ReturnType<typeof App.addListener>> | null = null;

onMounted(async () => {
  // 启动时先恢复日志记录开关（持久化），再自动登录，避免漏记启动时的登录诊断。
  await logger.restoreRecordingEnabled();
  // 启动自动同步：已登录且不走自动登录流程时，按日级节流判定；
  // 需自动登录时，登录成功后的同步不受节流（startAutoLoginFlow 内直接执行）。
  const willAutoLogin =
    authStore.pendingAutoLogin ||
    (authStore.hasSavedCredentials && !authStore.isLoggedIn);
  startAutoLoginFlow(true);
  if (!willAutoLogin) {
    void maybeAutoSync('启动');
    void maybeCanvasAutoSync('启动');
  }

  // 应用内更新自动检查（E 块）：每天最多一次，静默；仅在发现新版本时提示一次，
  // 详情与下载入口在设置页“检查更新”。失败不打扰。
  void (async () => {
    try {
      if (!(await UpdateCheckService.shouldAutoCheck())) return;
      await UpdateCheckService.markAutoChecked();
      const res = await UpdateCheckService.checkForUpdate();
      if (res.status === 'available') {
        syncToastMessage.value =
          res.channel === 'preview'
            ? `发现新预览版 ${res.latest}，前往设置页检查更新。`
            : `发现新版本 v${res.latest}，前往设置页检查更新。`;
        syncToastColor.value = 'success';
        showSyncToast.value = true;
      }
    } catch {
      // 自动检查失败不打扰
    }
  })();

  // 回到前台时刷新同步（C 块替代方案）：iOS 后台定期同步不可靠
  //（BGAppRefreshTask 最多 30 秒、触发时间由系统决定、无保证），
  // 诚实可行的上限是前台同步为主 + 日历事件自带提醒。
  // 2026-12-12 用户反馈同步太频繁：自动同步改为距上次成功满 1 天才执行（每天一次）、
  // 失败退避 30 分钟（autoSyncThrottle）；提醒续期是本地操作，不随同步节流。
  resumeListener = await App.addListener('resume', async () => {
    if (!authStore.isLoggedIn || isSyncingNow.value || isAuthenticatingNow.value) return;
    await maybeAutoSync('回到前台');
    void maybeCanvasAutoSync('回到前台');
    // 课前提醒滚动续期：仅在已授权时刷新，不重复弹窗要权限
    try {
      if (
        (await ReminderService.getEnabled()) &&
        (await ReminderService.checkPermissionGranted())
      ) {
        const termStart = await ReminderService.getStoredTermStart();
        if (termStart) {
          const scheduleStore = useScheduleStore();
          await ReminderService.refreshRemindersIfEnabled(scheduleStore.courses, termStart);
        }
      }
    } catch {
      // 提醒续期失败不阻塞同步
    }
    // 功能 7：上课勿扰提醒滚动续期（与课前提醒同机制）
    try {
      if (
        (await DndReminderService.getEnabled()) &&
        (await DndReminderService.checkPermissionGranted())
      ) {
        const dndTermStart = await DndReminderService.getStoredTermStart();
        if (dndTermStart) {
          const scheduleStore = useScheduleStore();
          await DndReminderService.refreshIfEnabled(scheduleStore.courses, dndTermStart);
        }
      }
    } catch {
      // 勿扰提醒续期失败不阻塞同步
    }
  });
});

onUnmounted(async () => {
  if (resumeListener) {
    await resumeListener.remove();
    resumeListener = null;
  }
});

watch(
  () => authStore.pendingAutoLogin,
  (pending) => {
    if (pending) {
      startAutoLoginFlow(false);
    }
  }
);
</script>

<style scoped>
/* 底部托盘中间的空教室按钮：与 ion-tab-button 同宽同排版 */
.classrooms-tab-btn {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 6px 0;
  background: transparent;
  border: none;
  color: var(--ion-tab-bar-color, var(--ion-color-medium));
  font-size: 10px;
  line-height: 1.2;
  cursor: pointer;
}
.classrooms-tab-btn ion-icon {
  font-size: 24px;
}
</style>
