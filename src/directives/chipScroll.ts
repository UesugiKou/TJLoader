import type { Directive } from 'vue';
import { clampChipScrollLeft, chipScrollLeftToReveal } from '../utils/chipScroll';

/**
 * v-chip-scroll：横向 chips 行在选项集合变化后修正滚动位置。
 * - scrollLeft 钳制到合法范围，不停留在无 chips 的空白处；
 * - 选中项（.active 或 aria-pressed="true"）不在可视区时滚到可见。
 * 挂载、组件更新、子节点增删、容器尺寸变化时都会检查（rAF 合并）。
 */
const SELECTED_SELECTOR = '.active, [aria-pressed="true"]';

interface ChipScrollState {
  schedule: () => void;
  observer: MutationObserver | null;
  resizeObserver: ResizeObserver | null;
  raf: number;
}

const states = new WeakMap<HTMLElement, ChipScrollState>();

function fixScroll(el: HTMLElement): void {
  const { scrollWidth, clientWidth } = el;
  if (clientWidth === 0) return; // 未显示（如 v-show 隐藏）时不处理，显示后由 RO 触发
  let target = clampChipScrollLeft(el.scrollLeft, scrollWidth, clientWidth);
  const selected = el.querySelector<HTMLElement>(SELECTED_SELECTOR);
  if (selected) {
    target = chipScrollLeftToReveal(
      target,
      scrollWidth,
      clientWidth,
      selected.offsetLeft,
      selected.offsetWidth,
    );
  }
  if (target !== el.scrollLeft) el.scrollLeft = target;
}

export const chipScrollDirective: Directive<HTMLElement> = {
  mounted(el) {
    const state: ChipScrollState = {
      raf: 0,
      observer: null,
      resizeObserver: null,
      schedule: () => {
        cancelAnimationFrame(state.raf);
        state.raf = requestAnimationFrame(() => fixScroll(el));
      },
    };
    states.set(el, state);
    state.observer = new MutationObserver(state.schedule);
    state.observer.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-pressed'] });
    if (typeof ResizeObserver !== 'undefined') {
      state.resizeObserver = new ResizeObserver(state.schedule);
      state.resizeObserver.observe(el);
    }
    state.schedule();
  },
  updated(el) {
    states.get(el)?.schedule();
  },
  unmounted(el) {
    const state = states.get(el);
    if (!state) return;
    cancelAnimationFrame(state.raf);
    state.observer?.disconnect();
    state.resizeObserver?.disconnect();
    states.delete(el);
  },
};
