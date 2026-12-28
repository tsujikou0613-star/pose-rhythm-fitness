// 足踏みの検出（ダッシュ区間で歩数を数える）。
//
// ジャンプの検出と同じく、床の高さは「直近の短い時間で足首がいちばん低かった位置」とする。
// 足首が床から一定以上浮いたら「上げた」、ほぼ床まで戻ったら「下ろした」とみなし、
// 左右の足を交互に上げた回数を歩数として数える。
//  - 片足だけを上げ下げしても、2歩目からは数えない（左右交互が条件）
//  - 両足を同時に上げた（跳んだ）ときは、1歩だけ数える

interface Sample {
  time: number;
  left: number;
  right: number;
}

export class StepCounter {
  private history: Sample[] = [];
  private up: [boolean, boolean] = [false, false];
  /** 最後に数えた足（0: 左、1: 右、-1: まだ数えていない） */
  private lastFoot = -1;

  /**
   * riseThreshold は「上げた」とみなす高さ（正規化座標の y の差）。
   * floorWindowSec は床の高さを決めるのにさかのぼる時間。
   */
  constructor(
    private readonly riseThreshold: number,
    private readonly floorWindowSec: number,
  ) {}

  /**
   * 足首の高さ（正規化座標の y。下ほど大きい）を1回ぶん与え、新しく数えた歩数（0 か 1）を返す。
   * 足首が見えていないときは visible を false にする（その回は数えない）。
   */
  feed(time: number, leftY: number, rightY: number, visible: boolean): number {
    if (!visible) return 0;
    this.history.push({ time, left: leftY, right: rightY });
    while (this.history.length > 0 && time - this.history[0]!.time > this.floorWindowSec) this.history.shift();
    let floorLeft = -Infinity;
    let floorRight = -Infinity;
    for (const s of this.history) {
      if (s.left > floorLeft) floorLeft = s.left;
      if (s.right > floorRight) floorRight = s.right;
    }
    const rise = [floorLeft - leftY, floorRight - rightY];
    let steps = 0;
    for (const foot of [0, 1] as const) {
      if (!this.up[foot] && rise[foot]! >= this.riseThreshold) {
        this.up[foot] = true;
        // 左右交互のときだけ数える。同じ回に両足が上がったら、1歩だけ
        if (this.lastFoot !== foot && steps === 0) {
          this.lastFoot = foot;
          steps = 1;
        }
      } else if (this.up[foot] && rise[foot]! < this.riseThreshold * 0.5) {
        this.up[foot] = false;
      }
    }
    return steps;
  }
}
