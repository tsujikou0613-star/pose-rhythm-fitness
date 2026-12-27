import { LANDMARK_COUNT, type Joint } from './landmarks';
import { OneEuroFilter, type OneEuroParams } from './oneEuro';

export interface SmootherParams extends OneEuroParams {
  /** 速度の推定に使うローパスのカットオフ(Hz)。大きいほど速度の変化にすばやく追従する */
  velocityCutoffHz: number;
}

/**
 * 全関節点の x,y を One Euro フィルタで平滑化する。信頼度はそのまま通す。
 * あわせて各関節点の速度（正規化座標/秒）を推定する。速度は動きの予測に使う。
 */
export class PoseSmoother {
  private readonly fx: OneEuroFilter[] = [];
  private readonly fy: OneEuroFilter[] = [];
  private prev: Float32Array | null = null;
  private prevT = 0;
  /** [vx, vy] × 関節点数 */
  private vel = new Float32Array(LANDMARK_COUNT * 2);

  constructor(private readonly params: SmootherParams) {
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      this.fx.push(new OneEuroFilter(params));
      this.fy.push(new OneEuroFilter(params));
    }
  }

  reset(): void {
    for (const f of this.fx) f.reset();
    for (const f of this.fy) f.reset();
    this.prev = null;
    this.vel = new Float32Array(LANDMARK_COUNT * 2);
  }

  /** 直近の apply() 時点での速度の推定値（コピー） */
  velocity(): Float32Array {
    return this.vel.slice();
  }

  apply(raw: readonly Joint[], tSec: number): Joint[] {
    const out: Joint[] = [];
    const cur = new Float32Array(LANDMARK_COUNT * 2);
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      const j = raw[i];
      const fx = this.fx[i];
      const fy = this.fy[i];
      if (!j || !fx || !fy) {
        out.push({ x: 0, y: 0, v: 0 });
        continue;
      }
      const x = fx.filter(j.x, tSec);
      const y = fy.filter(j.y, tSec);
      cur[i * 2] = x;
      cur[i * 2 + 1] = y;
      out.push({ x, y, v: j.v });
    }

    const dt = tSec - this.prevT;
    if (this.prev && dt > 0) {
      const tau = 1 / (2 * Math.PI * this.params.velocityCutoffHz);
      const a = 1 / (1 + tau / dt);
      for (let k = 0; k < cur.length; k++) {
        const v = (cur[k]! - this.prev[k]!) / dt;
        this.vel[k] = this.vel[k]! + a * (v - this.vel[k]!);
      }
    }
    this.prev = cur;
    this.prevT = tSec;
    return out;
  }
}
