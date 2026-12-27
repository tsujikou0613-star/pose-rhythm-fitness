import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { LM } from '../pose/landmarks';
import { HandsUpDetector, areHandsUp } from './gesture';
import { hide, makePose } from './testPose';

const cfg = loadConfig('');
const down = makePose();
const up = makePose({ handsUp: true });

/** 33ms 刻みで dur ミリ秒ぶん同じ姿勢を与え、成立した回数を返す */
function feed(d: HandsUpDetector, joints: typeof down | null, from: number, dur: number): number {
  let count = 0;
  for (let t = from; t < from + dur; t += 33) {
    if (d.update(joints, t).triggered) count++;
  }
  return count;
}

describe('areHandsUp', () => {
  it('両手首が頭より上なら true', () => {
    expect(areHandsUp(up, 0.5)).toBe(true);
    expect(areHandsUp(down, 0.5)).toBe(false);
  });

  it('片手だけでは false', () => {
    const one = up.map((p) => ({ ...p }));
    one[LM.LEFT_WRIST] = { ...down[LM.LEFT_WRIST]! };
    expect(areHandsUp(one, 0.5)).toBe(false);
  });

  it('手首の信頼度が低ければ false', () => {
    expect(areHandsUp(hide(up, LM.LEFT_WRIST), 0.5)).toBe(false);
  });
});

describe('HandsUpDetector', () => {
  it('手を下ろした状態から上げて holdMs 続けると1回だけ成立する', () => {
    const d = new HandsUpDetector(cfg);
    expect(feed(d, down, 0, 500)).toBe(0);
    expect(feed(d, up, 500, 3000)).toBe(1);
  });

  it('短く上げただけでは成立しない', () => {
    const d = new HandsUpDetector(cfg);
    feed(d, down, 0, 500);
    expect(feed(d, up, 500, cfg.gesture.holdMs - 200)).toBe(0);
    expect(feed(d, down, 1500, 1000)).toBe(0);
  });

  it('最初から手を上げていた場合は、一度下ろすまで成立しない', () => {
    const d = new HandsUpDetector(cfg);
    expect(feed(d, up, 0, 3000)).toBe(0);
    feed(d, down, 3000, 500);
    expect(feed(d, up, 3500, 2000)).toBe(1);
  });

  it('下ろしてから上げ直せば再び成立する', () => {
    const d = new HandsUpDetector(cfg);
    feed(d, down, 0, 500);
    expect(feed(d, up, 500, 1500)).toBe(1);
    feed(d, down, 2000, 500);
    expect(feed(d, up, 2500, 1500)).toBe(1);
  });

  it('一瞬の認識ぶれでは途切れない', () => {
    const d = new HandsUpDetector(cfg);
    feed(d, down, 0, 500);
    feed(d, up, 500, 400);
    d.update(null, 900);
    expect(feed(d, up, 933, 600)).toBe(1);
  });
});
