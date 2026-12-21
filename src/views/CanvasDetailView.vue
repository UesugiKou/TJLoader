<template>
  <ion-page>
    <ion-header :translucent="true">
      <ion-toolbar color="primary">
        <ion-buttons slot="start">
          <ion-back-button default-href="/tabs/canvas"></ion-back-button>
        </ion-buttons>
        <ion-title>{{ pageTitle }}</ion-title>
        <ion-buttons slot="end">
          <ion-button v-if="externalUrl" @click="openExternal(externalUrl)">
            <ion-icon slot="icon-only" :icon="openOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true">
      <view-state-panel
        v-if="isLoading"
        state="loading"
        title="正在加载详情..."
      />
      <view-state-panel
        v-else-if="error"
        state="error"
        title="详情加载失败"
        :message="error"
        action-label="重试"
        @action="load"
      />

      <template v-else-if="assignment">
        <div class="detail-head">
          <h1>{{ assignment.name }}</h1>
          <div class="meta-rows">
            <p>截止：{{ formatDueAt(assignment.dueAt) }}</p>
            <p v-if="assignment.unlockAt">开放：{{ formatDueAt(assignment.unlockAt) }}</p>
            <p v-if="assignment.lockAt">关闭：{{ formatDueAt(assignment.lockAt) }}</p>
            <p v-if="assignment.pointsPossible !== null">满分：{{ assignment.pointsPossible }}</p>
            <p>
              状态：{{ CANVAS_STATUS_LABELS[assignment.status] }}
              <span v-if="assignment.submittedAt"> · 提交于 {{ formatDueAt(assignment.submittedAt) }}</span>
              <span v-if="assignment.attempt !== null && assignment.attempt > 0"> · 第 {{ assignment.attempt }} 次</span>
            </p>
            <p v-if="assignment.score !== null">
              得分：{{ assignment.score }}<span v-if="assignment.grade">（{{ assignment.grade }}）</span>
            </p>
            <p v-if="submissionTypeLabel">提交方式：{{ submissionTypeLabel }}</p>
            <p v-if="assignment.lockedForUser">该作业当前锁定。</p>
          </div>
        </div>
        <!-- 正文经 sanitizeCanvasHtml 清洗（去脚本/事件属性），链接点击外开 -->
        <div
          v-if="assignmentHtml"
          class="rich-text"
          v-html="assignmentHtml"
          @click="handleRichTextClick"
        ></div>
        <p v-else class="empty-hint">暂无作业说明。</p>
      </template>

      <template v-else-if="topic">
        <div class="detail-head">
          <h1>{{ topic.title }}</h1>
          <div class="meta-rows">
            <p v-if="courseName">{{ courseName }}</p>
            <p>
              {{ formatDueAt(topic.postedAt) }}
              <span v-if="topic.authorName"> · {{ topic.authorName }}</span>
              <span v-if="topic.readState === 'unread'"> · 未读</span>
            </p>
          </div>
        </div>
        <div
          v-if="topicHtml"
          class="rich-text"
          v-html="topicHtml"
          @click="handleRichTextClick"
        ></div>
        <p v-else class="empty-hint">暂无正文。</p>
      </template>
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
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
} from '@ionic/vue';
import { openOutline } from 'ionicons/icons';
import ViewStatePanel from '@/components/common/ViewStatePanel.vue';
import {
  CanvasService,
  CANVAS_STATUS_LABELS,
  formatCanvasDue,
  sanitizeCanvasHtml,
  type CanvasAnnouncement,
  type CanvasAssignment,
} from '@/services/canvas';
import { openExternalUrl } from '@/services/externalBrowser';

const route = useRoute();
const isAssignment = computed(() => route.path.includes('/assignment/'));
const courseId = computed(() => Number(route.params.courseId));
const contentId = computed(() =>
  Number(isAssignment.value ? route.params.assignmentId : route.params.topicId)
);
const courseName = computed(() => String(route.query.course || ''));
const pageTitle = computed(() => (isAssignment.value ? '作业详情' : '公告详情'));

const assignment = ref<CanvasAssignment | null>(null);
const topic = ref<CanvasAnnouncement | null>(null);
const isLoading = ref(false);
const error = ref('');
const now = ref(new Date());

const formatDueAt = (iso: string | null) => formatCanvasDue(iso, now.value);
const assignmentHtml = computed(() =>
  assignment.value ? sanitizeCanvasHtml(assignment.value.descriptionHtml) : ''
);
const topicHtml = computed(() =>
  topic.value ? sanitizeCanvasHtml(topic.value.messageHtml) : ''
);
const externalUrl = computed(
  () => assignment.value?.htmlUrl || topic.value?.htmlUrl || ''
);

const SUBMISSION_TYPES: Record<string, string> = {
  online_upload: '在线上传',
  online_text_entry: '在线文本',
  online_url: '在线链接',
  online_quiz: '测验',
  discussion_topic: '讨论',
  media_recording: '媒体录制',
  on_paper: '纸质提交',
  none: '无需提交',
  external_tool: '外部工具',
};
const submissionTypeLabel = computed(() =>
  assignment.value
    ? assignment.value.submissionTypes
        .map((t) => SUBMISSION_TYPES[t] ?? t)
        .join('、')
    : ''
);

const openExternal = (url: string) => {
  void openExternalUrl(url);
};

/** 正文内链接/附件点击走外部打开，不在 WebView 内导航。 */
function handleRichTextClick(event: MouseEvent) {
  const anchor = (event.target as HTMLElement).closest('a');
  if (!anchor) return;
  const href = anchor.getAttribute('href') || '';
  if (/^https?:\/\//i.test(href)) {
    event.preventDefault();
    void openExternalUrl(href);
  }
}

async function load() {
  if (isLoading.value) return;
  isLoading.value = true;
  error.value = '';
  try {
    if (isAssignment.value) {
      assignment.value = await CanvasService.fetchAssignmentDetail(
        courseId.value,
        contentId.value
      );
    } else {
      topic.value = await CanvasService.fetchTopicDetail(courseId.value, contentId.value);
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : '详情加载失败，请稍后重试。';
  } finally {
    isLoading.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.detail-head {
  padding: 16px 20px 4px;
}
.detail-head h1 {
  margin: 0 0 10px;
  font-size: 20px;
  line-height: 1.35;
}
.meta-rows p {
  margin: 4px 0;
  font-size: var(--tj-font-note);
  color: var(--tj-text-secondary);
}
.rich-text {
  padding: 12px 20px 32px;
  font-size: var(--tj-font-body);
  line-height: 1.65;
  word-break: break-word;
}
.rich-text :deep(img) {
  max-width: 100%;
  height: auto;
}
.rich-text :deep(table) {
  max-width: 100%;
  overflow-x: auto;
  display: block;
}
.rich-text :deep(a) {
  color: var(--tj-primary-soft-text);
}
.empty-hint {
  padding: 16px 20px;
  font-size: var(--tj-font-note);
  color: var(--tj-text-muted);
}
</style>
