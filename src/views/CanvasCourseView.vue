<template>
  <ion-page>
    <ion-header :translucent="true">
      <ion-toolbar color="primary">
        <ion-buttons slot="start">
          <ion-back-button default-href="/tabs/canvas"></ion-back-button>
        </ion-buttons>
        <ion-title>{{ courseName }}</ion-title>
        <ion-buttons slot="end">
          <ion-button @click="refresh" :disabled="isLoading">
            <ion-icon slot="icon-only" :icon="refreshOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
      <ion-toolbar color="primary">
        <ion-segment :value="section" @ionChange="handleSectionChange">
          <ion-segment-button value="assignments">
            <ion-label>作业</ion-label>
          </ion-segment-button>
          <ion-segment-button value="announcements">
            <ion-label>公告</ion-label>
          </ion-segment-button>
          <ion-segment-button value="modules">
            <ion-label>模块</ion-label>
          </ion-segment-button>
          <ion-segment-button value="files">
            <ion-label>文件</ion-label>
          </ion-segment-button>
          <ion-segment-button value="discussions">
            <ion-label>讨论</ion-label>
          </ion-segment-button>
        </ion-segment>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true">
      <ion-refresher slot="fixed" @ionRefresh="handlePullRefresh($event)">
        <ion-refresher-content pulling-text="下拉刷新课程..." refreshing-spinner="circles"></ion-refresher-content>
      </ion-refresher>

      <div class="cache-bar">
        <cache-age-label :updated-at="detail?.fetchedAt ?? null" />
      </div>

      <div v-if="error && detail" class="inline-error-banner" role="alert">
        <div class="inline-error-content">
          <ion-icon :icon="alertCircleOutline" color="danger"></ion-icon>
          <span>{{ error }}</span>
        </div>
        <ion-button size="small" fill="clear" color="danger" @click="refresh">重试</ion-button>
      </div>

      <view-state-panel
        v-if="isLoading && !detail"
        state="loading"
        title="正在加载课程..."
      />
      <view-state-panel
        v-else-if="error && !detail"
        state="error"
        title="课程加载失败"
        :message="error"
        action-label="重试"
        @action="refresh"
      />

      <template v-else-if="detail">
        <!-- 作业 -->
        <template v-if="section === 'assignments'">
          <p v-if="unavailable('assignments')" class="degraded-hint">作业接口不可用，可在 Canvas 网页端查看。</p>
          <view-state-panel
            v-else-if="detail.assignments.length === 0"
            state="empty"
            :icon="clipboardOutline"
            title="暂无作业"
          />
          <ion-list v-else :inset="true" class="canvas-list">
            <ion-item
              v-for="a in detail.assignments"
              :key="a.id"
              button
              :detail="true"
              @click="openAssignment(a)"
            >
              <span class="status-dot" :class="`status-${a.status}`" slot="start"></span>
              <ion-label class="ion-text-wrap">
                <h3>{{ a.name }}</h3>
                <p>
                  {{ formatDueAt(a.dueAt) }}
                  <span v-if="a.pointsPossible !== null"> · {{ a.pointsPossible }} 分</span>
                  <span v-if="a.score !== null"> · 得分 {{ a.score }}</span>
                </p>
              </ion-label>
              <ion-badge slot="end" :class="`badge-${a.status}`">
                {{ CANVAS_STATUS_LABELS[a.status] }}
              </ion-badge>
            </ion-item>
          </ion-list>
        </template>

        <!-- 公告 -->
        <template v-else-if="section === 'announcements'">
          <p v-if="unavailable('announcements')" class="degraded-hint">公告接口不可用，可在 Canvas 网页端查看。</p>
          <view-state-panel
            v-else-if="detail.announcements.length === 0"
            state="empty"
            :icon="megaphoneOutline"
            title="暂无公告"
          />
          <ion-list v-else :inset="true" class="canvas-list">
            <ion-item
              v-for="ann in detail.announcements"
              :key="ann.id"
              button
              :detail="true"
              @click="openTopic(ann.id, ann.title)"
            >
              <span v-if="ann.readState === 'unread'" class="status-dot status-unsubmitted" slot="start"></span>
              <ion-label class="ion-text-wrap">
                <h3>{{ ann.title }}</h3>
                <p>{{ formatDueAt(ann.postedAt) }}<span v-if="ann.authorName"> · {{ ann.authorName }}</span></p>
              </ion-label>
              <ion-badge v-if="ann.readState === 'unread'" slot="end" class="badge-unsubmitted">未读</ion-badge>
            </ion-item>
          </ion-list>
        </template>

        <!-- 模块 -->
        <template v-else-if="section === 'modules'">
          <p v-if="unavailable('modules')" class="degraded-hint">模块接口不可用（课程可能未开放模块），可在 Canvas 网页端查看。</p>
          <view-state-panel
            v-else-if="detail.modules.length === 0"
            state="empty"
            :icon="layersOutline"
            title="暂无模块"
          />
          <section v-for="mod in detail.modules" :key="mod.id" class="canvas-group">
            <h2 class="group-title">{{ mod.name }}</h2>
            <ion-list :inset="true" class="canvas-list">
              <ion-item
                v-for="item in mod.items"
                :key="item.id"
                button
                :detail="true"
                @click="openModuleItem(item)"
              >
                <ion-label class="ion-text-wrap" :style="{ paddingLeft: `${item.indent * 16}px` }">
                  <h3>{{ item.title }}</h3>
                  <p v-if="moduleItemType(item.type)">{{ moduleItemType(item.type) }}</p>
                </ion-label>
                <ion-badge v-if="item.completed === true" slot="end" class="badge-graded">已完成</ion-badge>
              </ion-item>
              <ion-item v-if="mod.items.length === 0">
                <ion-label class="ion-text-wrap"><p>暂无条目</p></ion-label>
              </ion-item>
            </ion-list>
          </section>
        </template>

        <!-- 文件 -->
        <template v-else-if="section === 'files'">
          <p v-if="unavailable('files')" class="degraded-hint">文件接口不可用（课程可能未开放文件区），可在 Canvas 网页端查看。</p>
          <view-state-panel
            v-else-if="detail.files.length === 0"
            state="empty"
            :icon="documentOutline"
            title="暂无文件"
          />
          <ion-list v-else :inset="true" class="canvas-list">
            <ion-item
              v-for="file in detail.files"
              :key="file.id"
              button
              :detail="true"
              @click="openExternal(file.url)"
            >
              <ion-label class="ion-text-wrap">
                <h3>{{ file.displayName }}</h3>
                <p>
                  {{ formatDueAt(file.updatedAt) }}
                  <span v-if="formatCanvasFileSize(file.size)"> · {{ formatCanvasFileSize(file.size) }}</span>
                  <span v-if="file.locked"> · 已锁定</span>
                </p>
              </ion-label>
            </ion-item>
          </ion-list>
        </template>

        <!-- 讨论 -->
        <template v-else>
          <p v-if="unavailable('discussions')" class="degraded-hint">讨论接口不可用，可在 Canvas 网页端查看。</p>
          <view-state-panel
            v-else-if="detail.discussions.length === 0"
            state="empty"
            :icon="chatbubblesOutline"
            title="暂无讨论"
          />
          <ion-list v-else :inset="true" class="canvas-list">
            <ion-item
              v-for="d in detail.discussions"
              :key="d.id"
              button
              :detail="true"
              @click="openTopic(d.id, d.title)"
            >
              <span v-if="d.readState === 'unread'" class="status-dot status-unsubmitted" slot="start"></span>
              <ion-label class="ion-text-wrap">
                <h3>{{ d.title }}</h3>
                <p>
                  {{ formatDueAt(d.lastReplyAt || d.postedAt) }}
                  <span v-if="d.authorName"> · {{ d.authorName }}</span>
                  <span v-if="d.unreadCount > 0"> · 未读 {{ d.unreadCount }}</span>
                  <span v-if="d.pinned"> · 置顶</span>
                  <span v-if="d.locked"> · 已锁定</span>
                </p>
              </ion-label>
            </ion-item>
          </ion-list>
        </template>
      </template>
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  IonPage,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonContent,
  IonButtons,
  IonButton,
  IonBackButton,
  IonIcon,
  IonList,
  IonItem,
  IonLabel,
  IonBadge,
  IonRefresher,
  IonRefresherContent,
  IonSegment,
  IonSegmentButton,
  onIonViewWillEnter,
} from '@ionic/vue';
import {
  alertCircleOutline,
  chatbubblesOutline,
  clipboardOutline,
  documentOutline,
  layersOutline,
  megaphoneOutline,
  refreshOutline,
} from 'ionicons/icons';
import CacheAgeLabel from '@/components/common/CacheAgeLabel.vue';
import ViewStatePanel from '@/components/common/ViewStatePanel.vue';
import {
  CanvasService,
  CANVAS_STATUS_LABELS,
  formatCanvasDue,
  formatCanvasFileSize,
  type CanvasAssignment,
  type CanvasCourseDetail,
  type CanvasModuleItem,
} from '@/services/canvas';
import { openExternalUrl } from '@/services/externalBrowser';

const route = useRoute();
const router = useRouter();
const courseId = computed(() => Number(route.params.courseId));
const courseName = computed(() => String(route.query.name || '课程详情'));
const detail = ref<CanvasCourseDetail | null>(null);
const isLoading = ref(false);
const error = ref('');
const section = ref<'assignments' | 'announcements' | 'modules' | 'files' | 'discussions'>(
  'assignments'
);
const now = ref(new Date());

const formatDueAt = (iso: string | null) => formatCanvasDue(iso, now.value);
const unavailable = (name: string) => detail.value?.unavailable.includes(name) ?? false;

const MODULE_ITEM_TYPES: Record<string, string> = {
  Assignment: '作业',
  Quiz: '测验',
  File: '文件',
  Page: '页面',
  Discussion: '讨论',
  ExternalUrl: '外部链接',
  ExternalTool: '外部工具',
  SubHeader: '小节',
};
const moduleItemType = (type: string) => MODULE_ITEM_TYPES[type] ?? '';

function handleSectionChange(event: CustomEvent) {
  section.value = event.detail.value;
}

const openAssignment = (a: CanvasAssignment) => {
  void router.push(`/tabs/canvas/assignment/${courseId.value}/${a.id}`);
};

const openTopic = (topicId: number, title: string) => {
  void router.push({
    path: `/tabs/canvas/topic/${courseId.value}/${topicId}`,
    query: { title, course: courseName.value },
  });
};

const openModuleItem = (item: CanvasModuleItem) => {
  if (item.type === 'Assignment' && item.contentId !== null) {
    void router.push(`/tabs/canvas/assignment/${courseId.value}/${item.contentId}`);
    return;
  }
  if (item.type === 'Discussion' && item.contentId !== null) {
    openTopic(item.contentId, item.title);
    return;
  }
  void openExternalUrl(item.htmlUrl);
};

const openExternal = (url: string) => {
  void openExternalUrl(url);
};

async function load() {
  if (!detail.value) {
    detail.value = await CanvasService.loadCourseDetailCache(courseId.value).catch(() => null);
  }
  // 缓存 1 天内不自动重拉（每日同步策略），手动刷新强制拉。
  if (detail.value && Date.now() - detail.value.fetchedAt < 24 * 60 * 60 * 1000) return;
  await refresh();
}

async function refresh() {
  if (isLoading.value) return;
  isLoading.value = true;
  error.value = '';
  try {
    detail.value = await CanvasService.fetchCourseDetail(courseId.value);
  } catch (err) {
    error.value = err instanceof Error ? err.message : '课程加载失败，请稍后重试。';
  } finally {
    isLoading.value = false;
  }
}

async function handlePullRefresh(event: CustomEvent) {
  await refresh();
  (event.target as HTMLIonRefresherElement).complete();
}

onMounted(load);
onIonViewWillEnter(load);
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
  margin-top: 8px;
  margin-bottom: 4px;
}
.degraded-hint {
  margin: 16px 20px;
  font-size: var(--tj-font-note);
  color: var(--tj-text-muted);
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
