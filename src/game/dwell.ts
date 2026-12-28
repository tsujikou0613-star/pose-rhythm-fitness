// 手をかざして押すボタン。離れた位置から、画面に触れずに操作するために使う。
//
// ボタンの円の中に手首を一定時間とどめると「押した」ことになる。
// かざし続けると、少し間を置いてくり返し押される（曲を続けて送るため）。

export interface DwellButton {
  id: string;
  /** 正規化座標での中心 */
  x: number;
  y: number;
  /** 半径（映像の高さ = 1） */
  radius: number;
}

export interface DwellPoint {
  x: number;
  y: number;
  v: number;
}

export interface DwellConfig {
  /** この時間（ms）かざし続けると押される */
  holdMs: number;
  /** かざし続けたとき、次に押されるまでの時間（ms） */
  repeatMs: number;
  /** 一瞬外れても途切れさせない時間（ms） */
  graceMs: number;
  minVisibility: number;
}

export interface DwellState {
  /** ボタンごとの進み具合（0〜1） */
  progress: Record<string, number>;
  /** このフレームで押されたボタン（なければ null） */
  pressed: string | null;
}

export class DwellButtons {
  private since = new Map<string, number>();
  private lastInside = new Map<string, number>();
  /** 次に押されるまでに必要な時間（押した直後は repeatMs になる） */
  private need = new Map<string, number>();
  /** 画面の切り替え直後は、いったん手を離すまで反応しない */
  private blocked = new Set<string>();

  constructor(private readonly cfg: DwellConfig) {}

  /** いま手が入っているボタンは、手を離すまで反応しないようにする */
  reset(): void {
    this.since.clear();
    this.need.clear();
    this.blocked = new Set(['*']);
  }

  update(buttons: readonly DwellButton[], hands: readonly DwellPoint[], aspect: number, nowMs: number): DwellState {
    const out: DwellState = { progress: {}, pressed: null };
    const first = this.blocked.delete('*');
    for (const b of buttons) {
      const inside = hands.some(
        (h) => h.v >= this.cfg.minVisibility && Math.hypot((h.x - b.x) * aspect, h.y - b.y) <= b.radius,
      );
      if (first && inside) this.blocked.add(b.id);
      if (inside) this.lastInside.set(b.id, nowMs);
      const gone = nowMs - (this.lastInside.get(b.id) ?? -Infinity) > this.cfg.graceMs;
      if (gone) {
        this.since.delete(b.id);
        this.need.delete(b.id);
        this.blocked.delete(b.id);
      }
      if (!inside || this.blocked.has(b.id)) {
        out.progress[b.id] = gone || this.blocked.has(b.id) ? 0 : this.ratio(b.id, nowMs);
        continue;
      }
      if (!this.since.has(b.id)) this.since.set(b.id, nowMs);
      if (out.pressed === null && this.ratio(b.id, nowMs) >= 1) {
        out.pressed = b.id;
        this.since.set(b.id, nowMs);
        this.need.set(b.id, this.cfg.repeatMs);
      }
      out.progress[b.id] = this.ratio(b.id, nowMs);
    }
    return out;
  }

  private ratio(id: string, nowMs: number): number {
    const s = this.since.get(id);
    if (s === undefined) return 0;
    return Math.min(1, (nowMs - s) / (this.need.get(id) ?? this.cfg.holdMs));
  }
}
