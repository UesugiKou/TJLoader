/**
 * 横向 chips 行滚动位置钳制（纯逻辑）：
 * 选项集合变化（数量变少）后，原 scrollLeft 可能超出新内容宽度，
 * 停留在无 chips 的空白处。钳制到合法范围，并保证选中项可见。
 */

/** scrollLeft 合法上限：内容宽度超出可视宽度部分，最小为 0。 */
export function maxChipScrollLeft(scrollWidth: number, clientWidth: number): number {
  return Math.max(0, scrollWidth - clientWidth);
}

/** 把 scrollLeft 钳制到 [0, max]。 */
export function clampChipScrollLeft(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): number {
  return Math.min(Math.max(0, scrollLeft), maxChipScrollLeft(scrollWidth, clientWidth));
}

/**
 * 让某个子项（选中 chip）完整可见所需的 scrollLeft：
 * 已完整可见则不移动；左侧被遮则对齐其左边缘（留 padding），
 * 右侧被遮则对齐其右边缘；子项比可视区还宽时对齐左边缘。
 * 结果再钳制到合法范围。
 */
export function chipScrollLeftToReveal(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
  childOffsetLeft: number,
  childWidth: number,
  padding = 4,
): number {
  let target = scrollLeft;
  if (childWidth + padding * 2 >= clientWidth || childOffsetLeft - padding < scrollLeft) {
    target = childOffsetLeft - padding;
  } else if (childOffsetLeft + childWidth + padding > scrollLeft + clientWidth) {
    target = childOffsetLeft + childWidth + padding - clientWidth;
  }
  return clampChipScrollLeft(target, scrollWidth, clientWidth);
}
