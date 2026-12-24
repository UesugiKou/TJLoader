<template>
  <ion-page>
    <ion-header :translucent="true">
      <ion-toolbar color="primary">
        <ion-title>{{ activeSegment === 'schedule' ? '我的课表' : '考试安排' }}</ion-title>

        <!-- 右上角功能列表：课程表与考试安排保持一致（刷新 / 导出日历 / 视图切换）。
             教室使用情况入口在底部托盘中间，不再放右上角。 -->
        <ion-buttons slot="end">
          <ion-button
            @click="activeSegment === 'schedule' ? handleRefreshSchedule() : handleRefreshExams()"
            :disabled="activeSegment === 'schedule' ? scheduleStore.isLoading : campusStore.isLoadingExams"
            :title="activeSegment === 'schedule' ? '刷新课表' : '刷新考试安排'"
          >
            <ion-icon slot="icon-only" :icon="refreshOutline"></ion-icon>
          </ion-button>

          <!-- 导出日历 (.ics) / 同步到系统日历：课表与考试共用同一弹窗 -->
          <ion-button
            @click="openExportModal"
            :disabled="scheduleStore.courses.length === 0 && timedExamCount === 0"
            title="导出到系统日历"
          >
            <ion-icon slot="icon-only" :icon="calendarOutline"></ion-icon>
          </ion-button>

          <!-- 网格 / 列表视图模式切换（考试为卡片 / 紧凑列表） -->
          <ion-button @click="toggleViewMode" :title="viewMode === 'grid' ? '切换为列表视图' : '切换为网格视图'">
            <ion-icon slot="icon-only" :icon="viewMode === 'grid' ? listOutline : gridOutline"></ion-icon>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>

      <!-- 顶部业务切换分段器：[ 课程表 | 考试安排 ] -->
      <ion-toolbar>
        <ion-segment :value="activeSegment" @ionChange="onSegmentChange($event)">
          <ion-segment-button value="schedule">
            <ion-label>课程表</ion-label>
          </ion-segment-button>
          <ion-segment-button value="exams">
            <ion-label>考试安排 ({{ visibleExams.length }})</ion-label>
          </ion-segment-button>
        </ion-segment>
      </ion-toolbar>

    </ion-header>

    <ion-content :fullscreen="true">
      <!-- 学期切换行（紧凑一行）：左学期名 + 当前徽标，右缓存小字 + 下拉箭头，整行可点 -->
      <div
        v-if="termOptions.length > 0"
        role="button"
        tabindex="0"
        class="term-selector-bar"
        @click="showTermPicker = true"
      >
        <span class="term-picker-text">{{ selectedTermLabel }}</span>
        <ion-badge v-if="selectedTermIsCurrent" color="primary" class="term-current-badge">当前</ion-badge>
        <span class="term-bar-spacer"></span>
        <cache-age-label
          :updated-at="activeSegment === 'schedule' ? scheduleStore.lastUpdatedAt : campusStore.examsLastUpdatedAt"
        />
        <ion-icon :icon="chevronDownOutline" class="term-picker-chevron"></ion-icon>
      </div>
      <div v-else class="cache-bar">
        <cache-age-label
          :updated-at="activeSegment === 'schedule' ? scheduleStore.lastUpdatedAt : campusStore.examsLastUpdatedAt"
        />
      </div>
      <!-- 下拉刷新 -->
      <ion-refresher slot="fixed" @ionRefresh="handlePullRefresh($event)">
        <ion-refresher-content pulling-text="下拉刷新数据..." refreshing-spinner="circles"></ion-refresher-content>
      </ion-refresher>

      <!-- ====================== 视图 1：课程表 ====================== -->
      <div v-if="activeSegment === 'schedule'">
        <!-- 功能 2：下一节课 + 倒计时 -->
        <next-class-card />

        <!-- 置顶班车：倒计时，到时自动取消 -->
        <ion-card v-if="pinnedShuttle" class="pinned-shuttle-card">
          <ion-card-content>
            <div class="pinned-row">
              <ion-icon :icon="busOutline" color="primary"></ion-icon>
              <div class="pinned-main">
                <div class="pinned-title">{{ pinnedShuttle.time }} {{ pinnedShuttle.lineName }}</div>
                <div class="pinned-sub">{{ pinnedShuttle.directionLabel }} · {{ pinnedShuttle.from }}</div>
              </div>
              <ion-badge color="primary">{{ pinnedCountdown }}</ion-badge>
              <ion-button size="small" fill="clear" @click="unpinShuttle">取消置顶</ion-button>
            </div>
          </ion-card-content>
        </ion-card>

        <school-calendar-card v-if="calendarPrefs.visible && calendarPrefs.placement === 'schedule'" />

        <!-- 班车班次在独立班车页浏览/选班置顶，课表页只留置顶卡片 -->
        <div class="overlay-bar">
          <ion-button size="small" fill="outline" @click="showShuttle = true">查看班车</ion-button>
          <ion-button size="small" fill="outline" @click="openEventEditor(null)">添加日程</ion-button>
        </div>

        <!-- 若已有缓存数据但本次刷新解析失败，顶部展示可重试错误条（不丢失已渲染课表） -->
        <div v-if="scheduleStore.error && scheduleStore.courses.length > 0" class="inline-error-banner" role="alert">
          <div class="inline-error-content">
            <ion-icon :icon="alertCircleOutline" color="danger"></ion-icon>
            <span>{{ scheduleStore.error }}</span>
          </div>
          <ion-button size="small" fill="clear" color="danger" @click="handleRefreshSchedule">重试同步</ion-button>
        </div>

        <!-- 统一状态分支：1. 加载骨架屏 -> 2. 解析错误 -> 3. 空状态 -> 4. 课表内容 -->
        <view-state-panel
          v-if="scheduleStore.isLoading && scheduleStore.courses.length === 0"
          state="loading"
          variant="schedule"
          title="正在解析课表数据..."
        />

        <view-state-panel
          v-else-if="scheduleStore.error && scheduleStore.courses.length === 0"
          state="error"
          title="课表同步或解析失败"
          :message="scheduleStore.error"
          action-label="重新同步课表"
          @action="handleRefreshSchedule"
        />

        <view-state-panel
          v-else-if="scheduleStore.courses.length === 0 && customEvents.length === 0"
          state="empty"
          :icon="calendarOutline"
          title="暂无课表数据"
          message="当前学期暂无已同步课表，点击下方按钮同步。"
          action-label="同步课表"
          @action="handleRefreshSchedule"
        />

        <template v-else>
          <!-- 周次切换工具条 -->
          <div class="week-toolbar">
            <ion-button size="small" fill="clear" @click="changeWeek(-1)" :disabled="scheduleStore.currentWeek <= 1">
              <ion-icon slot="icon-only" :icon="chevronBackOutline"></ion-icon>
            </ion-button>

            <div class="week-display" @click="showWeekPicker = true">
              <span class="week-title">第 {{ scheduleStore.currentWeek }} 周</span>
              <span class="week-sub">本周 {{ scheduleStore.coursesForCurrentWeek.length }} 门课程</span>
            </div>

            <ion-button size="small" fill="clear" @click="changeWeek(1)" :disabled="scheduleStore.currentWeek >= scheduleStore.totalWeeks">
              <ion-icon slot="icon-only" :icon="chevronForwardOutline"></ion-icon>
            </ion-button>
          </div>

          <!-- 当前周无课提示（全学期有课，仅本周空闲） -->
          <div v-if="scheduleStore.coursesForCurrentWeek.length === 0" class="empty-week-banner">
            <ion-icon :icon="calendarOutline" color="medium"></ion-icon>
            <span>第 {{ scheduleStore.currentWeek }} 周暂无课程</span>
          </div>

          <!-- 模式 A：7x11 经典周课表网格视图（经 1.tongji.edu.cn 实测从 7x12 修正为 7x11） -->
          <div v-if="viewMode === 'grid'" class="timetable-grid-wrapper">
            <div class="timetable-grid">
              <!-- 顶部表头：周一 ~ 周日 -->
              <div class="grid-header-row">
                <div class="grid-corner-cell">节\周</div>
                <div
                  v-for="day in 7"
                  :key="day"
                  class="grid-header-cell"
                  :class="{ 'today-header': isToday(day) }"
                >
                  <div class="day-text">周{{ dayName(day) }}</div>
                  <div class="day-date">{{ headerDateLabel(day) }}</div>
                  <div v-if="isToday(day)" class="today-dot">今日</div>
                </div>
              </div>

              <!-- 主网格体：11节次与课程卡片 -->
              <div class="grid-body">
                <!-- 左侧节次与时间轴列 -->
                <div class="time-col">
                  <div v-for="sec in 11" :key="sec" class="time-cell">
                    <span class="sec-num">{{ sec }}</span>
                    <span class="sec-time">{{ getSectionStartTime(sec) }}</span>
                  </div>
                </div>

                <!-- 7 天列内容容器 -->
                <div class="days-container">
                  <!-- 底部网格背景线 -->
                  <div class="grid-background-matrix">
                    <div v-for="sec in 11" :key="`row-${sec}`" class="matrix-row">
                      <div
                        v-for="day in 7"
                        :key="`cell-${sec}-${day}`"
                        class="matrix-cell"
                        :class="{ 'today-column': isToday(day) }"
                      ></div>
                    </div>
                  </div>

                  <!-- 浮层课程块 -->
                  <div
                    v-for="course in scheduleStore.coursesForCurrentWeek"
                    :key="course.id"
                    class="course-tile"
                    :class="{ 'tile-span-1': course.endSection <= course.startSection }"
                    :style="getCourseTileStyle(course)"
                    @click="openCourseDetail(course)"
                  >
                    <div class="tile-inner">
                      <div class="tile-name">{{ course.name }}</div>
                      <div class="tile-location" v-if="course.location">{{ course.location }}</div>
                    </div>
                  </div>
                </div>

                <!-- 自定义日程块（虚线边框与课程区分） -->
                <div
                  v-for="occ in weekCustomOccurrences"
                  :key="`${occ.event.id}-${occ.date}`"
                  class="course-tile custom-event-tile"
                  :style="getCustomTileStyle(occ)"
                  @click="openEventEditor(occ.event)"
                >
                  <div class="tile-inner">
                    <div class="tile-name">{{ occ.event.title }}</div>
                    <div class="tile-location" v-if="occ.event.location">{{ occ.event.location }}</div>
                  </div>
                </div>

                <!-- 当前时间红线：仅查看当前周且当前时间在节次时段内时显示 -->
                <div
                  v-if="timeLineTopPercent !== null"
                  class="current-time-line"
                  :style="{ top: timeLineTopPercent + '%' }"
                ></div>
              </div>
            </div>
          </div>

          <!-- 模式 B：卡片列表视图（单日显示，） -->
          <div
            v-else
            class="course-list-wrap"
            @touchstart.passive="onListTouchStart"
            @touchend.passive="onListTouchEnd"
          >
            <div class="weekday-indicator">
              <button
                v-for="d in 7"
                :key="d"
                type="button"
                class="weekday-chip"
                :class="{ active: listDay === d }"
                @click="selectListDay(d)"
              >
                周{{ dayName(d) }}
                <span v-if="isToday(d)" class="today-mark"></span>
              </button>
            </div>

            <ion-list lines="none" class="course-list">
              <ion-item-divider class="day-divider">
                <ion-label>第 {{ scheduleStore.currentWeek }} 周 · 周{{ dayName(listDay) }}</ion-label>
                <ion-note slot="end" v-if="isToday(listDay)" color="primary">今天</ion-note>
              </ion-item-divider>

              <div v-if="getCoursesByDay(listDay).length === 0" class="empty-day">
                <ion-text color="medium">本日暂无课程安排</ion-text>
              </div>

            <ion-card
              v-for="course in getCoursesByDay(listDay)"
              :key="course.id"
              class="course-card"
              :style="{ borderLeft: '4px solid ' + (course.color || '#005bac') }"
              button
              @click="openCourseDetail(course)"
            >
              <ion-card-header>
                <div class="course-card-top">
                  <ion-card-title class="course-title">{{ course.name }}</ion-card-title>
                  <ion-badge color="primary">第 {{ course.startSection }}-{{ course.endSection }} 节</ion-badge>
                </div>
              </ion-card-header>
              <ion-card-content>
                <div class="course-info-row" v-if="course.location">
                  <ion-icon :icon="locationOutline"></ion-icon>
                  <span>{{ course.location }}</span>
                </div>
                <div class="course-info-row" v-if="course.teacher">
                  <ion-icon :icon="personOutline"></ion-icon>
                  <span>{{ course.teacher }}</span>
                </div>
                <div v-if="course.startTime && course.endTime" class="course-time-row">
                  <ion-icon :icon="timeOutline"></ion-icon>
                  <span>{{ course.startTime }} - {{ course.endTime }}</span>
                </div>
              </ion-card-content>
            </ion-card>

            <ion-card
              v-for="occ in customOccurrencesByDay(listDay)"
              :key="`ce-${occ.event.id}-${occ.date}`"
              class="course-card custom-event-card"
              button
              @click="openEventEditor(occ.event)"
            >
              <ion-card-header>
                <div class="course-card-top">
                  <ion-card-title class="course-title">{{ occ.event.title }}</ion-card-title>
                  <ion-badge color="tertiary">日程</ion-badge>
                </div>
              </ion-card-header>
              <ion-card-content>
                <div class="course-info-row" v-if="occ.event.location">
                  <ion-icon :icon="locationOutline"></ion-icon>
                  <span>{{ occ.event.location }}</span>
                </div>
                <div class="course-time-row">
                  <ion-icon :icon="timeOutline"></ion-icon>
                  <span>{{ minutesText(occ.startMinutes) }} - {{ minutesText(occ.endMinutes) }}</span>
                </div>
                <div class="course-info-row" v-if="occ.event.note"><span>{{ occ.event.note }}</span></div>
              </ion-card-content>
            </ion-card>
            </ion-list>
          </div>
        </template>
      </div>

      <!-- ====================== 视图 2：期末考试日程 ====================== -->
      <div v-else class="exams-container">
        <div v-if="campusStore.examsError && visibleExams.length > 0" class="inline-error-banner" role="alert">
          <div class="inline-error-content">
            <ion-icon :icon="alertCircleOutline" color="danger"></ion-icon>
            <span>{{ campusStore.examsError }}</span>
          </div>
          <ion-button size="small" fill="clear" color="danger" @click="handleRefreshExams">重试同步</ion-button>
        </div>

        <view-state-panel
          v-if="campusStore.isLoadingExams && visibleExams.length === 0"
          state="loading"
          variant="exams"
          title="正在解析考试日程..."
        />

        <view-state-panel
          v-else-if="campusStore.examsError && visibleExams.length === 0"
          state="error"
          title="考试日程解析失败"
          :message="campusStore.examsError"
          action-label="重新同步考试"
          @action="handleRefreshExams"
        />

        <view-state-panel
          v-else-if="visibleExams.length === 0"
          state="empty"
          :icon="schoolOutline"
          title="暂无考试日程数据"
          message="当前学期暂无已开放的排考安排，可点击下方按钮刷新。"
          action-label="刷新考试日程"
          @action="handleRefreshExams"
        />

        <template v-else>
          <div class="exams-summary-bar">
            <span>
              共 <strong>{{ timedExamCount }}</strong> 场考试
              <template v-if="assessmentCount > 0"> · <strong>{{ assessmentCount }}</strong> 项考核</template>
            </span>
          </div>

          <ion-list lines="none" class="exam-list" :class="{ 'exam-list-compact': viewMode === 'list' }">
            <ion-card
              v-for="exam in visibleExams"
              :key="exam.id"
              class="exam-card"
              :class="`urgency-${exam.urgencyLevel}`"
            >
              <ion-card-header>
                <div class="exam-header-row">
                  <div class="exam-title-wrapper">
                    <ion-card-title class="exam-title">{{ exam.courseName }}</ion-card-title>
                    <ion-card-subtitle v-if="exam.courseCode">
                      {{ exam.courseCode }} · {{ exam.entryType === 'assessment' ? '非考试考核' : (exam.examType || '期末考试') }}
                    </ion-card-subtitle>
                  </div>
                  <ion-badge :color="getUrgencyColor(exam.urgencyLevel)" class="countdown-badge">
                    {{ exam.entryType === 'assessment' ? '考核项' : exam.countdownText }}
                  </ion-badge>
                </div>
              </ion-card-header>

              <ion-card-content>
                <div v-if="exam.entryType === 'assessment'" class="exam-detail-grid">
                  <div class="detail-cell">
                    <span class="cell-label">考核方式：</span>
                    <span class="cell-value">{{ exam.remarks || exam.examType || '非考试考核' }}</span>
                  </div>
                  <div class="detail-cell" v-if="exam.deferExamButtonEnabled === false">
                    <span class="cell-label">缓考操作：</span>
                    <span class="cell-value">不支持申请缓考</span>
                  </div>
                </div>

                <div v-else class="exam-detail-grid">
                  <div class="detail-cell">
                    <span class="cell-label">考试时间：</span>
                    <span class="cell-value time-val">
                      {{ exam.date }}
                      <template v-if="examWeekdayLabel(exam)"> {{ examWeekdayLabel(exam) }}</template>
                      <template v-if="exam.week"> 第{{ exam.week }}周</template>
                      <template v-if="exam.startTime && exam.endTime"> {{ exam.startTime }} - {{ exam.endTime }}</template>
                    </span>
                  </div>
                  <div class="detail-cell">
                    <span class="cell-label">考场地点：</span>
                    <span class="cell-value location-val">{{ exam.location }}</span>
                  </div>
                  <div class="detail-cell" v-if="exam.examStatus">
                    <span class="cell-label">考试情况：</span>
                    <span class="cell-value">{{ exam.examStatus }}</span>
                  </div>
                  <div class="detail-cell" v-if="exam.seatNumber">
                    <span class="cell-label">分配座号：</span>
                    <span class="cell-value seat-val">第 <strong>{{ exam.seatNumber }}</strong> 座</span>
                  </div>
                </div>
              </ion-card-content>
            </ion-card>
          </ion-list>
        </template>
      </div>

      <!-- ====================== 快速换周弹窗 ====================== -->
      <ion-modal
        :is-open="showWeekPicker"
        @didDismiss="showWeekPicker = false"
        :breakpoints="[0, 0.55, 0.85]"
        :initial-breakpoint="0.55"
        class="week-picker-modal"
      >
        <ion-header>
          <ion-toolbar color="primary">
            <ion-title>选择周次</ion-title>
            <ion-buttons slot="end">
              <ion-button @click="showWeekPicker = false">关闭</ion-button>
            </ion-buttons>
          </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding">
          <div class="week-picker-grid">
            <ion-button
              v-for="w in scheduleStore.totalWeeks"
              :key="w"
              :fill="scheduleStore.currentWeek === w ? 'solid' : 'outline'"
              color="primary"
              size="small"
              @click="selectWeekDirectly(w)"
            >
              第 {{ w }} 周<span v-if="w === actualCurrentWeek" class="week-picker-now">本周</span>
            </ion-button>
          </div>
        </ion-content>
      </ion-modal>

      <!-- ====================== 学期选择底部弹层 ====================== -->
      <ion-modal
        :is-open="showTermPicker"
        @didDismiss="showTermPicker = false"
        :breakpoints="[0, 0.55, 0.85]"
        :initial-breakpoint="0.55"
        class="term-picker-modal"
      >
        <ion-header>
          <ion-toolbar color="primary">
            <ion-title>选择学期</ion-title>
            <ion-buttons slot="end">
              <ion-button @click="showTermPicker = false">关闭</ion-button>
            </ion-buttons>
          </ion-toolbar>
        </ion-header>
        <ion-content>
          <ion-list lines="full" class="term-picker-list">
            <ion-item
              v-for="opt in termOptions"
              :key="opt.term"
              button
              :detail="false"
              :class="{ 'term-option-selected': opt.term === currentSelectedTerm }"
              @click="onTermChange(opt.term)"
            >
              <ion-label class="term-option-label">{{ formatTermOptionLabel(opt) }}</ion-label>
              <ion-badge v-if="opt.isCurrent" slot="end" color="primary" class="term-current-badge">当前</ion-badge>
              <ion-icon
                v-if="opt.term === currentSelectedTerm"
                slot="end"
                :icon="checkmarkOutline"
                color="primary"
                class="term-option-check"
              ></ion-icon>
            </ion-item>
          </ion-list>
          <p v-if="termOptions.length <= 1" class="term-picker-hint">
            同步课表后获取历史学期。
          </p>
        </ion-content>
      </ion-modal>

      <!-- ====================== 课程详情模态弹窗 ====================== -->

      <ion-modal :is-open="selectedCourse !== null" @didDismiss="onCourseDetailDismiss" class="course-detail-modal">
        <ion-header>
          <ion-toolbar color="primary">
            <ion-title>课程明细</ion-title>
            <ion-buttons slot="end">
              <ion-button @click="closeCourseDetail">
                <ion-icon slot="icon-only" :icon="closeOutline"></ion-icon>
              </ion-button>
            </ion-buttons>
          </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding" v-if="selectedCourse">
          <div class="detail-banner" :style="{ borderLeft: '6px solid ' + (selectedCourse.color || '#005bac') }">
            <h3>{{ selectedCourse.name }}</h3>
            <p v-if="selectedCourse.code">
              {{ selectedCourse.code }}
              <template v-if="selectedCourse.category"> · {{ selectedCourse.category }}</template>
            </p>
          </div>

          <ion-list lines="full">
            <ion-item v-if="selectedCourse.term">
              <ion-label class="ion-text-wrap">
                <p>所属学期</p>
                <h3>{{ formatTermLabel(selectedCourse.term) }}</h3>
              </ion-label>
            </ion-item>
            <ion-item>
              <ion-label class="ion-text-wrap">
                <p>授课教师</p>
                <h3>{{ selectedCourse.teacher || '未提供' }}</h3>
              </ion-label>
            </ion-item>
            <ion-item>
              <ion-label class="ion-text-wrap">
                <p>上课地点</p>
                <h3>{{ selectedCourse.location || '待定' }} ({{ selectedCourse.campus || '校区待定' }})</h3>
              </ion-label>
            </ion-item>
            <ion-item>
              <ion-label class="ion-text-wrap">
                <p>时间与节次</p>
                <h3>周{{ dayName(selectedCourse.dayOfWeek) }} 第 {{ selectedCourse.startSection }}-{{ selectedCourse.endSection }} 节</h3>
                <p v-if="selectedCourse.startTime">{{ selectedCourse.startTime }} - {{ selectedCourse.endTime }}</p>
              </ion-label>
            </ion-item>
            <ion-item>
              <ion-label class="ion-text-wrap">
                <p>开课周次</p>
                <h3>共 {{ selectedCourse.weeks.length }} 周（{{ formatWeeksRange(selectedCourse.weeks) }}）</h3>
              </ion-label>
            </ion-item>
            <ion-item v-if="selectedCourse.credits">
              <ion-label class="ion-text-wrap">
                <p>课程学分</p>
                <h3>{{ selectedCourse.credits }} 学分</h3>
              </ion-label>
            </ion-item>
            <ion-item v-if="selectedCourse.remark">
              <ion-label class="ion-text-wrap">
                <p>备注信息</p>
                <h3>{{ selectedCourse.remark }}</h3>
              </ion-label>
            </ion-item>
            <ion-item lines="none">
              <ion-label class="ion-text-wrap">
                <p>课程回放（Look 智慧教学）</p>
                <h3 v-if="replayState === 'loading'">正在匹配本次课堂回放…</h3>
                <template v-else-if="replayState === 'error'">
                  <h3>回放匹配失败</h3>
                  <p>{{ replayError }}</p>
                  <ion-button fill="outline" size="small" @click="loadReplay(selectedCourse)">
                    重新匹配回放
                  </ion-button>
                  <ion-button fill="clear" size="small" @click="openLookHome">
                    打开 Look 首页
                  </ion-button>
                </template>
                <template v-else-if="replayOutcome?.kind === 'sub'">
                  <h3>{{ replayOutcome.action.label }}</h3>
                  <p v-if="replayOutcome.sub.title">{{ replayOutcome.sub.title }}</p>
                  <ion-button
                    v-if="replayOutcome.action.openable"
                    expand="block"
                    @click="openReplayOutcome"
                  >
                    {{ replayOutcome.action.label }}
                  </ion-button>
                  <ion-button v-else expand="block" fill="outline" @click="openReplayOutcome">
                    打开 Look 课程页
                  </ion-button>
                </template>
                <template v-else-if="replayOutcome?.kind === 'course-page'">
                  <h3>已匹配到 Look 课程，未定位到本次课堂</h3>
                  <ion-button expand="block" fill="outline" @click="openReplayOutcome">
                    打开 Look 课程页
                  </ion-button>
                </template>
                <template v-else-if="replayOutcome?.kind === 'choose'">
                  <h3>{{ replayOutcome.reason }}</h3>
                  <ion-button
                    v-for="cand in replayOutcome.candidates"
                    :key="cand.id"
                    expand="block"
                    fill="outline"
                    @click="chooseReplayCandidate(cand.id)"
                  >
                    {{ cand.title }}<span v-if="cand.teachers.length"> · {{ cand.teachers.join('、') }}</span><span v-if="cand.termName"> · {{ cand.termName }}</span>
                  </ion-button>
                  <ion-button expand="block" fill="clear" @click="openReplayOutcome">
                    打开 Look 首页
                  </ion-button>
                </template>
                <template v-else-if="replayOutcome?.kind === 'home'">
                  <h3>{{ replayOutcome.reason }}</h3>
                  <ion-button expand="block" fill="outline" @click="openReplayOutcome">
                    打开 Look 首页
                  </ion-button>
                  <ion-button
                    expand="block"
                    fill="clear"
                    @click="selectedCourse && loadReplay(selectedCourse, true)"
                  >
                    重新匹配
                  </ion-button>
                </template>
                <p>外部浏览器打开，可能需要重新登录。</p>
              </ion-label>
            </ion-item>
          </ion-list>
        </ion-content>
      </ion-modal>

      <!-- ====================== 日历导出模态窗 ====================== -->
      <ion-modal :is-open="showExportModal" @didDismiss="showExportModal = false" class="export-modal">
        <ion-header>
          <ion-toolbar color="primary">
            <ion-title>导出与同步</ion-title>
            <ion-buttons slot="end">
              <ion-button @click="showExportModal = false">
                <ion-icon slot="icon-only" :icon="closeOutline"></ion-icon>
              </ion-button>
            </ion-buttons>
          </ion-toolbar>
        </ion-header>

        <ion-content class="ion-padding">
          <ion-item-divider class="export-section-title">
            <ion-label>导入课程选择（{{ selectedImportGroupCount }}/{{ importGroups.length }} 门）</ion-label>
            <ion-button slot="end" fill="clear" size="small" @click="handleSelectAllImportCourses">
              全选课程
            </ion-button>
          </ion-item-divider>
          <ion-list lines="inset" class="import-course-list">
            <ion-item v-for="group in importGroups" :key="group.key">
              <ion-checkbox
                slot="start"
                :checked="!excludedCourseKeys.includes(group.key)"
                @ionChange="handleImportCourseToggle(group.key, $event.detail.checked)"
              ></ion-checkbox>
              <ion-label class="ion-text-wrap">
                {{ group.name }}
                <p>{{ group.slotsText }}</p>
              </ion-label>
            </ion-item>
            <ion-item v-if="importGroups.length === 0">
              <ion-label>暂无课程</ion-label>
            </ion-item>
          </ion-list>

          <ion-button expand="block" color="primary" class="ion-margin-top" @click="handlePerformExport">
            <ion-icon slot="start" :icon="calendarOutline"></ion-icon>
            导出课程（.ics）
          </ion-button>

          <ion-button
            expand="block"
            color="secondary"
            class="ion-margin-top"
            :disabled="timedExamCount === 0"
            @click="handlePerformExamExport"
          >
            <ion-icon slot="start" :icon="schoolOutline"></ion-icon>
            导出考试（.ics）
          </ion-button>

          <ion-segment
            class="ion-margin-top"
            :value="imageExportMode"
            @ionChange="imageExportMode = $event.detail.value === 'combined' ? 'combined' : 'week'"
          >
            <ion-segment-button value="week">
              <ion-label>指定周</ion-label>
            </ion-segment-button>
            <ion-segment-button value="combined">
              <ion-label>联表</ion-label>
            </ion-segment-button>
          </ion-segment>
          <ion-item v-if="imageExportMode === 'week'" lines="none">
            <ion-label>周次</ion-label>
            <ion-select v-model="imageExportWeek" interface="popover">
              <ion-select-option v-for="w in scheduleStore.totalWeeks" :key="w" :value="w">
                第 {{ w }} 周
              </ion-select-option>
            </ion-select>
          </ion-item>
          <ion-button
            expand="block"
            color="tertiary"
            class="ion-margin-top"
            :disabled="coursesForImport.length === 0"
            @click="handleExportTimetableImage"
          >
            <ion-icon slot="start" :icon="imageOutline"></ion-icon>
            导出课表图片（.png）
          </ion-button>

          <ion-item-divider class="export-section-title">
            <ion-label>同步到系统日历</ion-label>
          </ion-item-divider>

          <div v-if="nativeSyncSupported" class="sync-section">
            <p class="sync-status">{{ syncStatusText }}</p>
            <p class="sync-note">课程提前 15 分钟、考试提前 60 分钟提醒。</p>
            <ion-item lines="none" class="dedicated-toggle-item">
              <ion-label class="ion-text-wrap">
                写入专用日历
              </ion-label>
              <ion-toggle
                slot="end"
                :checked="useDedicatedCalendar"
                @ionChange="handleDedicatedCalendarToggle($event.detail.checked)"
              ></ion-toggle>
            </ion-item>
            <template>
              <ion-item lines="none" class="dedicated-toggle-item">
                <ion-label position="stacked">课程日历名称</ion-label>
                <ion-input
                  v-model="courseCalendarTitle"
                  placeholder="TJLoader 课表"
                  @ionChange="handleCalendarTitlesChange"
                ></ion-input>
              </ion-item>
              <ion-item lines="none" class="dedicated-toggle-item">
                <ion-label position="stacked">考试日历名称</ion-label>
                <ion-input
                  v-model="examCalendarTitle"
                  placeholder="TJLoader 考试"
                  @ionChange="handleCalendarTitlesChange"
                ></ion-input>
              </ion-item>
            </template>
            <ion-item lines="none" class="dedicated-toggle-item">
              <ion-label class="ion-text-wrap">
                课前提醒（本地通知）
                <p>提前 15 分钟</p>
              </ion-label>
              <ion-toggle
                slot="end"
                :checked="classReminderEnabled"
                @ionChange="handleClassReminderToggle($event.detail.checked)"
              ></ion-toggle>
            </ion-item>
            <!-- 功能 7：上课自动勿扰（降级实现） -->
            <ion-item lines="none" class="dedicated-toggle-item">
              <ion-label class="ion-text-wrap">
                上课勿扰提醒
                <p>上课时通知提醒</p>
              </ion-label>
              <ion-toggle
                slot="end"
                :checked="dndReminderEnabled"
                @ionChange="handleDndReminderToggle($event.detail.checked)"
              ></ion-toggle>
            </ion-item>
            <ion-button
              expand="block"
              color="primary"
              :disabled="syncing || scheduleStore.courses.length === 0"
              @click="handleSyncCourses"
            >
              <ion-icon slot="start" :icon="calendarOutline"></ion-icon>
              {{ syncing ? '同步中…' : '同步课程到系统日历' }}
            </ion-button>
            <ion-button
              expand="block"
              color="secondary"
              :disabled="syncing || visibleExams.length === 0"
              @click="handleSyncExams"
              class="ion-margin-top"
            >
              <ion-icon slot="start" :icon="schoolOutline"></ion-icon>
              {{ syncing ? '同步中…' : '同步考试到系统日历' }}
            </ion-button>
            <div class="sync-row">
              <ion-button
                fill="outline"
                size="small"
                color="danger"
                :disabled="syncing || !syncRecord"
                @click="handleClearSync"
              >
                清除已同步日程
              </ion-button>
            </div>
          </div>
          <div v-else class="sync-section">
            <p class="sync-note">当前环境不支持，请使用 .ics 导出。</p>
          </div>
        </ion-content>
      </ion-modal>

      <!-- 提示 Toast -->
      <ion-toast
        position-anchor="tj-tab-bar"
        :is-open="showToast"
        :message="toastMessage"
        :duration="2500"
        @didDismiss="showToast = false"
      ></ion-toast>
    </ion-content>
  <shuttle-modal :is-open="showShuttle" sheet @dismiss="onShuttleDismiss" />
  <custom-event-editor-modal
        :is-open="showEventEditor"
        :event="editingEvent"
        @dismiss="showEventEditor = false"
        @save="saveCustomEvent"
        @delete="deleteCustomEvent"
      />
  </ion-page>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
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
  IonItemDivider,
  IonItem,
  IonLabel,
  IonNote,
  IonCard,
  IonCardHeader,
  IonCardTitle,
  IonCardSubtitle,
  IonCardContent,
  IonBadge,
  IonText,
  IonRefresher,
  IonRefresherContent,
  IonSegment,
  IonSegmentButton,
  IonModal,
  IonInput,
  IonToggle,
  IonCheckbox,
  IonSelect,
  IonSelectOption,
  IonToast,
  onIonViewWillEnter,
} from '@ionic/vue';
import {
  chevronBackOutline,
  chevronForwardOutline,
  locationOutline,
  personOutline,
  timeOutline,
  refreshOutline,
  gridOutline,
  listOutline,
  calendarOutline,
  chevronDownOutline,
  checkmarkOutline,
  closeOutline,
  schoolOutline,
  alertCircleOutline,
  imageOutline,
  busOutline,
} from 'ionicons/icons';
import { Capacitor } from '@capacitor/core';
import { useScheduleStore } from '@/stores/schedule';
import { useAuthStore } from '@/stores/auth';
import {
  LookReplayService,
  ReplayRequestGate,
  buildLookHomeUrl,
  type LookReplayOutcome,
} from '@/services/lookReplay';
import { openExternalUrl } from '@/services/externalBrowser';
import { useCampusServiceStore } from '@/stores/campusService';
import { ReminderService } from '@/services/reminderService';
import { DndReminderService } from '@/services/dndReminder';
import { setClassReminderEnabled, setDndReminderEnabled } from '@/services/reminderControl';
import type { Course, ScheduleTermOption } from '@/types/campus';
import { NativeService, ImpactStyle, NotificationType } from '@/services/native';
import { generateScheduleIcs, generateExamIcs, downloadOrShareIcs, TONGJI_SECTION_TIMES } from '@/utils/calendar';
import { exportTimetablePng, exportCombinedTimetablePng } from '@/utils/timetableImage';
import { formatTermLabel } from '@/utils/gradeDisplay';
import { formatTermShortLabel, resolveSelectedTermLabel } from '@/utils/termOptions';
import {
  CalendarSyncService,
  groupCoursesForImport,
  filterCoursesForImport,
} from '@/services/calendarSync';
import type { CalendarSyncRecord } from '@/services/calendarSync';
import ViewStatePanel from '@/components/common/ViewStatePanel.vue';
import CacheAgeLabel from '@/components/common/CacheAgeLabel.vue';
import NextClassCard from '@/components/schedule/NextClassCard.vue';
import CustomEventEditorModal from '@/components/schedule/CustomEventEditorModal.vue';
import ShuttleModal from '@/components/campus/ShuttleModal.vue';
import SchoolCalendarCard from '@/components/SchoolCalendarCard.vue';
import { calendarCardPrefsState as calendarPrefs, loadCalendarCardPrefs } from '@/services/schoolCalendar';
import {
  loadCustomEvents,
  saveCustomEvents,
  expandCustomEvents,
  toDateKey,
  parseDateKey,
  type CustomScheduleEvent,
  type CustomScheduleEventOccurrence,
  teachingWeekOf,
} from '@/services/customEvents';
import {
  loadPinnedShuttle,
  clearPinnedShuttle,
  pinnedDepartureAt,
  type PinnedShuttle,
} from '@/services/shuttle';
import {
  currentWeekNumber,
  currentTimeLineTopPercent,
  defaultDisplayedDay,
  isTodayInDisplayedWeek,
  dateLabelOfTermWeekDay,
  weekdayLabelOfDate,
  shiftDisplayedDay,
} from '@/utils/nextClass';

const scheduleStore = useScheduleStore();
const campusStore = useCampusServiceStore();
const authStore = useAuthStore();

const activeSegment = ref<'schedule' | 'exams'>('schedule');
const viewMode = ref<'grid' | 'list'>('grid');
const showWeekPicker = ref(false);
const showTermPicker = ref(false);

// 当前时间（每分钟刷新）：驱动“今日”标签与当前时间红线。
const now = ref(new Date());
let nowTimer: ReturnType<typeof setInterval> | null = null;

// 是否正在查看今天所在的当前周（学期结束后恒为 false）。
const isViewingCurrentWeek = computed(
  () =>
    scheduleStore.isViewingCurrentTerm &&
    scheduleStore.currentWeek ===
      currentWeekNumber(scheduleStore.termStartDate, now.value)
);

// 当前时间红线纵坐标（占网格总高百分比）；非当前周或时段外为 null 不显示。
const timeLineTopPercent = computed<number | null>(() =>
  isViewingCurrentWeek.value ? currentTimeLineTopPercent(now.value) : null
);

// 学期选项（合并课表与考试已知学期）
const termOptions = computed<ScheduleTermOption[]>(() => {
  const map = new Map<string, ScheduleTermOption>();
  for (const t of scheduleStore.availableTerms) {
    map.set(t.term, t);
  }
  for (const t of Object.keys(scheduleStore.coursesByTerm)) {
    // cal-<id> 是内部日历键、不是学期名，不进选择器。
    if (!map.has(t) && !t.startsWith('cal-')) {
      map.set(t, { term: t, label: formatTermLabel(t) });
    }
  }
  for (const t of campusStore.availableExamTerms) {
    if (!map.has(t) && !t.startsWith('cal-')) {
      map.set(t, { term: t, label: formatTermLabel(t) });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.term.localeCompare(a.term));
});

const currentSelectedTerm = computed(
  () => scheduleStore.selectedTerm || termOptions.value[0]?.term || ''
);

const formatTermOptionLabel = (opt: ScheduleTermOption): string => formatTermShortLabel(opt);

const selectedTermOption = computed(() =>
  termOptions.value.find((o) => o.term === currentSelectedTerm.value)
);
const selectedTermLabel = computed(() =>
  resolveSelectedTermLabel(selectedTermOption.value, scheduleStore.termStartDate)
);
const selectedTermIsCurrent = computed(() => selectedTermOption.value?.isCurrent === true);

const visibleExams = computed(() => campusStore.filteredExamsWithMeta);

const timedExamCount = computed(
  () => visibleExams.value.filter((e) => e.entryType !== 'assessment').length
);
const assessmentCount = computed(
  () => visibleExams.value.filter((e) => e.entryType === 'assessment').length
);

// 弹窗与详情状态
const selectedCourse = ref<Course | null>(null);
const showExportModal = ref(false);
// 导出/日历同步/提醒展开用的学期第 1 周周一直接取 scheduleStore.termStartDate
// （来自服务端 beginDay），不提供手填；未同步到真实值时提示先同步课表。
const requireTermStart = (): boolean => {
  if (scheduleStore.termStartDateKnown) return true;
  toastMessage.value = '请先同步课表';
  showToast.value = true;
  return false;
};
// 课表图片导出范围：指定周单张 / 联表（按渲染内容归并分表拼接）
const imageExportMode = ref<'week' | 'combined'>('week');
const imageExportWeek = ref(1);
// 是否写入专用日历（TJLoader 课表 / TJLoader 考试），默认关闭；开启后首次同步会申请完整日历权限
const useDedicatedCalendar = ref(false);
// 自定义专用日历名称（课程/考试分别可改，持久化，默认 TJLoader 课表/考试）
const courseCalendarTitle = ref('TJLoader 课表');
const examCalendarTitle = ref('TJLoader 考试');
// 导入课程勾选：被取消勾选的课程标识集合（持久化；新课程不在集合内默认勾选）
const excludedCourseKeys = ref<string[]>([]);
const importGroups = computed(() => groupCoursesForImport(scheduleStore.courses));
const selectedImportGroupCount = computed(
  () => importGroups.value.filter((g) => !excludedCourseKeys.value.includes(g.key)).length
);
const coursesForImport = computed(() =>
  filterCoursesForImport(scheduleStore.courses, excludedCourseKeys.value)
);
// 是否开启课前提醒（本地通知，上课前 15 分钟），默认关闭
const classReminderEnabled = ref(false);
// 功能 7：上课勿扰提醒开关（降级实现：上课开始时发通知提醒手动开勿扰）
const dndReminderEnabled = ref(false);
const showToast = ref(false);
const toastMessage = ref('');

// 系统日历同步状态（仅原生 App 可用）
const nativeSyncSupported = Capacitor.isNativePlatform();
const syncRecord = ref<CalendarSyncRecord | null>(null);
const syncing = ref(false);

const syncStatusText = computed(() => {
  if (!syncRecord.value) return '尚未同步到系统日历';
  const d = new Date(syncRecord.value.syncedAt);
  return `上次同步：${d.toLocaleString()} · 课程 ${syncRecord.value.courseCount} 条 · 考试 ${syncRecord.value.examCount} 条`;
});

const openExportModal = async () => {
  syncRecord.value = await CalendarSyncService.getSyncRecord();
  useDedicatedCalendar.value = await CalendarSyncService.getUseDedicatedCalendar();
  const titles = await CalendarSyncService.getCalendarTitles();
  courseCalendarTitle.value = titles.courseTitle;
  examCalendarTitle.value = titles.examTitle;
  excludedCourseKeys.value = await CalendarSyncService.getExcludedCourseKeys();
  imageExportWeek.value = Math.min(
    Math.max(currentWeekNumber(scheduleStore.termStartDate, new Date()), 1),
    scheduleStore.totalWeeks
  );
  classReminderEnabled.value = await ReminderService.getEnabled();
  dndReminderEnabled.value = await DndReminderService.getEnabled();
  showExportModal.value = true;
};

const handleDedicatedCalendarToggle = async (enabled: boolean) => {
  useDedicatedCalendar.value = enabled;
  await CalendarSyncService.setUseDedicatedCalendar(enabled);
};

const handleCalendarTitlesChange = async () => {
  await CalendarSyncService.setCalendarTitles({
    courseTitle: courseCalendarTitle.value,
    examTitle: examCalendarTitle.value,
  });
  const titles = await CalendarSyncService.getCalendarTitles();
  courseCalendarTitle.value = titles.courseTitle;
  examCalendarTitle.value = titles.examTitle;
};

const handleImportCourseToggle = async (key: string, checked: boolean) => {
  const next = new Set(excludedCourseKeys.value);
  if (checked) {
    next.delete(key);
  } else {
    next.add(key);
  }
  excludedCourseKeys.value = Array.from(next);
  await CalendarSyncService.setExcludedCourseKeys(excludedCourseKeys.value);
};

const handleSelectAllImportCourses = async () => {
  excludedCourseKeys.value = [];
  await CalendarSyncService.setExcludedCourseKeys([]);
};

// 课前/勿扰开关与设置页共用 reminderControl（同一状态源，两处一致），
// 这里只负责弹窗内的提示文案与开关回滚。
const reminderToggleContext = () => ({
  courses: scheduleStore.courses,
  termStartDate: scheduleStore.termStartDate,
  termStartKnown: scheduleStore.termStartDateKnown,
  coursesForImport: coursesForImport.value,
  useDedicatedCalendar: useDedicatedCalendar.value,
});

const handleClassReminderToggle = async (enabled: boolean) => {
  try {
    const scheduled = await setClassReminderEnabled(enabled, reminderToggleContext());
    classReminderEnabled.value = enabled;
    if (enabled) {
      toastMessage.value =
        scheduled > 0
          ? `已开启课前提醒（未来 14 天 ${scheduled} 节）`
          : '课前提醒已开启，未来 14 天内没有课程';
    } else {
      toastMessage.value = '课前提醒已关闭，已取消全部待触发提醒';
    }
  } catch (err: any) {
    // 权限被拒/未同步课表等：开关回滚（状态未落盘），提示原因
    classReminderEnabled.value = !enabled;
    toastMessage.value = err.message || (enabled ? '开启课前提醒失败' : '关闭课前提醒失败');
  }
  showToast.value = true;
  syncRecord.value = await CalendarSyncService.getSyncRecord();
};

/** 功能 7：上课勿扰提醒开关（降级实现；无法自动开关系统勿扰，只发上课开始提醒）。 */
const handleDndReminderToggle = async (enabled: boolean) => {
  try {
    const scheduled = await setDndReminderEnabled(enabled, reminderToggleContext());
    dndReminderEnabled.value = enabled;
    if (enabled) {
      toastMessage.value =
        scheduled > 0
          ? `已开启勿扰提醒（未来 14 天 ${scheduled} 节）`
          : '勿扰提醒已开启，未来 14 天内没有课程';
    } else {
      toastMessage.value = '勿扰提醒已关闭，已取消全部待触发提醒';
    }
  } catch (err: any) {
    dndReminderEnabled.value = !enabled;
    toastMessage.value = err.message || (enabled ? '开启勿扰提醒失败' : '关闭勿扰提醒失败');
  }
  showToast.value = true;
};

const handleSyncCourses = async () => {
  if (syncing.value) return;
  if (!requireTermStart()) return;
  syncing.value = true;
  try {
    // 课前提醒开启时，课程日历事件不加系统日历提醒（由本地通知提醒，避免同一节课提醒两次）
    const remindersOn = await ReminderService.getEnabled();
    const { created, failed } = await CalendarSyncService.syncCourses(
      coursesForImport.value,
      scheduleStore.termStartDate,
      {
        useDedicatedCalendar: useDedicatedCalendar.value,
        courseAlertMinutes: remindersOn ? 0 : undefined,
      }
    );
    syncRecord.value = await CalendarSyncService.getSyncRecord();
    // 课表更新后，若课前提醒已开启，按最新课表重新调度提醒
    if (await ReminderService.getEnabled()) {
      await ReminderService.refreshRemindersIfEnabled(
        scheduleStore.courses,
        scheduleStore.termStartDate
      ).catch(() => undefined);
    }
    toastMessage.value =
      failed > 0 ? `课程已同步 ${created} 条，失败 ${failed} 条` : `课程已同步到系统日历（${created} 条）`;
    showToast.value = true;
    await NativeService.notification(
      failed > 0 ? NotificationType.Warning : NotificationType.Success
    );
  } catch (err: any) {
    toastMessage.value = err.message || '同步课程失败';
    showToast.value = true;
  } finally {
    syncing.value = false;
  }
};

const handleSyncExams = async () => {
  if (syncing.value) return;
  syncing.value = true;
  try {
    const { created, skipped, failed } = await CalendarSyncService.syncExams(visibleExams.value, {
      useDedicatedCalendar: useDedicatedCalendar.value,
    });
    syncRecord.value = await CalendarSyncService.getSyncRecord();
    toastMessage.value =
      failed > 0
        ? `考试已同步 ${created} 条，失败 ${failed} 条`
        : `考试已同步到系统日历（${created} 场${skipped > 0 ? `，跳过 ${skipped} 项非考试考核` : ''}）`;
    showToast.value = true;
    await NativeService.notification(
      failed > 0 ? NotificationType.Warning : NotificationType.Success
    );
  } catch (err: any) {
    toastMessage.value = err.message || '同步考试失败';
    showToast.value = true;
  } finally {
    syncing.value = false;
  }
};

const handleClearSync = async () => {
  const { deleted } = await CalendarSyncService.clearSyncedEvents();
  syncRecord.value = await CalendarSyncService.getSyncRecord();
  toastMessage.value = deleted > 0 ? `已清除 ${deleted} 条已同步日程` : '没有已同步的日程';
  showToast.value = true;
};

onMounted(async () => {
  now.value = new Date();
  nowTimer = setInterval(() => {
    now.value = new Date();
  }, 60_000);
  await Promise.all([
    scheduleStore.loadCachedCourses(),
    campusStore.loadExams(),
  ]);
  if (scheduleStore.selectedTerm) {
    campusStore.setExamTerm(scheduleStore.selectedTerm);
  }
});

onUnmounted(() => {
  if (nowTimer !== null) {
    clearInterval(nowTimer);
    nowTimer = null;
  }
});

const onSegmentChange = (ev: CustomEvent) => {
  NativeService.selectionChanged();
  activeSegment.value = ev.detail.value;
};

const onTermChange = async (nextTerm: string) => {
  if (!nextTerm) return;
  showTermPicker.value = false;
  await NativeService.impact(ImpactStyle.Light);
  await scheduleStore.selectTerm(nextTerm);
  campusStore.setExamTerm(nextTerm);
};

// 列表模式单日显示：默认日为当前周的今天 / 其他周的周一；
// 左滑下一天、右滑上一天，跨周自动进退周，学期边界钳制。
const listDay = ref(1);
let suppressListDayReset = false;
const resetListDayToDefault = () => {
  listDay.value = defaultDisplayedDay(
    scheduleStore.currentWeek,
    scheduleStore.termStartDate,
    now.value
  );
};
// 工具栏/选周器/同步引起的周次变化重置默认日；滑动跨周已显式设定星期，不重置。
watch(
  () => scheduleStore.currentWeek,
  () => {
    if (suppressListDayReset) {
      suppressListDayReset = false;
      return;
    }
    resetListDayToDefault();
  }
);
const selectListDay = (day: number) => {
  listDay.value = day;
  NativeService.selectionChanged();
};
const shiftListDay = (delta: number) => {
  const target = shiftDisplayedDay(
    scheduleStore.currentWeek,
    listDay.value,
    delta,
    scheduleStore.totalWeeks
  );
  if (target.week !== scheduleStore.currentWeek) {
    suppressListDayReset = true;
    scheduleStore.setWeek(target.week);
  }
  listDay.value = target.dayOfWeek;
  NativeService.selectionChanged();
};
let listTouchStart: { x: number; y: number } | null = null;
const onListTouchStart = (ev: TouchEvent) => {
  const touch = ev.changedTouches[0];
  listTouchStart = touch ? { x: touch.clientX, y: touch.clientY } : null;
};
const onListTouchEnd = (ev: TouchEvent) => {
  const touch = ev.changedTouches[0];
  if (!listTouchStart || !touch) return;
  const dx = touch.clientX - listTouchStart.x;
  const dy = touch.clientY - listTouchStart.y;
  listTouchStart = null;
  // 横向阈值 + 方向锁定：纵向滚动不触发切日。
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  shiftListDay(dx < 0 ? 1 : -1);
};

const toggleViewMode = () => {
  NativeService.impact(ImpactStyle.Light);
  viewMode.value = viewMode.value === 'grid' ? 'list' : 'grid';
  if (viewMode.value === 'list') resetListDayToDefault();
};

/** 网格表头日期：按所选周次计算几月几日。 */
const headerDateLabel = (day: number): string =>
  dateLabelOfTermWeekDay(scheduleStore.termStartDate, scheduleStore.currentWeek, day);
/** 考试周几：优先服务端文本，缺失时由日期推算。 */
const examWeekdayLabel = (exam: { date?: string; weekdayText?: string }): string =>
  exam.weekdayText || weekdayLabelOfDate(exam.date);

const dayName = (day: number) => {
  const names = ['', '一', '二', '三', '四', '五', '六', '日'];
  return names[day] || '';
};

/** 开课周次范围合并显示：[1..16] → "第 1–16 周"，[1,3,5] → "第 1、3、5 周"。 */
const formatWeeksRange = (weeks: number[]): string => {
  const sorted = [...new Set(weeks)].sort((a, b) => a - b);
  if (sorted.length === 0) return '周次待定';
  const parts: string[] = [];
  let runStart = sorted[0];
  let prev = sorted[0];
  for (const w of sorted.slice(1)) {
    if (w === prev + 1) { prev = w; continue; }
    parts.push(runStart === prev ? `${runStart}` : `${runStart}–${prev}`);
    runStart = prev = w;
  }
  parts.push(runStart === prev ? `${runStart}` : `${runStart}–${prev}`);
  return `第 ${parts.join('、')} 周`;
};

// “今日”标签/高亮只在查看当前周时出现，切到其他周不显示。
const isToday = (dayOfWeek: number): boolean =>
  scheduleStore.isViewingCurrentTerm &&
  isTodayInDisplayedWeek(
    dayOfWeek,
    scheduleStore.currentWeek,
    scheduleStore.termStartDate,
    now.value
  );

const getSectionStartTime = (sec: number): string => {
  return TONGJI_SECTION_TIMES[sec]?.start || '';
};

const getCoursesByDay = (day: number): Course[] => {
  return scheduleStore.coursesForCurrentWeek
    .filter((c) => c.dayOfWeek === day)
    .sort((a, b) => a.startSection - b.startSection);
};

/* ---------- 自定义日程 + 班车置顶卡片（班次在独立班车页选，2026-12-21） ---------- */
const customEvents = ref<CustomScheduleEvent[]>([]);
const showEventEditor = ref(false);
const editingEvent = ref<CustomScheduleEvent | null>(null);
const pinnedShuttle = ref<PinnedShuttle | null>(null);
const showShuttle = ref(false);
async function onShuttleDismiss() {
  showShuttle.value = false;
  pinnedShuttle.value = await loadPinnedShuttle();
  customEvents.value = await loadCustomEvents();
}

const weekRange = computed(() => {
  const termStart = parseDateKey(scheduleStore.termStartDate.slice(0, 10)) ?? new Date();
  const monday = new Date(termStart);
  monday.setDate(termStart.getDate() + (scheduleStore.currentWeek - 1) * 7);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { start: toDateKey(monday), end: toDateKey(sunday) };
});
const weekCustomOccurrences = computed<CustomScheduleEventOccurrence[]>(() =>
  expandCustomEvents(customEvents.value, weekRange.value.start, weekRange.value.end, scheduleStore.termStartDate)
);
const customOccurrencesByDay = (day: number) =>
  weekCustomOccurrences.value.filter((o) => o.dayOfWeek === day);
const minutesText = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const getCustomTileStyle = (occ: CustomScheduleEventOccurrence) => {
  const colWidthPct = 100 / 7;
  const dayStart = 8 * 60;
  const dayEnd = 20 * 60 + 55;
  const gridHeightPx = 11 * 54;
  const topPx = Math.max(0, ((occ.startMinutes - dayStart) / (dayEnd - dayStart)) * gridHeightPx);
  const heightPx = Math.max(24, ((occ.endMinutes - occ.startMinutes) / (dayEnd - dayStart)) * gridHeightPx - 4);
  return {
    left: `calc(${(occ.dayOfWeek - 1) * colWidthPct}% + 1px)`,
    width: `calc(${colWidthPct}% - 2px)`,
    top: `${topPx + 2}px`,
    height: `${heightPx}px`,
  };
};
const openEventEditor = (event: CustomScheduleEvent | null) => {
  editingEvent.value = event;
  showEventEditor.value = true;
};
const saveCustomEvent = async (event: CustomScheduleEvent) => {
  const list = [...customEvents.value];
  const idx = list.findIndex((e) => e.id === event.id);
  if (idx >= 0) list[idx] = event;
  else list.push(event);
  customEvents.value = list;
  showEventEditor.value = false;
  await saveCustomEvents(list);
  // 保存后跳到日程所在教学周并提示，避免建了却看不见
  const week = teachingWeekOf(parseDateKey(event.startDate) ?? new Date(), scheduleStore.termStartDate);
  if (week !== null && week >= 1 && week <= scheduleStore.totalWeeks) {
    scheduleStore.setWeek(week);
  }
  toastMessage.value = `日程「${event.title}」已保存`;
  showToast.value = true;
};
const deleteCustomEvent = async (id: string) => {
  customEvents.value = customEvents.value.filter((e) => e.id !== id);
  showEventEditor.value = false;
  await saveCustomEvents(customEvents.value);
};

const unpinShuttle = async () => {
  const current = pinnedShuttle.value;
  if (current) await clearPinnedShuttle(current);
  pinnedShuttle.value = await loadPinnedShuttle();
  customEvents.value = await loadCustomEvents();
};
const pinnedCountdown = computed(() => {
  if (!pinnedShuttle.value) return '';
  const diffMs = pinnedDepartureAt(pinnedShuttle.value).getTime() - now.value.getTime();
  if (diffMs <= 0) return '已到时';
  const mins = Math.ceil(diffMs / 60000);
  return mins >= 60 ? `${Math.floor(mins / 60)} 小时 ${mins % 60} 分` : `${mins} 分钟后`;
});
watch(now, async () => {
  if (pinnedShuttle.value && pinnedDepartureAt(pinnedShuttle.value) <= now.value) {
    pinnedShuttle.value = await loadPinnedShuttle();
    customEvents.value = await loadCustomEvents();
  }
});
void (async () => {
  customEvents.value = await loadCustomEvents();
  pinnedShuttle.value = await loadPinnedShuttle();
})();
// 从班车页选班置顶回来时刷新置顶卡片。
onIonViewWillEnter(async () => {
  void loadCalendarCardPrefs();
  pinnedShuttle.value = await loadPinnedShuttle();
  customEvents.value = await loadCustomEvents();
});

const changeWeek = async (delta: number) => {
  await NativeService.impact(ImpactStyle.Light);
  scheduleStore.setWeek(scheduleStore.currentWeek + delta);
};

const selectWeekDirectly = async (week: number) => {
  await NativeService.impact(ImpactStyle.Light);
  scheduleStore.setWeek(week);
  showWeekPicker.value = false;
};

// Look 回放匹配状态（打开课程详情时拉取，见 lookReplay.ts）
const replayState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
const replayOutcome = ref<LookReplayOutcome | null>(null);
const replayError = ref('');

/** 回放对应的周次：显示周有课用显示周，否则用最近的已上周次。 */
const chooseReplayWeek = (course: Course): number => {
  const displayed = scheduleStore.currentWeek;
  if (course.weeks.includes(displayed)) return displayed;
  const past = course.weeks.filter((w) => w <= displayed);
  return past.length > 0 ? Math.max(...past) : (course.weeks[0] ?? displayed);
};

const replayGate = new ReplayRequestGate();

const loadReplay = async (course: Course | null, forceRematch = false) => {
  if (!course) return;
  // 每门课独立发令牌：快速切换时旧课程迟到结果不得覆盖新课程
  const token = replayGate.begin(course.id);
  replayState.value = 'loading';
  replayOutcome.value = null;
  replayError.value = '';
  try {
    const outcome = await LookReplayService.getReplayForCourse(course, {
      termStartDate: scheduleStore.termStartDate,
      week: chooseReplayWeek(course),
      accountHint: authStore.user?.studentId || authStore.savedUsername,
      termLabel: scheduleStore.selectedTerm,
      forceRematch,
    });
    if (!replayGate.isCurrent(token, course.id)) return;
    if (selectedCourse.value?.id !== course.id) return;
    replayOutcome.value = outcome;
    replayState.value = 'ready';
  } catch (err) {
    if (!replayGate.isCurrent(token, course.id)) return;
    if (selectedCourse.value?.id !== course.id) return;
    replayState.value = 'error';
    replayError.value =
      err instanceof Error && err.message
        ? err.message
        : '无法连接 Look，请确认已登录后重试。';
  }
};

const chooseReplayCandidate = async (lookCourseId: string) => {
  const course = selectedCourse.value;
  if (!course) return;
  await LookReplayService.rememberManualChoice(course, scheduleStore.selectedTerm, lookCourseId);
  await loadReplay(course);
};

const openReplayOutcome = async () => {
  if (!replayOutcome.value) return;
  await NativeService.impact(ImpactStyle.Light);
  const outcome = replayOutcome.value;
  const url =
    outcome.kind === 'sub' && !outcome.action.openable
      ? outcome.courseUrl
      : outcome.url;
  await openExternalUrl(url);
};

const openLookHome = async () => {
  await openExternalUrl(buildLookHomeUrl());
};

const openCourseDetail = (course: Course) => {
  NativeService.impact(ImpactStyle.Light);
  courseDetailCloseExpected = false;
  selectedCourse.value = course;
  void loadReplay(course);
};

const resetReplay = () => {
  replayGate.invalidate();
  replayState.value = 'idle';
  replayOutcome.value = null;
  replayError.value = '';
};

let courseDetailCloseExpected = false;

const closeCourseDetail = () => {
  courseDetailCloseExpected = true;
  selectedCourse.value = null;
  resetReplay();
};

const onCourseDetailDismiss = () => {
  const expected = courseDetailCloseExpected;
  courseDetailCloseExpected = false;
  // 程序关闭后动画期间已打开新课程：迟到的 didDismiss 不触碰新课程
  if (expected && selectedCourse.value !== null) return;
  selectedCourse.value = null;
  resetReplay();
};

const actualCurrentWeek = computed(() =>
  scheduleStore.isViewingCurrentTerm
    ? currentWeekNumber(scheduleStore.termStartDate, now.value)
    : -1
);

/** 同日时段重叠的课程分道平分列宽，避免完全重叠互相遮挡不可点。 */
const courseTileLanes = computed(() => {
  const lanes = new Map<string, { lane: number; lanes: number }>();
  const byDay = new Map<number, Course[]>();
  for (const c of scheduleStore.coursesForCurrentWeek) {
    const arr = byDay.get(c.dayOfWeek) ?? [];
    arr.push(c);
    byDay.set(c.dayOfWeek, arr);
  }
  for (const dayCourses of byDay.values()) {
    const sorted = [...dayCourses].sort(
      (a, b) => a.startSection - b.startSection || a.endSection - b.endSection
    );
    let cluster: Course[] = [];
    let clusterEnd = -1;
    const flush = () => {
      if (cluster.length === 0) return;
      const laneEnds: number[] = [];
      const assigned = new Map<string, number>();
      for (const c of cluster) {
        let lane = laneEnds.findIndex((end) => end < c.startSection);
        if (lane === -1) { lane = laneEnds.length; laneEnds.push(c.endSection); }
        else laneEnds[lane] = c.endSection;
        assigned.set(c.id, lane);
      }
      for (const c of cluster) lanes.set(c.id, { lane: assigned.get(c.id) ?? 0, lanes: laneEnds.length });
      cluster = [];
      clusterEnd = -1;
    };
    for (const c of sorted) {
      if (cluster.length > 0 && c.startSection > clusterEnd) flush();
      cluster.push(c);
      clusterEnd = Math.max(clusterEnd, c.endSection);
    }
    flush();
  }
  return lanes;
});

const getCourseTileStyle = (course: Course) => {
  const dayCol = course.dayOfWeek;
  const startSec = course.startSection;
  const span = Math.max(1, course.endSection - course.startSection + 1);

  const colWidthPct = 100 / 7;
  const { lane, lanes } = courseTileLanes.value.get(course.id) ?? { lane: 0, lanes: 1 };
  const laneWidthPct = colWidthPct / lanes;
  const leftPct = (dayCol - 1) * colWidthPct + lane * laneWidthPct;

  const rowHeightPx = 54;
  const topPx = (startSec - 1) * rowHeightPx;
  const heightPx = span * rowHeightPx - 4;

  const baseColor = course.color || '#005bac';

  return {
    left: `calc(${leftPct}% + 1px)`,
    width: `calc(${laneWidthPct}% - 2px)`,
    top: `${topPx + 2}px`,
    height: `${heightPx}px`,
    backgroundColor: `${baseColor}2b`,
    borderLeft: `3px solid ${baseColor}`,
    color: 'var(--tj-text-primary)',
  };
};

// 下拉刷新
const handlePullRefresh = async (event: CustomEvent) => {
  try {
    if (activeSegment.value === 'schedule') {
      await scheduleStore.refreshFromParser(undefined, scheduleStore.currentTermOption);
    } else {
      await campusStore.loadExams(true, scheduleStore.currentTermOption);
    }
    await NativeService.impact(ImpactStyle.Light);
  } finally {
    (event.target as any)?.complete();
  }
};

// 手动刷新课表
const handleRefreshSchedule = async () => {
  await NativeService.impact(ImpactStyle.Medium);
  await scheduleStore.refreshFromParser(undefined, scheduleStore.currentTermOption);
  await NativeService.notification(
    scheduleStore.error ? NotificationType.Error : NotificationType.Success
  );
};

// 刷新考试
const handleRefreshExams = async () => {
  await NativeService.impact(ImpactStyle.Medium);
  await campusStore.loadExams(true, scheduleStore.currentTermOption);
  await NativeService.notification(
    campusStore.examsError ? NotificationType.Error : NotificationType.Success
  );
};

// 导出日历
const handlePerformExport = async () => {
  if (!requireTermStart()) return;
  try {
    const icsString = generateScheduleIcs(coursesForImport.value, {
      termStartDate: scheduleStore.termStartDate,
      calendarName: courseCalendarTitle.value,
    });

    const success = await downloadOrShareIcs('Tongji_Schedule.ics', icsString);
    showExportModal.value = false;
    toastMessage.value = success ? '日历文件已生成，请在系统日历中完成导入' : '导出失败，请重试';
    showToast.value = true;
    await NativeService.notification(success ? NotificationType.Success : NotificationType.Error);
  } catch (err: any) {
    toastMessage.value = err.message || '导出日历出错';
    showToast.value = true;
  }
};

// 导出考试日历（仅有排考时间地点的考试可导出，非考试考核项跳过）
const handlePerformExamExport = async () => {
  try {
    const { ics, exported, skipped } = generateExamIcs(visibleExams.value, {
      calendarName: examCalendarTitle.value,
    });
    if (exported === 0) {
      toastMessage.value = '没有可导出的考试（仅有排考时间地点的考试可导出）';
      showToast.value = true;
      return;
    }
    const success = await downloadOrShareIcs('Tongji_Exams.ics', ics);
    showExportModal.value = false;
    toastMessage.value = success
      ? `已导出 ${exported} 场考试${skipped > 0 ? `，${skipped} 项非考试考核跳过` : ''}，请在系统日历中完成导入`
      : '导出失败，请重试';
    showToast.value = true;
    await NativeService.notification(success ? NotificationType.Success : NotificationType.Error);
  } catch (err: any) {
    toastMessage.value = err.message || '导出考试日历出错';
    showToast.value = true;
  }
};

// 导出课表图片（PNG）：指定周单张，或按渲染内容归并的联表长图。
// 与 .ics 一致，作用于勾选后的课程（coursesForImport）。
const handleExportTimetableImage = async () => {
  try {
    const week = Math.min(Math.max(imageExportWeek.value, 1), scheduleStore.totalWeeks);
    let success: boolean;
    let successText: string;
    if (imageExportMode.value === 'combined') {
      const count = await exportCombinedTimetablePng(coursesForImport.value);
      success = count > 0;
      successText = count > 1 ? `联表已导出（${count} 张）` : '联表已导出';
    } else {
      success = await exportTimetablePng(coursesForImport.value, week);
      successText = `第 ${week} 周课表图片已导出`;
    }
    showExportModal.value = false;
    toastMessage.value = success ? successText : '暂无课程，无法导出图片';
    showToast.value = true;
    await NativeService.notification(success ? NotificationType.Success : NotificationType.Warning);
  } catch (err: any) {
    toastMessage.value = err.message || '导出课表图片出错';
    showToast.value = true;
  }
};

const getUrgencyColor = (level: string): string => {
  switch (level) {
    case 'today':
      return 'danger';
    case 'urgent':
      return 'warning';
    case 'normal':
      return 'primary';
    case 'assessment':
      return 'tertiary';
    case 'past':
    default:
      return 'medium';
  }
};
</script>

<style scoped>
.term-selector-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 36px;
  padding: 4px 14px;
  border: none;
  border-bottom: 1px solid var(--tj-border-subtle);
  background: var(--tj-surface-card, #ffffff);
  font-size: var(--tj-font-note);
  text-align: left;
  color: var(--tj-text-primary, #1a1d21);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.term-picker-text {
  font-weight: 600;
  font-size: var(--tj-font-body-sm);
  color: var(--tj-text-primary, #1a1d21);
  white-space: nowrap;
}

.term-bar-spacer {
  flex: 1;
}

.term-current-badge {
  font-size: 10px;
  padding: 2px 6px;
  flex-shrink: 0;
}

.term-picker-chevron {
  font-size: var(--tj-font-body-sm);
  flex-shrink: 0;
  color: var(--tj-text-secondary);
}
.term-selector-bar .cache-age-label {
  color: var(--tj-text-muted);
}

.term-picker-list {
  padding: 0;
}

.term-option-label {
  white-space: normal;
}

.term-option-selected {
  --background: var(--tj-primary-soft-bg);
}

.term-option-selected .term-option-label {
  color: var(--tj-primary-soft-text);
  font-weight: 600;
}

.term-option-check {
  font-size: var(--tj-font-title-lg);
  margin-left: 8px;
}

/* 导出与同步弹窗：分区标题去灰条、字号间距与全 app 一致 */
.export-modal .export-section-title {
  --background: transparent;
  --color: var(--tj-text-primary);
  --padding-start: 0;
  --inner-padding-end: 0;
  margin-top: 20px;
  font-size: var(--tj-font-body);
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
}
.export-modal .import-course-list ion-label {
  font-size: var(--tj-font-body);
  color: var(--tj-text-primary);
}
.export-modal .import-course-list ion-label p {
  font-size: var(--tj-font-note);
  color: var(--tj-text-muted);
}
.export-modal .sync-status {
  font-size: var(--tj-font-note);
  color: var(--tj-text-secondary);
  margin: 8px 0 4px;
}
.export-modal .sync-note {
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
  margin: 0 0 8px;
}
.export-modal .dedicated-toggle-item ion-label {
  font-size: var(--tj-font-body);
  color: var(--tj-text-primary);
}
.export-modal .dedicated-toggle-item ion-label p {
  font-size: var(--tj-font-note);
  color: var(--tj-text-muted);
}

.term-picker-hint {
  padding: 12px 16px;
  font-size: var(--tj-font-caption);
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

.empty-week-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 10px 14px;
  background: var(--tj-surface-subtle);
  border-bottom: 1px solid var(--tj-border-subtle);
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
}

/* 周次控制栏 */
.week-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--tj-surface-card);
  border-bottom: 1px solid var(--tj-border-subtle);
}

.week-display {
  display: flex;
  flex-direction: column;
  align-items: center;
  cursor: pointer;
}

.week-title {
  font-weight: 700;
  font-size: var(--tj-font-title);
  color: var(--tj-text-primary);
}

.week-sub {
  font-size: 11px;
  color: var(--tj-text-muted);
  margin-top: 2px;
}

.week-picker-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}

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

/* ================= 7x11 网格视图 ================= */
.timetable-grid-wrapper {
  overflow-x: auto;
  overflow-y: auto;
  background: var(--ion-background-color);
}

.timetable-grid {
  min-width: 350px;
  width: 100%;
}

.grid-header-row {
  display: flex;
  background: var(--tj-surface-subtle);
  border-bottom: 1px solid var(--tj-border-subtle);
  position: sticky;
  top: 0;
  z-index: 10;
}

.grid-corner-cell {
  width: 34px;
  flex-shrink: 0;
  font-size: 10px;
  color: var(--tj-text-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  border-right: 1px solid var(--tj-border-subtle);
}

.grid-header-cell {
  flex: 1;
  text-align: center;
  padding: 6px 2px;
  font-size: var(--tj-font-caption);
  font-weight: 600;
  color: var(--tj-text-secondary);
}

.grid-header-cell.today-header {
  background: var(--tj-primary-soft-bg);
  color: var(--tj-primary-soft-text);
}

.today-dot {
  font-size: 9px;
  background: var(--ion-color-primary);
  color: var(--ion-color-primary-contrast);
  border-radius: 4px;
  display: inline-block;
  padding: 1px 4px;
  transform: scale(0.9);
}

.grid-body {
  display: flex;
  position: relative;
}

.time-col {
  width: 34px;
  flex-shrink: 0;
  border-right: 1px solid var(--tj-border-subtle);
  background: var(--tj-surface-subtle);
}

.time-cell {
  height: 54px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  border-bottom: 1px dashed var(--tj-border-subtle);
  font-size: 11px;
}

.sec-num {
  font-weight: 700;
  color: var(--tj-text-primary);
}

.sec-time {
  font-size: 9px;
  color: var(--tj-text-muted);
  transform: scale(0.85);
}

.days-container {
  flex: 1;
  position: relative;
}

/* 当前时间红线：横贯网格（含左侧节次列），圆点落在节次列与周一列分界处 */
.current-time-line {
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--ion-color-danger, #e53935);
  transform: translateY(-1px);
  z-index: 6;
  pointer-events: none;
}

.current-time-line::before {
  content: '';
  position: absolute;
  left: 34px;
  top: 50%;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ion-color-danger, #e53935);
  transform: translate(-50%, -50%);
}

.grid-background-matrix {
  width: 100%;
}

.matrix-row {
  display: flex;
  height: 54px;
  border-bottom: 1px dashed var(--tj-border-subtle);
}

.matrix-cell {
  flex: 1;
  border-right: 1px solid var(--tj-border-subtle);
}

/* 今日列整列蓝色底（仅当前周，isToday 已含 isTodayInDisplayedWeek 门控）；
   位于课程卡片（z-index 5）与红线（z-index 6）之下，层级不变 */
.matrix-cell.today-column {
  background: var(--tj-today-column-bg);
}

.course-tile {
  position: absolute;
  border-radius: 6px;
  padding: 4px 4px;
  overflow: hidden;
  box-sizing: border-box;
  box-shadow: var(--tj-shadow-card);
  cursor: pointer;
  transition: transform 0.15s ease;
  z-index: 5;
}

.course-tile:active {
  transform: scale(0.97);
}

.tile-inner {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.tile-name {
  font-size: 11px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--tj-text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.tile-location {
  font-size: 9px;
  line-height: 1.25;
  margin-top: auto;
  color: var(--tj-text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

/* ================= 列表视图 ================= */
.course-card {
  margin: 8px 12px 12px;
  box-shadow: var(--tj-shadow-card);
  border-radius: 10px;
}

.course-card-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.course-title {
  font-size: var(--tj-font-title);
  font-weight: 600;
}

.course-info-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  font-size: var(--tj-font-body-sm);
  color: var(--tj-text-primary);
}

.course-time-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
}

.course-list-wrap {
  min-height: 60vh;
}

.weekday-indicator {
  display: flex;
  gap: 6px;
  padding: 10px 12px 2px;
}

.weekday-chip {
  position: relative;
  flex: 1;
  padding: 7px 0 9px;
  border: 1px solid var(--ion-color-light-shade, #d7d8da);
  border-radius: 999px;
  background: transparent;
  color: var(--ion-text-color);
  font-size: var(--tj-font-note);
  cursor: pointer;
}

.weekday-chip.active {
  background: var(--ion-color-primary);
  border-color: var(--ion-color-primary);
  color: var(--ion-color-primary-contrast);
  font-weight: 600;
}

.weekday-chip .today-mark {
  position: absolute;
  left: 50%;
  bottom: 3px;
  width: 4px;
  height: 4px;
  margin-left: -2px;
  border-radius: 50%;
  background: var(--ion-color-danger);
}

.weekday-chip.active .today-mark {
  background: var(--ion-color-primary-contrast);
}

.swipe-hint {
  padding: 4px 0 18px;
  text-align: center;
  font-size: var(--tj-font-caption);
  color: var(--ion-color-medium);
}

.day-divider {
  font-weight: 600;
  font-size: var(--tj-font-body-sm);
  --background: var(--tj-surface-subtle);
  --color: var(--tj-text-primary);
}

.empty-day {
  padding: 8px 16px;
  font-size: var(--tj-font-note);
}

/* ================= 考试日程视图 ================= */
.exams-summary-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 16px;
  background: var(--tj-surface-subtle);
  border-bottom: 1px solid var(--tj-border-subtle);
  font-size: var(--tj-font-note);
  color: var(--tj-text-primary);
}

.exams-summary-bar strong {
  color: var(--tj-primary-soft-text);
}

.exams-summary-bar .sub {
  font-size: 11px;
  color: var(--tj-text-muted);
}

.exam-list {
  padding: 6px 0;
}

/* 考试紧凑列表（与课表列表视图共用右上角视图切换） */
.exam-list-compact .exam-card {
  margin: 6px 14px 8px;
}
.exam-list-compact ion-card-header {
  padding-bottom: 4px;
}
.exam-list-compact ion-card-content {
  padding-top: 0;
  padding-bottom: 10px;
}
.exam-list-compact .exam-title {
  font-size: var(--tj-font-body);
}

.exam-card {
  margin: 10px 14px 14px;
  border-radius: 12px;
  box-shadow: var(--tj-shadow-card);
}

.exam-card.urgency-today {
  border-left: 5px solid var(--ion-color-danger);
}

.exam-card.urgency-urgent {
  border-left: 5px solid var(--ion-color-warning);
}

.exam-card.urgency-normal {
  border-left: 5px solid var(--ion-color-primary);
}

.exam-card.urgency-past {
  border-left: 5px solid var(--ion-color-medium);
  opacity: 0.85;
}

.exam-card.urgency-assessment {
  border-left: 5px solid var(--ion-color-tertiary);
}

.exam-header-row {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}

.exam-title {
  font-size: var(--tj-font-title-lg);
  font-weight: 700;
}

.countdown-badge {
  font-size: var(--tj-font-caption);
  padding: 5px 8px;
  border-radius: 6px;
}

.exam-detail-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
}

.detail-cell {
  display: flex;
  font-size: var(--tj-font-note);
}

.cell-label {
  width: 75px;
  color: var(--tj-text-muted);
  flex-shrink: 0;
}

.cell-value {
  color: var(--tj-text-primary);
  font-weight: 500;
}

.seat-val strong {
  color: var(--tj-primary-soft-text);
  font-size: var(--tj-font-body);
}

/* ================= 弹窗样式 ================= */
.detail-banner {
  padding: 12px 16px;
  background: var(--tj-surface-subtle);
  border-radius: 8px;
  margin-bottom: 16px;
}

.detail-banner h3 {
  margin: 0;
  font-size: var(--tj-font-title-lg);
  font-weight: 700;
  color: var(--tj-text-primary);
}

.detail-banner p {
  margin: 4px 0 0;
  font-size: var(--tj-font-caption);
  color: var(--tj-text-muted);
}

.sync-section {
  padding: 12px 4px 4px;
}

.sync-status {
  font-size: var(--tj-font-note);
  font-weight: 600;
  margin: 0 0 6px;
  color: var(--tj-text-primary);
}

.import-course-list {
  max-height: 264px;
  overflow-y: auto;
}
.sync-note {
  font-size: var(--tj-font-caption);
  line-height: 1.5;
  color: var(--tj-text-secondary);
  margin: 0 0 12px;
}

.sync-row {
  display: flex;
  gap: 8px;
  margin-top: 12px;
  flex-wrap: wrap;
}

/* ===== 2026-12-12 全 App UI 巡检修复（课表页） ===== */
/* 表头：今日徽标绝对定位，不撑高整行、不错位 */
.grid-header-cell { position: relative; padding-bottom: 14px; }
.day-date { font-size: 10px; font-weight: 400; color: var(--tj-text-secondary); line-height: 1.3; }
.today-dot {
  position: absolute; left: 50%; bottom: 2px; transform: translateX(-50%);
  font-size: 9px; line-height: 1.2; padding: 0 4px; white-space: nowrap;
}
/* 宽屏下取消 wrapper 滚动，表头 sticky 相对页面滚动生效 */
@media (min-width: 360px) {
  .timetable-grid-wrapper { overflow: visible; }
}
/* 时间列加宽、节次时间去缩放 */
.grid-corner-cell, .time-col { width: 36px; }
.current-time-line::before { left: 36px; }
.sec-time { font-size: 9px; transform: none; }
/* tile：长串可断、1 节时名 2 行 + 教室 1 行不半行裁切 */
.tile-name { overflow-wrap: anywhere; }
.tile-span-1 .tile-name { -webkit-line-clamp: 2; }
.tile-span-1 .tile-location {
  -webkit-line-clamp: 1; flex-shrink: 0; margin-top: 1px;
}
/* 徽章不被长标题挤压 */
.exam-title-wrapper, .course-card-top .course-title { flex: 1; min-width: 0; }
.countdown-badge, .course-card-top ion-badge { flex-shrink: 0; white-space: nowrap; }
/* 列表信息行长串不断版 */
.course-info-row ion-icon, .course-time-row ion-icon { flex-shrink: 0; }
.course-info-row span, .course-time-row span { min-width: 0; overflow-wrap: anywhere; }
/* 星期 chip：边框深色可见 + 触控高度 */
.weekday-chip { border-color: var(--tj-border-subtle); min-height: 40px; }
/* 汇总/缓存条间距与窄屏 */
.exams-summary-bar, .cache-bar { gap: 12px; }
.exams-summary-bar .sub, .cache-hint { flex-shrink: 0; }
@media (max-width: 380px) {
  .exams-summary-bar .sub, .cache-hint { display: none; }
}
/* 错误条重试按钮不被挤压 */
.inline-error-content { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.inline-error-banner ion-button { flex-shrink: 0; }
.empty-week-banner ion-icon { flex-shrink: 0; }
/* 卡片左缘统一 14px */
.course-card { margin: 8px 14px 12px; }
/* 考试 urgency：黄边框加深、past 不整卡降透明 */
.exam-card.urgency-urgent { border-left: 5px solid var(--ion-color-warning-shade); }
.exam-card.urgency-past { opacity: 1; border-left: 5px solid var(--ion-color-medium); }
/* 详情 banner 长代码串 */
.detail-banner p { overflow-wrap: anywhere; }
/* 周次选择器本周标记 */
.week-picker-now {
  margin-left: 4px; font-size: 10px; font-weight: 700;
  color: var(--ion-color-danger, #e53935);
}

/* 提醒开关行缩进与说明对齐 */
.dedicated-toggle-item {
  --padding-start: 0;
  --inner-padding-end: 0;
  align-items: flex-start;
}
.dedicated-toggle-item ion-toggle { margin-top: 2px; flex-shrink: 0; }
:global(:root.tj-theme-dark) .today-dot { background: var(--ion-color-primary-shade); }
:global(:root.tj-theme-dark) .weekday-chip.active { background: var(--ion-color-primary-shade); }
.custom-event-tile {
  background-color: rgba(112, 64, 160, 0.16);
  border: 1.5px dashed #7040a0;
  color: var(--tj-text-primary);
  z-index: 3;
}
.custom-event-card { border-left: 4px dashed #7040a0; }
.overlay-bar {
  display: flex; align-items: center; gap: 10px;
  padding: 4px 16px; font-size: var(--tj-font-body-sm);
}
.overlay-bar ion-button:first-child { margin-left: auto; }
.pinned-row { display: flex; align-items: center; gap: 10px; }
.pinned-main { flex: 1; }
.pinned-title { font-weight: 600; }
.pinned-sub { font-size: var(--tj-font-note); color: var(--ion-color-medium); }
</style>
