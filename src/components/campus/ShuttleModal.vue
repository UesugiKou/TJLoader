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

      <p class="hint">数据 {{ SHUTTLE_DATA_VERSION }}，寒暑假另行安排，以学校通知为准。</p>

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

      <template v-for="group in groups" :key="group">
        <ion-list-header><ion-label>{{ group }}</ion-label></ion-list-header>
        <ion-list :inset="true">
          <template v-for="line in SHUTTLE_LINES.filter((l) => l.group === group)" :key="line.id">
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
              <ion-icon slot="end" :icon="expandedId === line.id ? chevronUpOutline : chevronDownOutline"></ion-icon>
            </ion-item>
            <ion-item v-if="expandedId === line.id" lines="none">
              <ion-label class="ion-text-wrap">
                <p class="note">{{ line.note }}</p>
                <template v-for="dir in line.directions" :key="dir.label">
                  <p><strong>{{ dir.label }}</strong>（{{ dir.from }}）</p>
                  <p class="times">{{ todayTimes(dir, now).join(' ') || '今日无班次' }}</p>
                </template>
              </ion-label>
            </ion-item>
          </template>
        </ion-list>
      </template>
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
import { SHUTTLE_LINES, SHUTTLE_DATA_VERSION, nextBus, todayTimes } from '@/services/shuttle';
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
const expandedId = ref('');
const qrHintDismissed = ref(true);
const showToast = ref(false);
const toastMessage = ref('');

const groups = computed(() => Array.from(new Set(SHUTTLE_LINES.map((l) => l.group))));

function toggleLine(id: string) {
  expandedId.value = expandedId.value === id ? '' : id;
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
  },
);
</script>

<style scoped>
.hint {
  font-size: 13px;
  color: var(--tj-text-secondary);
}
.qr-card {
  margin: 0 0 12px;
}
.qr-row {
  display: flex;
  gap: 12px;
  align-items: center;
}
.qr-img {
  width: 96px;
  height: 96px;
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
</style>
