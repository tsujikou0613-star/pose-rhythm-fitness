import { describe, expect, it } from 'vitest';
import { StepCounter } from './steps';

describe('StepCounter（足踏みの検出）', () => {
  const FLOOR = 0.9;
  const RISE = 0.02;
  /** lift は時刻ごとの [左, 右] の浮き。数えた歩数を返す */
  const count = (lift: (t: number) => [number, number], sec = 4, fps = 30, visible = true) => {
    const c = new StepCounter(RISE, 0.7);
    let n = 0;
    // はじめの 0.5 秒は立っている（床の高さを覚える）
    for (let t = 0; t < sec + 0.5; t += 1 / fps) {
      const [l, r] = t < 0.5 ? [0, 0] : lift(t - 0.5);
      n += c.feed(t, FLOOR - l, FLOOR - r, visible);
    }
    return n;
  };
  const stepping = (rate: number, height = RISE * 1.5) => (t: number): [number, number] => {
    const up = (t * rate) % 1 < 0.5 ? height : 0;
    return Math.floor(t * rate) % 2 === 0 ? [up, 0] : [0, up];
  };

  it('左右交互の足踏みを1歩ずつ数える', () => {
    expect(count(stepping(2))).toBe(8);
    expect(count(stepping(4))).toBe(16);
  });

  it('立っているだけ、浮き方が足りない足踏みは数えない', () => {
    expect(count(() => [0, 0])).toBe(0);
    expect(count(stepping(4, RISE * 0.6))).toBe(0);
  });

  it('片足だけを上げ下げしても、最初の1歩しか数えない', () => {
    expect(count((t) => [(t * 4) % 1 < 0.5 ? RISE * 2 : 0, 0])).toBe(1);
  });

  it('両足を同時に上げる（跳ぶ）と、1回につき1歩だけ数える', () => {
    const jump = (t: number): [number, number] => {
      const up = (t * 2) % 1 < 0.4 ? RISE * 3 : 0;
      return [up, up];
    };
    expect(count(jump)).toBe(8);
  });

  it('上げたままでは数え直さない', () => {
    expect(count((t) => [t > 1 ? RISE * 2 : 0, 0])).toBe(1);
  });

  it('足首が見えていないときは数えない', () => {
    expect(count(stepping(4), 4, 30, false)).toBe(0);
  });

  it('カメラからゆっくり離れて床の高さが変わっても、歩数は変わらない', () => {
    const drift = (t: number): [number, number] => {
      const [l, r] = stepping(3)(t);
      return [l + t * 0.01, r + t * 0.01];
    };
    expect(count(drift)).toBe(12);
  });
});
