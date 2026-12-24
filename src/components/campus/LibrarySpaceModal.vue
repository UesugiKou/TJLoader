<template>
  <ion-modal :is-open="isOpen" @didDismiss="handleDismiss" class="library-space-modal">
    <ion-header>
      <ion-toolbar color="primary">
        <ion-buttons slot="start">
          <ion-button @click="handleDismiss">
            <ion-icon slot="icon-only" :icon="closeOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
        <ion-title>图书馆空间预约</ion-title>
        <ion-buttons slot="end">
          <ion-button @click="reload" :disabled="loading">
            <ion-icon slot="icon-only" :icon="refreshOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
      <ion-toolbar>
        <ion-segment :value="segment" @ionChange="onSegmentChange">
          <ion-segment-button value="seat">
            <ion-label>座位预约</ion-label>
          </ion-segment-button>
          <ion-segment-button value="book">
            <ion-label>研习室预约</ion-label>
          </ion-segment-button>
          <ion-segment-button value="mine">
            <ion-label>我的预约</ion-label>
          </ion-segment-button>
        </ion-segment>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true">
      <div v-if="loading" class="state-box">
        <ion-spinner name="crescent"></ion-spinner>
        <p>正在连接图书馆空间预约系统…</p>
      </div>

      <div v-else-if="error" class="state-box">
        <p class="error-text">{{ error }}</p>
        <p class="hint">仅校内网络可用，请关闭代理或直连 space.tongji.edu.cn 后重试。</p>
        <ion-button size="small" fill="outline" @click="reload">重试连接</ion-button>
        <ion-button size="small" fill="clear" @click="openExternal">打开网页版预约</ion-button>
      </div>

      <!-- 我的预约 -->
      <template v-else-if="segment === 'mine'">
        <ion-list v-if="myBookings.length" :inset="true">
          <ion-item v-for="b in myBookings" :key="`${b.kind}-${b.id}`">
            <ion-label class="ion-text-wrap">
              <h3>{{ b.name }}</h3>
              <p>{{ b.beginText }}<span v-if="b.endText"> - {{ b.endText }}</span></p>
              <p>{{ b.statusName }}</p>
            </ion-label>
            <ion-button
              v-if="canCancel(b)"
              slot="end"
              size="small"
              fill="outline"
              color="danger"
              @click="confirmCancel(b)"
            >
              取消
            </ion-button>
          </ion-item>
        </ion-list>
        <div v-else class="state-box"><p>暂无预约记录</p></div>
      </template>

      <!-- 座位预约 -->
      <template v-else-if="segment === 'seat'">
        <div class="filter-row">
          <span class="filter-label">馆舍</span>
          <div class="chip-scroll" v-chip-scroll>
            <button
              v-for="p in seatPremises"
              :key="p.id"
              type="button"
              class="f-chip"
              :class="{ active: seatPremisesId === p.id }"
              @click="selectSeatPremises(p)"
            >
              {{ p.name }}（空余 {{ p.free }}/{{ p.total }}）
            </button>
          </div>
        </div>

        <div class="filter-row" v-if="seatFloors.length">
          <span class="filter-label">楼层</span>
          <div class="chip-scroll" v-chip-scroll>
            <button
              v-for="f in seatFloors"
              :key="f.id"
              type="button"
              class="f-chip"
              :class="{ active: seatFloorId === f.id }"
              @click="selectSeatFloor(f)"
            >
              {{ f.name }}（{{ f.free }}）
            </button>
          </div>
        </div>

        <div class="filter-row" v-if="seatAreas.length">
          <span class="filter-label">区域</span>
          <div class="chip-scroll" v-chip-scroll>
            <button
              v-for="a in seatAreas"
              :key="a.id"
              type="button"
              class="f-chip"
              :class="{ active: seatAreaId === a.id }"
              @click="selectSeatArea(a)"
            >
              {{ pinnedAreas.includes(a.id) ? '★ ' : '' }}{{ a.name }}（{{ a.free }}/{{ a.total }}）
            </button>
            <button
              v-if="seatAreaId"
              type="button"
              class="f-chip"
              :aria-pressed="pinnedAreas.includes(seatAreaId)"
              @click="togglePinnedArea"
            >
              {{ pinnedAreas.includes(seatAreaId) ? '★ 已置顶' : '☆ 置顶此区域' }}
            </button>
          </div>
        </div>
        <div v-else class="state-box"><p>该楼层暂无可预约座位区域</p></div>

        <template v-if="seatAreaId">
          <div class="filter-row" v-if="seatSegments.length">
            <span class="filter-label">时段</span>
            <div class="chip-scroll" v-chip-scroll>
              <button
                v-for="s in seatSegments"
                :key="s.id"
                type="button"
                class="f-chip"
                :class="{ active: seatSegmentId === s.id }"
                @click="selectSeatSegment(s)"
              >
                {{ s.day.slice(5) }} {{ s.start }}-{{ s.end }}
              </button>
            </div>
          </div>
          <div v-else-if="!seatLoading" class="state-box"><p>该区域暂无可约时段</p></div>

          <div v-if="seatLoading" class="state-box">
            <ion-spinner name="crescent"></ion-spinner>
            <p>正在加载座位…</p>
          </div>
          <template v-else-if="seats.length">
            <ion-list-header>
              <ion-label>座位（空余 {{ seats.filter((s) => s.free).length }}/{{ seats.length }}）</ion-label>
            </ion-list-header>
            <div class="filter-row" v-if="seatMapAvailable">
              <div class="chip-scroll" v-chip-scroll>
                <button type="button" class="f-chip" :class="{ active: seatView === 'map' }" @click="seatView = 'map'">平面图</button>
                <button type="button" class="f-chip" :class="{ active: seatView === 'list' }" @click="seatView = 'list'">列表</button>
              </div>
            </div>
            <div v-if="seatView === 'map' && seatMapAvailable" class="seat-map-wrap">
            <div
              ref="seatMapScroll"
              class="seat-map-scroll"
              :style="{ aspectRatio: seatMapAspect }"
              @pointerdown="onSeatMapPointerDown"
              @pointermove="onSeatMapPointerMove"
              @pointerup="onSeatMapPointerEnd"
              @pointercancel="onSeatMapPointerEnd"
              @click.capture="onSeatMapClickCapture"
            >
              <div
                class="seat-map"
                :style="{ transform: `translate(${seatPan.x}px, ${seatPan.y}px) scale(${seatZoom})` }"
              >
                <img :src="seatMapImages!.free" class="seat-map-bg" alt="" @load="onSeatMapImageLoad" />
                <button
                  v-for="s in mappedSeats"
                  :key="s.id"
                  type="button"
                  class="seat-map-item"
                  :class="{ active: seatId === s.id }"
                  :disabled="!s.free"
                  :aria-label="s.name"
                  :style="seatMapStyle(s)"
                  @click="seatId = s.id"
                ></button>
              </div>
            </div>
            <div class="seat-zoom-slider" aria-label="缩放">
              <span>+</span>
              <input :value="seatZoom" type="range" min="1" max="4" step="0.1" aria-label="平面图缩放" @input="onSeatZoomSlider" />
              <span>−</span>
            </div>
            </div>
            <p v-if="seatView === 'map' && seatMapAvailable" class="hint seat-map-hint">
              已选：{{ seats.find((s) => s.id === seatId)?.name || '-' }}
            </p>
            <div v-else class="seat-grid">
              <button
                v-for="s in seats"
                :key="s.id"
                type="button"
                class="seat-btn"
                :class="{ active: seatId === s.id, taken: !s.free }"
                :disabled="!s.free"
                @click="seatId = s.id"
              >
                {{ s.name }}
              </button>
            </div>
            <div class="submit-box">
              <ion-button expand="block" :disabled="submitting || !seatId" @click="submitSeat">
                {{ submitting ? '提交中…' : '提交座位预约' }}
              </ion-button>
              <p class="hint">仅校内网络可用，请勿使用代理。</p>
            </div>
          </template>
        </template>
      </template>

      <!-- 研习室预约 -->
      <template v-else>
        <div class="filter-row">
          <span class="filter-label">校区</span>
          <div class="chip-scroll" v-chip-scroll>
            <button
              v-for="c in campuses"
              :key="c.id"
              type="button"
              class="f-chip"
              :class="{ active: campusId === c.id }"
              @click="selectCampus(c)"
            >
              {{ c.name }}
            </button>
          </div>
        </div>

        <div class="filter-row" v-if="floors.length">
          <span class="filter-label">楼层</span>
          <div class="chip-scroll" v-chip-scroll>
            <button
              v-for="f in floors"
              :key="f.id"
              type="button"
              class="f-chip"
              :class="{ active: floorId === f.id }"
              @click="selectFloor(f)"
            >
              {{ f.name }}
            </button>
          </div>
        </div>

        <div class="filter-row" v-if="dates.length">
          <span class="filter-label">日期</span>
          <div class="chip-scroll" v-chip-scroll>
            <button
              v-for="d in dates"
              :key="d"
              type="button"
              class="f-chip"
              :class="{ active: day === d }"
              @click="selectDay(d)"
            >
              {{ d.slice(5) }}
            </button>
          </div>
        </div>

        <div class="room-grid" v-if="rooms.length">
          <button
            v-for="r in rooms"
            :key="r.id"
            type="button"
            class="room-btn"
            :class="{ active: roomId === r.id }"
            @click="selectRoom(r)"
          >
            {{ r.name }}
          </button>
        </div>
        <div v-else class="state-box"><p>该楼层暂无可预约研习室</p></div>

        <template v-if="roomId && dayInfo">
          <ion-list-header>
            <ion-label>时段（开放 {{ formatClock(dayInfo.openBegin) }}-{{ formatClock(dayInfo.openEnd) }}，单次 {{ dayInfo.minMinutes }}-{{ dayInfo.maxMinutes }} 分钟）</ion-label>
          </ion-list-header>
          <div class="slot-line">
            <span v-if="!dayInfo.occupied.length">当日暂无占用</span>
            <span v-else>已占用：{{ dayInfo.occupied.map((s) => `${formatClock(s.begin)}-${formatClock(s.end)}`).join('、') }}</span>
          </div>

          <ion-list :inset="true">
            <ion-item>
              <ion-label>开始</ion-label>
              <ion-select interface="popover" v-model="startClock" placeholder="选择开始时间">
                <ion-select-option v-for="t in timeOptions" :key="`s-${t}`" :value="t">{{ t }}</ion-select-option>
              </ion-select>
            </ion-item>
            <ion-item>
              <ion-label>结束</ion-label>
              <ion-select interface="popover" v-model="endClock" placeholder="选择结束时间">
                <ion-select-option v-for="t in timeOptions" :key="`e-${t}`" :value="t">{{ t }}</ion-select-option>
              </ion-select>
            </ion-item>
            <ion-item>
              <ion-label position="stacked">申请标题</ion-label>
              <ion-input v-model="title" placeholder="如：自习"></ion-input>
            </ion-item>
            <ion-item>
              <ion-label position="stacked">申请内容</ion-label>
              <ion-input v-model="content" placeholder="如：个人自习"></ion-input>
            </ion-item>
            <ion-item>
              <ion-label position="stacked">手机号</ion-label>
              <ion-input v-model="mobile" type="tel" placeholder="联系电话"></ion-input>
            </ion-item>
          </ion-list>

          <div class="submit-box">
            <ion-button expand="block" :disabled="submitting" @click="submit">
              {{ submitting ? '提交中…' : '提交预约' }}
            </ion-button>
            <p class="hint">仅校内网络可用，请勿使用代理。</p>
          </div>
        </template>
      </template>

      <ion-toast
        position-anchor="tj-tab-bar"
        :is-open="showToast"
        :message="toastMessage"
        :duration="3000"
        @didDismiss="showToast = false"
      ></ion-toast>
    </ion-content>
  </ion-modal>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import {
  IonModal,
  IonHeader,
  IonToolbar,
  IonButtons,
  IonButton,
  IonIcon,
  IonTitle,
  IonSegment,
  IonSegmentButton,
  IonLabel,
  IonContent,
  IonSpinner,
  IonList,
  IonListHeader,
  IonItem,
  IonSelect,
  IonSelectOption,
  IonInput,
  IonToast,
  alertController,
} from '@ionic/vue';
import { closeOutline, refreshOutline } from 'ionicons/icons';
import {
  LibrarySpaceService,
  LIBRARY_SPACE_BASE_URL,
  formatClock,
  type SpaceTreeNode,
  type SeminarDayInfo,
  type MyBooking,
  type SeatPlace,
  type SeatSegment,
  type SeatItem,
  type SeatMapImages,
  seatMapImageFor,
} from '@/services/librarySpace';
import {
  getPinnedLibraryAreas,
  togglePinnedLibraryArea,
  sortFavoritesFirst,
} from '@/services/favorites';
import { openExternalUrl } from '@/services/externalBrowser';
import { clampSeatMapPan, zoomSeatMapAtPoint, type SeatMapPan } from '@/utils/seatMapZoom';
import { NativeService, ImpactStyle } from '@/services/native';

const props = defineProps<{ isOpen: boolean }>();
const emit = defineEmits<{ (e: 'dismiss'): void }>();

const segment = ref<'seat' | 'book' | 'mine'>('seat');
const loading = ref(false);
const submitting = ref(false);
const error = ref('');
const showToast = ref(false);
const toastMessage = ref('');

const tree = ref<SpaceTreeNode[]>([]);
const dates = ref<string[]>([]);
const campusId = ref('');
const floorId = ref('');
const roomId = ref('');
const roomTypeId = ref('');
const day = ref('');
const dayInfo = ref<SeminarDayInfo | null>(null);
const startClock = ref('');
const endClock = ref('');
const title = ref('自习');
const content = ref('个人自习');
const mobile = ref('');
const myBookings = ref<MyBooking[]>([]);

// 座位预约状态
const seatPremises = ref<SeatPlace[]>([]);
const seatStorey = ref<SeatPlace[]>([]);
const seatAreaAll = ref<SeatPlace[]>([]);
const seatPremisesId = ref('');
const seatFloorId = ref('');
const seatAreaId = ref('');
const seatSegments = ref<SeatSegment[]>([]);
const seatSegmentId = ref('');
const seats = ref<SeatItem[]>([]);
const seatId = ref('');
const seatLoading = ref(false);
const seatView = ref<'map' | 'list'>('map');
const seatZoom = ref(1);
const seatPan = ref<SeatMapPan>({ x: 0, y: 0 });
const seatMapImages = ref<SeatMapImages | null>(null);
// 视口宽高比固定为底图原始比例，缩放只做等比 transform，视口不随缩放变形。
const seatMapAspect = ref('3 / 2');
const mappedSeats = computed(() =>
  seats.value.filter((s) => s.x != null && s.y != null && s.w != null && s.h != null)
);
const seatMapAvailable = computed(() => !!seatMapImages.value && mappedSeats.value.length > 0);
const onSeatMapImageLoad = (e: Event) => {
  const img = e.target as HTMLImageElement;
  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    seatMapAspect.value = `${img.naturalWidth} / ${img.naturalHeight}`;
  }
};

// 平面图手势：双指捏合缩放（1–4 倍，与右侧滑块同步）、单指拖动平移；
// 拖动/捏合后抑制座位 click，避免误选。
const seatMapScroll = ref<HTMLElement | null>(null);
const seatPointers = new Map<number, { x: number; y: number }>();
let pinchStart: { dist: number; zoom: number; pan: SeatMapPan; mx: number; my: number } | null = null;
let panLast: { x: number; y: number } | null = null;
let seatGestureMoved = false;
let suppressSeatClick = false;

const seatViewportSize = () => {
  const el = seatMapScroll.value;
  return { w: el?.clientWidth ?? 0, h: el?.clientHeight ?? 0 };
};

const onSeatZoomSlider = (e: Event) => {
  const next = Number((e.target as HTMLInputElement).value);
  const { w, h } = seatViewportSize();
  const r = zoomSeatMapAtPoint(seatZoom.value, next, seatPan.value, w / 2, h / 2, w, h);
  seatZoom.value = r.zoom;
  seatPan.value = r.pan;
};

const onSeatMapPointerDown = (e: PointerEvent) => {
  seatPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  seatGestureMoved = false;
  if (seatPointers.size === 2) {
    const [a, b] = [...seatPointers.values()];
    const rect = seatMapScroll.value?.getBoundingClientRect();
    pinchStart = {
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      zoom: seatZoom.value,
      pan: { ...seatPan.value },
      mx: rect ? (a.x + b.x) / 2 - rect.left : 0,
      my: rect ? (a.y + b.y) / 2 - rect.top : 0,
    };
    panLast = null;
  } else if (seatPointers.size === 1) {
    panLast = { x: e.clientX, y: e.clientY };
  }
};

const onSeatMapPointerMove = (e: PointerEvent) => {
  if (!seatPointers.has(e.pointerId)) return;
  seatPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const el = seatMapScroll.value;
  if (!el) return;
  if (seatPointers.size === 2 && pinchStart && pinchStart.dist > 0) {
    const [a, b] = [...seatPointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const { w, h } = seatViewportSize();
    // 锚点取当前双指中点，起始平移/倍数取手势开始值，避免逐帧漂移。
    const rect = el.getBoundingClientRect();
    const mx = (a.x + b.x) / 2 - rect.left;
    const my = (a.y + b.y) / 2 - rect.top;
    const startPan = {
      x: pinchStart.pan.x + (mx - pinchStart.mx),
      y: pinchStart.pan.y + (my - pinchStart.my),
    };
    const r = zoomSeatMapAtPoint(
      pinchStart.zoom,
      (pinchStart.zoom * dist) / pinchStart.dist,
      startPan,
      mx,
      my,
      w,
      h,
    );
    if (Math.abs(r.zoom - seatZoom.value) > 0.001) seatGestureMoved = true;
    seatZoom.value = r.zoom;
    seatPan.value = r.pan;
  } else if (seatPointers.size === 1 && panLast) {
    const dx = e.clientX - panLast.x;
    const dy = e.clientY - panLast.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) seatGestureMoved = true;
    const { w, h } = seatViewportSize();
    seatPan.value = clampSeatMapPan(
      { x: seatPan.value.x + dx, y: seatPan.value.y + dy },
      seatZoom.value,
      w,
      h,
    );
    panLast = { x: e.clientX, y: e.clientY };
  }
};

const onSeatMapPointerEnd = (e: PointerEvent) => {
  seatPointers.delete(e.pointerId);
  if (seatPointers.size < 2) pinchStart = null;
  if (seatPointers.size === 0) {
    panLast = null;
    if (seatGestureMoved) {
      suppressSeatClick = true;
      setTimeout(() => { suppressSeatClick = false; }, 350);
    }
  } else if (seatPointers.size === 1) {
    const [p] = [...seatPointers.values()];
    panLast = { x: p.x, y: p.y };
  }
};

const onSeatMapClickCapture = (e: MouseEvent) => {
  if (suppressSeatClick) {
    e.preventDefault();
    e.stopPropagation();
    suppressSeatClick = false;
  }
};

const seatMapStyle = (s: SeatItem) => {
  // 全百分比定位 + 背景裁切，随父级 transform 等比缩放，不依赖像素测量。
  const x = s.x ?? 0;
  const y = s.y ?? 0;
  const w = s.w ?? 0;
  const h = s.h ?? 0;
  const img = seatMapImages.value ? seatMapImageFor(s, seatMapImages.value, seatId.value === s.id) : '';
  return {
    left: `${x}%`,
    top: `${y}%`,
    width: `${w}%`,
    height: `${h}%`,
    backgroundImage: img ? `url("${img}")` : '',
    backgroundPosition: `${w < 100 ? (x / (100 - w)) * 100 : 0}% ${h < 100 ? (y / (100 - h)) * 100 : 0}%`,
    backgroundSize: `${w > 0 ? 10000 / w : 100}% ${h > 0 ? 10000 / h : 100}%`,
  };
};

const seatFloors = computed(() =>
  seatStorey.value.filter((f) => f.parentId === seatPremisesId.value)
);
const pinnedAreas = ref<string[]>([]);
void getPinnedLibraryAreas().then((list) => (pinnedAreas.value = list));
const togglePinnedArea = async () => {
  if (!seatAreaId.value) return;
  pinnedAreas.value = await togglePinnedLibraryArea(seatAreaId.value);
};
const seatAreas = computed(() =>
  sortFavoritesFirst(
    seatAreaAll.value.filter((a) => a.parentId === seatFloorId.value),
    pinnedAreas.value,
    (a) => a.id,
  )
);

const campuses = computed(() => tree.value);
const floors = computed(
  () => campuses.value.find((c) => c.id === campusId.value)?.children ?? []
);
const rooms = computed(
  () => floors.value.find((f) => f.id === floorId.value)?.children ?? []
);

const timeOptions = computed(() => {
  if (!dayInfo.value) return [];
  const out: string[] = [];
  for (let t = dayInfo.value.openBegin; t <= dayInfo.value.openEnd; t += 30 * 60) {
    out.push(formatClock(t));
  }
  return out;
});

const toast = (msg: string) => {
  toastMessage.value = msg;
  showToast.value = true;
};

const handleDismiss = () => emit('dismiss');

const openExternal = async () => {
  await openExternalUrl(`${LIBRARY_SPACE_BASE_URL}/`);
};

const loadDayInfo = async () => {
  if (!roomId.value || !day.value) return;
  dayInfo.value = await LibrarySpaceService.fetchSeminarDay(roomId.value, campusId.value, day.value);
};

const loadSeats = async () => {
  const seg = seatSegments.value.find((s) => s.id === seatSegmentId.value);
  if (!seatAreaId.value || !seg) {
    seats.value = [];
    return;
  }
  seatLoading.value = true;
  try {
    const [list, images] = await Promise.all([
      LibrarySpaceService.fetchSeats(seatAreaId.value, seg),
      LibrarySpaceService.fetchSeatMap(seatAreaId.value),
    ]);
    seats.value = list;
    seatMapImages.value = images;
    seatZoom.value = 1;
    seatPan.value = { x: 0, y: 0 };
    if (!seats.value.some((s) => s.id === seatId.value && s.free)) seatId.value = '';
  } finally {
    seatLoading.value = false;
  }
};

const loadSeatSegments = async () => {
  seatSegments.value = [];
  seatSegmentId.value = '';
  seats.value = [];
  seatId.value = '';
  if (!seatAreaId.value) return;
  seatLoading.value = true;
  try {
    seatSegments.value = await LibrarySpaceService.fetchSeatSegments(seatAreaId.value);
    const first = seatSegments.value.find((s) => s.status === 1) ?? seatSegments.value[0];
    seatSegmentId.value = first?.id ?? '';
  } finally {
    seatLoading.value = false;
  }
  await loadSeats();
};

const applySeatQuickSelect = (
  data: Awaited<ReturnType<typeof LibrarySpaceService.fetchSeatQuickSelect>>,
  keepPremises = false
) => {
  if (!keepPremises || !seatPremises.value.length) seatPremises.value = data.premises;
  seatStorey.value = data.storey;
  seatAreaAll.value = data.area;
  const floor = seatFloors.value[0];
  seatFloorId.value = floor?.id ?? '';
  const area = seatAreas.value.find((a) => a.free > 0) ?? seatAreas.value[0];
  seatAreaId.value = area?.id ?? '';
};

const reloadSeat = async () => {
  const data = await LibrarySpaceService.fetchSeatQuickSelect();
  const jiading = data.premises.find((p) => p.name.includes('嘉定')) ?? data.premises[0];
  seatPremisesId.value = jiading?.id ?? '';
  if (jiading) {
    const scoped = await LibrarySpaceService.fetchSeatQuickSelect(jiading.id);
    seatPremises.value = data.premises;
    applySeatQuickSelect(scoped, true);
  } else {
    applySeatQuickSelect(data);
  }
  await loadSeatSegments();
};

const selectSeatPremises = async (p: SeatPlace) => {
  seatPremisesId.value = p.id;
  try {
    applySeatQuickSelect(await LibrarySpaceService.fetchSeatQuickSelect(p.id), true);
    await loadSeatSegments();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
};

const selectSeatFloor = (f: SeatPlace) => {
  seatFloorId.value = f.id;
  const area = seatAreas.value.find((a) => a.free > 0) ?? seatAreas.value[0];
  seatAreaId.value = area?.id ?? '';
  void loadSeatSegments().catch((e) => toast(String(e?.message ?? e)));
};

const selectSeatArea = (a: SeatPlace) => {
  seatAreaId.value = a.id;
  void loadSeatSegments().catch((e) => toast(String(e?.message ?? e)));
};

const selectSeatSegment = (s: SeatSegment) => {
  seatSegmentId.value = s.id;
  seatId.value = '';
  void loadSeats().catch((e) => toast(String(e?.message ?? e)));
};

const submitSeat = async () => {
  if (!seatId.value || !seatSegmentId.value) return toast('请选择空闲座位');
  submitting.value = true;
  try {
    await NativeService.impact(ImpactStyle.Light);
    toast(await LibrarySpaceService.bookSeat(seatId.value, seatSegmentId.value));
    segment.value = 'mine';
    await reload();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  } finally {
    submitting.value = false;
  }
};

const reload = async () => {
  loading.value = true;
  error.value = '';
  try {
    if (segment.value === 'mine') {
      myBookings.value = await LibrarySpaceService.fetchMyBookings();
    } else if (segment.value === 'seat') {
      await reloadSeat();
    } else {
      const [t, d] = await Promise.all([
        LibrarySpaceService.fetchSeminarTree(),
        LibrarySpaceService.fetchSeminarDates(),
      ]);
      tree.value = t;
      dates.value = d;
      if (!day.value && d.length) day.value = d[0];
      const jiading = t.find((c) => c.name.includes('嘉定')) ?? t[0];
      if (jiading && !campusId.value) selectCampus(jiading, false);
      await loadDayInfo();
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
};

const selectCampus = (c: SpaceTreeNode, reloadDay = true) => {
  campusId.value = c.id;
  const floor = c.children[0];
  floorId.value = floor?.id ?? '';
  const room = floor?.children[0];
  roomId.value = room?.id ?? '';
  roomTypeId.value = room?.typeId ?? '';
  if (reloadDay) void loadDayInfo().catch((e) => toast(String(e?.message ?? e)));
};

const selectFloor = (f: SpaceTreeNode) => {
  floorId.value = f.id;
  const room = f.children[0];
  roomId.value = room?.id ?? '';
  roomTypeId.value = room?.typeId ?? '';
  void loadDayInfo().catch((e) => toast(String(e?.message ?? e)));
};

const selectRoom = (r: SpaceTreeNode) => {
  roomId.value = r.id;
  roomTypeId.value = r.typeId ?? '';
  void loadDayInfo().catch((e) => toast(String(e?.message ?? e)));
};

const selectDay = (d: string) => {
  day.value = d;
  void loadDayInfo().catch((e) => toast(String(e?.message ?? e)));
};

const onSegmentChange = (event: CustomEvent) => {
  segment.value = event.detail.value as 'seat' | 'book' | 'mine';
  void reload();
};

const submit = async () => {
  if (!startClock.value || !endClock.value) return toast('请选择开始与结束时间');
  if (endClock.value <= startClock.value) return toast('结束时间须晚于开始时间');
  if (!title.value.trim() || !content.value.trim()) return toast('请填写申请标题与内容');
  if (!mobile.value.trim()) return toast('请填写手机号');
  submitting.value = true;
  try {
    await NativeService.impact(ImpactStyle.Light);
    const msg = await LibrarySpaceService.bookSeminar({
      roomId: roomId.value,
      day: day.value,
      startClock: startClock.value,
      endClock: endClock.value,
      title: title.value.trim(),
      content: content.value.trim(),
      mobile: mobile.value.trim(),
      single: roomTypeId.value === '2',
    });
    toast(msg);
    segment.value = 'mine';
    await reload();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  } finally {
    submitting.value = false;
  }
};

// 座位记录 status 1/2/9 可取消（官方前端同条件）；研习室保持原行为。
const canCancel = (b: MyBooking) =>
  b.kind === 'seminar' || (b.kind === 'seat' && ['1', '2', '9'].includes(b.status));

const confirmCancel = async (b: MyBooking) => {
  const alert = await alertController.create({
    header: '取消预约',
    message: `取消「${b.name}」的预约？`,
    buttons: [
      { text: '保留', role: 'cancel' },
      {
        text: '取消预约',
        role: 'destructive',
        handler: async () => {
          try {
            toast(
              b.kind === 'seat'
                ? await LibrarySpaceService.cancelSeat(b.id)
                : await LibrarySpaceService.cancelSeminar(b.id)
            );
            await reload();
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err));
          }
        },
      },
    ],
  });
  await alert.present();
};

watch(
  () => props.isOpen,
  (open) => {
    if (open) void reload();
  }
);
</script>

<style scoped>
.state-box {
  margin: 48px 24px;
  text-align: center;
  color: var(--tj-text-muted);
}
.error-text {
  color: var(--ion-color-danger);
  line-height: 1.6;
}
.filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px 0;
}
.filter-label {
  flex-shrink: 0;
  font-size: var(--tj-font-note);
  font-weight: 600;
  color: var(--tj-text-secondary);
}
.chip-scroll {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 4px;
}
.chip-scroll::-webkit-scrollbar {
  display: none;
}
.f-chip {
  flex-shrink: 0;
  border: 1px solid var(--tj-border-subtle);
  background: var(--tj-surface-subtle);
  color: var(--tj-text-secondary);
  border-radius: 999px;
  padding: 6px 12px;
  font-size: var(--tj-font-note);
}
.f-chip.active {
  background: var(--ion-color-primary);
  border-color: var(--ion-color-primary);
  color: #fff;
}
.room-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 8px;
  padding: 14px 16px 4px;
}
.room-btn {
  border: 1px solid var(--tj-border-subtle);
  background: var(--ion-card-background);
  color: var(--tj-text-primary);
  border-radius: 10px;
  padding: 12px 8px;
  font-size: var(--tj-font-body-sm);
  line-height: 1.4;
}
.room-btn.active {
  border-color: var(--ion-color-primary);
  background: var(--tj-primary-soft-bg);
  color: var(--tj-primary-soft-text);
  font-weight: 700;
}
.seat-map-wrap {
  display: flex;
  align-items: stretch;
  gap: 6px;
  margin: 4px 16px;
}
.seat-map-scroll {
  position: relative;
  overflow: hidden;
  flex: 1;
  min-width: 0;
  border: 1px solid var(--tj-border-subtle);
  border-radius: 8px;
  touch-action: none;
  overscroll-behavior: contain;
}
.seat-zoom-slider {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 6px 0;
  color: var(--tj-text-muted);
  font-size: var(--tj-font-body-sm);
  line-height: 1;
}
.seat-zoom-slider input[type='range'] {
  writing-mode: vertical-lr;
  direction: rtl;
  width: 24px;
  flex: 1;
  min-height: 120px;
  accent-color: var(--ion-color-primary);
}
.seat-map {
  position: absolute;
  inset: 0;
  transform-origin: 0 0;
  will-change: transform;
}
.seat-map-bg {
  display: block;
  width: 100%;
  height: 100%;
}
.seat-map-item {
  position: absolute;
  border: none;
  padding: 0;
  background-repeat: no-repeat;
  background-color: transparent;
}
.seat-map-item:disabled {
  opacity: 1;
}
.seat-map-hint {
  padding: 0 16px;
}
.seat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(56px, 1fr));
  gap: 6px;
  padding: 4px 16px;
}
.seat-btn {
  border: 1px solid var(--tj-border-subtle);
  background: var(--ion-card-background);
  color: var(--tj-text-primary);
  border-radius: 8px;
  padding: 8px 2px;
  font-size: var(--tj-font-note);
}
.seat-btn.active {
  border-color: var(--ion-color-primary);
  background: var(--tj-primary-soft-bg);
  color: var(--tj-primary-soft-text);
  font-weight: 700;
}
.seat-btn.taken {
  opacity: 0.35;
  text-decoration: line-through;
}
.slot-line {
  padding: 0 16px 6px;
  font-size: var(--tj-font-note);
  line-height: 1.6;
  color: var(--tj-text-secondary);
}
.submit-box {
  padding: 16px;
}
.hint {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
  text-align: center;
}
</style>
