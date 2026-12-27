import type { FitMode } from '../config';

/** 映像が画面（canvas）上で占める矩形。単位は canvas のピクセル */
export interface Viewport {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** 映像の縦横比を保ったまま canvas に収める（contain）か、埋める（cover）矩形を求める */
export function computeViewport(
  videoW: number,
  videoH: number,
  canvasW: number,
  canvasH: number,
  fit: FitMode,
): Viewport {
  if (videoW <= 0 || videoH <= 0) return { x: 0, y: 0, w: canvasW, h: canvasH };
  const sx = canvasW / videoW;
  const sy = canvasH / videoH;
  const s = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  const w = videoW * s;
  const h = videoH * s;
  return { x: (canvasW - w) / 2, y: (canvasH - h) / 2, w, h };
}

/** 映像の正規化座標（0〜1）を canvas 座標へ。mirror なら左右を反転する */
export function toScreen(vp: Viewport, nx: number, ny: number, mirror: boolean): Point {
  const u = mirror ? 1 - nx : nx;
  return { x: vp.x + u * vp.w, y: vp.y + ny * vp.h };
}
