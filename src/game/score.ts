import type { Grade, JudgeEvent } from './judge';

// スコア、コンボ、リザルトの集計。

export interface ScoreConfig {
  perfectPoints: number;
  goodPoints: number;
  /** コンボがこの数に達すると倍率が最大になる */
  comboForMaxBonus: number;
  /** コンボによる倍率の最大値（1 なら倍率なし） */
  maxComboBonus: number;
}

export type Rank = 'S' | 'A' | 'B' | 'C' | 'D';

export interface ScoreSummary {
  score: number;
  /** ヒット率（0〜1）。PERFECT と GOOD の合計 ÷ ノーツ数 */
  hitRate: number;
  maxCombo: number;
  perfect: number;
  good: number;
  miss: number;
  total: number;
  rank: Rank;
  /** ヒットしたタイミングの平均のずれ（秒）。正なら遅め。判定タイミングの調整に使う */
  meanErrorSec: number;
}

export class ScoreKeeper {
  score = 0;
  combo = 0;
  maxCombo = 0;
  private counts: Record<Grade, number> = { perfect: 0, good: 0, miss: 0 };
  private errorSum = 0;

  constructor(
    private readonly totalNotes: number,
    private readonly cfg: ScoreConfig,
  ) {}

  /** 判定結果を1つ反映し、そのノーツで入った点数を返す。multiplier はフィーバーなどの倍率 */
  apply(ev: JudgeEvent, multiplier = 1): number {
    this.counts[ev.grade]++;
    if (ev.grade === 'miss') {
      this.combo = 0;
      return 0;
    }
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.errorSum += ev.errorSec;
    const base = ev.grade === 'perfect' ? this.cfg.perfectPoints : this.cfg.goodPoints;
    const t = Math.min(1, (this.combo - 1) / this.cfg.comboForMaxBonus);
    const points = Math.round(base * (1 + (this.cfg.maxComboBonus - 1) * t) * multiplier);
    this.score += points;
    return points;
  }

  /** ダッシュ区間の1歩。点が入り、コンボが伸びる（ノーツの数には数えない） */
  step(points: number, multiplier = 1): number {
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    const gained = Math.round(points * multiplier);
    this.score += gained;
    return gained;
  }

  summary(): ScoreSummary {
    const { perfect, good, miss } = this.counts;
    const hits = perfect + good;
    const hitRate = this.totalNotes > 0 ? hits / this.totalNotes : 0;
    // ランクは PERFECT を重く見た達成度で決める
    const quality = this.totalNotes > 0 ? (perfect + good * 0.6) / this.totalNotes : 0;
    const rank: Rank = quality >= 0.9 ? 'S' : quality >= 0.75 ? 'A' : quality >= 0.6 ? 'B' : quality >= 0.4 ? 'C' : 'D';
    return {
      score: this.score,
      hitRate,
      maxCombo: this.maxCombo,
      perfect,
      good,
      miss,
      total: this.totalNotes,
      rank,
      meanErrorSec: hits > 0 ? this.errorSum / hits : 0,
    };
  }
}
