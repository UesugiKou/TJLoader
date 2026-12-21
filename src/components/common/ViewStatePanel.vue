<template>
  <!-- 1. 加载骨架屏 + 进度指示 -->
  <div v-if="state === 'loading'" class="state-loading" aria-live="polite" aria-busy="true">
    <div class="loading-header">
      <ion-spinner name="crescent" color="primary"></ion-spinner>
      <span>{{ title || '正在解析数据...' }}</span>
    </div>

    <div v-if="variant === 'grades'" class="skeleton-wrapper">
      <div class="skeleton-card skeleton-hero">
        <ion-skeleton-text :animated="true" style="width: 35%; height: 14px;"></ion-skeleton-text>
        <ion-skeleton-text :animated="true" style="width: 60%; height: 28px; margin-top: 10px;"></ion-skeleton-text>
      </div>
      <ion-list lines="full">
        <ion-item v-for="n in 5" :key="n">
          <ion-label>
            <h3><ion-skeleton-text :animated="true" style="width: 55%; height: 16px;"></ion-skeleton-text></h3>
            <p><ion-skeleton-text :animated="true" style="width: 75%; height: 12px; margin-top: 6px;"></ion-skeleton-text></p>
          </ion-label>
          <div slot="end" class="skeleton-end">
            <ion-skeleton-text :animated="true" style="width: 40px; height: 20px;"></ion-skeleton-text>
            <ion-skeleton-text :animated="true" style="width: 56px; height: 12px; margin-top: 6px;"></ion-skeleton-text>
          </div>
        </ion-item>
      </ion-list>
    </div>

    <div v-else-if="variant === 'exams'" class="skeleton-wrapper">
      <div v-for="n in 3" :key="n" class="skeleton-card">
        <ion-skeleton-text :animated="true" style="width: 60%; height: 18px;"></ion-skeleton-text>
        <ion-skeleton-text :animated="true" style="width: 40%; height: 12px; margin-top: 8px;"></ion-skeleton-text>
        <ion-skeleton-text :animated="true" style="width: 85%; height: 13px; margin-top: 14px;"></ion-skeleton-text>
        <ion-skeleton-text :animated="true" style="width: 70%; height: 13px; margin-top: 6px;"></ion-skeleton-text>
      </div>
    </div>

    <div v-else class="skeleton-wrapper">
      <div class="skeleton-grid">
        <div v-for="n in 6" :key="n" class="skeleton-card">
          <ion-skeleton-text :animated="true" style="width: 50%; height: 16px;"></ion-skeleton-text>
          <ion-skeleton-text :animated="true" style="width: 80%; height: 12px; margin-top: 8px;"></ion-skeleton-text>
          <ion-skeleton-text :animated="true" style="width: 45%; height: 12px; margin-top: 6px;"></ion-skeleton-text>
        </div>
      </div>
    </div>
  </div>

  <!-- 2. 错误状态（清晰的用户可读原因 + 重试按钮） -->
  <div v-else-if="state === 'error'" class="state-panel state-error" role="alert">
    <ion-icon :icon="alertCircleOutline" color="danger" class="state-icon"></ion-icon>
    <h4 class="state-title">{{ title || '数据解析失败' }}</h4>
    <p class="state-message">{{ message || '解析校园数据时遇到异常，请检查网络或重新认证后重试。' }}</p>
    <ion-button
      v-if="actionLabel"
      size="small"
      color="primary"
      fill="solid"
      class="state-action"
      @click="$emit('action')"
    >
      <ion-icon slot="start" :icon="refreshOutline"></ion-icon>
      {{ actionLabel }}
    </ion-button>
  </div>

  <!-- 3. 空数据状态 -->
  <div v-else class="state-panel state-empty">
    <ion-icon :icon="icon || folderOpenOutline" class="state-icon empty"></ion-icon>
    <h4 class="state-title">{{ title || '暂无数据' }}</h4>
    <p class="state-message">{{ message || '当前条件下尚未查询到可展示的记录。' }}</p>
    <ion-button
      v-if="actionLabel"
      size="small"
      color="primary"
      fill="outline"
      class="state-action"
      @click="$emit('action')"
    >
      <ion-icon slot="start" :icon="refreshOutline"></ion-icon>
      {{ actionLabel }}
    </ion-button>
  </div>
</template>

<script setup lang="ts">
import {
  IonSpinner,
  IonSkeletonText,
  IonList,
  IonItem,
  IonLabel,
  IonIcon,
  IonButton,
} from '@ionic/vue';
import {
  alertCircleOutline,
  folderOpenOutline,
  refreshOutline,
} from 'ionicons/icons';

defineProps<{
  state: 'loading' | 'empty' | 'error';
  variant?: 'schedule' | 'grades' | 'exams';
  title?: string;
  message?: string;
  actionLabel?: string;
  icon?: string;
}>();

defineEmits<{
  (e: 'action'): void;
}>();
</script>

<style scoped>
.state-loading {
  padding: 16px;
}

.loading-header {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 6px 0 14px;
  font-size: var(--tj-font-note);
  color: var(--ion-color-medium);
}

.loading-header ion-spinner {
  width: 18px;
  height: 18px;
}

.skeleton-wrapper {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.skeleton-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}

.skeleton-card {
  padding: 14px;
  border-radius: 10px;
  background: var(--ion-card-background);
  box-shadow: var(--tj-shadow-card);
}

.skeleton-hero {
  min-height: 82px;
}

.skeleton-end {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}

.state-panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 52px 24px;
}

.state-icon {
  font-size: 52px;
  margin-bottom: 12px;
}

.state-icon.empty {
  color: var(--tj-text-muted);
}

.state-title {
  margin: 0 0 8px;
  font-size: var(--tj-font-title);
  font-weight: 600;
  color: var(--tj-text-primary);
}

.state-message {
  word-break: break-word;
  margin: 0;
  max-width: 300px;
  font-size: var(--tj-font-note);
  line-height: 1.5;
  color: var(--tj-text-secondary);
}

.state-error .state-message {
  color: var(--tj-danger-soft-text);
}

.state-action {
  margin-top: 16px;
}
</style>
