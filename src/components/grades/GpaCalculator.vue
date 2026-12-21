<template>
  <ion-card class="gpa-calculator-card">
    <ion-card-header>
      <ion-card-title>GPA 计算器</ion-card-title>
      <ion-card-subtitle>试算单科成绩对总 GPA 的影响（不改真实成绩）</ion-card-subtitle>
    </ion-card-header>
    <ion-card-content>
      <ion-segment :value="mode" @ionChange="onModeChange">
        <ion-segment-button value="new">
          <ion-label>新增一门课</ion-label>
        </ion-segment-button>
        <ion-segment-button value="rescore" :disabled="courses.length === 0">
          <ion-label>重算已有课程</ion-label>
        </ion-segment-button>
      </ion-segment>

      <!-- 场景一：新增一门课 -->
      <div v-if="mode === 'new'" class="calc-form">
        <ion-item lines="none" class="calc-input">
          <ion-label position="stacked">学分</ion-label>
          <ion-input
            type="number"
            inputmode="decimal"
            :value="newCredits"
            placeholder="例如 3"
            @ionInput="newCredits = $event.detail.value ?? ''"
          ></ion-input>
        </ion-item>
        <ion-item lines="none" class="calc-input">
          <ion-label position="stacked">假定成绩</ion-label>
          <ion-input
            :value="newScore"
            placeholder="百分制或等级，如 92 / 优"
            @ionInput="newScore = $event.detail.value ?? ''"
          ></ion-input>
        </ion-item>
      </div>

      <!-- 场景二：重算已有课程 -->
      <div v-else class="calc-form">
        <ion-item lines="none" class="calc-input" button :detail="false" @click="showCoursePicker = true">
          <ion-label position="stacked">选择课程</ion-label>
          <ion-label class="course-picker-value" :class="{ placeholder: !selectedCourse }">
            {{ selectedCourse ? formatRescoreCourseLabel(selectedCourse.name, selectedCourse.point, selectedCourse.credits) : '选择一门已修课程' }}
          </ion-label>
          <ion-icon slot="end" :icon="chevronDownOutline" class="course-picker-chevron"></ion-icon>
        </ion-item>

        <!-- 选课底部弹层：宽幅呈现，课程名在前且可换行不截断 -->
        <ion-modal
          :is-open="showCoursePicker"
          @didDismiss="showCoursePicker = false"
          :breakpoints="[0, 0.55, 0.85]"
          :initial-breakpoint="0.55"
          class="course-picker-modal"
        >
          <ion-header>
            <ion-toolbar color="primary">
              <ion-title>选择课程</ion-title>
              <ion-buttons slot="end">
                <ion-button @click="showCoursePicker = false">关闭</ion-button>
              </ion-buttons>
            </ion-toolbar>
          </ion-header>
          <ion-content>
            <ion-list lines="full" class="course-picker-list">
              <ion-item
                v-for="g in courses"
                :key="g.id"
                button
                :detail="false"
                :class="{ 'course-option-selected': g.id === selectedCourseId }"
                @click="onPickCourse(g.id)"
              >
                <ion-label class="course-option-label">
                  <h3>{{ g.name }}</h3>
                  <p>绩点 {{ g.point.toFixed(1) }} · {{ g.credits }} 学分</p>
                </ion-label>
                <ion-icon
                  v-if="g.id === selectedCourseId"
                  slot="end"
                  :icon="checkmarkOutline"
                  color="primary"
                  class="course-option-check"
                ></ion-icon>
              </ion-item>
            </ion-list>
          </ion-content>
        </ion-modal>
        <ion-item lines="none" class="calc-input">
          <ion-label position="stacked">假定成绩</ion-label>
          <ion-input
            :value="rescoreScore"
            placeholder="百分制或等级，如 92 / 优"
            @ionInput="rescoreScore = $event.detail.value ?? ''"
          ></ion-input>
        </ion-item>
      </div>

      <div v-if="projection" class="calc-result">
        <div class="calc-row">
          <span>当前总 GPA</span>
          <strong>{{ projection.currentGpa.toFixed(2) }}</strong>
        </div>
        <div class="calc-row">
          <span>预计总 GPA</span>
          <strong :class="deltaClass">{{ projection.projectedGpa.toFixed(2) }}</strong>
        </div>
        <div class="calc-row">
          <span>变化</span>
          <strong :class="deltaClass">
            {{ projection.delta >= 0 ? '+' : '' }}{{ projection.delta.toFixed(2) }}
          </strong>
        </div>
        <div class="calc-row sub">
          <span>预计总学分</span>
          <span>{{ projection.projectedCredits }} 学分</span>
        </div>
      </div>
      <p class="calc-note">
        换算按同济五分制：≥90→5.0、≥80→4.0、≥70→3.0、≥60→2.0、&lt;60→0；等级制 优→5.0、良→4.0、中→3.0、及格→2.0、不及格→0。
      </p>
    </ion-card-content>
  </ion-card>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  IonCard,
  IonCardHeader,
  IonCardTitle,
  IonCardSubtitle,
  IonCardContent,
  IonSegment,
  IonSegmentButton,
  IonLabel,
  IonItem,
  IonInput,
  IonIcon,
  IonModal,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonContent,
  IonList,
} from '@ionic/vue';
import { checkmarkOutline, chevronDownOutline } from 'ionicons/icons';
import {
  formatRescoreCourseLabel,
  projectGpaWithNewCourse,
  projectGpaWithRescore,
  type GpaProjection,
} from '@/utils/gpaCalculator';
import type { Grade } from '@/types/campus';

/**
 * GPA 计算器（功能 4）。
 * 纯展示 + 纯计算：不修改成绩数据，不调接口。
 * 当前总 GPA / 总学分来自成绩页汇总（gradesStore.summary）。
 */
const props = defineProps<{
  currentGpa: number;
  totalCredits: number;
  courses: Grade[];
}>();

const mode = ref<'new' | 'rescore'>('new');

const onModeChange = (ev: CustomEvent) => {
  const v = ev.detail.value;
  if (v === 'new' || v === 'rescore') mode.value = v;
};
const newCredits = ref('');
const newScore = ref('');
const selectedCourseId = ref('');
const rescoreScore = ref('');
const showCoursePicker = ref(false);

const onPickCourse = (id: string) => {
  selectedCourseId.value = id;
  showCoursePicker.value = false;
};

const selectedCourse = computed(() =>
  props.courses.find((g) => g.id === selectedCourseId.value)
);

const projection = computed<GpaProjection | null>(() => {
  if (mode.value === 'new') {
    const credits = Number(newCredits.value);
    if (!Number.isFinite(credits) || credits <= 0) return null;
    if (newScore.value.trim() === '') return null;
    return projectGpaWithNewCourse(props.currentGpa, props.totalCredits, credits, newScore.value.trim());
  }
  const course = selectedCourse.value;
  if (!course) return null;
  if (rescoreScore.value.trim() === '') return null;
  return projectGpaWithRescore(
    props.currentGpa,
    props.totalCredits,
    course.credits,
    course.point,
    rescoreScore.value.trim()
  );
});

const deltaClass = computed(() => {
  if (!projection.value) return '';
  if (projection.value.delta > 0) return 'delta-up';
  if (projection.value.delta < 0) return 'delta-down';
  return '';
});
</script>

<style scoped>
.gpa-calculator-card {
  margin: 12px 14px;
  border-radius: 14px;
  box-shadow: var(--tj-shadow-card);
}

.calc-form {
  margin-top: 10px;
}

.calc-input {
  --background: var(--tj-surface-subtle);
  border-radius: 10px;
  margin-bottom: 8px;
}

.course-picker-value {
  white-space: normal;
  overflow-wrap: anywhere;
  font-size: var(--tj-font-body);
  padding: 6px 0 8px;
}

.course-picker-value.placeholder {
  color: var(--tj-text-muted);
}

.course-picker-chevron {
  color: var(--tj-text-muted);
  font-size: var(--tj-font-title-lg);
}

.course-option-label h3 {
  white-space: normal;
  overflow-wrap: anywhere;
  font-size: var(--tj-font-body);
  line-height: 1.4;
}

.course-option-label p {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
  margin-top: 2px;
}

.course-option-selected {
  --background: var(--tj-surface-subtle);
}

.course-option-check {
  font-size: 20px;
}

.calc-result {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--tj-surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.calc-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: var(--tj-font-body-sm);
}

.calc-row.sub {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
}

.delta-up {
  color: var(--tj-success-text);
}

.delta-down {
  color: var(--ion-color-danger);
}

.calc-hint {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
  margin: 10px 2px 0;
}

.calc-note {
  text-wrap: pretty;
  font-size: 11px;
  color: var(--tj-text-muted);
  margin: 8px 2px 0;
  line-height: 1.5;
}
</style>
