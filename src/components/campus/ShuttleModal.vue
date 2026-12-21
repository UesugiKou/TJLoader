<template>
  <ion-modal :is-open="isOpen" @didDismiss="emit('dismiss')" class="shuttle-modal">
    <ion-header>
      <ion-toolbar color="primary">
        <ion-buttons slot="start">
          <ion-button @click="emit('dismiss')">
            <ion-icon slot="icon-only" :icon="closeOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
        <ion-title>嘉定校区班车</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true" class="ion-padding">
      <!-- 公众号提示：可关闭，不强制弹窗 -->
      <ion-card v-if="!qrHintDismissed" class="qr-card">
        <ion-card-content>
          <div class="qr-row">
            <img :src="qrImage" alt="包子曰微信公众号二维码" class="qr-img" />
            <div class="qr-text">
              <p><strong>关注「包子曰」微信公众号</strong></p>
              <p>时刻表来源，更新与乘车点地图在公众号发布。</p>
              <ion-button size="small" fill="outline" @click="openArticle">打开原文</ion-button>
              <ion-button size="small" fill="clear" @click="dismissQrHint">不再提示</ion-button>
            </div>
          </div>
        </ion-card-content>
      </ion-card>


      <ion-card v-if="pinnedList.length" class="qr-card">
        <ion-card-content>
          <div v-for="p in pinnedList" :key="p.lineId + p.directionLabel + p.date + p.time" class="pinned-row">
            <div class="pinned-main">
              <p><strong>已置顶：{{ p.time }} {{ p.lineName }}</strong></p>
              <p>{{ p.directionLabel }} · {{ p.from }}，已同步到课表日程。</p>
            </div>
            <ion-button size="small" fill="clear" @click="unpin(p)">取消置顶</ion-button>
          </div>
        </ion-card-content>
      </ion-card>

      <template v-for="group in groups" :key="group">
        <ion-list-header><ion-label>{{ group }}</ion-label></ion-list-header>
        <template v-if="group === '教师班车' && teacherExpanded">
      <!-- 班车预约小程序码（与上方公众号二维码分开） -->
      <ion-card class="qr-card">
        <ion-card-content>
          <div class="qr-row">
            <img :src="miniappQr" alt="同济大学移动门户小程序码" class="qr-img" />
            <div class="qr-text">
              <p><strong>班车预约</strong></p>
              <p>微信扫码登录「同济大学移动门户」小程序后点击班车预约（教师班车需预约）。保存图片后可在微信扫一扫中从相册选取。</p>
              <ion-button size="small" fill="outline" @click="saveMiniappQr">保存小程序码</ion-button>
            </div>
          </div>
        </ion-card-content>
      </ion-card>

        </template>
        <template v-for="line in SHUTTLE_LINES.filter((l) => l.group === group)" :key="line.id">
          <ion-card class="line-card">
            <ion-list>
            <ion-item button :detail="false" @click="toggleLine(line.id)">
              <ion-label class="ion-text-wrap">
                <h3>{{ line.name }}</h3>
                <p v-for="dir in line.directions" :key="dir.label">
                  {{ dir.label }}：
                  <template v-if="nextBus(dir, now)">
                    下一班 {{ nextBus(dir, now)!.time }}
                    （{{ nextBus(dir, now)!.nextDay ? '次日' : `${nextBus(dir, now)!.minutesLeft} 分钟后` }}）
                  </template>
                  <template v-else>今日无班次</template>
                </p>
              </ion-label>
              <ion-icon slot="end" :icon="expandedIds.has(line.id) ? chevronUpOutline : chevronDownOutline"></ion-icon>
            </ion-item>
            <ion-item v-if="expandedIds.has(line.id)" lines="none" class="line-detail">
              <ion-label class="ion-text-wrap">
                <p class="note">{{ line.note }}</p>
                <template v-for="dir in line.directions" :key="dir.label">
                  <p><strong>{{ dir.label }}</strong>（{{ dir.from }}）</p>
                  <p v-if="todayTimes(dir, now).length === 0" class="times">今日无班次</p>
                  <div v-else class="time-chips">
                    <button
                      v-for="t in todayTimes(dir, now)"
                      :key="t"
                      type="button"
                      class="time-chip"
                      :class="{
                        past: isPast(t),
                        pinned: isPinned(line.id, dir.label, t),
                      }"
                      :disabled="isPast(t)"
                      @click="pinTime(line, dir, t)"
                    >
                      {{ t }}<span v-if="dir.timeTags?.[t]" class="chip-tag">{{ dir.timeTags[t] }}</span>{{ isPinned(line.id, dir.label, t) ? ' · 已置顶' : '' }}
                    </button>
                  </div>
                </template>
              </ion-label>
            </ion-item>
            </ion-list>
          </ion-card>
        </template>
      </template>
      <p class="hint">数据 {{ SHUTTLE_DATA_VERSION }}，寒暑假另行安排，以学校通知为准。展开线路点班次可置顶到课表页（倒计时 + 提前 10 分钟提醒）。</p>
      <ion-toast
        :is-open="showToast"
        :message="toastMessage"
        :duration="3000"
        @didDismiss="showToast = false"
      ></ion-toast>
    </ion-content>
  </ion-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  IonModal,
  IonHeader,
  IonToolbar,
  IonButtons,
  IonButton,
  IonIcon,
  IonTitle,
  IonContent,
  IonCard,
  IonCardContent,
  IonList,
  IonListHeader,
  IonItem,
  IonLabel,
  IonToast,
} from '@ionic/vue';
import { closeOutline, chevronDownOutline, chevronUpOutline } from 'ionicons/icons';
import {
  SHUTTLE_LINES,
  SHUTTLE_DATA_VERSION,
  nextBus,
  todayTimes,
  loadPinnedShuttles,
  pinShuttle,
  clearPinnedShuttle,
  type PinnedShuttle,
  type ShuttleDirection,
  type ShuttleLine,
} from '@/services/shuttle';
import { StorageService } from '@/services/storage';
import { openExternalUrl } from '@/services/externalBrowser';
import qrImage from '@/assets/baoziyue-qr.jpg';
import miniappQr from '@/assets/tongji-portal-miniapp-qr.jpg';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const props = defineProps<{ isOpen: boolean }>();
const emit = defineEmits<{ (e: 'dismiss'): void }>();

const QR_HINT_KEY = 'shuttle_qr_hint_dismissed';
const ARTICLE_URL = 'https://mp.weixin.qq.com/s/DmQemIbf995hr13fmhIlnQ';

const now = ref(new Date());
const expandedIds = ref<Set<string>>(new Set());
const qrHintDismissed = ref(true);
const showToast = ref(false);
const pinnedList = ref<PinnedShuttle[]>([]);
const toastMessage = ref('');

const groups = computed(() => Array.from(new Set(SHUTTLE_LINES.map((l) => l.group))));
const teacherExpanded = computed(() =>
  SHUTTLE_LINES.filter((l) => l.group === '教师班车').some((l) => expandedIds.value.has(l.id))
);

function isPast(time: string): boolean {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m <= now.value.getHours() * 60 + now.value.getMinutes();
}

function isPinned(lineId: string, directionLabel: string, time: string): boolean {
  return pinnedList.value.some(
    (p) => p.lineId === lineId && p.directionLabel === directionLabel && p.time === time
  );
}

/** 选班置顶到课表：持久化 + 提前 10 分钟提醒，到时课表页自动取消。 */
async function pinTime(line: ShuttleLine, dir: ShuttleDirection, time: string) {
  // 点击已置顶班次解除置顶（同步取消提醒与课表页置顶卡）
  if (isPinned(line.id, dir.label, time)) {
    const existing = pinnedList.value.find(
      (p) => p.lineId === line.id && p.directionLabel === dir.label && p.time === time
    );
    await unpin(existing);
    return;
  }
  const [h, m] = time.split(':').map(Number);
  const d = now.value;
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const pin: PinnedShuttle = {
    lineId: line.id,
    lineName: line.name,
    directionLabel: dir.label,
    from: dir.from,
    time,
    minutes: h * 60 + m,
    date,
  };
  await pinShuttle(pin);
  pinnedList.value = await loadPinnedShuttles();
  toastMessage.value = `已置顶 ${time} ${line.name} 到课表页`;
  showToast.value = true;
}

async function unpin(pin?: PinnedShuttle) {
  await clearPinnedShuttle(pin);
  pinnedList.value = await loadPinnedShuttles();
  toastMessage.value = '已取消置顶';
  showToast.value = true;
}

function toggleLine(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedIds.value = next;
}

async function openArticle() {
  await openExternalUrl(ARTICLE_URL);
}

async function saveMiniappQr() {
  try {
    const resp = await fetch(miniappQr);
    const blob = await resp.blob();
    const name = '同济大学移动门户小程序码.jpg';
    if (Capacitor.isNativePlatform()) {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(blob);
      });
      const saved = await Filesystem.writeFile({
        path: name,
        data: base64,
        directory: Directory.Cache,
      });
      await Share.share({ title: '班车预约小程序码', url: saved.uri, dialogTitle: '保存小程序码' });
      toastMessage.value = '已打开系统分享，可存入相册或文件';
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toastMessage.value = '小程序码已下载';
    }
  } catch (err) {
    toastMessage.value = `保存失败：${err instanceof Error ? err.message : String(err)}`;
  }
  showToast.value = true;
}

async function dismissQrHint() {
  qrHintDismissed.value = true;
  await StorageService.set(QR_HINT_KEY, true);
}

watch(
  () => props.isOpen,
  async (open) => {
    if (!open) return;
    now.value = new Date();
    qrHintDismissed.value = (await StorageService.get<boolean>(QR_HINT_KEY)) === true;
    pinnedList.value = await loadPinnedShuttles();
  },
);
</script>

<style scoped>
ion-list-header {
  font-size: 15px;
  font-weight: 700;
  margin-top: 10px;
}
ion-list[inset] {
  margin-top: 4px;
  margin-bottom: 10px;
}
.line-detail .note {
  font-size: 13px;
  line-height: 1.6;
  margin: 4px 0 8px;
}
.chip-tag {
  font-size: 11px;
  margin-left: 4px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--tj-primary-soft-bg);
  color: var(--tj-primary-soft-text);
}
.hint {
  font-size: 13px;
  color: var(--tj-text-secondary);
}
.qr-card {
  margin: 0 0 12px;
}
.line-card {
  margin: 0 0 10px;
}
.line-card ion-list {
  padding: 0;
}
.qr-row {
  display: flex;
  gap: 12px;
  align-items: center;
}
.qr-img {
  width: 104px;
  height: 104px;
  object-fit: contain;
  background: #fff;
  border-radius: 8px;
  flex-shrink: 0;
}
.qr-text p {
  margin: 4px 0;
  font-size: 14px;
}
.note {
  color: var(--tj-text-secondary);
}
.times {
  line-height: 1.7;
  word-break: break-all;
}
.pinned-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pinned-main {
  flex: 1;
}
.pinned-main p {
  margin: 4px 0;
  font-size: 14px;
}
.time-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 6px 0 10px;
}
.time-chip {
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--tj-border-subtle);
  background: var(--tj-surface-subtle);
  color: var(--tj-text-primary);
  font-size: 13px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.time-chip.past {
  opacity: 0.4;
  cursor: default;
}
.time-chip.pinned {
  background: var(--tj-primary-soft-bg);
  color: var(--tj-primary-soft-text);
  border-color: var(--tj-primary-soft-text);
  font-weight: 600;
}
</style>
