<template>
  <ion-page>
    <ion-header :translucent="true">
      <ion-toolbar color="primary">
        <ion-title>TJLoader</ion-title>
        <ion-buttons slot="end">
          <ion-button @click="goToSettings">
            <ion-icon slot="icon-only" :icon="settingsOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true" class="guest-content">
      <!-- 未登录引导卡片 -->
      <ion-card class="guest-hero-card">
        <ion-card-header>
          <ion-card-subtitle>尚未登录统一身份认证</ion-card-subtitle>
          <ion-card-title>需要登录后才能使用核心功能</ion-card-title>
        </ion-card-header>
        <ion-card-content>
          <p class="hero-desc">
            填写同济学号/工号与密码后开始同步。
          </p>
          <div class="hero-actions">
            <ion-button expand="block" color="primary" @click="goToSettings">
              <ion-icon slot="start" :icon="settingsOutline"></ion-icon>
              在设置页填写凭证
            </ion-button>
            <ion-button expand="block" fill="outline" color="primary" @click="showOnboardingModal = true">
              <ion-icon slot="start" :icon="keyOutline"></ion-icon>
              填写登录凭证
            </ion-button>
          </div>
        </ion-card-content>
      </ion-card>

      <!-- 核心功能锁定状态展示 -->
      <ion-list-header>
        <ion-label>核心功能（未登录锁定）</ion-label>
      </ion-list-header>

      <ion-list :inset="true" class="locked-list">
        <ion-item
          v-for="item in lockedFeatures"
          :key="item.title"
          button
          @click="showOnboardingModal = true"
        >
          <ion-icon :icon="item.icon" slot="start" color="medium"></ion-icon>
          <ion-label class="ion-text-wrap">
            <h3>{{ item.title }}</h3>
            <p>{{ item.desc }}</p>
          </ion-label>
          <ion-badge slot="end" color="medium" class="lock-badge">
            <ion-icon :icon="lockClosedOutline"></ion-icon>
            <span>已锁定</span>
          </ion-badge>
        </ion-item>
      </ion-list>

      <!-- 无需登录即可浏览的功能 -->
      <ion-list-header>
        <ion-label>免登录可浏览</ion-label>
      </ion-list-header>

      <ion-list :inset="true">
        <ion-item button :detail="true" @click="goToCatalog">
          <ion-icon :icon="appsOutline" slot="start" color="primary"></ion-icon>
          <ion-label class="ion-text-wrap">
            <h3>同济校内服务目录</h3>
            <p>浏览 1.tongji 教学系统与一网通办全部 {{ catalogTotal }} 项服务</p>
          </ion-label>
        </ion-item>
        <ion-item button :detail="true" @click="goToSettings">
          <ion-icon :icon="shieldCheckmarkOutline" slot="start" color="success"></ion-icon>
          <ion-label class="ion-text-wrap">
            <h3>系统设置</h3>
            <p>填写统一身份认证凭证</p>
          </ion-label>
        </ion-item>
      </ion-list>

      <!-- 首次启动凭证引导弹窗 -->
      <first-launch-credentials-modal
        :is-open="showOnboardingModal"
        @update:is-open="showOnboardingModal = $event"
        @saved="handleCredentialsSaved"
        @skipped="handleSkipped"
      />
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import {
  IonPage,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonContent,
  IonCard,
  IonCardHeader,
  IonCardSubtitle,
  IonCardTitle,
  IonCardContent,
  IonList,
  IonListHeader,
  IonItem,
  IonLabel,
  IonIcon,
  IonBadge,
  onIonViewWillEnter,
} from '@ionic/vue';
import {
  settingsOutline,
  keyOutline,
  lockClosedOutline,
  calendarOutline,
  statsChartOutline,
  schoolOutline,
  appsOutline,
  shieldCheckmarkOutline,
} from 'ionicons/icons';
import { useAuthStore } from '@/stores/auth';
import { SERVICE_CATALOG } from '@/services/serviceCatalog';
import { NativeService, ImpactStyle } from '@/services/native';
import FirstLaunchCredentialsModal from '@/components/auth/FirstLaunchCredentialsModal.vue';

const router = useRouter();
const authStore = useAuthStore();
const catalogTotal = SERVICE_CATALOG.length;
const showOnboardingModal = ref(false);

const lockedFeatures = [
  {
    title: '个人课表',
    desc: '登录后自动同步本学期与历史学期课程安排',
    icon: calendarOutline,
  },
  {
    title: '成绩与绩点',
    desc: '登录后展示学期分组成绩、平均绩点与学分统计',
    icon: statsChartOutline,
  },
  {
    title: '期末考试安排',
    desc: '登录后查看已开放的排考时间、考场与考核项',
    icon: schoolOutline,
  },
];

const checkFirstLaunchPrompt = async () => {
  await authStore.init();
  if (authStore.canEnterFullTabs) {
    router.replace('/') // 入口由路由守卫落到排序后第一个可见选项卡;
    return;
  }
  if (authStore.shouldShowFirstLaunchPrompt) {
    showOnboardingModal.value = true;
  }
};

onMounted(checkFirstLaunchPrompt);
onIonViewWillEnter(checkFirstLaunchPrompt);

const goToSettings = async () => {
  await NativeService.impact(ImpactStyle.Light);
  router.push('/guest/settings');
};

const goToCatalog = async () => {
  await NativeService.impact(ImpactStyle.Light);
  router.push('/guest/catalog');
};

const handleCredentialsSaved = () => {
  router.replace('/') // 入口由路由守卫落到排序后第一个可见选项卡;
};

const handleSkipped = () => {
  showOnboardingModal.value = false;
};
</script>

<style scoped>
.guest-hero-card {
  margin: 16px;
  border-radius: 14px;
  border-left: 4px solid var(--ion-color-primary);
  box-shadow: var(--tj-shadow-card);
}

.hero-desc {
  margin: 0 0 16px;
  font-size: var(--tj-font-note);
  line-height: 1.55;
  color: var(--tj-text-secondary);
}

.hero-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.locked-list ion-item p {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
}

.lock-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  font-size: 11px;
}
</style>
