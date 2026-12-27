import { describe, expect, it } from 'vitest';
import { computeViewport, toScreen } from './viewport';

describe('computeViewport', () => {
  it('contain: 縦長の画面に 3:4 の映像を幅いっぱいで収め、上下中央に置く', () => {
    const vp = computeViewport(480, 640, 900, 2000, 'contain');
    expect(vp.w).toBeCloseTo(900);
    expect(vp.h).toBeCloseTo(1200);
    expect(vp.x).toBeCloseTo(0);
    expect(vp.y).toBeCloseTo(400);
  });

  it('cover: 画面を埋め、はみ出す分は左右均等に切る', () => {
    const vp = computeViewport(480, 640, 900, 2000, 'cover');
    expect(vp.h).toBeCloseTo(2000);
    expect(vp.w).toBeCloseTo(1500);
    expect(vp.x).toBeCloseTo(-300);
    expect(vp.y).toBeCloseTo(0);
  });

  it('映像サイズが未確定なら画面全体を返す', () => {
    expect(computeViewport(0, 0, 300, 600, 'contain')).toEqual({ x: 0, y: 0, w: 300, h: 600 });
  });
});

describe('toScreen', () => {
  const vp = { x: 0, y: 400, w: 900, h: 1200 };

  it('鏡像では映像の左端が画面の右端になる', () => {
    expect(toScreen(vp, 0, 0, true)).toEqual({ x: 900, y: 400 });
    expect(toScreen(vp, 1, 1, true)).toEqual({ x: 0, y: 1600 });
  });

  it('鏡像でなければそのまま写す', () => {
    expect(toScreen(vp, 0.25, 0.5, false)).toEqual({ x: 225, y: 1000 });
  });
});
