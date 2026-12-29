import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { TARGET_TABLE, layoutTargets, measureBody, noteOrigin, targetsOverflow } from './body';
import { makePose } from './testPose';

const cfg = loadConfig('');
const ASPECT = 0.75;

/** 円で取らない特別なターゲット（跳ぶ・蹴る） */
const special = (t: { move: string }) => t.move === 'jump' || t.move === 'kick';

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
  const origin = noteOrigin(body);
  /** 中心から見た方向（度）。真上が0、本人の左側が正 */
  const angle = (t: { x: number; y: number }) =>
    (Math.atan2((t.x - origin.x) * ASPECT, -(t.y - origin.y)) * 180) / Math.PI;

  it('手5か所（上段4・下段1）、足4か所（蹴り上げ2・踏み出し2）、跳ぶ用・蹴る用が1つずつの計11個を置く', () => {
    expect(targets).toHaveLength(11);
    expect(by('kick')).toHaveLength(1);
    expect(by('jump')).toHaveLength(1);
    expect(by('reach')).toHaveLength(4);
    expect(by('squat')).toHaveLength(1);
    expect(by('raise')).toHaveLength(2);
    expect(by('step')).toHaveLength(2);
    expect(targets.map((t) => t.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('TARGET_TABLE（譜面生成が使う表）と実際の配置が一致する', () => {
    expect(targets.map((t) => ({ move: t.move, side: t.side }))).toEqual([...TARGET_TABLE]);
  });

  it('左右のターゲットは対称に並ぶ', () => {
    for (let i = 0; i < 8; i += 2) {
      const r = targets[i]!;
      const l = targets[i + 1]!;
      expect(r.side).toBe('right');
      expect(l.side).toBe('left');
      expect(r.move).toBe(l.move);
      expect(r.y).toBeCloseTo(l.y, 6);
      expect(r.x + l.x).toBeCloseTo(1, 6);
    }
  });

  it('本人の右側のターゲットは、鏡像化前の映像では左（x が小さい側）にある', () => {
    for (const t of targets) {
      if (t.side === 'right') expect(t.x).toBeLessThan(0.5);
      if (t.side === 'left') expect(t.x).toBeGreaterThan(0.5);
    }
  });

  it('中心から見た方向が、どの2つのターゲットも 15 度以上離れている（ノーツの向きで見分けられる）', () => {
    for (const a of targets) {
      for (const b of targets) {
        if (a.id >= b.id || special(a) || special(b)) continue;
        let d = Math.abs(angle(a) - angle(b));
        if (d > 180) d = 360 - d;
        expect(d, `${a.id}(${a.move}) と ${b.id}(${b.move})`).toBeGreaterThan(15);
      }
    }
  });

  it('上段の手のターゲットは肩から腕の届く距離にある', () => {
    for (const t of by('reach')) {
      const s = t.side === 'left' ? body.leftShoulder : body.rightShoulder;
      const d = Math.hypot((t.x - s.x) * ASPECT, t.y - s.y);
      expect(d).toBeCloseTo(body.armLength * cfg.targets.handReach, 6);
    }
  });

  it('下段の手のターゲットは体の真下にあり、立ったまま腕を下ろしても届かない', () => {
    const t = by('squat')[0]!;
    expect(t.x).toBeCloseTo(body.hipCenter.x, 6);
    expect(angle(t)).toBeCloseTo(180, 0);
    for (const s of [body.leftShoulder, body.rightShoulder]) {
      // 立ったままの肩から、判定円の縁までの最短距離が腕より長い
      const d = Math.hypot((t.x - s.x) * ASPECT, t.y - s.y) - t.handRadius;
      expect(d).toBeGreaterThan(body.armLength);
    }
    expect(t.y).toBeLessThan(body.ankleY);
  });

  it('蹴り上げる足のターゲットは股関節から脚の届く距離にあり、踏み出しより高く外側にある', () => {
    const steps = by('step');
    by('raise').forEach((t, i) => {
      const hip = t.side === 'left' ? body.leftHip : body.rightHip;
      const d = Math.hypot((t.x - hip.x) * ASPECT, t.y - hip.y);
      expect(d).toBeCloseTo(body.legLength * cfg.targets.footRaiseReach, 6);
      expect(t.y).toBeLessThan(steps[i]!.y);
      expect(Math.abs(t.x - 0.5)).toBeGreaterThan(Math.abs(steps[i]!.x - 0.5));
    });
  });

  it('足のターゲットは、立っているだけの足首では入らない', () => {
    const ankleX = [body.leftHip.x, body.rightHip.x];
    for (const t of targets.filter((x) => x.kind === 'foot' && !special(x))) {
      for (const x of ankleX) {
        const d = Math.hypot((t.x - x) * ASPECT, t.y - body.ankleY);
        expect(d).toBeGreaterThan(t.footRadius);
      }
    }
  });

  it('踏み出す足のターゲットは床の近くにある', () => {
    for (const t of by('step')) {
      expect(t.y).toBeGreaterThan(body.ankleY - body.legLength * 0.2);
      expect(t.y).toBeLessThan(body.ankleY);
    }
  });

  it('足で取るときの判定円は手より大きい（足元のしゃがみ用だけは足で取れない）', () => {
    for (const t of targets) {
      if (special(t)) continue; // 跳ぶ・蹴る用は円で取らない
      if (t.move === 'squat') expect(t.footRadius).toBe(0);
      else expect(t.footRadius).toBeGreaterThan(t.handRadius);
    }
  });

  it('しゃがみ用の手のターゲットは、左右の踏み出しターゲットの間の足元にある', () => {
    const t = by('squat')[0]!;
    const steps = by('step');
    const xs = steps.map((s) => s.x);
    expect(t.x).toBeGreaterThan(Math.min(...xs));
    expect(t.x).toBeLessThan(Math.max(...xs));
    expect(Math.abs(t.y - steps[0]!.y)).toBeLessThan(body.legLength * 0.1);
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
