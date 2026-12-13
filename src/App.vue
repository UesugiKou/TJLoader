<template>
  <ion-app>
    <ion-router-outlet />
  </ion-app>
</template>

<script setup lang="ts">
import { IonApp, IonRouterOutlet } from '@ionic/vue';
import { onMounted } from 'vue';
import { useAuthStore } from '@/stores/auth';
import { NativeService } from '@/services/native';

const authStore = useAuthStore();

onMounted(async () => {
  // 初始化原生状态栏与核心插件体验
  await NativeService.init();

  // 从本地安全存储恢复登录凭证与引导状态
  await authStore.init();
});
</script>
