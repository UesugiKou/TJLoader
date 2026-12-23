<template>
  <ion-card v-if="items.length" class="calendar-card">
    <ion-card-content>
      <div class="calendar-top">
        <div class="calendar-main">
          <div class="calendar-label">
            <ion-icon :icon="calendarOutline"></ion-icon>
            <span>校历 · 下一节点</span>
            <span class="calendar-year">2026-2027 学年</span>
          </div>
          <h3 class="calendar-name">{{ items[0].label }}</h3>
          <div class="calendar-meta">{{ items[0].date }}</div>
        </div>
        <div class="calendar-countdown">
          <div class="calendar-countdown-text">{{ items[0].daysLeft === 0 ? '今天' : `还有 ${items[0].daysLeft} 天` }}</div>
          <div class="calendar-countdown-sub">以学校通知为准</div>
        </div>
      </div>
      <div v-for="item in items.slice(1, 4)" :key="item.date + item.label" class="calendar-row">
        <span>{{ item.label }}</span>
        <span class="calendar-row-meta">{{ item.date }} · {{ item.daysLeft === 0 ? '今天' : `还有 ${item.daysLeft} 天` }}</span>
      </div>
    </ion-card-content>
  </ion-card>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { IonCard, IonCardContent, IonIcon } from '@ionic/vue';
import { calendarOutline } from 'ionicons/icons';
import { upcomingCalendarEvents } from '@/services/schoolCalendar';

const items = computed(() => upcomingCalendarEvents());
</script>

<style scoped>
.calendar-card {
  margin: 12px 14px 4px;
  border-radius: 14px;
  border-left: 4px solid var(--ion-color-primary);
  box-shadow: var(--tj-shadow-card);
}
.calendar-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.calendar-main { flex: 1; min-width: 0; }
.calendar-label {
  display: flex; align-items: center; gap: 5px;
  font-size: var(--tj-font-caption); font-weight: 600; color: var(--ion-color-primary);
}
.calendar-year { font-weight: 400; color: var(--tj-text-muted); }
.calendar-name {
  margin: 4px 0 2px; font-size: var(--tj-font-title-lg); font-weight: 700; color: var(--tj-text-primary);
}
.calendar-meta { font-size: var(--tj-font-note); color: var(--tj-text-secondary); }
.calendar-countdown { text-align: right; flex-shrink: 0; max-width: 38%; }
.calendar-countdown-text { font-size: var(--tj-font-body); font-weight: 700; color: var(--ion-color-primary); }
.calendar-countdown-sub { font-size: 11px; color: var(--tj-text-muted); margin-top: 2px; }
.calendar-row {
  display: flex; justify-content: space-between; gap: 10px;
  font-size: var(--tj-font-note); color: var(--tj-text-secondary);
  padding-top: 8px; margin-top: 8px;
  border-top: 1px solid var(--tj-border-subtle);
}
.calendar-row-meta { color: var(--tj-text-muted); font-size: var(--tj-font-note); }
</style>
