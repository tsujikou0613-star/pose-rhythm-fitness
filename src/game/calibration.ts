import type { AppConfig } from '../config';
import { LM, type Joint, type PoseFrame } from '../pose/landmarks';
import { averageBody, layoutTargets, measureBody, targetsOverflow, type BodyMeasure, type Target } from './body';

// キャリブレーション。全身が枠内に入り、両手首・両足首が見えている状態が続いたら完了し、
// 体格を測ってターゲット位置を決める。足りない条件は画面に大きく表示する。

export type CalibIssue =
  | 'noBody'
  | 'feetHidden'
  | 'headCut'
  | 'handsHidden'
  | 'tooClose'
  | 'offCenter'
  | 'tooFar';

export const ISSUE_MESSAGES: Record<CalibIssue, string> = {
  noBody: '体が映っていません',
  feetHidden: '足が映っていません\nもう少し下がって',
  headCut: '頭が切れています\nもう少し下がって',
  handsHidden: '手が映っていません\n腕を体の横に下ろして',
  tooClose: 'もう少し下がって',
  offCenter: '画面の中央に立って',
  tooFar: 'もう少し近づいて',
};

export interface Calibration {
  body: BodyMeasure;
  targets: Target[];
  aspect: number;
}

/** 1フレームぶんの判定。問題がなければ null と、そのときの体格を返す */
export function checkPose(
  joints: readonly Joint[] | null,
  aspect: number,
  cfg: AppConfig,
): { issue: CalibIssue | null; body: BodyMeasure | null } {
  if (!joints) return { issue: 'noBody', body: null };
  const c = cfg.calibration;
  const p = (i: number): Joint => joints[i] ?? { x: 0, y: 0, v: 0 };
  const seen = (i: number) => p(i).v >= c.minVisibility;
  const inFrame = (i: number) => {
    const j = p(i);
    return j.x > c.frameMargin && j.x < 1 - c.frameMargin && j.y > c.frameMargin && j.y < 1 - c.frameMargin;
  };

  // 胴体が見えていなければ、そもそも人として捉えられていない
  if (![LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER, LM.LEFT_HIP, LM.RIGHT_HIP].every(seen)) {
    return { issue: 'noBody', body: null };
  }
  const ankles = [LM.LEFT_ANKLE, LM.RIGHT_ANKLE];
  if (!ankles.every(seen) || !ankles.every(inFrame)) return { issue: 'feetHidden', body: null };
  if (!seen(LM.NOSE) || !inFrame(LM.NOSE)) return { issue: 'headCut', body: null };
  const wrists = [LM.LEFT_WRIST, LM.RIGHT_WRIST];
  if (!wrists.every(seen) || !wrists.every(inFrame)) return { issue: 'handsHidden', body: null };

  const body = measureBody(joints, aspect);
  const overflow = targetsOverflow(layoutTargets(body, aspect, cfg.targets), aspect, c.frameMargin);
  if (overflow.any) {
    // 片側だけはみ出すなら立ち位置のずれ、両側や上にはみ出すなら近すぎ
    const oneSide = overflow.left !== overflow.right && !overflow.top;
    return { issue: oneSide ? 'offCenter' : 'tooClose', body: null };
  }
  if (body.ankleY - p(LM.NOSE).y < c.minBodyHeight) return { issue: 'tooFar', body: null };
  return { issue: null, body };
}

export interface CalibState {
  /** 0〜1。条件を満たし続けている割合 */
  progress: number;
  /** 画面に大きく出す案内 */
  message: string;
  /** 完了したフレームでだけ入る */
  result: Calibration | null;
}

export class Calibrator {
  private okSince = -1;
  private lastOkAt = -Infinity;
  private lastIssue: CalibIssue = 'noBody';
  private lastPoseTime = -1;
  private samples: BodyMeasure[] = [];

  constructor(private readonly cfg: AppConfig) {}

  reset(): void {
    this.okSince = -1;
    this.lastOkAt = -Infinity;
    this.samples = [];
  }

  update(pose: PoseFrame | null, aspect: number, nowMs: number): CalibState {
    const c = this.cfg.calibration;
    const { issue, body } = checkPose(pose?.joints ?? null, aspect, this.cfg);

    if (issue === null && body) {
      if (this.okSince < 0) this.okSince = nowMs;
      this.lastOkAt = nowMs;
      // 同じ認識結果を二重に数えない
      if (pose && pose.timeMs !== this.lastPoseTime) {
        this.lastPoseTime = pose.timeMs;
        this.samples.push(body);
      }
    } else {
      this.lastIssue = issue ?? this.lastIssue;
      // 一瞬の認識ぶれではやり直しにしない
      if (nowMs - this.lastOkAt > c.graceMs) this.reset();
    }

    if (this.okSince < 0) {
      return { progress: 0, message: ISSUE_MESSAGES[this.lastIssue], result: null };
    }

    const progress = Math.min(1, (nowMs - this.okSince) / c.holdMs);
    if (progress >= 1 && this.samples.length > 0) {
      const avg = averageBody(this.samples);
      const result: Calibration = { body: avg, targets: layoutTargets(avg, aspect, this.cfg.targets), aspect };
      this.reset();
      return { progress: 1, message: 'OK!', result };
    }
    return { progress, message: 'そのまま動かないで', result: null };
  }
}
