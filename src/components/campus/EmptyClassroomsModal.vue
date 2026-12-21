<template>
  <ion-modal :is-open="isOpen" @didDismiss="handleDismiss" class="classrooms-modal">
    <ion-header>
      <ion-toolbar color="primary">
        <ion-buttons slot="start">
          <ion-button @click="handleDismiss">
            <ion-icon slot="icon-only" :icon="closeOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
        <ion-title>教室使用情况 / 自习室</ion-title>
        <ion-buttons slot="end">
          <ion-button @click="handleRefresh" :disabled="campusStore.isLoadingClassrooms">
            <ion-icon slot="icon-only" :icon="refreshOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true">
      <!-- 筛选区：紧凑排布，可折叠；全部筛选共用同一选中样式 -->
      <div v-show="filtersOpen" class="filters">
        <div class="filter-row">
          <span class="filter-label">校区</span>
          <div class="chip-scroll" v-chip-scroll>
            <button
              v-for="campusOpt in campusStore.availableCampuses"
              :key="campusOpt"
              type="button"
              class="f-chip"
              :class="{ active: campusStore.selectedCampus === campusOpt }"
              :aria-pressed="campusStore.selectedCampus === campusOpt"
              @click="onCampusChange(campusOpt)"
            >
              {{ campusOpt === 'all' ? '全部校区' : campusOpt }}
            </button>
          </div>
        </div>

        <div class="filter-row">
          <span class="filter-label">教学楼</span>
          <div class="chip-scroll" v-chip-scroll>
            <button
              type="button"
              class="f-chip"
              :class="{ active: campusStore.selectedBuilding === 'all' }"
              :aria-pressed="campusStore.selectedBuilding === 'all'"
              @click="selectBuilding('all')"
            >
              全部
            </button>
            <button
              v-for="opt in buildingOptions"
              :key="opt.value"
              type="button"
              class="f-chip"
              :class="{ active: campusStore.selectedBuilding === opt.value }"
              :aria-pressed="campusStore.selectedBuilding === opt.value"
              @click="selectBuilding(opt.value)"
            >
              {{ favoriteBuildings.includes(opt.value) ? '★ ' : '' }}{{ opt.label }}
            </button>
            <button
              v-if="campusStore.selectedBuilding !== 'all'"
              type="button"
              class="f-chip"
              :aria-pressed="favoriteBuildings.includes(campusStore.selectedBuilding)"
              @click="toggleFavorite"
            >
              {{ favoriteBuildings.includes(campusStore.selectedBuilding) ? '★ 已收藏' : '☆ 收藏此楼' }}
            </button>
          </div>
        </div>

        <div class="filter-row">
          <span class="filter-label">周次</span>
          <ion-select
            interface="popover"
            :value="campusStore.selectedWeek"
            placeholder="全部周次"
            @ionChange="onWeekChange($event)"
            class="week-select"
          >
            <ion-select-option value="all">全部周次</ion-select-option>
            <ion-select-option v-for="w in weekOptions" :key="w" :value="w">
              第 {{ w }} 周
            </ion-select-option>
          </ion-select>
        </div>

        <div class="filter-row">
          <span class="filter-label">星期</span>
          <div class="chip-wrap">
            <button
              type="button"
              class="f-chip"
              :class="{ active: campusStore.selectedWeekday === 'all' }"
              :aria-pressed="campusStore.selectedWeekday === 'all'"
              @click="selectWeekday('all')"
            >
              全部
            </button>
            <button
              v-for="d in 7"
              :key="d"
              type="button"
              class="f-chip f-chip-day"
              :class="{ active: campusStore.selectedWeekday === d }"
              :aria-pressed="campusStore.selectedWeekday === d"
              :aria-label="`周${'一二三四五六日'[d - 1]}`"
              @click="selectWeekday(d)"
            >
              {{ '一二三四五六日'[d - 1] }}
            </button>
          </div>
        </div>

        <div class="filter-row">
          <span class="filter-label">节次</span>
          <div class="chip-grid">
            <button
              type="button"
              class="f-chip f-chip-sec"
              :class="{ active: campusStore.selectedSections.length === 0 }"
              :aria-pressed="campusStore.selectedSections.length === 0"
              @click="clearSections"
            >
              全部
            </button>
            <button
              v-for="sec in 11"
              :key="sec"
              type="button"
              class="f-chip f-chip-sec"
              :class="{ active: campusStore.selectedSections.includes(sec) }"
              :aria-pressed="campusStore.selectedSections.includes(sec)"
              :aria-label="`第 ${sec} 节`"
              @click="toggleSection(sec)"
            >
              {{ sec }}
            </button>
          </div>
        </div>
        <div class="filter-row filter-row-hint">
          <span class="filter-label"></span>
          <span class="filter-hint">多选时仅显示均空闲教室</span>
        </div>
      </div>

      <!-- 计数 + 图例 + 折叠开关：单行不折 -->
      <div class="summary-bar">
        <span class="summary-count">
          筛选结果 <strong>{{ campusStore.filteredClassrooms.length }}</strong> 间<template v-if="pageTotal"> · 共 {{ pageTotal }} 间</template>
        </span>
        <span class="legend">
          <span class="legend-dot occupied"></span>占用
          <span class="legend-dot free"></span>空闲
        </span>
        <button type="button" class="collapse-btn" @click="filtersOpen = !filtersOpen">
          {{ filtersOpen ? '收起筛选' : '展开筛选' }}
          <ion-icon :icon="filtersOpen ? chevronUpOutline : chevronDownOutline"></ion-icon>
        </button>
      </div>

      <!-- 教室卡片列表 -->
      <div v-if="campusStore.filteredClassrooms.length === 0" class="empty-state">
        <ion-icon :icon="schoolOutline" class="empty-icon"></ion-icon>
        <p v-if="campusStore.classroomsError">教室数据同步失败：{{ campusStore.classroomsError }}</p>
        <p v-else>当前筛选条件下暂无教室数据</p>
      </div>

      <ion-list lines="none" class="classroom-list" v-else>
        <ion-card
          v-for="room in campusStore.filteredClassrooms"
          :key="room.id || `${room.campus}-${room.building}-${room.roomName}`"
          class="room-card"
        >
          <ion-card-header>
            <div class="room-header-row">
              <div class="room-heading">
                <ion-card-title class="room-title">{{ room.building }} {{ room.roomName }}</ion-card-title>
                <ion-card-subtitle>
                  {{ effectiveCampus(room.campus, room.building) }}
                  <template v-if="room.week"> · 第 {{ room.week }} 周</template>
                  <template v-if="room.weekdays && room.weekdays.length > 0"> · 周{{ formatWeekdays(room.weekdays) }}</template>
                  <template v-if="room.capacity"> · 容量 {{ room.capacity }} 人</template>
                </ion-card-subtitle>
              </div>
              <ion-badge :color="room.isAvailable ? 'success' : 'medium'" class="room-badge">
                {{ room.isAvailable ? '有空闲时段' : '全部占用' }}
              </ion-badge>
            </div>
          </ion-card-header>

          <ion-card-content>
            <!-- 1–11 节次带：占用橙、空闲绿、未知灰；按上午/下午/晚上分组留缝 -->
            <div class="section-band" role="img" :aria-label="sectionBandLabel(room)">
              <template v-for="group in sectionGroups" :key="group[0]">
                <div class="section-group">
                  <span
                    v-for="sec in group"
                    :key="sec"
                    class="section-cell"
                    :class="[sectionState(room, sec), { picked: campusStore.selectedSections.includes(sec) }]"
                  >
                    {{ sec }}
                  </span>
                </div>
              </template>
            </div>
          </ion-card-content>
        </ion-card>
      </ion-list>
    </ion-content>
  </ion-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  IonModal,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonIcon,
  IonContent,
  IonList,
  IonCard,
  IonCardHeader,
  IonCardTitle,
  IonCardSubtitle,
  IonCardContent,
  IonBadge,
  IonSelect,
  IonSelectOption,
} from '@ionic/vue';
import {
  chevronDownOutline,
  chevronUpOutline,
  closeOutline,
  refreshOutline,
  schoolOutline,
} from 'ionicons/icons';
import { useCampusServiceStore } from '@/stores/campusService';
import { useScheduleStore } from '@/stores/schedule';
import { currentWeekNumber } from '@/utils/nextClass';
import { sortBuildingsByCampus, effectiveCampus } from '@/utils/classroomFilter';
import { NativeService, ImpactStyle } from '@/services/native';
import type { EmptyClassroom } from '@/types/campus';
import {
  getFavoriteBuildings,
  toggleFavoriteBuilding,
  sortFavoritesFirst,
} from '@/services/favorites';

const props = defineProps<{
  isOpen: boolean;
}>();

const emit = defineEmits<{
  (e: 'dismiss'): void;
}>();

const campusStore = useCampusServiceStore();
const scheduleStore = useScheduleStore();
const filtersOpen = ref(true);
const favoriteBuildings = ref<string[]>([]);
void getFavoriteBuildings().then((list) => (favoriteBuildings.value = list));
const toggleFavorite = async () => {
  const building = campusStore.selectedBuilding;
  if (!building || building === 'all') return;
  favoriteBuildings.value = await toggleFavoriteBuilding(building);
};

const pageTotal = computed(
  () => campusStore.classrooms.find((c) => typeof c.pageTotal === 'number')?.pageTotal
);

/** 周次选项：1–18 周与数据中实际周次的并集（服务端按单周查询，切周重拉）。 */
const weekOptions = computed(() => {
  const weeks = new Set<number>([
    ...Array.from({ length: 18 }, (_, i) => i + 1),
    ...campusStore.availableWeeks,
  ]);
  return Array.from(weeks).sort((a, b) => a - b);
});

/**
 * 教学楼选项：完整楼名（不再被 flex 压缩截断）。
 * “全部校区”下同名楼跨校区时，标签附校区简称以便区分；筛选值仍为楼名，语义不变。
 * 其他/其它楼归「其他校区」，有效校区单一，不再带跨校区后缀。
 */
const buildingOptions = computed(() => {
  const campusByBuilding = new Map<string, Set<string>>();
  for (const room of campusStore.classrooms) {
    if (!room.building) continue;
    const campus = effectiveCampus(room.campus, room.building);
    if (campusStore.selectedCampus !== 'all' && campus !== campusStore.selectedCampus) continue;
    const set = campusByBuilding.get(room.building) ?? new Set<string>();
    set.add(campus);
    campusByBuilding.set(room.building, set);
  }
  return sortFavoritesFirst(
    sortBuildingsByCampus(
      Array.from(campusByBuilding, ([building, campuses]) => ({ building, campuses }))
    ),
    favoriteBuildings.value,
    (x) => x.building,
  ).map(({ building, campuses }) => ({
      value: building,
      label:
        campusStore.selectedCampus === 'all' && campuses.size > 1
          ? `${building} · ${Array.from(campuses).map((c) => c.replace(/校区$/, '')).join('/')}`
          : building,
    }));
});

/** 节次带分组：上午 1–4 / 下午 5–8 / 晚上 9–11。 */
const sectionGroups: number[][] = [
  [1, 2, 3, 4],
  [5, 6, 7, 8],
  [9, 10, 11],
];

const sectionState = (room: EmptyClassroom, sec: number): 'occupied' | 'free' | 'unknown' => {
  if (room.highlightedSections?.includes(sec)) return 'occupied';
  if (room.availableSections.includes(sec)) return 'free';
  return 'unknown';
};

const sectionBandLabel = (room: EmptyClassroom): string => {
  const occupied = room.highlightedSections ?? [];
  const free = room.availableSections;
  return `占用节次 ${occupied.length ? occupied.join('、') : '无'}；空闲节次 ${free.length ? free.join('、') : '无'}`;
};

// 打开即按当前教学周 + 今天查询（termStartDate 推算，学期外钳制到首/末周），可再改选。
watch(
  () => props.isOpen,
  async (open) => {
    if (!open) return;
    const week = Math.min(
      Math.max(currentWeekNumber(scheduleStore.termStartDate, new Date()), 1),
      scheduleStore.totalWeeks
    );
    campusStore.setWeekFilter(week);
    // 星期默认今天（周日=7），仍可改选
    const today = new Date().getDay();
    campusStore.setWeekdayFilter(today === 0 ? 7 : today);
    await campusStore.loadClassrooms(true, week);
  },
  { immediate: true }
);

const formatWeekdays = (days: number[]): string => {
  const names = ['', '一', '二', '三', '四', '五', '六', '日'];
  return days.map((d) => names[d] || String(d)).join('、');
};

const handleDismiss = () => {
  emit('dismiss');
};

const handleRefresh = async () => {
  await NativeService.impact(ImpactStyle.Light);
  await campusStore.loadClassrooms(true);
};

const onCampusChange = (campus: string) => {
  NativeService.selectionChanged();
  campusStore.setCampusFilter(campus);
};

const selectBuilding = (bld: string) => {
  NativeService.selectionChanged();
  campusStore.setBuildingFilter(bld);
};

const onWeekChange = async (ev: CustomEvent) => {
  NativeService.selectionChanged();
  const v = ev.detail.value;
  const week = v === 'all' ? 'all' : Number(v);
  campusStore.setWeekFilter(week);
  // 服务端按单周查询：切周即按该周重拉（“全部周次”拉当前周）。
  await campusStore.loadClassrooms(true, week === 'all' ? undefined : week);
};

const selectWeekday = (day: number | 'all') => {
  NativeService.selectionChanged();
  campusStore.setWeekdayFilter(day);
};

const toggleSection = (sec: number) => {
  NativeService.selectionChanged();
  campusStore.toggleSectionFilter(sec);
};

const clearSections = () => {
  NativeService.selectionChanged();
  campusStore.clearSectionFilter();
};
</script>

<style scoped>
/* ---------- 筛选区 ---------- */
.filters {
  padding: 8px 12px 6px;
  background: var(--tj-surface-card);
  border-bottom: 1px solid var(--tj-border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.filter-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
}

.filter-label {
  flex: 0 0 38px;
  font-size: 12px;
  color: var(--tj-text-muted);
  white-space: nowrap;
}

.filter-row-hint {
  min-height: 0;
  margin-top: -2px;
}

.filter-hint {
  font-size: 11px;
  color: var(--tj-text-muted);
  white-space: nowrap;
}

/* 横向滚动行：chip 不收缩、完整显示，不露滚动条 */
.chip-scroll {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  padding: 1px;
}

.chip-scroll::-webkit-scrollbar {
  display: none;
}

.chip-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* 节次：12 格等分一行，不折行 */
.chip-grid {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(12, 1fr);
  gap: 4px;
  min-width: 0;
}

/* 统一 chip：未选描边、选中浅蓝底蓝字（校区/教学楼/星期/节次一致） */
.f-chip {
  flex: 0 0 auto;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--tj-border-subtle);
  border-radius: 999px;
  background: var(--tj-surface-card);
  color: var(--tj-text-secondary);
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.f-chip.active {
  background: var(--tj-primary-soft-bg);
  border-color: transparent;
  color: var(--tj-primary-soft-text);
  font-weight: 600;
}

.f-chip-day {
  padding: 0;
  width: 32px;
}

.f-chip-sec {
  padding: 0;
  min-width: 0;
  font-size: 12px;
}

.week-select {
  height: 28px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--tj-border-subtle);
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  color: var(--tj-primary-soft-text);
  --padding-start: 0;
  --padding-end: 0;
}

/* ---------- 计数行 ---------- */
.summary-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  font-size: 13px;
  color: var(--tj-text-secondary);
  white-space: nowrap;
}

.summary-count {
  flex-shrink: 0;
}

.summary-count strong {
  color: var(--tj-primary-soft-text);
}

.legend {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--tj-text-muted);
  flex-shrink: 0;
}

.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  margin-left: 4px;
}

.legend-dot:first-child {
  margin-left: 0;
}

.legend-dot.occupied {
  background: var(--ion-color-warning);
}

.legend-dot.free {
  background: var(--ion-color-success);
}

.collapse-btn {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 0 2px 6px;
  border: none;
  background: none;
  font-size: 12px;
  color: var(--tj-primary-soft-text);
  white-space: nowrap;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

/* ---------- 卡片 ---------- */
.classroom-list {
  padding: 2px 0 8px;
  background: transparent;
}

.room-card {
  margin: 6px 12px 10px;
  border-radius: 12px;
  box-shadow: var(--tj-shadow-card);
}

.room-card ion-card-header {
  padding: 12px 14px 4px;
}

.room-card ion-card-content {
  padding: 6px 14px 12px;
}

.room-header-row {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}

.room-heading {
  min-width: 0;
}

.room-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--tj-text-primary);
}

.room-badge {
  flex-shrink: 0;
  margin-top: 2px;
}

/* ---------- 节次带 ---------- */
.section-band {
  display: flex;
  gap: 10px;
}

.section-group {
  display: flex;
  gap: 3px;
  flex: 4;
}

.section-group:last-child {
  flex: 3;
}

.section-cell {
  flex: 1;
  min-width: 0;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 600;
  color: #ffffff;
}

.section-cell.occupied {
  background: var(--ion-color-warning);
  color: var(--ion-color-warning-contrast);
}

.section-cell.free {
  background: var(--ion-color-success);
  color: var(--ion-color-success-contrast);
}

.section-cell.unknown {
  background: var(--tj-surface-subtle);
  color: var(--tj-text-muted);
}

/* 已选节次在卡片上描边呼应筛选 */
.section-cell.picked {
  box-shadow: inset 0 0 0 2px var(--tj-primary-soft-text);
}

.empty-state {
  text-align: center;
  padding: 60px 20px;
  color: var(--tj-text-muted);
}

.empty-icon {
  font-size: 54px;
  color: var(--tj-text-muted);
  margin-bottom: 12px;
}
</style>
