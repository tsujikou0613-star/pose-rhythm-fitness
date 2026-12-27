import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { LM } from '../pose/landmarks';
import { Calibrator, checkPose } from './calibration';
import { hide, makePose } from './testPose';

const cfg = loadConfig('');
const ASPECT = 0.75;

describe('checkPose', () => {
  it('全身が枠内で手足が見えていれば問題なし', () => {
    const r = checkPose(makePose(), ASPECT, cfg);
    expect(r.issue).toBeNull();
    expect(r.body).not.toBeNull();
  });

  it('姿勢がなければ「体が映っていません」', () => {
    expect(checkPose(null, ASPECT, cfg).issue).toBe('noBody');
  });

  it('足首の信頼度が低ければ「足が映っていません」', () => {
    expect(checkPose(hide(makePose(), LM.LEFT_ANKLE), ASPECT, cfg).issue).toBe('feetHidden');
  });

  it('足首が枠の下に切れていれば「足が映っていません」', () => {
    expect(checkPose(makePose({ top: 0.55, height: 0.5 }), ASPECT, cfg).issue).toBe('feetHidden');
  });

  it('手首の信頼度が低ければ「手が映っていません」', () => {
    expect(checkPose(hide(makePose(), LM.RIGHT_WRIST), ASPECT, cfg).issue).toBe('handsHidden');
  });

  it('近すぎてターゲットが収まらなければ「もう少し下がって」', () => {
    expect(checkPose(makePose({ top: 0.15, height: 0.8 }), ASPECT, cfg).issue).toBe('tooClose');
  });

  it('横にずれて片側だけ収まらなければ「画面の中央に立って」', () => {
    expect(checkPose(makePose({ cx: 0.72 }), ASPECT, cfg).issue).toBe('offCenter');
  });

  it('遠すぎれば「もう少し近づいて」', () => {
    expect(checkPose(makePose({ top: 0.4, height: 0.2 }), ASPECT, cfg).issue).toBe('tooFar');
  });
});

describe('Calibrator', () => {
  const frame = (t: number, joints = makePose()) => ({ joints, timeMs: t });

  it('条件を満たした状態が holdMs 続くと完了し、ターゲットを返す', () => {
    const c = new Calibrator(cfg);
    let result = null;
    let lastProgress = 0;
    for (let t = 0; t <= cfg.calibration.holdMs + 100 && !result; t += 33) {
      const s = c.update(frame(t), ASPECT, t);
      expect(s.progress).toBeGreaterThanOrEqual(lastProgress);
      lastProgress = s.progress;
      result = s.result;
    }
    expect(result).not.toBeNull();
    expect(result!.targets).toHaveLength(12);
  });

  it('途中で足が隠れたらやり直しになる', () => {
    const c = new Calibrator(cfg);
    let t = 0;
    for (; t < 1500; t += 33) c.update(frame(t), ASPECT, t);
    // 猶予より長く隠れる
    for (const end = t + 600; t < end; t += 33) {
      c.update(frame(t, hide(makePose(), LM.LEFT_ANKLE, LM.RIGHT_ANKLE)), ASPECT, t);
    }
    const s = c.update(frame(t, hide(makePose(), LM.LEFT_ANKLE)), ASPECT, t);
    expect(s.progress).toBe(0);
    expect(s.message).toContain('足が映っていません');
  });

  it('一瞬の認識ぶれではやり直しにならない', () => {
    const c = new Calibrator(cfg);
    let t = 0;
    for (; t < 1500; t += 33) c.update(frame(t), ASPECT, t);
    const before = c.update(frame(t), ASPECT, t).progress;
    t += 33;
    c.update(frame(t, hide(makePose(), LM.LEFT_ANKLE)), ASPECT, t);
    t += 33;
    expect(c.update(frame(t), ASPECT, t).progress).toBeGreaterThan(before);
  });
});
