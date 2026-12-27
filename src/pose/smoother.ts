import { LANDMARK_COUNT, type Joint } from './landmarks';
import { OneEuroFilter, type OneEuroParams } from './oneEuro';

/** 全関節点の x,y を One Euro フィルタで平滑化する。信頼度はそのまま通す */
export class PoseSmoother {
  private readonly fx: OneEuroFilter[] = [];
  private readonly fy: OneEuroFilter[] = [];

  constructor(params: OneEuroParams) {
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      this.fx.push(new OneEuroFilter(params));
      this.fy.push(new OneEuroFilter(params));
    }
  }

  reset(): void {
    for (const f of this.fx) f.reset();
    for (const f of this.fy) f.reset();
  }

  apply(raw: readonly Joint[], tSec: number): Joint[] {
    const out: Joint[] = [];
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      const j = raw[i];
      const fx = this.fx[i];
      const fy = this.fy[i];
      if (!j || !fx || !fy) {
        out.push({ x: 0, y: 0, v: 0 });
        continue;
      }
      out.push({ x: fx.filter(j.x, tSec), y: fy.filter(j.y, tSec), v: j.v });
    }
    return out;
  }
}
