import type { AppConfig } from '../config';
import { LM, type Joint } from '../pose/landmarks';

// 「両手を上げる」ジェスチャー。プレイ中は画面に触れないので、開始とリトライに使う。

/** 両手首が頭より上にあるか（画面は下向きが y の正） */
export function areHandsUp(joints: readonly Joint[], minVisibility: number): boolean {
  const nose = joints[LM.NOSE];
  const lw = joints[LM.LEFT_WRIST];
  const rw = joints[LM.RIGHT_WRIST];
  const ls = joints[LM.LEFT_SHOULDER];
  const rs = joints[LM.RIGHT_SHOULDER];
  if (!nose || !lw || !rw || !ls || !rs) return false;
  if (lw.v < minVisibility || rw.v < minVisibility) return false;
  // 鼻から肩までの高さの半分だけ、鼻より上（＝おおよそ頭のてっぺん）を基準にする
  const headTop = nose.y - ((ls.y + rs.y) / 2 - nose.y) * 0.5;
  return lw.y < headTop && rw.y < headTop;
}

export class HandsUpDetector {
  private upSince = -1;
  private lastUpAt = -Infinity;
  /** 一度成立したら、手を下ろすまで次は成立させない */
  private armed = false;

  constructor(private readonly cfg: AppConfig) {}

  /** 手を下ろすまで反応しない状態にする（画面の切り替え直後に呼ぶ） */
  reset(): void {
    this.upSince = -1;
    this.lastUpAt = -Infinity;
    this.armed = false;
  }

  /** progress は 0〜1（上げ続けている割合）、triggered は成立したフレームでだけ true */
  update(joints: readonly Joint[] | null, nowMs: number): { progress: number; triggered: boolean } {
    const g = this.cfg.gesture;
    const up = joints !== null && areHandsUp(joints, this.cfg.calibration.minVisibility);

    if (!up) {
      // 一瞬の認識ぶれでは途切れさせない
      if (nowMs - this.lastUpAt > g.graceMs) {
        this.upSince = -1;
        this.armed = true;
      }
      return { progress: this.progress(nowMs), triggered: false };
    }

    this.lastUpAt = nowMs;
    if (!this.armed) return { progress: 0, triggered: false };
    if (this.upSince < 0) this.upSince = nowMs;
    if (nowMs - this.upSince >= g.holdMs) {
      this.upSince = -1;
      this.armed = false;
      return { progress: 1, triggered: true };
    }
    return { progress: this.progress(nowMs), triggered: false };
  }

  private progress(nowMs: number): number {
    if (this.upSince < 0 || !this.armed) return 0;
    return Math.min(1, (nowMs - this.upSince) / this.cfg.gesture.holdMs);
  }
}
