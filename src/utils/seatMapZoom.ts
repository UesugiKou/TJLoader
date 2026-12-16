/**
 * 座位平面图缩放几何：视口尺寸固定，内容只做等比 scale + translate。
 * 平移钳制在图内，放大后不露出视口外的空白。
 */
export interface SeatMapPan {
  x: number;
  y: number;
}

export const SEAT_MAP_ZOOM_MIN = 1;
export const SEAT_MAP_ZOOM_MAX = 4;

export const clampSeatMapZoom = (z: number): number =>
  Math.min(SEAT_MAP_ZOOM_MAX, Math.max(SEAT_MAP_ZOOM_MIN, z));

/** 内容以左上角为原点缩放时，平移量只能落在 [-(zoom-1)*视口, 0]。 */
export const clampSeatMapPan = (
  pan: SeatMapPan,
  zoom: number,
  viewportW: number,
  viewportH: number,
): SeatMapPan => ({
  x: Math.min(0, Math.max(-(zoom - 1) * viewportW, pan.x)),
  y: Math.min(0, Math.max(-(zoom - 1) * viewportH, pan.y)),
});

/**
 * 以视口内锚点 (anchorX, anchorY) 为中心缩放：锚点下的内容点保持不动。
 * fromPan 为起始平移（捏合时传手势开始时的平移，避免逐帧累积误差）。
 */
export const zoomSeatMapAtPoint = (
  fromZoom: number,
  toZoom: number,
  fromPan: SeatMapPan,
  anchorX: number,
  anchorY: number,
  viewportW: number,
  viewportH: number,
): { zoom: number; pan: SeatMapPan } => {
  const zoom = clampSeatMapZoom(toZoom);
  const ratio = zoom / fromZoom;
  const pan = clampSeatMapPan(
    {
      x: anchorX - (anchorX - fromPan.x) * ratio,
      y: anchorY - (anchorY - fromPan.y) * ratio,
    },
    zoom,
    viewportW,
    viewportH,
  );
  return { zoom, pan };
};
