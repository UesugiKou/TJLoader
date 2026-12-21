<template>
  <ion-card>
    <ion-card-header>
      <ion-card-subtitle>原生容器核心插件</ion-card-subtitle>
      <ion-card-title>原生体验与硬件交互</ion-card-title>
    </ion-card-header>
    <ion-card-content>
      <div class="test-section">
        <h4>触感反馈 (Haptics)</h4>
        <div class="button-group">
          <ion-button size="small" fill="outline" @click="testImpact(ImpactStyle.Light)">轻度点击</ion-button>
          <ion-button size="small" fill="outline" @click="testImpact(ImpactStyle.Medium)">中度敲击</ion-button>
          <ion-button size="small" fill="outline" @click="testImpact(ImpactStyle.Heavy)">重度撞击</ion-button>
        </div>
        <div class="button-group ion-margin-top-sm">
          <ion-button size="small" color="success" fill="outline" @click="testNotification(NotificationType.Success)">成功通知</ion-button>
          <ion-button size="small" color="warning" fill="outline" @click="testNotification(NotificationType.Warning)">警告通知</ion-button>
          <ion-button size="small" color="danger" fill="outline" @click="testNotification(NotificationType.Error)">错误通知</ion-button>
        </div>
      </div>

      <div class="test-section ion-margin-top">
        <h4>软键盘自适应避让 (Keyboard)</h4>
        <p>键盘状态：<strong>{{ isKeyboardVisible ? `已弹起 (高度: ${keyboardHeight}px)` : '收起' }}</strong></p>
        <ion-item lines="inset" class="test-input-item">
          <ion-input placeholder="点击聚焦测试键盘避让与高亮"></ion-input>
        </ion-item>
        <ion-button size="small" fill="clear" @click="handleHideKeyboard" v-if="isKeyboardVisible">
          一键收起键盘
        </ion-button>
      </div>

      <div class="test-section ion-margin-top">
        <h4>状态栏自适应 (StatusBar)</h4>
        <p>已接入系统深色模式自适应联动</p>
        <div class="button-group">
          <ion-button size="small" fill="outline" @click="setStatusBarMode(true)">深色状态栏</ion-button>
          <ion-button size="small" fill="outline" @click="setStatusBarMode(false)">浅色状态栏</ion-button>
        </div>
      </div>
    </ion-card-content>
  </ion-card>
</template>

<script setup lang="ts">
import {
  IonCard,
  IonCardHeader,
  IonCardSubtitle,
  IonCardTitle,
  IonCardContent,
  IonButton,
  IonItem,
  IonInput,
} from '@ionic/vue';
import {
  NativeService,
  ImpactStyle,
  NotificationType,
  isKeyboardVisible,
  keyboardHeight,
} from '@/services/native';

const testImpact = async (style: ImpactStyle) => {
  await NativeService.impact(style);
};

const testNotification = async (type: NotificationType) => {
  await NativeService.notification(type);
};

const handleHideKeyboard = async () => {
  await NativeService.hideKeyboard();
};

const setStatusBarMode = async (isDark: boolean) => {
  await NativeService.impact(ImpactStyle.Light);
  await NativeService.updateStatusBarStyle(isDark);
};
</script>

<style scoped>
.ion-margin-top {
  margin-top: 16px;
}
.ion-margin-top-sm {
  margin-top: 8px;
}
.button-group {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.test-section {
  padding-bottom: 8px;
}
.test-section h4 {
  font-size: var(--tj-font-body-sm);
  font-weight: 600;
  margin-bottom: 8px;
  color: var(--tj-text-primary);
}
.test-section p {
  font-size: var(--tj-font-note);
  color: var(--tj-text-secondary);
  margin-bottom: 8px;
}
.test-input-item {
  border-radius: 8px;
  --background: var(--tj-surface-subtle);
  margin-bottom: 8px;
}
</style>
