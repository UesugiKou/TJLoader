<template>
  <ion-modal :is-open="isOpen" :backdrop-dismiss="false" class="first-launch-modal">
    <ion-header>
      <ion-toolbar color="primary">
        <ion-title>欢迎使用 TJLoader</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding">
      <div class="welcome-hero">
        <div class="hero-icon-wrap">
          <ion-icon :icon="schoolOutline" color="primary"></ion-icon>
        </div>
        <h2>连接同济统一身份认证</h2>
        <p>
          填写学号/工号与密码并保存后，将自动在端侧完成登录并同步您的真实课表、考试与成绩。
        </p>
      </div>

      <ion-list lines="inset" class="form-list">
        <ion-item>
          <ion-label position="stacked">学号 / 工号</ion-label>
          <ion-input
            v-model="username"
            placeholder="例如：0000000"
            autocomplete="username"
            inputmode="text"
            @keyup.enter="handleSave"
          ></ion-input>
        </ion-item>

        <ion-item>
          <ion-label position="stacked">统一身份认证密码</ion-label>
          <ion-input
            v-model="password"
            type="password"
            placeholder="请输入校园统一身份认证密码"
            autocomplete="current-password"
            @keyup.enter="handleSave"
          ></ion-input>
        </ion-item>

        <ion-item lines="none">
          <ion-label>
            <h3>填入后自动提交登录</h3>
            <p>开启后打开登录页会自动提交以减少手动操作</p>
          </ion-label>
          <ion-toggle v-model="autoSubmit" slot="end"></ion-toggle>
        </ion-item>
      </ion-list>

      <div v-if="errorMsg" class="form-error" role="alert">
        <ion-icon :icon="alertCircleOutline"></ion-icon>
        <span>{{ errorMsg }}</span>
      </div>

      <div class="modal-actions">
        <ion-button expand="block" color="primary" :disabled="saving" @click="handleSave">
          <ion-icon slot="start" :icon="keyOutline"></ion-icon>
          {{ saving ? '正在保存...' : '保存凭证并登录' }}
        </ion-button>

        <ion-button
          expand="block"
          fill="clear"
          color="medium"
          :disabled="saving"
          @click="handleSkip"
          class="skip-btn"
        >
          跳过，不再提示
        </ion-button>
      </div>
    </ion-content>
  </ion-modal>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import {
  IonModal,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonContent,
  IonList,
  IonItem,
  IonLabel,
  IonInput,
  IonToggle,
  IonButton,
  IonIcon,
} from '@ionic/vue';
import { schoolOutline, keyOutline, alertCircleOutline } from 'ionicons/icons';
import { useAuthStore } from '@/stores/auth';
import { NativeService, ImpactStyle, NotificationType } from '@/services/native';

const props = defineProps<{
  isOpen: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:isOpen', value: boolean): void;
  (e: 'saved'): void;
  (e: 'skipped'): void;
}>();

const authStore = useAuthStore();
const username = ref('');
const password = ref('');
const autoSubmit = ref(true);
const saving = ref(false);
const errorMsg = ref('');

watch(
  () => props.isOpen,
  (open) => {
    if (open) {
      errorMsg.value = '';
    }
  }
);

const handleSave = async () => {
  errorMsg.value = '';
  if (!username.value.trim() || !password.value) {
    errorMsg.value = '请填写完整的学号/工号与统一身份认证密码';
    return;
  }

  saving.value = true;
  try {
    await authStore.saveCredentialsAndEnter({
      username: username.value.trim(),
      password: password.value,
      autoSubmit: autoSubmit.value,
    });
    await NativeService.notification(NotificationType.Success);
    emit('update:isOpen', false);
    emit('saved');
  } catch (err: any) {
    errorMsg.value = err?.message || '保存凭证失败，请重试';
    await NativeService.notification(NotificationType.Error);
  } finally {
    saving.value = false;
  }
};

const handleSkip = async () => {
  await NativeService.impact(ImpactStyle.Light);
  await authStore.skipOnboarding();
  emit('update:isOpen', false);
  emit('skipped');
};
</script>

<style scoped>
.welcome-hero {
  text-align: center;
  padding: 12px 8px 20px;
}

.hero-icon-wrap {
  width: 60px;
  height: 60px;
  margin: 0 auto 12px;
  border-radius: 16px;
  background: var(--tj-primary-soft-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}

.hero-icon-wrap ion-icon {
  font-size: 32px;
}

.welcome-hero h2 {
  margin: 0 0 8px;
  font-size: 20px;
  font-weight: 700;
  color: var(--tj-text-primary);
}

.welcome-hero p {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--tj-text-secondary);
}

.form-list {
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--tj-border-subtle);
}

.form-list ion-item p {
  font-size: 12px;
  color: var(--tj-text-muted);
}

.form-error {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--tj-danger-soft-bg);
  border: 1px solid var(--tj-danger-soft-border);
  color: var(--tj-danger-soft-text);
  font-size: 13px;
}

.modal-actions {
  margin-top: 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.skip-btn {
  margin-top: 4px;
}
</style>
