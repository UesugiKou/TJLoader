<template>
  <ion-card v-if="nextClass" class="next-class-card" :class="`status-${nextClass.status}`">
    <ion-card-content>
      <div class="next-class-top">
        <div class="next-class-main">
          <div class="next-class-label">
            <ion-icon :icon="timeOutline"></ion-icon>
            <span>{{ nextClass.status === 'ongoing' ? '正在上课' : '下一节课' }}</span>
            <span class="week-tag">第 {{ nextClass.week }} 周</span>
          </div>
          <h3 class="next-class-name">{{ nextClass.course.name }}</h3>
          <div class="next-class-meta">
            <span class="meta-seg">{{ formatNextClassStart(nextClass) }}</span>
            <span v-if="nextClass.course.location" class="meta-seg">· {{ nextClass.course.location }}</span>
            <span v-if="nextClass.course.teacher" class="meta-seg">· {{ nextClass.course.teacher }}</span>
          </div>
          <div class="next-class-sections">
            周{{ dayName(nextClass.course.dayOfWeek) }} 第 {{ nextClass.course.startSection }}–{{ nextClass.course.endSection }} 节
            <span v-if="sectionRange">（{{ sectionRange }}）</span>
          </div>
        </div>
        <div class="countdown">
          <div class="countdown-text">{{ formatNextClassCountdown(nextClass) }}</div>
          <div class="countdown-sub">{{ nextClass.status === 'ongoing' ? '下课时间' : '开始时间' }}</div>
        </div>
      </div>
    </ion-card-content>
  </ion-card>

  <ion-card v-else-if="hasCourses" class="next-class-card empty">
    <ion-card-content>
      <div class="next-class-empty">
        <ion-icon :icon="checkmarkCircleOutline"></ion-icon>
        <span>{{ emptyText }}</span>
      </div>
    </ion-card-content>
  </ion-card>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { IonCard, IonCardContent, IonIcon } from '@ionic/vue';
import { timeOutline, checkmarkCircleOutline } from 'ionicons/icons';
import { useScheduleStore } from '@/stores/schedule';
import {
  findNextClass,
  formatNextClassCountdown,
  formatNextClassStart,
  courseTimeRange,
  type NextClassInfo,
} from '@/utils/nextClass';

/**
 * 下一节课 + 倒计时卡片（功能 2）。
 * 用已同步课表与学期起始日推算，每 30 秒刷新一次倒计时。
 * 无课时显示“今日已无课程”或“本周暂无更多课程”。
 */
const scheduleStore = useScheduleStore();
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

const hasCourses = computed(
  () => scheduleStore.isViewingCurrentTerm && scheduleStore.courses.length > 0
);

const nextClass = computed<NextClassInfo | null>(() =>
  scheduleStore.isViewingCurrentTerm
    ? findNextClass(scheduleStore.courses, scheduleStore.termStartDate, new Date(now.value))
    : null
);

const sectionRange = computed(() =>
  nextClass.value ? courseTimeRange(nextClass.value.course) : ''
);

const emptyText = computed(() => {
  // 今日是否还有课由 findNextClass 已覆盖全学期；无结果即本学期后续无课。
  return '本学期后续暂无课程安排';
});

const dayName = (day: number) => {
  const names = ['', '一', '二', '三', '四', '五', '六', '日'];
  return names[day] || '';
};
</script>

<style scoped>
.next-class-card {
  margin: 12px 14px 4px;
  border-radius: 14px;
  border-left: 4px solid var(--ion-color-primary);
  box-shadow: var(--tj-shadow-card);
}

.next-class-card.status-ongoing {
  border-left-color: var(--ion-color-success);
}

.next-class-card.empty {
  border-left-color: var(--ion-color-medium);
}

.next-class-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.next-class-main {
  flex: 1;
  min-width: 0;
}

.next-class-label {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: var(--tj-font-caption);
  font-weight: 600;
  color: var(--ion-color-primary);
}

.status-ongoing .next-class-label {
  color: var(--tj-success-text);
}

.week-tag {
  font-weight: 400;
  color: var(--tj-text-muted);
}

.next-class-name {
  margin: 4px 0 2px;
  font-size: var(--tj-font-title-lg);
  font-weight: 700;
  color: var(--tj-text-primary);
}

.next-class-meta {
  font-size: var(--tj-font-note);
  color: var(--tj-text-secondary);
  overflow-wrap: anywhere;
}

.meta-seg {
  overflow-wrap: anywhere;
}

.next-class-sections {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
  margin-top: 2px;
}

.countdown {
  text-align: right;
  flex-shrink: 0;
  max-width: 38%;
}

.countdown-text {
  font-size: var(--tj-font-body);
  overflow-wrap: anywhere;
  font-weight: 700;
  color: var(--ion-color-primary);
}

.status-ongoing .countdown-text {
  color: var(--tj-success-text);
}

.countdown-sub {
  font-size: 11px;
  color: var(--tj-text-muted);
  margin-top: 2px;
}

.next-class-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 4px 0;
  font-size: var(--tj-font-note);
  color: var(--tj-text-muted);
}

.next-class-empty ion-icon {
  font-size: var(--tj-font-title-lg);
}
</style>
