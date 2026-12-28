import type { Grade } from './judge';

// フィーバー。ノーツを取るとゲージがたまり、満タンになると一定時間スコアが倍になる。

export interface FeverConfig {
  /** PERFECT をこの数だけ取ると満タンになる */
  hitsToFill: number;
  /** GOOD のたまり方（PERFECT を 1 として） */
  goodGain: number;
  /** MISS で減る量（PERFECT 何個ぶんか） */
  missLoss: number;
  /** フィーバーの長さ（秒） */
  durationSec: number;
  /** フィーバー中のスコアの倍率 */
  multiplier: number;
}

export class FeverMeter {
  /** ゲージ（0〜1）。フィーバー中は 0 */
  gauge = 0;
  /** これまでにフィーバーに入った回数 */
  count = 0;
  private until = -Infinity;

  constructor(private readonly cfg: FeverConfig) {}

  isActive(time: number): boolean {
    return time < this.until;
  }

  /** フィーバーの残り（1 で始まったばかり、0 で終わり）。フィーバー中でなければ 0 */
  remaining(time: number): number {
    return this.isActive(time) ? (this.until - time) / this.cfg.durationSec : 0;
  }

  /** いまの倍率 */
  multiplier(time: number): number {
    return this.isActive(time) ? this.cfg.multiplier : 1;
  }

  /** ゲージを amount（PERFECT を 1 として）だけためる。これでフィーバーに入ったら true */
  add(amount: number, time: number): boolean {
    if (this.isActive(time)) return false;
    this.gauge += amount / this.cfg.hitsToFill;
    if (this.gauge < 1 - 1e-9) return false;
    this.gauge = 0;
    this.count++;
    this.until = time + this.cfg.durationSec;
    return true;
  }

  /** 判定を1つ反映する。この判定でフィーバーに入ったら true */
  onGrade(grade: Grade, time: number): boolean {
    // フィーバー中はゲージを動かさない（終わったら空から、ためなおす）
    if (this.isActive(time)) return false;
    const step = 1 / this.cfg.hitsToFill;
    if (grade === 'miss') {
      this.gauge = Math.max(0, this.gauge - step * this.cfg.missLoss);
      return false;
    }
    this.gauge += step * (grade === 'perfect' ? 1 : this.cfg.goodGain);
    if (this.gauge < 1 - 1e-9) return false;
    this.gauge = 0;
    this.count++;
    this.until = time + this.cfg.durationSec;
    return true;
  }
}
