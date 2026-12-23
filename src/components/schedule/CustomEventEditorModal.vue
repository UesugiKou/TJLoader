<template>
  <ion-modal
    :is-open="isOpen"
    @didDismiss="emit('dismiss')"
    :breakpoints="[0, 0.92, 1]"
    :initial-breakpoint="0.92"
    class="custom-event-modal"
  >
    <ion-header>
      <ion-toolbar color="primary">
        <ion-buttons slot="start">
          <ion-button @click="emit('dismiss')">
            <ion-icon slot="icon-only" :icon="closeOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
        <ion-title>{{ draft.id && existing ? '编辑日程' : '添加日程' }}</ion-title>
        <ion-buttons slot="end">
          <ion-button @click="handleSave" :disabled="!draft.title.trim()">保存</ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      <ion-list lines="full">
        <ion-item>
          <ion-label position="stacked">标题</ion-label>
          <ion-input v-model="draft.title" placeholder="如：组会" />
        </ion-item>
        <ion-item>
          <ion-label position="stacked">地点</ion-label>
          <ion-input v-model="draft.location" placeholder="可选" />
        </ion-item>
        <ion-item>
          <ion-label position="stacked">备注</ion-label>
          <ion-textarea v-model="draft.note" :rows="2" placeholder="可选" />
        </ion-item>
        <ion-item>
          <ion-label>时间方式</ion-label>
          <ion-segment :value="draft.mode" @ionChange="draft.mode = ($event.detail.value as 'section' | 'time')">
            <ion-segment-button value="section"><ion-label>节次</ion-label></ion-segment-button>
            <ion-segment-button value="time"><ion-label>时间</ion-label></ion-segment-button>
          </ion-segment>
        </ion-item>
        <ion-item v-if="draft.mode === 'section'">
          <ion-label>节次</ion-label>
          <ion-select v-model="draft.startSection" interface="popover" aria-label="开始节次">
            <ion-select-option v-for="s in 11" :key="s" :value="s">第 {{ s }} 节</ion-select-option>
          </ion-select>
          <span class="range-sep">至</span>
          <ion-select v-model="draft.endSection" interface="popover" aria-label="结束节次">
            <ion-select-option v-for="s in 11" :key="s" :value="s">第 {{ s }} 节</ion-select-option>
          </ion-select>
        </ion-item>
        <ion-item v-else>
          <ion-label>起止时间</ion-label>
          <ion-input v-model="draft.startTime" type="time" aria-label="开始时间" />
          <span class="range-sep">至</span>
          <ion-input v-model="draft.endTime" type="time" aria-label="结束时间" />
        </ion-item>
        <ion-item>
          <ion-label position="stacked">开始日期</ion-label>
          <ion-input v-model="draft.startDate" type="date" />
        </ion-item>
        <ion-item>
          <ion-label>重复</ion-label>
          <ion-select v-model="draft.repeat" interface="popover">
            <ion-select-option value="none">不重复</ion-select-option>
            <ion-select-option value="daily">每天</ion-select-option>
            <ion-select-option value="weekly">每周</ion-select-option>
            <ion-select-option value="custom">自定义间隔</ion-select-option>
          </ion-select>
        </ion-item>
        <ion-item v-if="draft.repeat === 'custom' || draft.repeat === 'weekly'">
          <ion-label>{{ draft.repeat === 'weekly' ? '每几周' : '每几天' }}</ion-label>
          <ion-input v-model.number="draft.interval" type="number" min="1" max="30" />
        </ion-item>
        <ion-item v-if="draft.repeat === 'weekly'">
          <ion-label position="stacked">星期</ion-label>
          <div class="weekday-row">
            <button
              v-for="d in 7"
              :key="d"
              type="button"
              class="weekday-chip"
              :class="{ active: draft.weekdays.includes(d) }"
              :aria-pressed="draft.weekdays.includes(d)"
              @click="toggleWeekday(d)"
            >
              {{ '一二三四五六日'[d - 1] }}
            </button>
          </div>
        </ion-item>
        <ion-item>
          <ion-label>单双周</ion-label>
          <ion-select v-model="draft.parity" interface="popover">
            <ion-select-option value="all">不限</ion-select-option>
            <ion-select-option value="odd">单周</ion-select-option>
            <ion-select-option value="even">双周</ion-select-option>
          </ion-select>
        </ion-item>
        <ion-item>
          <ion-label position="stacked">结束日期（可选）</ion-label>
          <ion-input v-model="endDateText" type="date" />
        </ion-item>
        <ion-item>
          <ion-label>提醒</ion-label>
          <ion-select v-model="remindText" interface="popover">
            <ion-select-option value="none">不提醒</ion-select-option>
            <ion-select-option value="0">开始时</ion-select-option>
            <ion-select-option value="10">提前 10 分钟</ion-select-option>
            <ion-select-option value="30">提前 30 分钟</ion-select-option>
            <ion-select-option value="60">提前 1 小时</ion-select-option>
            <ion-select-option value="1440">提前 1 天</ion-select-option>
          </ion-select>
        </ion-item>
      </ion-list>
      <ion-button
        v-if="existing"
        expand="block"
        color="danger"
        fill="outline"
        class="delete-btn"
        @click="emit('delete', draft.id)"
      >
        删除日程
      </ion-button>
    </ion-content>
  </ion-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  IonModal, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon,
  IonContent, IonList, IonItem, IonLabel, IonInput, IonTextarea, IonSegment,
  IonSegmentButton, IonSelect, IonSelectOption,
} from '@ionic/vue';
import { closeOutline } from 'ionicons/icons';
import { newCustomEvent, type CustomScheduleEvent } from '@/services/customEvents';

const props = defineProps<{ isOpen: boolean; event: CustomScheduleEvent | null }>();
const emit = defineEmits<{
  (e: 'dismiss'): void;
  (e: 'save', event: CustomScheduleEvent): void;
  (e: 'delete', id: string): void;
}>();

const draft = ref<CustomScheduleEvent>(newCustomEvent());
const existing = computed(() => !!props.event);
const endDateText = computed({
  get: () => draft.value.endDate ?? '',
  set: (v: string) => (draft.value.endDate = v || null),
});
const remindText = computed({
  get: () => (draft.value.remindMinutes === null ? 'none' : String(draft.value.remindMinutes)),
  set: (v: string) => (draft.value.remindMinutes = v === 'none' ? null : Number(v)),
});

watch(
  () => props.isOpen,
  (open) => {
    if (open) draft.value = props.event ? { ...props.event, weekdays: [...props.event.weekdays] } : newCustomEvent();
  }
);

const toggleWeekday = (d: number) => {
  const list = draft.value.weekdays;
  draft.value.weekdays = list.includes(d) ? list.filter((x) => x !== d) : [...list, d].sort();
};

const handleSave = () => {
  const e = { ...draft.value, title: draft.value.title.trim() };
  if (!e.title) return;
  if (e.mode === 'section' && e.endSection < e.startSection) e.endSection = e.startSection;
  if (e.repeat === 'weekly' && !e.weekdays.length) e.weekdays = [1];
  e.interval = Math.max(1, Math.floor(e.interval) || 1);
  emit('save', e);
};
</script>

<style scoped>
.range-sep { margin: 0 6px; color: var(--ion-color-medium); }
.weekday-row { display: flex; gap: 6px; padding: 8px 0; }
.weekday-chip {
  width: 36px; height: 36px; border-radius: 50%;
  border: 1px solid var(--ion-color-medium);
  background: transparent; color: inherit; cursor: pointer;
}
.weekday-chip.active {
  background: var(--ion-color-primary); color: #fff; border-color: var(--ion-color-primary);
}
.delete-btn { margin-top: 16px; }
</style>
