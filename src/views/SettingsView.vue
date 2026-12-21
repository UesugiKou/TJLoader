<template>
  <ion-page>
    <ion-header :translucent="true">
      <ion-toolbar color="primary">
        <ion-buttons slot="start" v-if="isGuestRoute">
          <ion-button @click="goBackToGuest">
            <ion-icon slot="icon-only" :icon="arrowBackOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
        <ion-title>系统设置</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true">
      <!-- 用户身份与凭据状态 -->
      <ion-card>
        <ion-card-header>
          <ion-card-subtitle>身份认证凭据</ion-card-subtitle>
          <ion-card-title>{{ authStore.isLoggedIn ? (authStore.user?.name || '已登录') : (hasSavedCredentials ? '已保存登录凭证' : '未登录') }}</ion-card-title>
        </ion-card-header>
        <ion-card-content>
          <div v-if="authStore.isLoggedIn">
            <p><strong>学号：</strong>{{ authStore.user?.studentId || savedUsername }}</p>
            <p><strong>院系：</strong>{{ authStore.user?.department || '—' }}</p>
            <p v-if="authStore.user?.majorOrClass"><strong>专业/班级：</strong>{{ authStore.user.majorOrClass }}</p>
            <p v-if="authStore.user?.grade"><strong>年级：</strong>{{ authStore.user.grade }}</p>
            <ion-button
              v-if="hasSavedCredentials"
              expand="block"
              fill="outline"
              color="primary"
              @click="openCredentialsModal"
              class="ion-margin-top"
            >
              修改登录凭证
            </ion-button>
            <ion-button color="danger" expand="block" fill="outline" @click="handleLogout" class="ion-margin-top">
              退出登录
            </ion-button>
          </div>
          <div v-else>
            <p v-if="hasSavedCredentials">
              已保存登录凭证（账号：<strong>{{ savedUsername }}</strong>），
            </p>
            <p v-else>填写账号密码后可同步校内数据。</p>
            <ion-button expand="block" color="primary" @click="openCredentialsModal" class="ion-margin-top">
              {{ hasSavedCredentials ? '修改登录凭证' : '填写登录凭证' }}
            </ion-button>
            <ion-button
              v-if="hasSavedCredentials"
              expand="block"
              fill="outline"
              color="danger"
              @click="handleClearCredentials"
              class="ion-margin-top"
            >
              清除登录凭证
            </ion-button>
          </div>
        </ion-card-content>
      </ion-card>

      <!-- Canvas 作业截止提醒（默认开） -->
      <ion-card>
        <ion-card-content>
          <ion-item lines="none" class="log-toggle-item">
            <ion-label class="ion-text-wrap">
              Canvas 截止提醒
              <p>截止前 1 天、3 小时，未提交时通知</p>
            </ion-label>
            <ion-toggle
              slot="end"
              :checked="canvasReminderEnabled"
              @ionChange="onCanvasReminderToggle($event)"
              aria-label="Canvas 截止提醒"
            ></ion-toggle>
          </ion-item>
        </ion-card-content>
      </ion-card>

<!-- 自定义：底部选项卡开关与排序（设置固定最后） -->
      <ion-card>
        <ion-card-header>
          <ion-card-title>自定义</ion-card-title>
        </ion-card-header>
        <ion-card-content>
          <ion-item
            v-for="(tab, index) in orderedTabList"
            :key="tab.id"
            lines="none"
            class="log-toggle-item"
          >
            <ion-label>{{ tab.label }}</ion-label>
            <ion-button
              slot="end"
              fill="clear"
              size="small"
              :disabled="index === 0"
              :aria-label="`${tab.label}上移`"
              @click="onTabMove(tab.id, -1)"
            >
              <ion-icon slot="icon-only" :icon="chevronUpOutline"></ion-icon>
            </ion-button>
            <ion-button
              slot="end"
              fill="clear"
              size="small"
              :disabled="index === orderedTabList.length - 1"
              :aria-label="`${tab.label}下移`"
              @click="onTabMove(tab.id, 1)"
            >
              <ion-icon slot="icon-only" :icon="chevronDownOutline"></ion-icon>
            </ion-button>
            <ion-toggle
              slot="end"
              :checked="tabVisibility[tab.id]"
              @ionChange="onTabVisibilityToggle(tab.id, $event)"
              :aria-label="`${tab.label}选项卡`"
            ></ion-toggle>
          </ion-item>
        </ion-card-content>
      </ion-card>

      <!-- 运行日志（仅 debug 构建） -->
      <ion-card v-if="isDebugBuild">
        <ion-card-header>
          <ion-card-title>统一运行日志</ion-card-title>
        </ion-card-header>
        <ion-card-content>
          <ion-item lines="none" class="log-toggle-item">
            <ion-label>开启日志记录</ion-label>
            <ion-toggle
              :checked="logRecordingEnabled"
              @ionChange="onLogRecordingToggle($event)"
              aria-label="开启日志记录"
            ></ion-toggle>
          </ion-item>
          <pre class="diag-text">{{ runLog }}</pre>
          <ion-button expand="block" fill="outline" color="primary" @click="refreshRunLog" class="ion-margin-top">
            刷新日志
          </ion-button>
          <ion-button expand="block" fill="outline" color="medium" @click="copyRunLog" class="ion-margin-top">
            复制日志
          </ion-button>
          <ion-button expand="block" fill="outline" color="medium" @click="exportRunLogFile" class="ion-margin-top">
            导出日志
          </ion-button>
          <ion-button expand="block" fill="outline" color="danger" @click="clearRunLog" class="ion-margin-top">
            清空日志
          </ion-button>
        </ion-card-content>
      </ion-card>

      <!-- 原生容器与硬件能力（仅开发模式加载，发布版打包彻底剥离） -->
      <component :is="NativeDebugCard" v-if="isDev && NativeDebugCard" />

      <!-- 开源合规与版本信息 -->
      <ion-list :inset="true">
        <ion-list-header>
          <ion-label>开源与版本</ion-label>
        </ion-list-header>
        <ion-item>
          <ion-icon :icon="codeSlashOutline" slot="start" color="medium"></ion-icon>
          <ion-label>
            <h3>开源协议</h3>
            <p>GNU General Public License v3.0 (GPLv3)</p>
          </ion-label>
        </ion-item>
        <ion-item>
          <ion-icon :icon="informationCircleOutline" slot="start" color="medium"></ion-icon>
          <ion-label>
            <h3>版本号</h3>
            <p>{{ APP_DISPLAY_VERSION }}</p>
          </ion-label>
        </ion-item>
      </ion-list>

      <!-- 应用内更新检查（E 块）：按构建通道查官网清单，不走 GitHub API（仓库私有）。 -->
      <ion-card>
        <ion-card-header>
          <ion-card-subtitle>发版通道：{{ updateChannelLabel }}</ion-card-subtitle>
          <ion-card-title>检查更新</ion-card-title>
        </ion-card-header>
        <ion-card-content>
          <p class="diag-hint">{{ updateStatusText }}</p>
          <p v-if="updateResult?.belowMinVersion" class="diag-hint update-warn">
            当前版本过低，可能同步异常，建议更新。
          </p>
          <p v-if="updateResult?.notes" class="diag-hint update-notes">{{ updateResult.notes }}</p>
          <div class="button-group">
            <ion-button size="small" :fill="updateResult?.status === 'available' ? 'outline' : 'solid'" :disabled="updateChecking" @click="checkForUpdate">
              <ion-icon :icon="refreshOutline" slot="start"></ion-icon>
              {{ updateChecking ? '检查中…' : '检查更新' }}
            </ion-button>
            <ion-button
              v-if="updateResult?.status === 'available' && updateResult.url"
              size="small"
              fill="solid"
              @click="openUpdateDownload"
            >
              <ion-icon :icon="downloadOutline" slot="start"></ion-icon>
              下载更新
            </ion-button>
          </div>
        </ion-card-content>
      </ion-card>

      <!-- 登录凭证弹窗 -->
      <ion-modal :is-open="showLoginModal" @didDismiss="handleCredentialsModalDismiss">
        <ion-header>
          <ion-toolbar color="primary">
            <ion-title>{{ hasSavedCredentials ? '修改登录凭证' : '保存登录凭证' }}</ion-title>
            <ion-buttons slot="end">
              <ion-button @click="showLoginModal = false">取消</ion-button>
            </ion-buttons>
          </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding">
          <ion-list lines="inset">
            <ion-item>
              <ion-label position="stacked">学号 / 工号（统一身份认证账号）</ion-label>
              <ion-input v-model="formUsername" placeholder="例如：0000000"></ion-input>
            </ion-item>
            <ion-item>
              <ion-label position="stacked">密码</ion-label>
              <ion-input
                v-model="formPassword"
                type="password"
                autocomplete="new-password"
                :placeholder="hasSavedCredentials ? '已保存，留空保留原密码' : '统一身份认证密码'"
              ></ion-input>
            </ion-item>
            <ion-item lines="none">
              <ion-label>填入后自动提交登录</ion-label>
              <ion-toggle v-model="formAutoSubmit" slot="end"></ion-toggle>
            </ion-item>
          </ion-list>

          <ion-button expand="block" color="primary" @click="handleSaveLogin" class="ion-margin-top">
            保存凭证并同步
          </ion-button>
          <ion-button
            v-if="hasSavedCredentials"
            expand="block"
            fill="outline"
            color="danger"
            @click="handleClearCredentials"
            class="ion-margin-top"
          >
            清除登录凭证
          </ion-button>
        </ion-content>
      </ion-modal>
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, defineAsyncComponent } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  IonPage,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonContent,
  IonCard,
  IonCardHeader,
  IonCardSubtitle,
  IonCardTitle,
  IonCardContent,
  IonButton,
  IonList,
  IonListHeader,
  IonItem,
  IonLabel,
  IonIcon,
  IonModal,
  IonButtons,
  IonInput,
  IonToggle,
} from '@ionic/vue';
import {
  codeSlashOutline,
  informationCircleOutline,
  arrowBackOutline,
  refreshOutline,
  downloadOutline,
  chevronUpOutline,
  chevronDownOutline,
} from 'ionicons/icons';
import { useAuthStore } from '@/stores/auth';
import { CredentialsService } from '@/services/credentials';
import { isDebugBuild } from '@/config/buildConfig';
import { APP_DISPLAY_VERSION, APP_CHANNEL } from '@/config/appVersion';
import { UpdateCheckService, type UpdateCheckResult } from '@/services/updateCheck';
import { CanvasService } from '@/services/canvas';
import {
  tabVisibilityState as tabVisibility,
  tabOrderState as tabOrder,
  loadTabVisibility,
  orderedTabs,
  setTabVisible,
  moveTab,
  type ToggleableTabId,
} from '@/services/tabVisibility';
import { openExternalUrl } from '@/services/externalBrowser';
import { logger } from '@/services/logger';
import { exportRunLog } from '@/services/logExport';
import {
  NativeService,
  ImpactStyle,
  NotificationType,
} from '@/services/native';

const isDev = import.meta.env.DEV;
const NativeDebugCard = import.meta.env.DEV
  ? defineAsyncComponent(() => import('@/components/settings/NativeDebugCard.vue'))
  : null;
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const isGuestRoute = computed(() => route.path.startsWith('/guest'));

const showLoginModal = ref(false);
const formUsername = ref('');
const formPassword = ref('');
const formAutoSubmit = ref(true);
const hasSavedCredentials = computed(() => authStore.hasSavedCredentials);
const savedUsername = computed(() => authStore.savedUsername);

// 应用内更新检查（E 块）：按更新通道查官网清单。
// 通道由分发来源注入（nightly 含 release 变体走预览，v* 标签版走稳定），与构建类型解耦。
// 检查失败（无网络/清单异常）静默返回，不弹窗报错。
const updateChecking = ref(false);
const updateResult = ref<UpdateCheckResult | null>(null);
const updateChannelLabel = APP_CHANNEL === 'preview' ? '预览通道（Nightly）' : '稳定通道（正式版）';
const updateStatusText = computed(() => {
  const r = updateResult.value;
  if (!r) return '尚未检查更新';
  if (r.status === 'available') {
    return r.channel === 'preview'
      ? `发现新预览版：${r.latest}，当前构建为 ${r.current}。`
      : `发现新版本：v${r.latest}，当前版本为 v${r.current}。`;
  }
  if (r.status === 'up-to-date') return '当前已是最新版本。';
  if (r.status === 'no-stable') return '暂未发布稳定版。';
  return '检查失败（网络或官网清单异常），请稍后重试。';
});
const checkForUpdate = async () => {
  if (updateChecking.value) return;
  updateChecking.value = true;
  try {
    updateResult.value = await UpdateCheckService.checkForUpdate();
  } finally {
    updateChecking.value = false;
  }
};
const openUpdateDownload = async () => {
  const url = updateResult.value?.url;
  if (!url) return;
  await openExternalUrl(url);
};

// 运行日志（仅 debug 构建）。
const runLog = ref(logger.getLogText());
const logRecordingEnabled = ref(logger.isRecordingEnabled());
const onLogRecordingToggle = (event: CustomEvent) => {
  const enabled = Boolean((event.detail as { checked?: boolean }).checked);
  logger.setRecordingEnabled(enabled);
  logRecordingEnabled.value = enabled;
  refreshRunLog();
};
const refreshRunLog = () => {
  runLog.value = logger.getLogText();
};
const copyRunLog = async () => {
  try {
    await navigator.clipboard.writeText(runLog.value);
    await NativeService.notification(NotificationType.Success);
  } catch {
    await NativeService.notification(NotificationType.Error);
  }
};
const exportRunLogFile = async () => {
  try {
    const result = await exportRunLog();
    // 用户在保存对话框点取消时不提示成功也不报错。
    if (result !== 'cancelled') {
      await NativeService.notification(NotificationType.Success);
    }
  } catch {
    await NativeService.notification(NotificationType.Error);
  }
};
const clearRunLog = () => {
  logger.clear();
  runLog.value = logger.getLogText();
};

const openCredentialsModal = async () => {
  const savedMeta = await CredentialsService.loadMetadata();
  formUsername.value = savedMeta?.username || '';
  formPassword.value = '';
  formAutoSubmit.value = savedMeta?.autoSubmit ?? true;
  showLoginModal.value = true;
};

const handleCredentialsModalDismiss = () => {
  showLoginModal.value = false;
  formPassword.value = '';
};

// Canvas 截止提醒开关（默认开）：开启时申请通知权限并按缓存条目调度，
// 失败回滚开关；关闭时取消全部已调度提醒。
const canvasReminderEnabled = ref(true);
const onCanvasReminderToggle = async (event: CustomEvent) => {
  const enabled = Boolean((event.detail as { checked?: boolean }).checked);
  try {
    if (enabled) {
      const snapshot = await CanvasService.loadSnapshot();
      await CanvasService.scheduleReminders(snapshot?.items ?? [], {
        requestPermission: true,
      });
      await CanvasService.setReminderEnabled(true);
    } else {
      await CanvasService.cancelReminders();
      await CanvasService.setReminderEnabled(false);
    }
    canvasReminderEnabled.value = enabled;
  } catch {
    canvasReminderEnabled.value = !enabled;
    await NativeService.notification(NotificationType.Error);
  }
};

// 底部选项卡开关与排序：即时生效并持久化，重启保持；设置固定最后。
const orderedTabList = computed(() => orderedTabs(tabOrder.value));
const onTabVisibilityToggle = async (id: ToggleableTabId, event: CustomEvent) => {
  const visible = Boolean((event.detail as { checked?: boolean }).checked);
  await setTabVisible(id, visible);
};
const onTabMove = async (id: ToggleableTabId, direction: -1 | 1) => {
  await moveTab(id, direction);
};

onMounted(async () => {
  await loadTabVisibility();
  canvasReminderEnabled.value = await CanvasService.getReminderEnabled();
  await authStore.refreshSavedCredentials();
  // 真实姓名/院系缺失（或旧占位值）时后台刷新一次，不阻塞设置页。
  if (authStore.needsProfileRefresh()) {
    void authStore.refreshProfile();
  }
  await logger.restoreRecordingEnabled();
  logRecordingEnabled.value = logger.isRecordingEnabled();
  refreshRunLog();
});

const goBackToGuest = async () => {
  await NativeService.impact(ImpactStyle.Light);
  router.push('/guest');
};

const handleSaveLogin = async () => {
  const username = formUsername.value.trim();
  if (!username) return;
  if (!hasSavedCredentials.value && !formPassword.value) return;

  await authStore.saveCredentialsAndEnter({
    username,
    password: formPassword.value || undefined,
    autoSubmit: formAutoSubmit.value,
  });
  formPassword.value = '';
  await NativeService.notification(NotificationType.Success);
  showLoginModal.value = false;

  if (isGuestRoute.value) {
    router.replace('/') // 入口由路由守卫落到排序后第一个可见选项卡;
  }
};

const handleClearCredentials = async () => {
  await authStore.clearCredentials();
  formUsername.value = '';
  formPassword.value = '';
  formAutoSubmit.value = true;
  showLoginModal.value = false;
  await NativeService.notification(NotificationType.Success);
  if (!authStore.canEnterFullTabs && !isGuestRoute.value) {
    router.replace('/guest');
  }
};

const handleLogout = async () => {
  await NativeService.impact(ImpactStyle.Medium);
  await authStore.logout();
  router.replace('/guest');
};
</script>

<style scoped>
ion-card {
  margin: 12px 16px;
}
.log-toggle-item {
  --padding-start: 0;
  --inner-padding-end: 0;
}
ion-list ion-label p {
  color: var(--tj-text-secondary);
}
ion-list-header {
  min-height: 0;
  padding: 10px 16px 4px;
}
ion-list-header ion-label {
  margin: 0;
}
.diag-hint {
  font-size: 13px;
  color: var(--tj-text-secondary);
  margin-bottom: 8px;
}
.diag-text {
  white-space: pre-wrap;
  word-break: break-all;
  font-size: 12px;
  line-height: 1.5;
  background: var(--tj-surface-subtle);
  border-radius: 8px;
  padding: 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  max-height: 320px;
  overflow-y: auto;
  margin: 0;
}
.ion-margin-top {
  margin-top: 16px;
}
.update-warn {
  color: var(--tj-danger-soft-text);
  font-weight: 600;
}
.update-notes {
  white-space: pre-wrap;
  word-break: break-word;
}
.button-group {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
