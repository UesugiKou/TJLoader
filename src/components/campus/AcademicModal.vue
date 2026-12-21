<template>
  <ion-modal :is-open="isOpen" @didDismiss="emit('dismiss')" class="academic-modal">
    <ion-header>
      <ion-toolbar color="primary">
        <ion-buttons slot="start">
          <ion-button @click="emit('dismiss')">
            <ion-icon slot="icon-only" :icon="closeOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
        <ion-title>教务查询</ion-title>
        <ion-buttons slot="end">
          <ion-button @click="refreshCurrent" :disabled="loading">
            <ion-icon slot="icon-only" :icon="refreshOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
      <ion-toolbar>
        <ion-segment :value="segment" @ionChange="onSegmentChange" scrollable>
          <ion-segment-button value="election"><ion-label>选课</ion-label></ion-segment-button>
          <ion-segment-button value="scheme"><ion-label>培养方案</ion-label></ion-segment-button>
          <ion-segment-button value="labour"><ion-label>劳动学时</ion-label></ion-segment-button>
          <ion-segment-button value="ranking"><ion-label>专业排名</ion-label></ion-segment-button>
        </ion-segment>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true" class="ion-padding">
      <p v-if="error" class="error-text">{{ error }}</p>
      <div v-if="loading" class="state-box"><ion-spinner name="crescent"></ion-spinner></div>

      <!-- 选课只读追踪 -->
      <template v-else-if="segment === 'election'">
        <p class="hint">只读追踪，选课/退课请在官网操作。</p>
        <ion-list v-if="election" :inset="true">
          <ion-item v-for="r in election.rounds" :key="r.id" lines="none">
            <ion-label class="ion-text-wrap">
              <h3>{{ r.name || '选课轮次' }} · {{ r.calendarName }}</h3>
              <p>{{ r.beginTime }} – {{ r.endTime }}</p>
            </ion-label>
            <ion-badge slot="end" :color="r.open ? 'success' : 'medium'">
              {{ r.open ? '开放中' : '未开放' }}
            </ion-badge>
          </ion-item>
          <ion-item lines="none">
            <ion-label>已选 {{ election.selected.length }} 门 · 方案课程 {{ election.planTotal }} 门 · 未完成 {{ election.unFinishedCount }} 门</ion-label>
          </ion-item>
          <ion-item v-for="c in election.selected" :key="c.courseCode" lines="none">
            <ion-label class="ion-text-wrap">
              <h3>{{ c.courseName }}</h3>
              <p>{{ c.courseCode }} · {{ c.credits }} 学分 · {{ c.labelName }}</p>
            </ion-label>
          </ion-item>
        </ion-list>

      </template>

      <!-- 培养方案进度 -->
      <template v-else-if="segment === 'scheme'">
        <template v-if="scheme">
          <ion-list :inset="true">
            <ion-item lines="none">
              <ion-label class="ion-text-wrap">
                <h3>{{ scheme.schemeName || '绑定培养方案' }}</h3>
                <p>{{ scheme.grade }} {{ scheme.major }}</p>
              </ion-label>
            </ion-item>
            <ion-item v-for="item in scheme.items" :key="item.label" lines="none">
              <ion-label class="ion-text-wrap">
                <h3>{{ item.label }}</h3>
                <p>已修 {{ item.earnedCredits }} / 方案 {{ item.requiredCredits }} 学分</p>
                <ion-progress-bar
                  :value="item.requiredCredits ? Math.min(1, item.earnedCredits / item.requiredCredits) : 0"
                ></ion-progress-bar>
              </ion-label>
            </ion-item>
          </ion-list>
          <p class="hint">按方案课程与已通过成绩估算，仅供参考，以教务口径为准；认定类课程可能不在成绩行内。</p>
        </template>
      </template>

      <!-- 劳动学时 -->
      <template v-else-if="segment === 'labour'">
        <ion-list v-if="labour" :inset="true">
          <ion-item lines="none">
            <ion-label>总学时（封顶折算）</ion-label>
            <ion-label slot="end">{{ labour.countedTotal }} / {{ labour.totalRequired }}</ion-label>
          </ion-item>
          <ion-item lines="none">
            <ion-label>理论成绩</ion-label>
            <ion-label slot="end">{{ labour.theoryScore || '—' }}</ion-label>
          </ion-item>
          <ion-item lines="none">
            <ion-label>实践必修（封顶 8）</ion-label>
            <ion-label slot="end">{{ labour.necessaryHour }}</ion-label>
          </ion-item>
          <ion-item lines="none">
            <ion-label>实践选修（要求 16）</ion-label>
            <ion-label slot="end">{{ labour.electiveHour }}</ion-label>
          </ion-item>
          <ion-item lines="none">
            <ion-label>最终结果</ion-label>
            <ion-label slot="end">{{ labour.finalResult || '—' }}</ion-label>
          </ion-item>
        </ion-list>
      </template>

      <!-- 专业排名 -->
      <template v-else-if="segment === 'ranking'">
        <ion-list :inset="true">
          <ion-item lines="none">
            <ion-label class="ion-text-wrap">
              <h3>暂无法在应用内查询</h3>
              <p>
                自助服务系统（zzfw）的「本科生学籍专业排名」报表尚未对学生启用；
                正式排名证明需联系学院教务科/学工办开具。学校启用后这里会接入。
              </p>
            </ion-label>
          </ion-item>
        </ion-list>
        <ion-button expand="block" fill="outline" @click="openZzfw">打开自助服务系统</ion-button>
      </template>

    </ion-content>
  </ion-modal>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import {
  IonModal,
  IonHeader,
  IonToolbar,
  IonButtons,
  IonButton,
  IonIcon,
  IonTitle,
  IonContent,
  IonSegment,
  IonSegmentButton,
  IonLabel,
  IonList,
  IonItem,
  IonBadge,
  IonSpinner,
  IonProgressBar,
} from '@ionic/vue';
import { closeOutline, refreshOutline } from 'ionicons/icons';
import {
  ElectionService,
  SchemeService,
  LabourService,
  type ElectionSnapshot,
  type SchemeInfo,
  type LabourHours,
} from '@/services/academic';
import { openExternalUrl } from '@/services/externalBrowser';

const props = defineProps<{ isOpen: boolean }>();
const emit = defineEmits<{ (e: 'dismiss'): void }>();

type Segment = 'election' | 'scheme' | 'labour' | 'ranking';
const segment = ref<Segment>('election');
const loading = ref(false);
const error = ref('');

const election = ref<ElectionSnapshot | null>(null);

const scheme = ref<SchemeInfo | null>(null);
const labour = ref<LabourHours | null>(null);

async function run<T>(fn: () => Promise<T>): Promise<T | null> {
  loading.value = true;
  error.value = '';
  try {
    return await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    return null;
  } finally {
    loading.value = false;
  }
}

async function loadElection(force = false) {
  if (election.value && !force) return;
  const cached = await ElectionService.loadSnapshot();
  if (cached && !force) {
    election.value = cached;
  }
  const snap = await run(() => ElectionService.fetchSnapshot());
  if (snap) election.value = snap;
}

async function loadScheme() {
  if (scheme.value) return;
  scheme.value = await run(() => SchemeService.fetchScheme());
}

async function loadLabour() {
  if (labour.value) return;
  labour.value = await run(() => LabourService.fetchLabour());
}

function loadCurrent(force = false) {
  if (segment.value === 'election') void loadElection(force);
  else if (segment.value === 'scheme') void loadScheme();
  else if (segment.value === 'labour') void loadLabour();
}

function refreshCurrent() {
  if (segment.value === 'scheme') scheme.value = null;
  if (segment.value === 'labour') labour.value = null;
  loadCurrent(true);
}

function onSegmentChange(event: CustomEvent) {
  segment.value = event.detail.value as Segment;
  loadCurrent();
}

async function openZzfw() {
  await openExternalUrl('https://zzfw.tongji.edu.cn/wec-self-print-app-console/mobile.html');
}

watch(
  () => props.isOpen,
  (open) => {
    if (open) loadCurrent();
  },
);
</script>

<style scoped>
.hint {
  font-size: var(--tj-font-note);
  color: var(--tj-text-secondary);
}
.error-text {
  color: var(--tj-danger-soft-text, #c0392b);
  font-size: var(--tj-font-body-sm);
}
.state-box {
  display: flex;
  justify-content: center;
  padding: 32px 0;
}
.chip-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin: 8px 0;
}
.f-chip {
  border: 1px solid var(--tj-border, #ccc);
  background: transparent;
  color: var(--tj-text-primary);
  border-radius: 999px;
  padding: 6px 14px;
  font-size: var(--tj-font-body-sm);
}
.f-chip.active {
  background: var(--ion-color-primary);
  color: #fff;
  border-color: var(--ion-color-primary);
}
ion-progress-bar {
  margin-top: 6px;
}
</style>
