<template>
  <ion-page>
    <ion-header :translucent="true">
      <ion-toolbar color="primary">
        <ion-title>成绩查询</ion-title>
        <ion-buttons slot="end">
          <ion-button @click="handleManualRefresh" :disabled="gradesStore.isLoading">
            <ion-icon slot="icon-only" :icon="refreshOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content :fullscreen="true">
      <!-- 下拉刷新 -->
      <ion-refresher slot="fixed" @ionRefresh="handlePullRefresh($event)">
        <ion-refresher-content pulling-text="下拉刷新成绩..." refreshing-spinner="circles"></ion-refresher-content>
      </ion-refresher>

      <!-- 功能 3：缓存优先标注（先显示本地缓存，标更新时间；超 30 天标已过期） -->
      <div class="cache-bar">
        <cache-age-label :updated-at="gradesStore.lastUpdatedAt" />
      </div>

      <!-- 若已有缓存成绩但刷新解析失败，顶部展示非破坏性错误提示条 -->
      <div v-if="gradesStore.error && gradesStore.grades.length > 0" class="inline-error-banner" role="alert">
        <div class="inline-error-content">
          <ion-icon :icon="alertCircleOutline" color="danger"></ion-icon>
          <span>{{ gradesStore.error }}</span>
        </div>
        <ion-button size="small" fill="clear" color="danger" @click="handleManualRefresh">重试同步</ion-button>
      </div>

      <!-- 统一状态分支：1. 加载骨架屏 -> 2. 解析错误 -> 3. 空数据 -> 4. 成绩内容 -->
      <view-state-panel
        v-if="gradesStore.isLoading && gradesStore.grades.length === 0"
        state="loading"
        variant="grades"
        title="正在解析成绩单与 GPA..."
      />

      <view-state-panel
        v-else-if="gradesStore.error && gradesStore.grades.length === 0"
        state="error"
        title="成绩解析失败"
        :message="gradesStore.error"
        action-label="重新同步成绩"
        @action="handleManualRefresh"
      />

      <view-state-panel
        v-else-if="gradesStore.grades.length === 0"
        state="empty"
        :icon="statsChartOutline"
        title="暂无成绩记录"
        message="暂无已同步成绩，点击下方按钮同步。"
        action-label="同步成绩"
        @action="handleManualRefresh"
      />

      <template v-else>
        <!-- 页首成绩总览卡片（对齐 1.tongji.edu.cn 官方 4 项核心指标） -->
        <ion-card class="overview-card">
          <ion-card-content>
            <div class="overview-grid">
              <div class="overview-item">
                <span class="overview-label">{{ isAllTerms ? '总平均绩点' : '本学期平均绩点' }}</span>
                <span class="overview-value gpa">{{ summary.gpa.toFixed(2) }}</span>
              </div>
              <div class="overview-item">
                <span class="overview-label">实修学分</span>
                <span class="overview-value">{{ summary.earnedCredits.toFixed(1) }}</span>
              </div>
              <div class="overview-item">
                <span class="overview-label">不及格学分</span>
                <span class="overview-value" :class="{ 'warn-accent': failedCreditsVal > 0 }">
                  {{ failedCreditsVal.toFixed(1) }}
                </span>
              </div>
              <div class="overview-item">
                <span class="overview-label">不及格门数</span>
                <span class="overview-value" :class="{ 'warn-accent': failedCountVal > 0 }">
                  {{ failedCountVal }}
                </span>
              </div>
            </div>
            <div class="overview-subnote">
              已修课程 {{ summary.courseCount }} 门 · 已通过 {{ Math.max(0, summary.courseCount - failedCountVal) }} 门
            </div>
          </ion-card-content>
        </ion-card>

        <!-- 其他工具：教务查询 + GPA 计算器折叠为紧凑一行，默认收起不占首屏 -->
        <div class="other-tools">
          <button type="button" class="other-tools-toggle" @click="showOtherTools = !showOtherTools">
            <span>其他工具</span>
            <span class="other-tools-hint">教务查询 · GPA 计算器</span>
            <ion-icon :icon="showOtherTools ? chevronUpOutline : chevronDownOutline"></ion-icon>
          </button>
          <template v-if="showOtherTools">
            <div class="other-tools-row">
              <button type="button" class="other-tool-entry" @click="showAcademic = true">
                <span class="other-tool-name">教务查询</span>
                <span class="other-tool-desc">劳动学时、培养方案、选课追踪</span>
              </button>
              <button
                type="button"
                class="other-tool-entry"
                :class="{ active: showGpaCalculator }"
                @click="showGpaCalculator = !showGpaCalculator"
              >
                <span class="other-tool-name">GPA 计算器</span>
                <span class="other-tool-desc">按目标绩点反推所需成绩</span>
              </button>
            </div>
            <gpa-calculator
              v-if="showGpaCalculator"
              :current-gpa="summary.gpa"
              :total-credits="summary.totalCredits"
              :courses="gradesStore.grades"
            />
          </template>
        </div>

        <!-- 筛选与排序控制区 -->
        <div class="controls-panel">
          <div class="selects-row">
            <div class="select-field">
              <span class="field-label">学期</span>
              <ion-select
                interface="popover"
                :value="gradesStore.selectedTerm"
                @ionChange="onTermChange($event)"
                placeholder="选择学期"
              >
                <ion-select-option value="all">全部学期分组</ion-select-option>
                <ion-select-option
                  v-for="term in gradesStore.availableTerms"
                  :key="term"
                  :value="term"
                >
                  {{ formatTermShortLabel({ term, label: term }) }}
                </ion-select-option>
              </ion-select>
            </div>

            <div class="select-field">
              <span class="field-label">排序</span>
              <ion-select
                interface="popover"
                :value="sortBy"
                @ionChange="onSortChange($event)"
              >
                <ion-select-option value="serial">默认序号</ion-select-option>
                <ion-select-option value="point-desc">绩点降序</ion-select-option>
                <ion-select-option value="point-asc">绩点升序</ion-select-option>
                <ion-select-option value="score-desc">成绩降序</ion-select-option>
                <ion-select-option value="score-asc">成绩升序</ion-select-option>
                <ion-select-option value="credits-desc">学分降序</ion-select-option>
                <ion-select-option value="credits-asc">学分升序</ion-select-option>
                <ion-select-option value="updated-desc">更新时间</ion-select-option>
              </ion-select>
            </div>
          </div>

          <div class="filter-entry-row">
            <ion-button size="small" fill="outline" @click="showFilterPanel = !showFilterPanel">
              <ion-icon slot="start" :icon="funnelOutline"></ion-icon>
              筛选{{ selectedFilterCount > 0 ? `（${selectedFilterCount}）` : '' }}
            </ion-button>
            <ion-chip
              v-for="tag in selectedFilterTags"
              :key="tag.key"
              color="primary"
              @click="toggleFilterOption(tag.category, tag.key)"
            >
              {{ tag.label }}
              <ion-icon :icon="closeOutline"></ion-icon>
            </ion-chip>
            <ion-button
              v-if="selectedFilterCount > 0"
              size="small"
              fill="clear"
              @click="clearFilters"
            >
              清除
            </ion-button>
          </div>
          <div v-if="showFilterPanel" class="filter-panel">
            <div v-for="category in filterCategories" :key="category.key" class="filter-category">
              <h4>{{ category.label }}</h4>
              <div class="filter-chips-row">
                <ion-chip
                  v-for="option in category.options"
                  :key="option.key"
                  :color="isFilterSelected(category.key, option.key) ? 'primary' : 'medium'"
                  :outline="!isFilterSelected(category.key, option.key)"
                  @click="toggleFilterOption(category.key, option.key)"
                >
                  {{ option.label }} ({{ option.count }})
                </ion-chip>
              </div>
            </div>
            <ion-button v-if="selectedFilterCount > 0" size="small" fill="clear" @click="clearFilters">
              清除全部
            </ion-button>
          </div>
        </div>

        <!-- 筛选后为空 -->
        <view-state-panel
          v-if="groupedSections.length === 0"
          state="empty"
          :icon="statsChartOutline"
          title="当前筛选条件下暂无成绩"
          message="请尝试切换筛选条件或选择其他学期。"
          action-label="重置筛选"
          @action="resetViewFilters"
        />

        <!-- 按学期分组展示：学期汇总卡片 + 完整课程字段 -->
        <div v-else class="term-groups-wrapper">
          <section v-for="group in groupedSections" :key="group.term" class="term-group">
            <!-- 学期汇总头卡片 -->
            <div class="term-summary-header">
              <div class="term-title-row">
                <h3>{{ formatTermLabel(group.term) }}</h3>
                <span class="term-gpa-pill">绩点 {{ group.gpa.toFixed(2) }}</span>
              </div>
              <div class="term-metrics-row">
                <span>课程 {{ group.items.length }} 门</span>
                <span>实修 {{ group.earnedCredits.toFixed(1) }} 学分</span>
                <span v-if="group.failedCount > 0" class="failed-tag">
                  不及格 {{ group.failedCount }} 门 ({{ group.failedCredits.toFixed(1) }} 学分)
                </span>
              </div>
            </div>

            <!-- 课程成绩条目 -->
            <div class="grade-cards-list">
              <div
                v-for="grade in group.items"
                :key="grade.id"
                class="grade-card"
                :class="{ 'is-failed': grade.isPassed === false }"
              >
                <div class="grade-main">
                  <div class="grade-title-row">
                    <span v-if="grade.serial !== undefined" class="grade-serial">#{{ grade.serial }}</span>
                    <h4 class="grade-name">{{ grade.name }}</h4>
                    <ion-badge v-if="grade.isPassed === false" color="danger" class="status-pill">未通过</ion-badge>
                    <ion-badge v-else-if="isExcellentScore(grade.score)" color="success" class="status-pill">优秀</ion-badge>
                  </div>

                  <p class="grade-meta">{{ formatGradeMeta(grade) }}</p>

                  <div class="grade-sub-fields">
                    <span v-if="grade.courseNumber">编码 {{ grade.courseNumber }}</span>
                    <span v-if="grade.code">代码 {{ grade.code }}</span>
                    <span v-if="grade.updatedTime">更新 {{ grade.updatedTime }}</span>
                  </div>
                </div>

                <div class="grade-score-col">
                  <span
                    class="score-value"
                    :class="{
                      excellent: isExcellentScore(grade.score) && grade.isPassed !== false,
                      failed: grade.isPassed === false,
                    }"
                  >
                    {{ grade.score }}
                  </span>
                  <span class="point-text">绩点 {{ grade.point.toFixed(1) }}</span>
                  <span class="pass-text" :class="grade.isPassed === false ? 'text-failed' : 'text-passed'">
                    {{ grade.isPassed === false ? '未通过' : '通过' }}
                  </span>
                </div>
              </div>
            </div>
          </section>
        </div>
      </template>
    </ion-content>
    <academic-modal :is-open="showAcademic" @dismiss="showAcademic = false" />
</ion-page>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import {
  IonPage,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonContent,
  IonButtons,
  IonButton,
  IonIcon,
  IonCard,
  IonCardContent,
  IonSelect,
  IonSelectOption,
  IonChip,
  IonBadge,
  IonRefresher,
  IonRefresherContent,
} from '@ionic/vue';
import { refreshOutline, statsChartOutline, alertCircleOutline, funnelOutline, closeOutline, chevronDownOutline,
  chevronUpOutline,
} from 'ionicons/icons';
import { useGradesStore } from '@/stores/grades';
import type { Grade } from '@/types/campus';
import { NativeService, ImpactStyle, NotificationType } from '@/services/native';
import {
  formatTermLabel,
  formatGradeMeta,
  isExcellentScore,
  sortGrades,
  filterGrades,
  countGradeFilters,
  emptyGradeFilterSelection,
  type GradeSortKey,
  type GradeFilterSelection,
} from '@/utils/gradeDisplay';
import { formatTermShortLabel } from '@/utils/termOptions';
import ViewStatePanel from '@/components/common/ViewStatePanel.vue';
import CacheAgeLabel from '@/components/common/CacheAgeLabel.vue';
import GpaCalculator from '@/components/grades/GpaCalculator.vue';
import AcademicModal from '@/components/campus/AcademicModal.vue';

const gradesStore = useGradesStore();

const sortBy = ref<GradeSortKey>('serial');
const showFilterPanel = ref(false);
const showAcademic = ref(false);
const showOtherTools = ref(false);
const showGpaCalculator = ref(false);
const filterSelection = ref<GradeFilterSelection>(emptyGradeFilterSelection());

type FilterCategoryKey = keyof GradeFilterSelection;
interface FilterOptionDef {
  key: string;
  label: string;
  count: number;
}
interface FilterCategoryDef {
  key: FilterCategoryKey;
  label: string;
  options: FilterOptionDef[];
}

// 成绩逐档与课程性质为固定选项；课程类别（精品类等特殊分类）与选修类型
// 按实际出现的值动态生成（计数降序），只显示出现的。
const filterCategories = computed<FilterCategoryDef[]>(() => {
  const counts = filterCounts.value;
  const dynamicOptions = (map: Record<string, number>): FilterOptionDef[] =>
    Object.entries(map)
      .map(([key, count]) => ({ key, label: key, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-Hans-CN'));
  const defs: FilterCategoryDef[] = [
    {
      key: 'status',
      label: '成绩',
      options: [
        { key: 'excellent', label: '优', count: counts.excellent },
        { key: 'good', label: '良', count: counts.good },
        { key: 'medium', label: '中', count: counts.medium },
        { key: 'pass', label: '及格', count: counts.pass },
        { key: 'failed', label: '不及格', count: counts.failed },
      ],
    },
    {
      key: 'nature',
      label: '课程性质',
      options: [
        { key: 'required', label: '必修', count: counts.required },
        { key: 'elective', label: '选修', count: counts.elective },
      ],
    },
    { key: 'category', label: '课程类别', options: dynamicOptions(counts.category) },
    { key: 'electiveType', label: '选修类型', options: dynamicOptions(counts.electiveType) },
  ];
  // 计数为 0 的选项隐藏（已选中的保留以便取消）；类别内无可选项时整类隐藏
  return defs
    .map((category) => ({
      ...category,
      options: category.options.filter(
        (option) => option.count > 0 || isFilterSelected(category.key, option.key)
      ),
    }))
    .filter((category) => category.options.length > 0);
});

const isFilterSelected = (category: FilterCategoryKey, key: string): boolean =>
  (filterSelection.value[category] as string[]).includes(key);

const toggleFilterOption = (category: FilterCategoryKey, key: string) => {
  const list = filterSelection.value[category] as string[];
  filterSelection.value = {
    ...filterSelection.value,
    [category]: list.includes(key) ? list.filter((k) => k !== key) : [...list, key],
  };
};

const clearFilters = () => {
  filterSelection.value = emptyGradeFilterSelection();
};

const selectedFilterTags = computed(() =>
  filterCategories.value.flatMap((category) =>
    category.options
      .filter((option) => isFilterSelected(category.key, option.key))
      .map((option) => ({ category: category.key, key: option.key, label: option.label }))
  )
);
const selectedFilterCount = computed(() => selectedFilterTags.value.length);

onMounted(async () => {
  await gradesStore.loadCachedGrades();
  // 旧缓存的学期只有序数（1/2，学年已丢失无法本地修复）时自动重新同步一次。
  const cached = gradesStore.grades;
  if (cached.length > 0 && cached.every((g) => /^[123]$/.test(g.term || ''))) {
    await gradesStore.refreshFromParser();
  }
});

const isAllTerms = computed(() => gradesStore.selectedTerm === 'all');
const summary = computed(() => gradesStore.currentSummary);

const failedCreditsVal = computed(() => {
  if (summary.value.failedCredits !== undefined) return summary.value.failedCredits;
  return gradesStore.filteredGrades
    .filter((g) => g.isPassed === false)
    .reduce((sum, g) => sum + (Number(g.credits) || 0), 0);
});

const failedCountVal = computed(() => {
  if (summary.value.failedCourseCount !== undefined) return summary.value.failedCourseCount;
  return gradesStore.filteredGrades.filter((g) => g.isPassed === false).length;
});

const filterCounts = computed(() => countGradeFilters(gradesStore.filteredGrades));

interface GradeGroupSection {
  term: string;
  gpa: number;
  earnedCredits: number;
  failedCount: number;
  failedCredits: number;
  items: Grade[];
}

const groupedSections = computed<GradeGroupSection[]>(() => {
  const base = filterGrades(gradesStore.filteredGrades, filterSelection.value);

  const byTerm = new Map<string, Grade[]>();
  for (const g of base) {
    const termKey = g.term || '未知学期';
    const arr = byTerm.get(termKey) || [];
    arr.push(g);
    byTerm.set(termKey, arr);
  }

  const orderedTerms = Array.from(byTerm.keys()).sort((a, b) => b.localeCompare(a));

  return orderedTerms.map((term) => {
    const rawTermGrades = gradesStore.grades.filter((g) => (g.term || '未知学期') === term);
    let totalCred = 0;
    let earnedCred = 0;
    let failedCred = 0;
    let failedCnt = 0;
    let weightedPt = 0;
    for (const g of rawTermGrades) {
      const c = Number(g.credits) || 0;
      const p = Number(g.point) || 0;
      totalCred += c;
      weightedPt += c * p;
      if (g.isPassed === false) {
        failedCred += c;
        failedCnt += 1;
      } else {
        earnedCred += c;
      }
    }

    const officialTermGpa = gradesStore.termGpaMap[term];
    const gpa =
      officialTermGpa !== undefined
        ? officialTermGpa
        : totalCred > 0
          ? Number((weightedPt / totalCred).toFixed(2))
          : 0;

    return {
      term,
      gpa,
      earnedCredits: Number(earnedCred.toFixed(1)),
      failedCount: failedCnt,
      failedCredits: Number(failedCred.toFixed(1)),
      items: sortGrades(byTerm.get(term) || [], sortBy.value),
    };
  });
});

const onTermChange = (event: CustomEvent) => {
  gradesStore.setSelectedTerm(event.detail.value || 'all');
  NativeService.impact(ImpactStyle.Light);
};

const onSortChange = (event: CustomEvent) => {
  sortBy.value = (event.detail.value as GradeSortKey) || 'serial';
  NativeService.selectionChanged();
};

const resetViewFilters = () => {
  clearFilters();
  sortBy.value = 'serial';
  gradesStore.setSelectedTerm('all');
};

const handleManualRefresh = async () => {
  await NativeService.impact(ImpactStyle.Medium);
  await gradesStore.refreshFromParser();
  await NativeService.notification(
    gradesStore.error ? NotificationType.Error : NotificationType.Success
  );
};

const handlePullRefresh = async (event: CustomEvent) => {
  try {
    await gradesStore.refreshFromParser();
    await NativeService.impact(ImpactStyle.Light);
  } finally {
    (event.target as any)?.complete();
  }
};
</script>

<style scoped>
/* ================= 缓存标注条（功能 3） ================= */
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

.overview-card {
  margin: 14px 14px 10px;
  background: var(--tj-overview-gradient);
  color: var(--tj-overview-text);
  border-radius: 14px;
  box-shadow: var(--tj-shadow-card);
}

/* 其他工具：单行折叠，展开后两列小入口 */
.other-tools {
  margin: 0 14px 10px;
  background: var(--tj-surface-card);
  border-radius: 12px;
  box-shadow: var(--tj-shadow-card);
  overflow: hidden;
}

.other-tools-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px 14px;
  border: none;
  background: none;
  font-size: var(--tj-font-body-sm);
  font-weight: 600;
  color: var(--tj-text-primary);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.other-tools-hint {
  font-size: var(--tj-font-caption);
  font-weight: 400;
  color: var(--tj-text-muted);
}

.other-tools-toggle ion-icon {
  margin-left: auto;
  color: var(--tj-text-muted);
}

.other-tools-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding: 0 12px 12px;
}

.other-tool-entry {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 12px;
  border: 1px solid var(--tj-border-subtle);
  border-radius: 10px;
  background: var(--tj-surface-subtle);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  text-align: left;
}

.other-tool-entry.active {
  border-color: transparent;
  background: var(--tj-primary-soft-bg);
}

.other-tool-name {
  font-size: var(--tj-font-body-sm);
  font-weight: 600;
  color: var(--tj-text-primary);
}

.other-tool-desc {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
}

.other-tools :deep(.gpa-calculator-card) {
  margin: 0 12px 12px;
  box-shadow: none;
  border: 1px solid var(--tj-border-subtle);
}

.overview-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  text-align: center;
}

.overview-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
}

.overview-label {
  font-size: 11px;
  opacity: 0.88;
  white-space: nowrap;
}

.overview-item {
  min-width: 0;
}

.overview-value {
  font-size: 19px;
  font-weight: 700;
  margin-top: 4px;
}

.overview-value.gpa {
  font-size: 22px;
  color: var(--tj-overview-accent);
}

.overview-value.warn-accent {
  color: #ffd1d6;
}

.overview-subnote {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.2);
  text-align: center;
  font-size: var(--tj-font-caption);
  opacity: 0.92;
}

.controls-panel {
  padding: 8px 14px 10px;
  background: var(--tj-surface-subtle);
  border-top: 1px solid var(--tj-border-subtle);
  border-bottom: 1px solid var(--tj-border-subtle);
}

.selects-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.select-field {
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px;
  border-radius: 8px;
  background: var(--tj-surface-card);
  border: 1px solid var(--tj-border-subtle);
  min-height: 38px;
}

.field-label {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
  margin-right: 4px;
  flex-shrink: 0;
}

.select-field ion-select {
  flex: 1;
  min-width: 0;
  font-size: var(--tj-font-caption);
  font-weight: 600;
  color: var(--tj-text-primary);
  --padding-start: 2px;
  --padding-end: 0;
}

.filter-entry-row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.filter-panel {
  padding: 0;
}

.filter-chips-row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.filter-category h4 {
  margin: 16px 0 4px;
  font-size: var(--tj-font-body-sm);
}

.filter-chips-row ion-chip {
  margin: 0;
  height: 28px;
  font-size: var(--tj-font-caption);
}

.term-groups-wrapper {
  padding: 12px 14px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.term-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.term-summary-header {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--tj-surface-subtle);
  border: 1px solid var(--tj-border-subtle);
}

.term-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.term-title-row h3 {
  margin: 0;
  font-size: var(--tj-font-body-sm);
  font-weight: 700;
  color: var(--tj-text-primary);
}

.term-gpa-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--tj-primary-soft-bg);
  color: var(--tj-primary-soft-text);
  font-size: var(--tj-font-caption);
  font-weight: 600;
  flex-shrink: 0;
}

.term-metrics-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
  font-size: var(--tj-font-caption);
  color: var(--tj-text-secondary);
}

.failed-tag {
  color: var(--tj-danger-soft-text);
  font-weight: 600;
}

.grade-cards-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.grade-card {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding: 12px;
  border-radius: 10px;
  background: var(--tj-surface-card);
  border: 1px solid var(--tj-border-subtle);
  box-shadow: var(--tj-shadow-card);
}

.grade-card.is-failed {
  background: var(--tj-danger-soft-bg);
  border-color: var(--tj-danger-soft-border);
  border-left: 4px solid var(--ion-color-danger);
}

.grade-main {
  flex: 1;
  min-width: 0;
}

.grade-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.grade-serial {
  font-size: 11px;
  font-family: monospace;
  color: var(--tj-text-muted);
}

.grade-name {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: var(--tj-font-body);
  font-weight: 600;
  color: var(--tj-text-primary);
}

.status-pill {
  font-size: 10px;
  padding: 2px 6px;
  flex-shrink: 0;
  white-space: nowrap;
}

.grade-meta {
  margin: 5px 0 0;
  font-size: var(--tj-font-caption);
  color: var(--tj-text-secondary);
  line-height: 1.4;
}

.grade-sub-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
  font-size: 11px;
  color: var(--tj-text-muted);
}

.grade-score-col {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  flex-shrink: 0;
}

.score-value {
  font-size: 19px;
  font-weight: 700;
  color: var(--tj-text-primary);
}

.score-value.excellent {
  color: var(--tj-success-text);
}

.score-value.failed {
  color: var(--tj-danger-soft-text);
}

.point-text {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-secondary);
  margin-top: 2px;
}

.pass-text {
  font-size: 11px;
  margin-top: 2px;
  font-weight: 600;
}

.text-passed {
  color: var(--tj-success-text);
}

.text-failed {
  color: var(--tj-danger-soft-text);
}

.cache-bar { gap: 8px; }
.cache-hint { flex-shrink: 0; }
.inline-error-content { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.inline-error-banner ion-button { flex-shrink: 0; }
</style>
