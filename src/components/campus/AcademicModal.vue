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
          <ion-segment-button value="arrangement"><ion-label>全校课表</ion-label></ion-segment-button>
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

        <ion-list :inset="true">
          <ion-item lines="none">
            <ion-label position="stacked">查教学班余量（课程代码）</ion-label>
            <ion-input v-model="teachClassCourseCode" placeholder="例如 190206"></ion-input>
          </ion-item>
          <ion-button expand="block" fill="outline" @click="queryTeachClasses" :disabled="!teachClassCourseCode.trim()">
            查询余量
          </ion-button>
          <ion-item v-for="t in teachClasses" :key="t.teachClassId" lines="none">
            <ion-label class="ion-text-wrap">
              <h3>{{ t.teachClassCode }} · {{ t.teacher }}</h3>
              <p>{{ t.timeText }} {{ t.campus }}</p>
              <p>容量 {{ t.capacity }} · 已选 {{ t.enrolled }} · 余量 {{ t.remaining }}</p>
            </ion-label>
            <ion-button slot="end" size="small" fill="clear" @click="toggleWatch(t)">
              {{ watchList.some((w) => w.teachClassId === t.teachClassId) ? '★ 盯余量' : '☆ 盯余量' }}
            </ion-button>
          </ion-item>
          <ion-item v-if="teachClassQueried && !teachClasses.length" lines="none">
            <ion-label>本轮无可选教学班</ion-label>
          </ion-item>
        </ion-list>
        <p v-if="watchList.length" class="hint">
          已盯 {{ watchList.length }} 个教学班，打开本页或手动刷新时检查余量，有余量时提示。
        </p>
      </template>

      <!-- 全校课表搜索 -->
      <template v-else-if="segment === 'arrangement'">
        <ion-segment :value="arrangementTerm" @ionChange="onArrangementTermChange">
          <ion-segment-button value="next"><ion-label>下学期</ion-label></ion-segment-button>
          <ion-segment-button value="current"><ion-label>本学期</ion-label></ion-segment-button>
        </ion-segment>
        <ion-searchbar v-model="arrKeyword" placeholder="课程名 / 代码" :debounce="150"></ion-searchbar>
        <ion-searchbar v-model="arrTeacher" placeholder="教师" :debounce="150"></ion-searchbar>
        <div class="chip-row">
          <button
            v-for="d in 7"
            :key="d"
            type="button"
            class="f-chip"
            :class="{ active: arrWeekday === d }"
            @click="arrWeekday = arrWeekday === d ? 0 : d"
          >
            周{{ '一二三四五六日'[d - 1] }}
          </button>
        </div>
        <p class="hint">共 {{ arrangementRows.length }} 条教学班，筛选后 {{ filteredArrangements.length }} 条（最多显示 100 条）。</p>
        <ion-list :inset="true">
          <ion-item v-for="(r, i) in filteredArrangements.slice(0, 100)" :key="r.teachClassCode + i" lines="none">
            <ion-label class="ion-text-wrap">
              <h3>{{ r.courseName }} · {{ r.teacher }}</h3>
              <p>{{ r.courseCode }} · {{ r.credits }} 学分 · {{ r.faculty }} · {{ r.campus }}</p>
              <p>{{ r.timeAndRoom }}</p>
              <p>容量 {{ r.capacity }} · 已选 {{ r.enrolled }}</p>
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
  IonSegment,
  IonSegmentButton,
  IonLabel,
  IonList,
  IonItem,
  IonBadge,
  IonInput,
  IonSearchbar,
  IonSpinner,
  IonProgressBar,
  IonToast,
} from '@ionic/vue';
import { closeOutline, refreshOutline } from 'ionicons/icons';
import {
  ElectionService,
  ArrangementService,
  SchemeService,
  LabourService,
  filterArrangements,
  type ElectionSnapshot,
  type TeachClassInfo,
  type WatchedTeachClass,
  type ArrangementCourse,
  type SchemeInfo,
  type LabourHours,
} from '@/services/academic';
import { openExternalUrl } from '@/services/externalBrowser';

const props = defineProps<{ isOpen: boolean }>();
const emit = defineEmits<{ (e: 'dismiss'): void }>();

type Segment = 'election' | 'arrangement' | 'scheme' | 'labour' | 'ranking';
const segment = ref<Segment>('election');
const loading = ref(false);
const error = ref('');
const showToast = ref(false);
const toastMessage = ref('');

const election = ref<ElectionSnapshot | null>(null);
const teachClassCourseCode = ref('');
const teachClasses = ref<TeachClassInfo[]>([]);
const teachClassQueried = ref(false);
const watchList = ref<WatchedTeachClass[]>([]);

const arrangementTerm = ref<'next' | 'current'>('next');
const arrangementRows = ref<ArrangementCourse[]>([]);
const arrKeyword = ref('');
const arrTeacher = ref('');
const arrWeekday = ref(0);
const filteredArrangements = computed(() =>
  filterArrangements(arrangementRows.value, {
    keyword: arrKeyword.value,
    teacher: arrTeacher.value,
    weekday: arrWeekday.value || undefined,
  }),
);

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
  watchList.value = await ElectionService.getWatchList();
  // 打开选课页时低频检查一次盯的余量
  const gained = await ElectionService.checkWatchRemaining().catch(() => []);
  if (gained.length) {
    toastMessage.value = `盯的教学班有余量：${gained.map((g) => g.courseName).join('、')}`;
    showToast.value = true;
    watchList.value = await ElectionService.getWatchList();
  }
}

async function loadArrangement(force = false) {
  // calendarId：本学期 122、下学期 123（2026-2027 学年；随学期推进需更新）
  const calendarId = arrangementTerm.value === 'next' ? '123' : '122';
  const rows = await run(() => ArrangementService.fetchAll(calendarId, force));
  if (rows) arrangementRows.value = rows;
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
  else if (segment.value === 'arrangement') void loadArrangement(force);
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

function onArrangementTermChange(event: CustomEvent) {
  arrangementTerm.value = event.detail.value as 'next' | 'current';
  arrangementRows.value = [];
  void loadArrangement();
}

async function queryTeachClasses() {
  const round = election.value?.rounds.find((r) => r.open) ?? election.value?.rounds[0];
  if (!round) {
    error.value = '暂无选课轮次';
    return;
  }
  const code = teachClassCourseCode.value.trim();
  const list = await run(() =>
    ElectionService.fetchTeachClasses(round.id, code, round.calendarId),
  );
  teachClassQueried.value = true;
  if (list) teachClasses.value = list;
}

async function toggleWatch(t: TeachClassInfo) {
  const round = election.value?.rounds.find((r) => r.open) ?? election.value?.rounds[0];
  watchList.value = await ElectionService.toggleWatch({
    roundId: round?.id ?? '',
    courseCode: teachClassCourseCode.value.trim(),
    courseName: teachClassCourseCode.value.trim(),
    teachClassId: t.teachClassId,
    teachClassCode: t.teachClassCode,
    lastRemaining: t.remaining,
  });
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
  font-size: 13px;
  color: var(--tj-text-secondary);
}
.error-text {
  color: var(--tj-danger-soft-text, #c0392b);
  font-size: 14px;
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
  font-size: 14px;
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
