<template>
  <ion-page>
    <ion-header :translucent="true">
      <ion-toolbar color="primary">
        <ion-title>Canvas</ion-title>
        <ion-buttons slot="end">
          <ion-button @click="handleManualRefresh" :disabled="isSyncing">
            <ion-icon slot="icon-only" :icon="refreshOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
      <ion-toolbar color="primary">
        <ion-segment :value="section" @ionChange="handleSectionChange">
          <ion-segment-button value="todo">
            <ion-label>待办</ion-label>
          </ion-segment-button>
          <ion-segment-button value="courses">
            <ion-label>课程</ion-label>
          </ion-segment-button>
          <ion-segment-button value="announcements">
            <ion-label>公告</ion-label>
          </ion-segment-button>
          <ion-segment-button value="calendar">
            <ion-label>日历</ion-label>
          </ion-segment-button>
        </ion-segment>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true">
      <ion-refresher slot="fixed" @ionRefresh="handlePullRefresh($event)">
        <ion-refresher-content pulling-text="下拉刷新 Canvas..." refreshing-spinner="circles"></ion-refresher-content>
      </ion-refresher>

      <div class="cache-bar">
        <cache-age-label :updated-at="snapshot?.fetchedAt ?? null" />
        <span v-if="unsubmittedCount > 0" class="cache-hint">未交 {{ unsubmittedCount }} 项</span>
      </div>

      <div v-if="error && snapshot" class="inline-error-banner" role="alert">
        <div class="inline-error-content">
          <ion-icon :icon="alertCircleOutline" color="danger"></ion-icon>
          <span>{{ error }}</span>
        </div>
        <ion-button size="small" fill="clear" color="danger" @click="handleManualRefresh">重试</ion-button>
      </div>

      <view-state-panel
        v-if="isSyncing && !snapshot"
        state="loading"
        title="正在同步 Canvas..."
      />

      <view-state-panel
        v-else-if="error && !snapshot"
        state="error"
        title="Canvas 同步失败"
        :message="error"
        action-label="重试同步"
        @action="handleManualRefresh"
      />

      <view-state-panel
        v-else-if="!snapshot"
        state="empty"
        :icon="clipboardOutline"
        title="暂无 Canvas 数据"
        message="同步后显示作业、课程与公告。"
        action-label="同步 Canvas"
        @action="handleManualRefresh"
      />

      <!-- 待办：截止分组（原视图保留） -->
      <template v-else-if="section === 'todo'">
        <view-state-panel
          v-if="snapshot.items.length === 0"
          state="empty"
          :icon="clipboardOutline"
          title="暂无作业"
          message="近期没有 Canvas 作业截止。"
        />
        <section v-for="group in groups" :key="group.key" class="canvas-group">
          <h2 class="group-title">{{ group.label }}（{{ group.items.length }}）</h2>
          <ion-list :inset="true" class="canvas-list">
            <ion-item
              v-for="item in group.items"
              :key="item.id"
              button
              :detail="true"
              @click="openItem(item)"
            >
              <span class="status-dot" :class="`status-${effectiveStatus(item)}`" slot="start"></span>
              <ion-label class="ion-text-wrap">
                <h3 :class="{ 'is-done': group.key === 'submitted' }">{{ item.title }}</h3>
                <p>
                  <span v-if="item.courseName">{{ item.courseName }} · </span>{{ formatDue(item) }}
                </p>
              </ion-label>
              <ion-badge slot="end" :class="`badge-${effectiveStatus(item)}`">
                {{ statusLabel(item) }}
              </ion-badge>
            </ion-item>
          </ion-list>
        </section>
      </template>

      <!-- 课程：在修课程列表 -->
      <template v-else-if="section === 'courses'">
        <ion-searchbar
          v-model="courseKeyword"
          placeholder="搜索课程 / 教师"
          :debounce="150"
        ></ion-searchbar>
        <view-state-panel
          v-if="filteredCourses.length === 0"
          state="empty"
          :icon="bookOutline"
          title="暂无课程"
          message="同步后显示在修课程。"
        />
        <ion-list v-else :inset="true" class="canvas-list">
          <ion-item
            v-for="course in filteredCourses"
            :key="course.id"
            button
            :detail="true"
            @click="openCourse(course)"
          >
            <ion-label class="ion-text-wrap">
              <h3>{{ course.name }}</h3>
              <p>{{ courseMeta(course) }}</p>
            </ion-label>
            <ion-badge v-if="courseUnsubmitted(course.id) > 0" slot="end" class="badge-unsubmitted">
              未交 {{ courseUnsubmitted(course.id) }}
            </ion-badge>
          </ion-item>
        </ion-list>
      </template>

      <!-- 公告：跨课程汇总 -->
      <template v-else-if="section === 'announcements'">
        <view-state-panel
          v-if="announcements.length === 0"
          state="empty"
          :icon="megaphoneOutline"
          title="暂无公告"
          message="近期没有课程公告。"
        />
        <ion-list v-else :inset="true" class="canvas-list">
          <ion-item
            v-for="ann in announcements"
            :key="`${ann.courseId}-${ann.id}`"
            button
            :detail="true"
            @click="openAnnouncement(ann)"
          >
            <span
              v-if="ann.readState === 'unread'"
              class="status-dot status-unsubmitted"
              slot="start"
            ></span>
            <ion-label class="ion-text-wrap">
              <h3>{{ ann.title }}</h3>
              <p>
                <span v-if="ann.courseName">{{ ann.courseName }} · </span>{{ formatPosted(ann.postedAt) }}
                <span v-if="ann.authorName"> · {{ ann.authorName }}</span>
              </p>
            </ion-label>
            <ion-badge v-if="ann.readState === 'unread'" slot="end" class="badge-unsubmitted">
              未读
            </ion-badge>
          </ion-item>
        </ion-list>
      </template>

      <!-- 日历：近期事件汇总 -->
      <template v-else>
        <view-state-panel
          v-if="events.length === 0"
          state="empty"
          :icon="calendarOutline"
          title="暂无日历事件"
          message="近期没有 Canvas 日历事件。"
        />
        <ion-list v-else :inset="true" class="canvas-list">
          <ion-item
            v-for="event in events"
            :key="event.id"
            button
            :detail="true"
            @click="openExternal(event.htmlUrl)"
          >
            <ion-label class="ion-text-wrap">
              <h3>{{ event.title }}</h3>
              <p>
                {{ formatDueAt(event.startAt) }}
                <span v-if="event.courseName"> · {{ event.courseName }}</span>
                <span v-if="event.locationName"> · {{ event.locationName }}</span>
              </p>
            </ion-label>
          </ion-item>
        </ion-list>
      </template>

      <ion-toast
        position-anchor="tj-tab-bar"
        :is-open="showToast"
        :message="toastMessage"
        :duration="2500"
        @didDismiss="showToast = false"
      ></ion-toast>
    </ion-content>
  </ion-page>
</template>

<script lang="ts">
// 截止提醒默认开：首次进入 Canvas 页时申请一次通知权限（每会话一次）。
let permissionRequestedThisSession = false;
</script>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  IonPage,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonContent,
  IonButtons,
  IonButton,
  IonIcon,
  IonList,
  IonItem,
  IonLabel,
  IonBadge,
  IonRefresher,
  IonRefresherContent,
  IonToast,
  IonSegment,
  IonSegmentButton,
  IonSearchbar,
  onIonViewWillEnter,
} from '@ionic/vue';
import {
  alertCircleOutline,
  bookOutline,
  calendarOutline,
  clipboardOutline,
  megaphoneOutline,
  refreshOutline,
} from 'ionicons/icons';
import CacheAgeLabel from '@/components/common/CacheAgeLabel.vue';
import ViewStatePanel from '@/components/common/ViewStatePanel.vue';
import {
  CanvasService,
  CANVAS_STATUS_LABELS,
  effectiveCanvasStatus,
  formatCanvasDue,
  groupCanvasItems,
  type CanvasAnnouncement,
  type CanvasCourse,
  type CanvasItem,
  type CanvasSnapshot,
} from '@/services/canvas';
import { ReminderService } from '@/services/reminderService';
import { openExternalUrl } from '@/services/externalBrowser';
import { useAuthStore } from '@/stores/auth';

const authStore = useAuthStore();
const router = useRouter();
const snapshot = ref<CanvasSnapshot | null>(null);
const isSyncing = ref(false);
const error = ref('');
const now = ref(new Date());
const showToast = ref(false);
const toastMessage = ref('');
const section = ref<'todo' | 'courses' | 'announcements' | 'calendar'>('todo');
const courseKeyword = ref('');

let nowTimer: number | undefined;
onMounted(() => {
  nowTimer = window.setInterval(() => {
    now.value = new Date();
  }, 60000);
});
onUnmounted(() => {
  if (nowTimer !== undefined) window.clearInterval(nowTimer);
});

const groups = computed(() =>
  snapshot.value ? groupCanvasItems(snapshot.value.items, now.value) : []
);

const unsubmittedCount = computed(() =>
  snapshot.value
    ? snapshot.value.items.filter(
        (i) => effectiveCanvasStatus(i, now.value) === 'unsubmitted'
      ).length
    : 0
);

const courses = computed(() => snapshot.value?.courses ?? []);
const announcements = computed(() => snapshot.value?.announcements ?? []);
const events = computed(() => snapshot.value?.events ?? []);

const filteredCourses = computed(() => {
  const kw = courseKeyword.value.trim().toLowerCase();
  if (!kw) return courses.value;
  return courses.value.filter((c) =>
    [c.name, c.courseCode, c.termName, ...c.teachers]
      .join(' ')
      .toLowerCase()
      .includes(kw)
  );
});

const effectiveStatus = (item: CanvasItem) => effectiveCanvasStatus(item, now.value);
const statusLabel = (item: CanvasItem) => CANVAS_STATUS_LABELS[effectiveStatus(item)];
const formatDue = (item: CanvasItem) => formatCanvasDue(item.dueAt, now.value);
const formatDueAt = (iso: string | null) => formatCanvasDue(iso, now.value);
const formatPosted = (iso: string | null) =>
  iso ? formatCanvasDue(iso, now.value) : '';

function courseMeta(course: CanvasCourse): string {
  return [course.termName, course.courseCode, course.teachers.join('、')]
    .filter(Boolean)
    .join(' · ');
}

function courseUnsubmitted(courseId: number): number {
  if (!snapshot.value) return 0;
  return snapshot.value.items.filter(
    (i) => i.courseId === courseId && effectiveCanvasStatus(i, now.value) === 'unsubmitted'
  ).length;
}

function handleSectionChange(event: CustomEvent) {
  section.value = event.detail.value;
}

/** 待办条目：作业进详情页，其余（测验/讨论）开 Canvas 原页。 */
const openItem = (item: CanvasItem) => {
  const assignmentId = Number(item.id.replace(/^assignment-/, ''));
  if (item.type === 'assignment' && item.courseId !== null && Number.isFinite(assignmentId)) {
    void router.push(`/tabs/canvas/assignment/${item.courseId}/${assignmentId}`);
    return;
  }
  void openExternalUrl(item.htmlUrl);
};

const openCourse = (course: CanvasCourse) => {
  void router.push({
    path: `/tabs/canvas/course/${course.id}`,
    query: { name: course.name },
  });
};

const openAnnouncement = (ann: CanvasAnnouncement) => {
  if (ann.courseId !== null) {
    void router.push({
      path: `/tabs/canvas/topic/${ann.courseId}/${ann.id}`,
      query: { title: ann.title, course: ann.courseName },
    });
    return;
  }
  void openExternalUrl(ann.htmlUrl);
};

const openExternal = (url: string) => {
  void openExternalUrl(url);
};

async function loadCache() {
  if (!snapshot.value) {
    snapshot.value = await CanvasService.loadSnapshot().catch(() => null);
  }
}

async function maybeRequestReminderPermission() {
  if (permissionRequestedThisSession) return;
  permissionRequestedThisSession = true;
  try {
    if (!ReminderService.isSupported()) return;
    if (!(await CanvasService.getReminderEnabled())) return;
    if (await ReminderService.checkPermissionGranted()) return;
    const granted = await ReminderService.ensurePermission();
    if (granted && snapshot.value) {
      await CanvasService.scheduleReminders(snapshot.value.items);
    }
  } catch {
    // 权限申请失败不阻塞列表，设置里可再开
  }
}

async function enterPage() {
  await loadCache();
  void maybeRequestReminderPermission();
  if (!authStore.canEnterFullTabs || isSyncing.value) return;
  isSyncing.value = true;
  try {
    const fresh = await CanvasService.maybeAutoSync('打开 Canvas 页');
    if (fresh) {
      snapshot.value = fresh;
      error.value = '';
    } else if (snapshot.value) {
      error.value = '';
    }
  } finally {
    isSyncing.value = false;
  }
}

onMounted(enterPage);
onIonViewWillEnter(enterPage);

async function handleManualRefresh() {
  if (isSyncing.value) return;
  if (!authStore.canEnterFullTabs) {
    error.value = '未登录，请先在设置中完成登录。';
    return;
  }
  // 会话过期但已保存凭据：sync 内部会自动完整登录换取 Canvas 会话后重试
  isSyncing.value = true;
  error.value = '';
  try {
    snapshot.value = await CanvasService.sync();
    toastMessage.value = `已同步 ${snapshot.value.items.length} 项 Canvas 作业`;
    showToast.value = true;
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Canvas 同步失败，请稍后重试。';
  } finally {
    isSyncing.value = false;
  }
}

async function handlePullRefresh(event: CustomEvent) {
  await handleManualRefresh();
  (event.target as HTMLIonRefresherElement).complete();
}
</script>

<style scoped>
.cache-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 16px;
  background: var(--tj-surface-subtle);
  border-bottom: 1px solid var(--tj-border-subtle);
}

.cache-hint {
  font-size: 11px;
  color: var(--tj-text-muted);
}

.inline-error-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: var(--tj-danger-soft-bg);
  border-bottom: 1px solid var(--tj-danger-soft-border);
  font-size: var(--tj-font-caption);
  color: var(--tj-danger-soft-text);
}

.inline-error-content {
  display: flex;
  align-items: center;
  gap: 6px;
}

.inline-error-content ion-icon {
  font-size: var(--tj-font-title-lg);
  flex-shrink: 0;
}

.canvas-group {
  margin-top: 12px;
}

.group-title {
  margin: 0 20px 6px;
  font-size: var(--tj-font-note);
  font-weight: 600;
  color: var(--tj-text-secondary);
}

.canvas-list {
  margin-top: 0;
  margin-bottom: 4px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 10px;
  flex-shrink: 0;
  background: var(--tj-text-muted);
}
.status-unsubmitted {
  background: var(--tj-primary-soft-text);
}
.status-missing,
.status-late {
  background: var(--tj-danger-soft-text);
}
.status-submitted,
.status-graded {
  background: var(--tj-success-text);
}

.is-done {
  color: var(--tj-text-muted);
}

ion-badge {
  font-weight: 500;
  background: var(--tj-surface-subtle);
  color: var(--tj-text-muted);
}
ion-badge.badge-unsubmitted {
  background: var(--tj-primary-soft-bg);
  color: var(--tj-primary-soft-text);
}
ion-badge.badge-missing,
ion-badge.badge-late {
  background: var(--tj-danger-soft-bg);
  color: var(--tj-danger-soft-text);
}
ion-badge.badge-submitted,
ion-badge.badge-graded {
  background: var(--tj-success-soft-bg);
  color: var(--tj-success-text);
}
</style>
