// 運動量の目安。両手首・両足首が動いた道のりを足し合わせる。
//
// 認識の細かいぶれを数えないよう、「前に数えた位置から一定以上離れたとき」だけ道のりに足す。
// 長さの単位は「身長 = 1」。メートルに直すときは、身長を掛ける。

export interface MovePoint {
  x: number;
  y: number;
  /** 見えている度合い（0〜1） */
  v: number;
}

export class MovementMeter {
  /** これまでの道のり（身長 = 1） */
  total = 0;
  private anchors: ({ x: number; y: number } | null)[] = [];

  /**
   * bodyHeight は身長（映像の高さ = 1）、aspect は映像の縦横比（幅÷高さ）。
   * stepRatio より小さい動き（身長に対する割合）はぶれとみなして数えない。
   * jumpRatio より大きい一瞬の移動は、認識の飛びとみなして数えない
   */
  constructor(
    private readonly bodyHeight: number,
    private readonly aspect: number,
    private readonly minVisibility: number,
    private readonly stepRatio = 0.03,
    private readonly jumpRatio = 0.6,
  ) {}

  feed(points: readonly MovePoint[]): void {
    if (this.bodyHeight <= 0) return;
    points.forEach((p, i) => {
      const a = this.anchors[i] ?? null;
      if (p.v < this.minVisibility) {
        this.anchors[i] = null;
        return;
      }
      if (!a) {
        this.anchors[i] = { x: p.x, y: p.y };
        return;
      }
      const d = Math.hypot((p.x - a.x) * this.aspect, p.y - a.y) / this.bodyHeight;
      if (d < this.stepRatio) return;
      if (d <= this.jumpRatio) this.total += d;
      this.anchors[i] = { x: p.x, y: p.y };
    });
  }
}

/** 肩と足首の高さから身長を見積もる（肩の高さは身長のおよそ 82%）。単位は映像の高さ = 1 */
export function estimateBodyHeight(shoulderY: number, ankleY: number): number {
  return Math.max(0, ankleY - shoulderY) / 0.82;
}
