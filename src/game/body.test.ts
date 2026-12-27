import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { layoutTargets, measureBody, targetsOverflow } from './body';
import { makePose } from './testPose';

const cfg = loadConfig('');
const ASPECT = 0.75;

describe('measureBody', () => {
  it('腕と脚の長さを、関節ごとの長さの和として測る', () => {
    const body = measureBody(makePose({ height: 0.5 }), ASPECT);
    expect(body.shoulderWidth).toBeCloseTo(0.12, 2);
    expect(body.legLength).toBeCloseTo(0.25, 2);
    expect(body.armLength).toBeCloseTo(0.17, 2);
  });

  it('腕を上げていても腕の長さはほぼ同じ', () => {
    const down = measureBody(makePose(), ASPECT);
    const up = measureBody(makePose({ handsUp: true }), ASPECT);
    expect(up.armLength).toBeCloseTo(down.armLength, 2);
  });

  it('体が映像の中で2倍の大きさなら、測った長さも2倍になる', () => {
    const small = measureBody(makePose({ height: 0.3 }), ASPECT);
    const large = measureBody(makePose({ height: 0.6, top: 0.2 }), ASPECT);
    expect(large.armLength / small.armLength).toBeCloseTo(2, 5);
  });
});

describe('layoutTargets', () => {
  const body = measureBody(makePose(), ASPECT);
  const targets = layoutTargets(body, ASPECT, cfg.targets);

  const by = (move: string) => targets.filter((t) => t.move === move);

  it('手8か所（上段6・下段2）と足4か所（踏み出し2・上げる2）の計12か所を置く', () => {
    expect(targets).toHaveLength(12);
    expect(targets.filter((t) => t.kind === 'hand')).toHaveLength(8);
    expect(targets.filter((t) => t.kind === 'foot')).toHaveLength(4);
    expect(by('reach')).toHaveLength(6);
    expect(by('squat')).toHaveLength(2);
    expect(by('step')).toHaveLength(2);
    expect(by('raise')).toHaveLength(2);
    expect(targets.map((t) => t.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('左右対称に並ぶ', () => {
    for (let i = 0; i < targets.length; i += 2) {
      const r = targets[i]!;
      const l = targets[i + 1]!;
      expect(r.side).toBe('right');
      expect(l.side).toBe('left');
      expect(r.y).toBeCloseTo(l.y, 6);
      expect(r.x + l.x).toBeCloseTo(1, 6);
    }
  });

  it('本人の右側のターゲットは、鏡像化前の映像では左（x が小さい側）にある', () => {
    for (const t of targets) {
      if (t.side === 'right') expect(t.x).toBeLessThan(0.5);
      else expect(t.x).toBeGreaterThan(0.5);
    }
  });

  it('上段の手のターゲットは肩から腕の届く距離にある', () => {
    for (const t of by('reach')) {
      const s = t.side === 'left' ? body.leftShoulder : body.rightShoulder;
      const d = Math.hypot((t.x - s.x) * ASPECT, t.y - s.y);
      expect(d).toBeCloseTo(body.armLength * cfg.targets.handReach, 6);
    }
  });

  it('下段の手のターゲットは、立ったまま腕を下ろしても届かない（しゃがむ必要がある）', () => {
    for (const t of by('squat')) {
      const s = t.side === 'left' ? body.leftShoulder : body.rightShoulder;
      // 立ったままで手首が届く一番低い位置
      const lowestWrist = s.y + body.armLength;
      expect(t.y - t.handRadius).toBeGreaterThan(lowestWrist);
      // 肩を下げれば届く横位置にある
      expect(Math.abs(t.x - s.x) * ASPECT).toBeLessThan(body.armLength);
      expect(t.y).toBeLessThan(body.ankleY);
    }
  });

  it('踏み出す足のターゲットは床の近くにある', () => {
    for (const t of by('step')) {
      expect(t.y).toBeGreaterThan(body.ankleY - body.legLength * 0.2);
      expect(t.y).toBeLessThan(body.ankleY);
    }
  });

  it('上げる足のターゲットは、立っている足首では届かない高さにある', () => {
    for (const t of by('raise')) {
      expect(body.ankleY - t.y).toBeGreaterThan(t.footRadius);
      expect(t.y).toBeGreaterThan(body.hipCenter.y);
    }
  });

  it('足で取るときの判定円は手より大きい', () => {
    for (const t of targets) expect(t.footRadius).toBeGreaterThan(t.handRadius);
  });

  it('ターゲットどうしの中心は、手の判定円が重ならない距離だけ離れている', () => {
    for (const a of targets) {
      for (const b of targets) {
        if (a.id >= b.id) continue;
        const d = Math.hypot((a.x - b.x) * ASPECT, a.y - b.y);
        expect(d).toBeGreaterThan(a.handRadius + b.handRadius);
      }
    }
  });

  it('立ち位置が動けばターゲットも一緒に動く', () => {
    const moved = layoutTargets(measureBody(makePose({ cx: 0.6 }), ASPECT), ASPECT, cfg.targets);
    moved.forEach((t, i) => {
      expect(t.x - targets[i]!.x).toBeCloseTo(0.1, 6);
      expect(t.y).toBeCloseTo(targets[i]!.y, 6);
    });
  });
});

describe('targetsOverflow', () => {
  it('ほどよい距離なら枠内に収まる', () => {
    const t = layoutTargets(measureBody(makePose(), ASPECT), ASPECT, cfg.targets);
    expect(targetsOverflow(t, ASPECT, 0.02).any).toBe(false);
  });

  it('近すぎると左右と上にはみ出す', () => {
    const t = layoutTargets(measureBody(makePose({ top: 0.15, height: 0.8 }), ASPECT), ASPECT, cfg.targets);
    const o = targetsOverflow(t, ASPECT, 0.02);
    expect(o.left && o.right && o.top).toBe(true);
  });
});
