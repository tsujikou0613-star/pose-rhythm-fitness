// ジャンプの検出。
//
// 「両方の足首が、床にいたときの高さより一定以上うかんでいる」ときをジャンプ中とみなす。
// 床の高さは固定せず、直近の短い時間で足首がいちばん低かった位置を使う。
// 立ち位置が前後にずれて画面上の床の高さが変わっても、追従できるようにするため。
//  - 片足だけ上げる動き（蹴り上げ・踏み出し）は、もう片方が床にあるのでジャンプにならない
//  - しゃがむ動きは、足首が動かないのでジャンプにならない

interface Sample {
  time: number;
  left: number;
  right: number;
}

export class JumpDetector {
  private history: Sample[] = [];

  /**
   * riseThreshold は「うかんだ」とみなす高さ（正規化座標の y の差）。
   * floorWindowSec は床の高さを決めるのにさかのぼる時間。
   */
  constructor(
    private readonly riseThreshold: number,
    private readonly floorWindowSec: number,
  ) {}

  /**
   * 足首の高さ（正規化座標の y。下ほど大きい）を1回ぶん与え、ジャンプ中かどうかを返す。
   * 足首が見えていないときは visible を false にする（その回は判定に使わず、ジャンプ中でもない）。
   */
  feed(time: number, leftY: number, rightY: number, visible: boolean): boolean {
    if (!visible) return false;
    this.history.push({ time, left: leftY, right: rightY });
    while (this.history.length > 0 && time - this.history[0]!.time > this.floorWindowSec) this.history.shift();
    let floorLeft = -Infinity;
    let floorRight = -Infinity;
    for (const s of this.history) {
      if (s.left > floorLeft) floorLeft = s.left;
      if (s.right > floorRight) floorRight = s.right;
    }
    return floorLeft - leftY >= this.riseThreshold && floorRight - rightY >= this.riseThreshold;
  }
}
