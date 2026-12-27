import { describe, expect, it } from 'vitest';
import { OneEuroFilter } from './oneEuro';

const params = { minCutoff: 1.5, beta: 8, dCutoff: 1 };
const DT = 1 / 30;

describe('OneEuroFilter', () => {
  it('最初の値はそのまま返す', () => {
    const f = new OneEuroFilter(params);
    expect(f.filter(0.42, 0)).toBe(0.42);
  });

  it('静止時のぶれを小さくする', () => {
    const f = new OneEuroFilter(params);
    let maxDev = 0;
    for (let i = 0; i < 120; i++) {
      // ±0.005 の交互ノイズ
      const noisy = 0.5 + (i % 2 === 0 ? 0.005 : -0.005);
      const out = f.filter(noisy, i * DT);
      if (i > 30) maxDev = Math.max(maxDev, Math.abs(out - 0.5));
    }
    expect(maxDev).toBeLessThan(0.0025);
  });

  it('速い動きには少ない遅延で追従する', () => {
    const f = new OneEuroFilter(params);
    // 2 画面/秒 の等速移動
    const speed = 2;
    let out = 0;
    let x = 0;
    for (let i = 0; i < 30; i++) {
      x = speed * i * DT;
      out = f.filter(x, i * DT);
    }
    const lagSec = (x - out) / speed;
    expect(lagSec).toBeGreaterThanOrEqual(0);
    expect(lagSec).toBeLessThan(0.03);
  });

  it('時刻が進まない入力では値を変えない', () => {
    const f = new OneEuroFilter(params);
    f.filter(0.1, 1);
    expect(f.filter(0.9, 1)).toBe(0.1);
  });

  it('reset 後は新しい値から始まる', () => {
    const f = new OneEuroFilter(params);
    f.filter(0.1, 0);
    f.filter(0.12, DT);
    f.reset();
    expect(f.filter(0.8, 2 * DT)).toBe(0.8);
  });
});
