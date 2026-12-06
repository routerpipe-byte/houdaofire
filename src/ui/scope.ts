/** Optical zoom uses perspective magnification, independent of screen aspect. */
export const SNIPER_MAGNIFICATION = 3;
/** CS 1.6 的 AWP：右键第一下视野 40 度，第二下 10 度，第三下收镜（不开镜是 90 度）。键盘鼠标用这两档；触屏的「开镜」按钮仍是一档 3 倍。 */
export const AWP_ZOOM_FOVS = [40, 10] as const;
export const awpZoomMagnification = (level: number): number => Math.tan(Math.PI / 4) / Math.tan(AWP_ZOOM_FOVS[Math.max(0, Math.min(AWP_ZOOM_FOVS.length - 1, level - 1))] * Math.PI / 360);
/** 开镜后鼠标变慢的比例：原版是 zoom_sensitivity_ratio 1.2 × 视野 / 90 */
export const awpZoomSensitivity = (level: number): number => 1.2 * AWP_ZOOM_FOVS[Math.max(0, Math.min(AWP_ZOOM_FOVS.length - 1, level - 1))] / 90;
export function sniperScopeFov(baseFovDegrees: number): number {
  return 2 * Math.atan(Math.tan(baseFovDegrees * Math.PI / 360) / SNIPER_MAGNIFICATION) * 180 / Math.PI;
}
