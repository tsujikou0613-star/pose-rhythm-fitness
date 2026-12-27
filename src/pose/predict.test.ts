import { describe, expect, it } from 'vitest';
import { LANDMARK_COUNT, type Joint, type PoseFrame } from './landmarks';
import { predictJoints } from './predict';
import { PoseSmoother } from './smoother';

const params = { gain: 1, maxLeadMs: 200, minVisibility: 0.3 };
const smoothing = { minCutoff: 2.5, beta: 8, dCutoff: 1, velocityCutoffHz: 5 };

function pose(x: number, y: number, v = 0.9): Joint[] {
  return Array.from({ length: LANDMARK_COUNT }, () => ({ x, y, v }));
}

describe('PoseSmoother の速度推定', () => {
  it('等速で動いていれば、その速度に収束する', () => {
    const s = new PoseSmoother(smoothing);
    for (let i = 0; i < 30; i++) s.apply(pose(0.1 + 0.6 * (i / 30), 0.5), i / 30);
    const vel = s.velocity();
    expect(vel[0]).toBeCloseTo(0.6, 1);
    expect(vel[1]).toBeCloseTo(0, 2);
  });

  it('止まっていれば速度は 0 のまま', () => {
    const s = new PoseSmoother(smoothing);
    for (let i = 0; i < 10; i++) s.apply(pose(0.4, 0.4), i / 30);
    expect(Math.abs(s.velocity()[0]!)).toBeLessThan(1e-6);
  });
});

describe('predictJoints', () => {
  const vel = new Float32Array(LANDMARK_COUNT * 2);
  vel[0] = 1; // 関節点0 が x 方向に 1/秒
  vel[1] = -0.5;
  const frame: PoseFrame = { joints: pose(0.5, 0.5), timeMs: 1000, vel };

  it('経過時間ぶんだけ速度の向きに進める', () => {
    const out = predictJoints(frame, 1100, params);
    expect(out[0]!.x).toBeCloseTo(0.6, 6);
    expect(out[0]!.y).toBeCloseTo(0.45, 6);
    expect(out[1]!.x).toBeCloseTo(0.5, 6);
  });

  it('gain で予測の強さを変えられ、0 なら元のまま', () => {
    expect(predictJoints(frame, 1100, { ...params, gain: 0.5 })[0]!.x).toBeCloseTo(0.55, 6);
    expect(predictJoints(frame, 1100, { ...params, gain: 0 })).toBe(frame.joints);
  });

  it('先読みは maxLeadMs で頭打ちになる', () => {
    expect(predictJoints(frame, 5000, params)[0]!.x).toBeCloseTo(0.7, 6);
  });

  it('信頼度の低い関節点は予測しない', () => {
    const low: PoseFrame = { joints: pose(0.5, 0.5, 0.1), timeMs: 1000, vel };
    expect(predictJoints(low, 1100, params)[0]!.x).toBe(0.5);
  });

  it('速度の情報がなければ元のまま', () => {
    const noVel: PoseFrame = { joints: frame.joints, timeMs: 1000 };
    expect(predictJoints(noVel, 1100, params)).toBe(noVel.joints);
  });

  it('等速運動なら、平滑化と認識の遅れをおおむね打ち消せる', () => {
    const s = new PoseSmoother(smoothing);
    const speed = 0.8;
    let joints: Joint[] = [];
    let t = 0;
    for (let i = 0; i < 30; i++) {
      t = i / 30;
      joints = s.apply(pose(0.1 + speed * t, 0.5), t);
    }
    // 撮影から 100ms 後に描くとき、本当の位置は 100ms ぶん先にある
    const f: PoseFrame = { joints, timeMs: t * 1000, vel: s.velocity() };
    const truth = 0.1 + speed * (t + 0.1);
    const withoutPrediction = Math.abs(truth - joints[0]!.x);
    const withPrediction = Math.abs(truth - predictJoints(f, t * 1000 + 100, params)[0]!.x);
    expect(withPrediction).toBeLessThan(withoutPrediction * 0.3);
  });
});
