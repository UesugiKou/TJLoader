<template>
  <ion-page>
    <ion-header :translucent="true">
      <ion-toolbar color="primary">
        <ion-buttons slot="start" v-if="isGuestRoute">
          <ion-button @click="router.push('/guest')">
            <ion-icon slot="icon-only" :icon="arrowBackOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
        <ion-title>校园服务</ion-title>
      </ion-toolbar>

    </ion-header>

    <ion-content :fullscreen="true">
      <!-- 校历卡片置顶：与课表页正在上课/下节课卡片同款 -->
      <ion-card v-if="calendarItems.length" class="calendar-card">
        <ion-card-content>
          <div class="calendar-top">
            <div class="calendar-main">
              <div class="calendar-label">
                <ion-icon :icon="calendarOutline"></ion-icon>
                <span>校历 · 下一节点</span>
                <span class="calendar-year">2026-2027 学年</span>
              </div>
              <h3 class="calendar-name">{{ calendarItems[0].label }}</h3>
              <div class="calendar-meta">{{ calendarItems[0].date }}</div>
            </div>
            <div class="calendar-countdown">
              <div class="calendar-countdown-text">{{ calendarItems[0].daysLeft === 0 ? '今天' : `还有 ${calendarItems[0].daysLeft} 天` }}</div>
              <div class="calendar-countdown-sub">以学校通知为准</div>
            </div>
          </div>
          <div v-for="item in calendarItems.slice(1, 4)" :key="item.date + item.label" class="calendar-row">
            <span>{{ item.label }}</span>
            <span class="calendar-row-meta">{{ item.date }} · {{ item.daysLeft === 0 ? '今天' : `还有 ${item.daysLeft} 天` }}</span>
          </div>
        </ion-card-content>
      </ion-card>

      <ion-list-header class="fold-header" @click="showInApp = !showInApp">
        <ion-label>应用内功能</ion-label>
        <ion-icon :icon="showInApp ? chevronUpOutline : chevronDownOutline"></ion-icon>
      </ion-list-header>
      <template v-if="showInApp">
        <!-- 图书馆空间预约：应用内原生预约 -->
        <ion-list :inset="true">
          <ion-item button :detail="true" class="service-item" @click="showLibrarySpace = true">
            <ion-icon :icon="libraryOutline" slot="start" color="success"></ion-icon>
            <ion-label class="service-label">
              <h2 class="service-name">图书馆座位/研习室预约</h2>
              <p class="service-desc">嘉定/四平路等校区座位与研习室查询、预约与取消</p>
            </ion-label>
            <ion-badge color="success">应用内预约</ion-badge>
          </ion-item>
          <ion-item button :detail="true" class="service-item" @click="showAcademic = true">
            <ion-icon :icon="schoolOutline" slot="start" color="primary"></ion-icon>
            <ion-label class="service-label">
              <h2 class="service-name">教务查询</h2>
              <p class="service-desc">选课追踪、培养方案、劳动学时、专业排名</p>
            </ion-label>
            <ion-badge color="primary">应用内查询</ion-badge>
          </ion-item>
          <ion-item button :detail="true" class="service-item" @click="showShuttle = true">
            <ion-icon :icon="busOutline" slot="start" color="tertiary"></ion-icon>
            <ion-label class="service-label">
              <h2 class="service-name">嘉定校区班车</h2>
              <p class="service-desc">各线路下一班与时刻表、乘车点与预约规则</p>
            </ion-label>
            <ion-badge color="tertiary">时刻表</ion-badge>
          </ion-item>
        </ion-list>

      </template>
      <ion-list-header class="fold-header" @click="showLinks = !showLinks">
        <ion-label>网址导航 <ion-note class="section-note">外部浏览器打开</ion-note></ion-label>
        <ion-icon :icon="showLinks ? chevronUpOutline : chevronDownOutline"></ion-icon>
      </ion-list-header>
      <template v-if="showLinks">
        <ion-list :inset="true">
          <ion-item
            v-for="link in CAMPUS_KEY_LINKS"
            :key="link.url"
            button
            :detail="true"
            class="service-item"
            @click="openCampusLink(link)"
          >
            <ion-icon :icon="iconFor(link.domain)" slot="start" :color="colorFor(link.domain)"></ion-icon>
            <ion-label class="service-label">
              <div class="service-title-row">
                <h2 class="service-name">{{ link.name }}</h2>
                <ion-badge v-if="link.campusNetworkOnly" color="warning" class="campus-net-badge">
                  需校内网络
                </ion-badge>
              </div>
              <p class="service-desc">{{ link.desc }}</p>
              <p class="service-domain">{{ link.domain }}</p>
            </ion-label>
          </ion-item>
        </ion-list>
      </template>
      <ion-list-header class="fold-header" @click="showCatalog = !showCatalog">
        <ion-label>服务导航 ({{ totalCount }})</ion-label>
        <ion-icon :icon="showCatalog ? chevronUpOutline : chevronDownOutline"></ion-icon>
      </ion-list-header>
      <template v-if="showCatalog">
        <ion-segment :value="selectedSystem" @ionChange="handleSystemChange" class="catalog-segment">
          <ion-segment-button value="all"><ion-label>全部 ({{ totalCount }})</ion-label></ion-segment-button>
          <ion-segment-button value="1-system"><ion-label>1-system ({{ systemStats['1-system'] }})</ion-label></ion-segment-button>
          <ion-segment-button value="one-stop"><ion-label>一网通办 ({{ systemStats['one-stop'] }})</ion-label></ion-segment-button>
        </ion-segment>
        <ion-searchbar v-model="searchQuery" placeholder="搜索功能、分类或关键词" :debounce="120" animated show-clear-button="focus"></ion-searchbar>
        <div class="filter-entry-bar">
          <ion-button size="small" fill="outline" @click="showFilterPanel = !showFilterPanel">
            <ion-icon slot="start" :icon="funnelOutline"></ion-icon>
            筛选{{ selectedCategories.length > 0 ? `（${selectedCategories.length}）` : '' }}
          </ion-button>
          <ion-chip v-for="name in selectedCategories" :key="name" color="primary" @click="toggleCategory(name)">
            {{ name }}<ion-icon :icon="closeOutline"></ion-icon>
          </ion-chip>
          <ion-button v-if="selectedCategories.length > 0" size="small" fill="clear" @click="clearCategories">清除</ion-button>
        </div>
        <!-- 分类筛选区：页面内展开，点选后列表实时更新 -->
        <div v-if="showFilterPanel" class="filter-panel">
          <div class="filter-chips-row">
            <ion-chip
              v-for="cat in visibleCategories"
              :key="cat.name"
              :color="isCategorySelected(cat.name) ? 'primary' : 'medium'"
              :outline="!isCategorySelected(cat.name)"
              @click="toggleCategory(cat.name)"
            >
              {{ cat.name }} ({{ cat.count }})
            </ion-chip>
          </div>
          <ion-button
            v-if="selectedCategories.length > 0"
            size="small"
            fill="clear"
            @click="clearCategories"
          >
            清除全部
          </ion-button>
        </div>

        <!-- 筛选重置栏（仅存在筛选条件时显示） -->
        <div v-if="hasActiveFilters" class="catalog-info-bar">
          <div class="info-left">
            <span>已应用筛选</span>
          </div>
          <ion-button size="small" fill="clear" @click="resetFilters">
            重置筛选
          </ion-button>
        </div>

        <!-- 检索结果分组列表 -->
        <div v-if="groupedEntries.length > 0" class="catalog-groups">
          <section v-for="group in groupedEntries" :key="group.key" class="catalog-group">
            <ion-list-header class="group-header">
              <ion-label>
                <span class="group-title">{{ group.category }}</span>
                <ion-badge
                  :color="group.sourceSystem === '1-system' ? 'primary' : 'tertiary'"
                  class="group-system-badge"
                >
                  {{ SOURCE_SYSTEM_SHORT_LABELS[group.sourceSystem] }}
                </ion-badge>
              </ion-label>
              <ion-note>{{ group.items.length }} 项</ion-note>
            </ion-list-header>

            <ion-list :inset="true" class="group-list">
              <ion-item
                v-for="entry in group.items"
                :key="entry.id"
                button
                :detail="true"
                class="catalog-entry-item"
                @click="openCatalogEntry(entry)"
              >
                <ion-icon
                  slot="start"
                  :icon="entry.sourceSystem === '1-system' ? schoolOutline : compassOutline"
                  :color="entry.sourceSystem === '1-system' ? 'primary' : 'tertiary'"
                ></ion-icon>

                <ion-label class="ion-text-wrap">
                  <h3 class="entry-title">{{ entry.name }}</h3>
                  <p v-if="entry.description" class="entry-desc">{{ entry.description }}</p>
                  <div class="entry-meta-row">
                    <span class="meta-host">{{ getHostLabel(entry.entryUrl) }}</span>
                    <span v-if="entry.entryUrlIsPortalHome" class="meta-tag portal-tag">
                      门户入口
                    </span>
                    <span v-if="entry.requiresLogin" class="meta-tag login-tag">
                      <ion-icon :icon="lockClosedOutline"></ion-icon>
                      需登录
                    </span>
                  </div>
                </ion-label>
              </ion-item>
            </ion-list>
          </section>
        </div>

        <!-- 空结果状态 -->
        <div v-else class="empty-state">
          <ion-icon :icon="searchOutline" class="empty-icon"></ion-icon>
          <h4>未找到匹配的校内服务</h4>
          <p>可尝试更换关键词或切换“全部 / 1-system / 一网通办”分类范围。</p>
          <ion-button size="small" fill="outline" @click="resetFilters">
            重置筛选
          </ion-button>
        </div>
            </template>
      <library-space-modal
        :is-open="showLibrarySpace"
        @dismiss="showLibrarySpace = false"
      />
      <academic-modal :is-open="showAcademic" @dismiss="showAcademic = false" />
      <shuttle-modal :is-open="showShuttle" @dismiss="showShuttle = false" />


      <ion-toast
        :is-open="showToast"
        :message="toastMessage"
        :duration="2500"
        :color="toastColor"
        @didDismiss="showToast = false"
      ></ion-toast>
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  IonPage,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonContent,
  IonSegment,
  IonSegmentButton,
  IonSearchbar,
  IonChip,
  IonList,
  IonListHeader,
  IonItem,
  IonLabel,
  IonIcon,
  IonNote,
  IonBadge,
  IonCard,
  IonCardContent,
  IonToast,
} from '@ionic/vue';
import {
  schoolOutline,
  keyOutline,
  bookOutline,
  cardOutline,
  libraryOutline,
  downloadOutline,
  printOutline,
  compassOutline,
  videocamOutline,
  playCircleOutline,
  lockClosedOutline,
  searchOutline,
  arrowBackOutline,
  funnelOutline,
  closeOutline,
  busOutline,
  chevronDownOutline,
  chevronUpOutline,
  calendarOutline,
} from 'ionicons/icons';
import { NativeService, ImpactStyle } from '@/services/native';
import { openExternalUrl } from '@/services/externalBrowser';
import { CAMPUS_KEY_LINKS, type CampusKeyLink } from '@/services/campusLinks';
import LibrarySpaceModal from '@/components/campus/LibrarySpaceModal.vue';
import AcademicModal from '@/components/campus/AcademicModal.vue';
import ShuttleModal from '@/components/campus/ShuttleModal.vue';
import { upcomingCalendarEvents } from '@/services/schoolCalendar';
import {
  SOURCE_SYSTEM_SHORT_LABELS,
  getCatalogStats,
  getCategoriesBySystem,
  searchServiceCatalog,
  validateCatalogEntryUrl,
} from '@/services/serviceCatalog';
import type { CampusSourceSystem, ServiceCatalogEntry } from '@/types/campus';

const route = useRoute();
const router = useRouter();
const isGuestRoute = computed(() => route.path.startsWith('/guest'));

// 合并页分区：关键网址 / 服务目录。游客目录入口与旧 /tabs/catalog
// 重定向带 section=catalog 时直达服务目录。
const showLibrarySpace = ref(false);
const showAcademic = ref(false);
const showShuttle = ref(false);
const calendarItems = computed(() => upcomingCalendarEvents());
const showInApp = ref(true);
const showLinks = ref(false);
const showCatalog = ref(route.query.section === 'catalog' || isGuestRoute.value);

// ---------- 关键网址 ----------
const LINK_ICONS: Record<string, { icon: string; color: string }> = {
  'all.tongji.edu.cn': { icon: compassOutline, color: 'tertiary' },
  '1.tongji.edu.cn': { icon: schoolOutline, color: 'primary' },
  'iam.tongji.edu.cn': { icon: keyOutline, color: 'secondary' },
  'v.tongji.edu.cn': { icon: videocamOutline, color: 'danger' },
  'look.tongji.edu.cn': { icon: playCircleOutline, color: 'success' },
  'yjs.tongji.edu.cn': { icon: bookOutline, color: 'tertiary' },
  'ecard.tongji.edu.cn': { icon: cardOutline, color: 'warning' },
  'lib.tongji.edu.cn': { icon: libraryOutline, color: 'success' },
  'space.tongji.edu.cn': { icon: libraryOutline, color: 'success' },
  'software.tongji.edu.cn': { icon: downloadOutline, color: 'secondary' },
  'zzfw.tongji.edu.cn': { icon: printOutline, color: 'tertiary' },
};

const iconFor = (domain: string): string => LINK_ICONS[domain]?.icon || compassOutline;
const colorFor = (domain: string): string => LINK_ICONS[domain]?.color || 'primary';

const openCampusLink = async (link: CampusKeyLink) => {
  await NativeService.impact(ImpactStyle.Light);
  await openExternalUrl(link.url);
};

// ---------- 服务目录 ----------
const stats = getCatalogStats();
const totalCount = stats.total;
const systemStats = stats.bySystem;

const selectedSystem = ref<CampusSourceSystem | 'all'>('all');
/** 已选分类（多选并集）；为空等价全部分类 */
const selectedCategories = ref<string[]>([]);
const showFilterPanel = ref(false);
const searchQuery = ref<string>('');

const showToast = ref(false);
const toastMessage = ref('');
const toastColor = ref<'success' | 'warning' | 'danger'>('success');

const hasActiveFilters = computed(
  () =>
    selectedSystem.value !== 'all' ||
    selectedCategories.value.length > 0 ||
    searchQuery.value.trim().length > 0
);

/**
 * 分类计数随来源与搜索关键词联动（不含分类选择本身，
 * 否则选中一个分类后其余分类计数会归零无法继续多选）。
 */
const availableCategories = computed(() => {
  const categoryNames = getCategoriesBySystem(selectedSystem.value);
  const countMap = new Map<string, number>();

  for (const entry of searchServiceCatalog({
    query: searchQuery.value,
    sourceSystem: selectedSystem.value,
  })) {
    countMap.set(entry.category, (countMap.get(entry.category) ?? 0) + 1);
  }

  return categoryNames.map((name) => ({
    name,
    count: countMap.get(name) ?? 0,
  }));
});

/** 弹层平铺类别：计数为 0 的隐藏，已选的保留以便取消 */
const visibleCategories = computed(() =>
  availableCategories.value.filter(
    (cat) => cat.count > 0 || selectedCategories.value.includes(cat.name)
  )
);

const filteredEntries = computed(() =>
  searchServiceCatalog({
    query: searchQuery.value,
    sourceSystem: selectedSystem.value,
    categories: selectedCategories.value,
  })
);

interface EntryGroup {
  key: string;
  sourceSystem: CampusSourceSystem;
  category: string;
  items: ServiceCatalogEntry[];
}

const groupedEntries = computed<EntryGroup[]>(() => {
  const map = new Map<string, EntryGroup>();
  for (const entry of filteredEntries.value) {
    const key = `${entry.sourceSystem}:${entry.category}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        sourceSystem: entry.sourceSystem,
        category: entry.category,
        items: [],
      };
      map.set(key, group);
    }
    group.items.push(entry);
  }
  return Array.from(map.values());
});

const handleSystemChange = (event: CustomEvent) => {
  const next = event.detail.value as CampusSourceSystem | 'all';
  if (!next) return;
  selectedSystem.value = next;
  // 已选分类中不属于新来源的剔除，属于的保留
  const valid = new Set(getCategoriesBySystem(next));
  selectedCategories.value = selectedCategories.value.filter((name) => valid.has(name));
  NativeService.selectionChanged();
};

const isCategorySelected = (name: string) => selectedCategories.value.includes(name);

const toggleCategory = (name: string) => {
  selectedCategories.value = isCategorySelected(name)
    ? selectedCategories.value.filter((n) => n !== name)
    : [...selectedCategories.value, name];
  NativeService.selectionChanged();
};

const clearCategories = () => {
  selectedCategories.value = [];
  NativeService.selectionChanged();
};

const resetFilters = () => {
  selectedSystem.value = 'all';
  selectedCategories.value = [];
  searchQuery.value = '';
  NativeService.selectionChanged();
};

const getHostLabel = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url.split('/')[0].split(':')[0].toLowerCase();
  }
};

/**
 * 打开服务目录条目：严格校验 *.tongji.edu.cn 后在外部浏览器打开
 * （2026-12-12 内嵌沙箱下线，校园服务改为网址导航）。
 */
const openCatalogEntry = async (entry: ServiceCatalogEntry) => {
  if (!validateCatalogEntryUrl(entry.entryUrl)) {
    toastMessage.value = `已拦截非同济官方域名地址：${entry.entryUrl}`;
    toastColor.value = 'danger';
    showToast.value = true;
    return;
  }

  await NativeService.impact(ImpactStyle.Light);
  await openExternalUrl(entry.entryUrl);
};
</script>

<style scoped>
.fold-header {
  cursor: pointer;
  font-size: var(--tj-font-title);
  font-weight: 700;
  margin-top: 8px;
}
.fold-header ion-icon {
  margin-right: 16px;
  color: var(--tj-text-muted);
}
.catalog-segment {
  margin: 4px 16px 0;
}
.section-note {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
  flex-shrink: 0;
  margin-right: 16px;
}

.service-item {
  --padding-top: 10px;
  --padding-bottom: 10px;
}

.service-label {
  white-space: normal;
}

.service-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 4px;
}

.service-name {
  margin: 0;
  font-size: var(--tj-font-body);
  font-weight: 600;
  line-height: 1.35;
  color: var(--tj-text-primary);
}

.campus-net-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  line-height: 1.3;
}

.service-desc {
  margin: 0 0 4px;
  font-size: var(--tj-font-note);
  line-height: 1.5;
  color: var(--tj-text-secondary);
  white-space: normal;
}

.service-domain {
  margin: 0;
  font-size: var(--tj-font-caption);
  line-height: 1.4;
  color: var(--tj-text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.feature-quick-card {
  margin: 12px 16px 8px;
  border-radius: 12px;
  box-shadow: var(--tj-shadow-card);
  border-left: 4px solid var(--ion-color-primary);
}

.feature-quick-content {
  display: flex;
  align-items: center;
  gap: 12px;
}

.feature-quick-icon ion-icon {
  font-size: 32px;
}

.feature-quick-text {
  flex: 1;
  min-width: 0;
}

.feature-quick-content ion-badge {
  flex-shrink: 0;
  white-space: nowrap;
}

.feature-quick-icon {
  flex-shrink: 0;
}

.feature-quick-text h3 {
  margin: 0;
  font-size: var(--tj-font-title);
  font-weight: 700;
  line-height: 1.35;
  color: var(--tj-text-primary);
}

.feature-quick-text p {
  margin: 6px 0 0;
  font-size: var(--tj-font-note);
  line-height: 1.5;
  color: var(--tj-text-secondary);
}
.feature-quick-tertiary {
  border-left-color: var(--ion-color-tertiary);
}

.header-count-badge {
  margin-right: 12px;
  font-size: var(--tj-font-caption);
  font-weight: 600;
  color: var(--tj-primary-soft-text);
  --background: var(--ion-card-background);
}

.search-toolbar {
  --padding-top: 0;
  --padding-bottom: 4px;
}

.filter-entry-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 12px 10px;
  background: var(--ion-toolbar-background, var(--ion-background-color));
  border-bottom: 1px solid var(--tj-border-subtle);
}

.filter-entry-bar ion-chip {
  margin: 0;
  height: 28px;
  font-size: var(--tj-font-caption);
}

.filter-category h4 {
  margin: 16px 0 4px;
  font-size: var(--tj-font-body-sm);
}

.filter-panel {
  padding: 12px 14px 0;
}

.filter-chips-row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.filter-chips-row ion-chip {
  margin: 0;
  height: 28px;
  font-size: var(--tj-font-caption);
}

.catalog-info-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 8px 16px 0;
  padding: 2px 4px 2px 12px;
  border-radius: 10px;
  background: var(--tj-surface-subtle);
  border: 1px solid var(--tj-border-subtle);
  font-size: var(--tj-font-caption);
  color: var(--tj-text-secondary);
}

.info-left {
  display: flex;
  align-items: center;
  gap: 8px;
  line-height: 1.4;
}

.info-left ion-icon {
  font-size: var(--tj-font-title-lg);
  flex-shrink: 0;
}

.catalog-groups {
  padding-bottom: 24px;
}

.group-header {
  align-items: center;
  min-height: 0;
  padding: 12px 16px 2px;
  --inner-padding-end: 0;
}

.group-header ion-label {
  margin: 0;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.group-title {
  font-weight: 700;
  font-size: var(--tj-font-body);
}

.group-system-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 3px 6px;
}

.group-header ion-note {
  color: var(--tj-text-muted);
  font-size: var(--tj-font-caption);
  flex-shrink: 0;
  margin-left: 8px;
}

.group-list {
  margin-top: 4px;
  margin-bottom: 8px;
}

.catalog-entry-item {
  --padding-top: 10px;
  --padding-bottom: 10px;
}

.entry-title {
  text-wrap: balance;
  font-size: var(--tj-font-body);
  font-weight: 600;
  line-height: 1.35;
  color: var(--tj-text-primary);
  margin: 0 0 4px;
}

.entry-desc {
  font-size: var(--tj-font-note);
  color: var(--tj-text-secondary);
  white-space: normal;
  line-height: 1.5;
  margin: 0;
}

.entry-meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-top: 8px;
  font-size: var(--tj-font-caption);
  line-height: 1.4;
}

.meta-host {
  color: var(--tj-text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: var(--tj-font-caption);
  letter-spacing: 0.01em;
}

.meta-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.35;
}

.portal-tag {
  background: var(--tj-primary-soft-bg);
  color: var(--tj-primary-soft-text);
}

.login-tag {
  background: var(--tj-surface-subtle);
  color: var(--tj-text-secondary);
}

.empty-state {
  margin: 48px 24px;
  text-align: center;
  color: var(--tj-text-muted);
}

.empty-icon {
  font-size: 44px;
  margin-bottom: 8px;
}

.empty-state h4 {
  margin: 4px 0;
  font-size: var(--tj-font-title);
  color: var(--ion-text-color);
}

.empty-state p {
  font-size: var(--tj-font-note);
  line-height: 1.55;
  color: var(--tj-text-secondary);
  margin: 0 0 16px;
}

.calendar-card {
  margin: 12px 14px 4px;
  border-radius: 14px;
  border-left: 4px solid var(--ion-color-primary);
  box-shadow: var(--tj-shadow-card);
}
.calendar-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.calendar-main { flex: 1; min-width: 0; }
.calendar-label {
  display: flex; align-items: center; gap: 5px;
  font-size: var(--tj-font-caption); font-weight: 600; color: var(--ion-color-primary);
}
.calendar-year { font-weight: 400; color: var(--tj-text-muted); }
.calendar-name {
  margin: 4px 0 2px; font-size: var(--tj-font-title-lg); font-weight: 700; color: var(--tj-text-primary);
}
.calendar-meta { font-size: var(--tj-font-note); color: var(--tj-text-secondary); }
.calendar-countdown { text-align: right; flex-shrink: 0; max-width: 38%; }
.calendar-countdown-text { font-size: var(--tj-font-body); font-weight: 700; color: var(--ion-color-primary); }
.calendar-countdown-sub { font-size: 11px; color: var(--tj-text-muted); margin-top: 2px; }
.calendar-row {
  display: flex; justify-content: space-between; gap: 10px;
  font-size: var(--tj-font-note); color: var(--tj-text-secondary);
  padding-top: 8px; margin-top: 8px;
  border-top: 1px solid var(--tj-border-subtle);
}
.calendar-row-meta { color: var(--tj-text-muted); font-size: var(--tj-font-note); }
</style>
