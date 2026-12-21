<template>
  <span class="cache-age-label" :class="{ stale: stale }">
    <ion-icon :icon="timeOutline" class="label-icon"></ion-icon>
    <span>{{ text }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { IonIcon } from '@ionic/vue';
import { timeOutline } from 'ionicons/icons';
import { formatCacheAge, isCacheStale, CACHE_STALE_AFTER_MS } from '@/utils/cacheMeta';

/**
 * 缓存新鲜度标注（功能 3）。
 * props.updatedAt 为缓存更新时间戳（毫秒），null 表示无缓存。
 * 每 30 秒刷新一次文字；超过 30 天未更新标“已过期”。
 */
const props = defineProps<{
  updatedAt: number | null;
  staleAfterMs?: number;
}>();

const now = ref(Date.now());
let timer: number | undefined;

onMounted(() => {
  timer = window.setInterval(() => {
    now.value = Date.now();
  }, 30000);
});

onUnmounted(() => {
  if (timer !== undefined) window.clearInterval(timer);
});

const stale = computed(() =>
  isCacheStale(props.updatedAt, new Date(now.value), props.staleAfterMs ?? CACHE_STALE_AFTER_MS)
);

const text = computed(() => {
  if (props.updatedAt === null || props.updatedAt === undefined) return '暂无缓存数据';
  const age = formatCacheAge(props.updatedAt, new Date(now.value));
  return stale.value ? `缓存已过期（${age}），下拉刷新` : `缓存 · ${age}`;
});
</script>

<style scoped>
.cache-age-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--tj-text-muted);
}

.cache-age-label.stale {
  color: var(--tj-danger-soft-text);
  font-weight: 600;
}

.label-icon {
  font-size: var(--tj-font-note);
}
</style>
