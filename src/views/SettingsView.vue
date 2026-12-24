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
        <ion-card-header class="fold-header" @click="toggleSection('account')">
          <ion-card-subtitle>身份认证凭据</ion-card-subtitle>
          <ion-card-title>{{ authStore.isLoggedIn ? (authStore.user?.name || '已登录') : (hasSavedCredentials ? '已保存登录凭证' : '未登录') }}</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('account') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('account')">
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

      <!-- 通知与提醒：课前/勿扰与 Canvas 并排；课表页导出弹窗保留快捷入口，同一状态源 -->
      <ion-card>
        <ion-card-header class="fold-header" @click="toggleSection('notify')">
          <ion-card-title>通知与提醒</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('notify') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('notify')">
          <ion-item lines="none" class="log-toggle-item">
            <ion-label class="ion-text-wrap">
              课前提醒
              <p>提前 15 分钟，本地通知</p>
            </ion-label>
            <ion-toggle
              slot="end"
              :checked="classReminderEnabled"
              @ionChange="onClassReminderToggle($event)"
              aria-label="课前提醒"
            ></ion-toggle>
          </ion-item>
          <ion-item lines="none" class="log-toggle-item">
            <ion-label class="ion-text-wrap">
              上课勿扰提醒
              <p>上课时通知提醒</p>
            </ion-label>
            <ion-toggle
              slot="end"
              :checked="dndReminderEnabled"
              @ionChange="onDndReminderToggle($event)"
              aria-label="上课勿扰提醒"
            ></ion-toggle>
          </ion-item>
          <ion-item lines="none" class="log-toggle-item">
            <ion-label class="ion-text-wrap">
              成绩新出提醒
              <p>新成绩发布时合并一条通知</p>
            </ion-label>
            <ion-toggle
              slot="end"
              :checked="gradeNotifyEnabled"
              @ionChange="onGradeNotifyToggle($event)"
              aria-label="成绩新出提醒"
            ></ion-toggle>
          </ion-item>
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

      <!-- 同步与数据：日历偏好（与导出弹窗两份同源）+ 数据与缓存 -->
      <ion-card>
        <ion-card-header class="fold-header" @click="toggleSection('sync')">
          <ion-card-title>同步与数据</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('sync') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('sync')">
          <ion-item lines="none" class="log-toggle-item">
            <ion-label class="ion-text-wrap">写入专用日历</ion-label>
            <ion-toggle
              slot="end"
              :checked="useDedicatedCalendar"
              @ionChange="onDedicatedCalendarToggle($event)"
              aria-label="写入专用日历"
            ></ion-toggle>
          </ion-item>
          <ion-item lines="none" class="log-toggle-item">
            <ion-label position="stacked">课程日历名称</ion-label>
            <ion-input
              v-model="courseCalendarTitle"
              placeholder="TJLoader 课表"
              @ionChange="onCalendarTitlesChange"
            ></ion-input>
          </ion-item>
          <ion-item lines="none" class="log-toggle-item">
            <ion-label position="stacked">考试日历名称</ion-label>
            <ion-input
              v-model="examCalendarTitle"
              placeholder="TJLoader 考试"
              @ionChange="onCalendarTitlesChange"
            ></ion-input>
          </ion-item>
          <ion-item
            v-for="item in cacheOverview"
            :key="item.id"
            lines="none"
            class="log-toggle-item"
          >
            <ion-label>{{ item.label }}缓存</ion-label>
            <ion-label slot="end" class="cache-updated">{{ formatCacheUpdated(item.updatedAt) }}</ion-label>
          </ion-item>
          <ion-button
            expand="block"
            fill="outline"
            color="danger"
            class="ion-margin-top"
            @click="confirmClearCache"
          >
            清除缓存
          </ion-button>
          <ion-item lines="none" class="log-toggle-item">
            <ion-label class="ion-text-wrap">
              偏好备份
              <p>选项卡、提醒、主题等偏好导出为文本，不含凭据</p>
            </ion-label>
          </ion-item>
          <ion-textarea
            v-model="prefsBackupText"
            :rows="3"
            placeholder="导出后复制保存；导入时粘贴备份文本"
            class="prefs-backup-text"
          ></ion-textarea>
          <div class="button-group">
            <ion-button size="small" fill="outline" @click="exportPrefs">导出偏好</ion-button>
            <ion-button size="small" fill="outline" @click="importPrefs">导入偏好</ion-button>
          </div>
        </ion-card-content>
      </ion-card>

      <!-- 校园服务入口：选项卡被隐藏时也能从这里打开（教务查询/班车等子页在其下） -->
      <ion-card>
        <ion-card-header class="fold-header" @click="toggleSection('campus')">
          <ion-card-title>校园服务</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('campus') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('campus')">
          <ion-item lines="none" button detail @click="router.push('/tabs/services')">
            <ion-label>校园服务</ion-label>
          </ion-item>
          <ion-item lines="none" class="log-toggle-item">
            <ion-label class="ion-text-wrap">
              显示校历
              <p>校历倒计时卡片</p>
            </ion-label>
            <ion-toggle
              slot="end"
              :checked="calendarPrefs.visible"
              @ionChange="onCalendarVisibleToggle($event)"
              aria-label="显示校历"
            ></ion-toggle>
          </ion-item>
          <ion-item v-if="calendarPrefs.visible" lines="none" class="log-toggle-item">
            <ion-label>校历位置</ion-label>
          </ion-item>
          <ion-segment
            v-if="calendarPrefs.visible"
            :value="calendarPrefs.placement"
            @ionChange="onCalendarPlacementChange($event)"
          >
            <ion-segment-button value="services"><ion-label>校园服务页</ion-label></ion-segment-button>
            <ion-segment-button value="schedule"><ion-label>课表页</ion-label></ion-segment-button>
          </ion-segment>
        </ion-card-content>
      </ion-card>

<!-- 外观与自定义：主题三选项 + 底部选项卡开关与排序（设置固定最后） -->
      <ion-card>
        <ion-card-header class="fold-header" @click="toggleSection('appearance')">
          <ion-card-title>外观与自定义</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('appearance') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('appearance')">
          <ion-item lines="none" class="log-toggle-item">
            <ion-label>外观</ion-label>
          </ion-item>
          <ion-segment :value="themeMode" @ionChange="onThemeModeChange($event)">
            <ion-segment-button v-for="opt in THEME_OPTIONS" :key="opt.value" :value="opt.value">
              <ion-label>{{ opt.label }}</ion-label>
            </ion-segment-button>
          </ion-segment>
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
        <ion-card-header class="fold-header" @click="toggleSection('log')">
          <ion-card-title>统一运行日志</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('log') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('log')">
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


      <!-- 应用内更新检查（E 块）：按构建通道查官网清单，不走 GitHub API（仓库私有）。 -->
      <ion-card>
        <ion-card-header class="fold-header" @click="toggleSection('update')">
          <ion-card-subtitle>当前构建：{{ updateChannelLabel }}</ion-card-subtitle>
          <ion-card-title>检查更新</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('update') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('update')">
          <ion-segment :value="updateChannelPref" @ionChange="onUpdateChannelChange($event)">
            <ion-segment-button value="stable"><ion-label>稳定版</ion-label></ion-segment-button>
            <ion-segment-button value="preview"><ion-label>Nightly</ion-label></ion-segment-button>
          </ion-segment>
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

      <!-- 特别鸣谢：班车数据来源与包子曰关注提示（二级菜单展开后可重新开启） -->
      <ion-card>
        <ion-card-header class="fold-header" @click="toggleSection('credits')">
          <ion-card-title>特别鸣谢</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('credits') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('credits')">
          <ion-item lines="none" button :detail="false" class="log-toggle-item" @click="baoziMenuOpen = !baoziMenuOpen">
            <ion-label class="ion-text-wrap">
              包子曰 / 方包子
              <p>嘉定校区班车时刻表数据来源</p>
            </ion-label>
            <ion-icon slot="end" :icon="baoziMenuOpen ? chevronUpOutline : chevronDownOutline"></ion-icon>
          </ion-item>
          <div v-if="baoziMenuOpen" class="credits-submenu">
            <div class="qr-row">
              <img :src="baoziQrImage" alt="包子曰微信公众号二维码" class="qr-img" />
              <div class="qr-text">
                <p><strong>关注「包子曰」微信公众号</strong></p>
                <p>时刻表更新与乘车点地图在公众号发布。</p>
                <ion-button size="small" fill="outline" @click="openBaoziArticle">打开原文</ion-button>
              </div>
            </div>
            <ion-item lines="none" class="log-toggle-item">
              <ion-label class="ion-text-wrap">
                重新开启关注提示
                <p>班车页显示关注「包子曰」公众号提示</p>
              </ion-label>
              <ion-toggle
                slot="end"
                :checked="baoziHintEnabled"
                @ionChange="onBaoziHintToggle($event)"
                aria-label="重新开启包子曰关注提示"
              ></ion-toggle>
            </ion-item>
          </div>
        </ion-card-content>
      </ion-card>

      <!-- 开源合规与版本信息（设置页最下面，与其它分组同款折叠卡片） -->
      <ion-card>
        <ion-card-header class="fold-header" @click="toggleSection('about')">
          <ion-card-title>开源与版本</ion-card-title>
          <ion-icon class="fold-chevron" :icon="expandedSections.has('about') ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </ion-card-header>
        <ion-card-content v-if="expandedSections.has('about')">
          <ion-item lines="none" class="log-toggle-item">
            <ion-icon :icon="codeSlashOutline" slot="start" color="medium"></ion-icon>
            <ion-label>
              <h3>开源协议</h3>
              <p>GNU General Public License v3.0 (GPLv3)</p>
            </ion-label>
          </ion-item>
          <ion-item lines="none" class="log-toggle-item">
            <ion-icon :icon="informationCircleOutline" slot="start" color="medium"></ion-icon>
            <ion-label>
              <h3>版本号</h3>
              <p>{{ APP_DISPLAY_VERSION }}</p>
            </ion-label>
          </ion-item>
        </ion-card-content>
      </ion-card>

      <ion-toast
        position-anchor="tj-tab-bar"
        :is-open="showToast"
        :message="toastMessage"
        :duration="2500"
        @didDismiss="showToast = false"
      ></ion-toast>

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
  IonItem,
  IonLabel,
  IonIcon,
  IonModal,
  IonButtons,
  IonInput,
  IonToggle,
  IonSegment,
  IonSegmentButton,
  IonToast,
  IonTextarea,
  alertController,
  onIonViewWillEnter,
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
import { StorageService } from '@/services/storage';
import { isDebugBuild } from '@/config/buildConfig';
import { APP_DISPLAY_VERSION, APP_CHANNEL } from '@/config/appVersion';
import {
  UpdateCheckService,
  getUpdateChannelPref,
  setUpdateChannelPref,
  type UpdateChannelPref,
  type UpdateCheckResult,
} from '@/services/updateCheck';
import { getGradeNotifyEnabled, setGradeNotifyEnabled } from '@/services/gradeChange';
import { exportPrefsBackupText, importPrefsBackupText } from '@/services/prefsBackup';
import { initTheme } from '@/services/theme';
import { CanvasService } from '@/services/canvas';
import { ReminderService } from '@/services/reminderService';
import { DndReminderService } from '@/services/dndReminder';
import { CalendarSyncService, filterCoursesForImport } from '@/services/calendarSync';
import { setClassReminderEnabled, setDndReminderEnabled } from '@/services/reminderControl';
import {
  THEME_OPTIONS,
  themeModeState as themeMode,
  setThemeMode,
  type ThemeMode,
} from '@/services/theme';
import {
  getCacheOverview,
  clearDataCaches,
  type CacheOverviewItem,
} from '@/services/dataCache';
import { useScheduleStore } from '@/stores/schedule';
import { useGradesStore } from '@/stores/grades';
import { useCampusServiceStore } from '@/stores/campusService';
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
import baoziQrImage from '@/assets/baoziyue-qr.jpg';
import {
  calendarCardPrefsState as calendarPrefs,
  loadCalendarCardPrefs,
  setCalendarCardPrefs,
  type CalendarCardPlacement,
} from '@/services/schoolCalendar';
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
const updateChannelPref = ref<UpdateChannelPref>(APP_CHANNEL);
const onUpdateChannelChange = async (event: CustomEvent) => {
  const value = (event.detail as { value?: string }).value as UpdateChannelPref;
  if (value !== 'stable' && value !== 'preview') return;
  updateChannelPref.value = value;
  await setUpdateChannelPref(value);
  updateResult.value = null;
};
const gradeNotifyEnabled = ref(true);
const onGradeNotifyToggle = async (event: CustomEvent) => {
  const enabled = Boolean((event.detail as { checked?: boolean }).checked);
  gradeNotifyEnabled.value = enabled;
  await setGradeNotifyEnabled(enabled);
};
const prefsBackupText = ref('');
const exportPrefs = async () => {
  prefsBackupText.value = await exportPrefsBackupText();
  try {
    await navigator.clipboard.writeText(prefsBackupText.value);
    showSettingsToast('偏好备份已复制');
  } catch {
    showSettingsToast('偏好备份已生成，请手动复制');
  }
};
const importPrefs = async () => {
  const count = await importPrefsBackupText(prefsBackupText.value.trim());
  if (!count) {
    showSettingsToast('备份文本无效');
    return;
  }
  await Promise.all([loadTabVisibility(), Promise.resolve(initTheme()), loadSettingsPrefs()]);
  updateChannelPref.value = await getUpdateChannelPref();
  showSettingsToast(`已导入 ${count} 项偏好`);
};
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

// 通知与提醒三开关 + 日历偏好：与课表页导出弹窗同一状态源（服务层持久化），
// 每次进入设置页重新读取，两处一致。
const scheduleStore = useScheduleStore();
const classReminderEnabled = ref(false);
const dndReminderEnabled = ref(false);
const useDedicatedCalendar = ref(false);
const courseCalendarTitle = ref('TJLoader 课表');
const examCalendarTitle = ref('TJLoader 考试');
const cacheOverview = ref<CacheOverviewItem[]>([]);
const baoziHintEnabled = ref(true);
const baoziMenuOpen = ref(false);
const onCalendarVisibleToggle = async (event: CustomEvent) => {
  await setCalendarCardPrefs({ visible: Boolean((event.detail as { checked?: boolean }).checked) });
};
const onCalendarPlacementChange = async (event: CustomEvent) => {
  const value = (event.detail as { value?: string }).value as CalendarCardPlacement;
  if (value === 'services' || value === 'schedule') await setCalendarCardPrefs({ placement: value });
};
const openBaoziArticle = async () => {
  await openExternalUrl('https://mp.weixin.qq.com/s/DmQemIbf995hr13fmhIlnQ');
};
const onBaoziHintToggle = async (event: CustomEvent) => {
  const enabled = Boolean((event.detail as { checked?: boolean }).checked);
  baoziHintEnabled.value = enabled;
  await StorageService.set('shuttle_qr_hint_dismissed', !enabled);
  showSettingsToast(enabled ? '包子曰关注提示已重新开启' : '包子曰关注提示已关闭');
};
const showToast = ref(false);
/** 设置分组折叠：默认全部收起，点击标题展开。 */
const expandedSections = ref<Set<string>>(new Set());
function toggleSection(key: string) {
  const next = new Set(expandedSections.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedSections.value = next;
}
const toastMessage = ref('');
const showSettingsToast = (message: string) => {
  toastMessage.value = message;
  showToast.value = true;
};

const reminderToggleContext = async () => {
  if (scheduleStore.courses.length === 0) {
    await scheduleStore.loadCachedCourses().catch(() => undefined);
  }
  const excluded = await CalendarSyncService.getExcludedCourseKeys();
  return {
    courses: scheduleStore.courses,
    termStartDate: scheduleStore.termStartDate,
    termStartKnown: scheduleStore.termStartDateKnown,
    coursesForImport: filterCoursesForImport(scheduleStore.courses, excluded),
    useDedicatedCalendar: useDedicatedCalendar.value,
  };
};

const onClassReminderToggle = async (event: CustomEvent) => {
  const enabled = Boolean((event.detail as { checked?: boolean }).checked);
  try {
    const scheduled = await setClassReminderEnabled(enabled, await reminderToggleContext());
    classReminderEnabled.value = enabled;
    showSettingsToast(
      enabled
        ? scheduled > 0
          ? `已开启课前提醒（未来 14 天 ${scheduled} 节）`
          : '课前提醒已开启，未来 14 天内没有课程'
        : '课前提醒已关闭，已取消全部待触发提醒',
    );
  } catch (err: any) {
    classReminderEnabled.value = !enabled;
    showSettingsToast(err?.message || (enabled ? '开启课前提醒失败' : '关闭课前提醒失败'));
  }
};

const onDndReminderToggle = async (event: CustomEvent) => {
  const enabled = Boolean((event.detail as { checked?: boolean }).checked);
  try {
    const scheduled = await setDndReminderEnabled(enabled, await reminderToggleContext());
    dndReminderEnabled.value = enabled;
    showSettingsToast(
      enabled
        ? scheduled > 0
          ? `已开启勿扰提醒（未来 14 天 ${scheduled} 节）`
          : '勿扰提醒已开启，未来 14 天内没有课程'
        : '勿扰提醒已关闭，已取消全部待触发提醒',
    );
  } catch (err: any) {
    dndReminderEnabled.value = !enabled;
    showSettingsToast(err?.message || (enabled ? '开启勿扰提醒失败' : '关闭勿扰提醒失败'));
  }
};

const onDedicatedCalendarToggle = async (event: CustomEvent) => {
  const enabled = Boolean((event.detail as { checked?: boolean }).checked);
  useDedicatedCalendar.value = enabled;
  await CalendarSyncService.setUseDedicatedCalendar(enabled);
};

const onCalendarTitlesChange = async () => {
  await CalendarSyncService.setCalendarTitles({
    courseTitle: courseCalendarTitle.value,
    examTitle: examCalendarTitle.value,
  });
  const titles = await CalendarSyncService.getCalendarTitles();
  courseCalendarTitle.value = titles.courseTitle;
  examCalendarTitle.value = titles.examTitle;
};

// 数据与缓存：更新时间总览 + 清除缓存（只清缓存，不登出、不删凭据与偏好）。
const formatCacheUpdated = (updatedAt: number | null): string =>
  updatedAt ? new Date(updatedAt).toLocaleString() : '暂无缓存';

const confirmClearCache = async () => {
  const alert = await alertController.create({
    header: '清除缓存',
    message: '只清除课表、考试、成绩、空教室与 Canvas 的本地缓存，不退出登录，凭证与偏好保留。下次同步会重新拉取。',
    buttons: [
      { text: '取消', role: 'cancel' },
      {
        text: '清除',
        role: 'destructive',
        handler: () => {
          void clearCache();
        },
      },
    ],
  });
  await alert.present();
};

const clearCache = async () => {
  await clearDataCaches();
  // 内存中的 store 同步重置，避免各页继续显示已清除的旧数据。
  useScheduleStore().reset();
  useGradesStore().reset();
  useCampusServiceStore().reset();
  cacheOverview.value = await getCacheOverview();
  showSettingsToast('缓存已清除');
};

// 外观：自动/浅色/深色，即时生效并持久化。
const onThemeModeChange = async (event: CustomEvent) => {
  const value = (event.detail as { value?: string }).value as ThemeMode;
  await setThemeMode(value);
};

const loadSettingsPrefs = async () => {
  const [classOn, dndOn, canvasOn, dedicated, titles, overview, gradeOn, channelPref] = await Promise.all([
    ReminderService.getEnabled(),
    DndReminderService.getEnabled(),
    CanvasService.getReminderEnabled(),
    CalendarSyncService.getUseDedicatedCalendar(),
    CalendarSyncService.getCalendarTitles(),
    getCacheOverview(),
    getGradeNotifyEnabled(),
    getUpdateChannelPref(),
  ]);
  classReminderEnabled.value = classOn;
  dndReminderEnabled.value = dndOn;
  canvasReminderEnabled.value = canvasOn;
  useDedicatedCalendar.value = dedicated;
  courseCalendarTitle.value = titles.courseTitle;
  examCalendarTitle.value = titles.examTitle;
  cacheOverview.value = overview;
  gradeNotifyEnabled.value = gradeOn;
  updateChannelPref.value = channelPref;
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

onIonViewWillEnter(async () => {
  // 导出弹窗里改过开关/日历名后回来，重新读取保持两处一致。
  void loadSettingsPrefs();
  baoziHintEnabled.value = (await StorageService.get<boolean>('shuttle_qr_hint_dismissed')) !== true;
  void loadCalendarCardPrefs();
});

onMounted(async () => {
  await loadTabVisibility();
  await loadSettingsPrefs();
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
  font-size: var(--tj-font-note);
  color: var(--tj-text-secondary);
  margin-bottom: 8px;
}
.diag-text {
  white-space: pre-wrap;
  word-break: break-all;
  font-size: var(--tj-font-caption);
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
.cache-updated {
  color: var(--tj-text-secondary);
  font-size: var(--tj-font-note);
  text-align: right;
}
.prefs-backup-text {
  border: 1px solid var(--tj-border, #ddd);
  border-radius: 8px;
  padding: 4px 8px;
  font-size: var(--tj-font-caption);
  margin-bottom: 8px;
}
.button-group {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.credits-submenu { padding: 4px 0 0 8px; }
.qr-row { display: flex; gap: 14px; align-items: center; padding: 8px 0; }
.qr-img { width: 104px; height: 104px; object-fit: contain; border-radius: 8px; flex: none; }
.qr-text p { margin: 0 0 6px; font-size: var(--tj-font-note); color: var(--tj-text-secondary); }
.qr-text p strong { color: var(--tj-text-primary, inherit); font-size: var(--tj-font-body); }
.fold-header { position: relative; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.fold-chevron { position: absolute; right: 16px; top: 50%; transform: translateY(-50%); font-size: 20px; color: var(--tj-text-secondary); }
</style>
