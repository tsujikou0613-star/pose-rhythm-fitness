import type { Target } from './body';
import type { Note } from './chart';

// 判定。ノーツがターゲットに到達する時刻の前後（許容幅）に、
// 両手首・両足首のどれかがターゲットの円の中にあればヒット。
//
// 姿勢は 1秒に 10〜30 回しか得られないので、速い動きだと円を「通り抜けた」瞬間が
// 写っていないことがある。そこで、連続する2回の姿勢のあいだは手足が直線で動いたとみなし、
// その線分が円を横切ったかどうかで判定する。

export interface JudgeConfig {
  /** ヒットの許容幅（±秒）。認識の遅れやぶれがあるので、一般的な音ゲーより広め */
  windowSec: number;
  /** この幅（±秒）に収まれば PERFECT */
  perfectSec: number;
  /** 手首・足首として信用する最低の信頼度 */
  minVisibility: number;
  /** 2回の姿勢の間隔がこれより長いときは、あいだを直線でつながない（見失っていた可能性が高い） */
  maxSegmentSec: number;
}

export type Grade = 'perfect' | 'good' | 'miss';
export type LimbKind = 'hand' | 'foot';

/** ある瞬間の、判定に使う1点（手首か足首） */
export interface LimbPoint {
  kind: LimbKind;
  x: number;
  y: number;
  v: number;
}

export interface JudgeSample {
  /** その姿勢が撮影された瞬間の、曲の時刻（秒） */
  time: number;
  /** 両手首・両足首（順番は毎回同じにする） */
  limbs: readonly LimbPoint[];
}

export interface JudgeEvent {
  noteIndex: number;
  note: Note;
  grade: Grade;
  /** ヒットした時刻とノーツの時刻の差（秒）。正なら遅い。miss では 0 */
  errorSec: number;
}

/**
 * 時刻 t0→t1 のあいだに p0→p1 へ直線で動く点が、[from, to] の時間帯に半径 r の円の中に
 * いたかを調べ、いた時間帯のうち target に最も近い時刻を返す。いなければ null。
 * 座標は縦横の長さの単位をそろえたもの。
 */
export function closestTimeInside(
  t0: number,
  p0: { x: number; y: number },
  t1: number,
  p1: { x: number; y: number },
  center: { x: number; y: number },
  r: number,
  from: number,
  to: number,
  target: number,
): number | null {
  const dt = t1 - t0;
  // 線分上の位置を s（0〜1）で表し、|p0 + s·d − center|² ≤ r² となる s の範囲を求める
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const fx = p0.x - center.x;
  const fy = p0.y - center.y;
  const a = dx * dx + dy * dy;
  const c = fx * fx + fy * fy - r * r;
  let s0: number;
  let s1: number;
  if (a < 1e-12 || dt <= 0) {
    // 動いていない
    if (c > 0) return null;
    s0 = 0;
    s1 = 1;
  } else {
    const b = 2 * (fx * dx + fy * dy);
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    s0 = Math.max(0, (-b - sq) / (2 * a));
    s1 = Math.min(1, (-b + sq) / (2 * a));
    if (s0 > s1) return null;
  }
  // 円の中にいた時間帯と、許容幅の重なり
  const lo = Math.max(dt > 0 ? t0 + s0 * dt : t0, from);
  const hi = Math.min(dt > 0 ? t0 + s1 * dt : t1, to);
  if (lo > hi) return null;
  return Math.min(hi, Math.max(lo, target));
}

/**
 * 円のかわりに、中心 center・幅と高さの半分が halfW, halfH の長方形で同じことを調べる。
 */
export function closestTimeInsideRect(
  t0: number,
  p0: { x: number; y: number },
  t1: number,
  p1: { x: number; y: number },
  center: { x: number; y: number },
  halfW: number,
  halfH: number,
  from: number,
  to: number,
  target: number,
): number | null {
  const dt = t1 - t0;
  // 線分上の位置 s（0〜1）のうち、長方形の中にいる範囲を、縦と横それぞれで求めて重ねる
  let s0 = 0;
  let s1 = 1;
  for (const [p, d, c, h] of [
    [p0.x, p1.x - p0.x, center.x, halfW],
    [p0.y, p1.y - p0.y, center.y, halfH],
  ] as const) {
    if (Math.abs(d) < 1e-9 || dt <= 0) {
      if (Math.abs(p - c) > h) return null;
      continue;
    }
    const a = (c - h - p) / d;
    const b = (c + h - p) / d;
    s0 = Math.max(s0, Math.min(a, b));
    s1 = Math.min(s1, Math.max(a, b));
    if (s0 > s1) return null;
  }
  const lo = Math.max(dt > 0 ? t0 + s0 * dt : t0, from);
  const hi = Math.min(dt > 0 ? t0 + s1 * dt : t1, to);
  if (lo > hi) return null;
  return Math.min(hi, Math.max(lo, target));
}

export class Judge {
  /** ノーツごとの結果。まだ決まっていなければ null */
  readonly grades: (Grade | null)[];
  private prev: JudgeSample | null = null;
  /** これより前のノーツはすべて結果が決まっている */
  private cursor = 0;
  /** 早めに触れたノーツの、いまのところ最も近いヒット時刻 */
  private readonly candidates = new Map<number, number>();

  constructor(
    private readonly notes: readonly Note[],
    private readonly targets: readonly Target[],
    /** 映像の縦横比（幅÷高さ）。x 方向の距離を y と同じ単位にそろえるのに使う */
    private readonly aspect: number,
    private readonly cfg: JudgeConfig,
  ) {
    this.grades = notes.map(() => null);
    const windows = notes.map((n) => this.windowOf(n));
    this.maxWindow = Math.max(cfg.windowSec, ...windows);
    this.minWindow = Math.min(cfg.windowSec, ...windows);
  }

  /** ノーツごとの許容幅。ターゲットが自分の値を持っていれば、それを使う */
  private readonly maxWindow: number;
  private readonly minWindow: number;
  private windowOf(note: Note): number {
    return this.targets[note.target]?.windowSec ?? this.cfg.windowSec;
  }

  /** 新しい姿勢を1つ与える。それによってヒットしたノーツを返す */
  feed(sample: JudgeSample): JudgeEvent[] {
    const events: JudgeEvent[] = [];
    const { minVisibility, maxSegmentSec } = this.cfg;
    const prev =
      this.prev && sample.time - this.prev.time <= maxSegmentSec && sample.time > this.prev.time
        ? this.prev
        : null;
    const segStart = prev ? prev.time : sample.time;

    for (let i = this.cursor; i < this.notes.length; i++) {
      const note = this.notes[i]!;
      if (note.time - this.maxWindow > sample.time) break; // これ以降のノーツはまだ先
      if (this.grades[i] !== null) continue;
      const windowSec = this.windowOf(note);
      if (note.time - windowSec > sample.time) continue;
      if (note.time + windowSec < segStart) continue; // もう間に合わない（miss は advance が付ける）
      const target = this.targets[note.target];
      if (!target) continue;
      const center = { x: target.x * this.aspect, y: target.y };

      let best: number | null = null;
      sample.limbs.forEach((limb, k) => {
        if (limb.v < minVisibility) return;
        const r = limb.kind === 'foot' ? target.footRadius : target.handRadius;
        if (r <= 0) return; // この手足では取れないターゲット
        const rect = target.rect;
        const p1 = { x: limb.x * this.aspect, y: limb.y };
        const before = prev?.limbs[k];
        const usePrev = prev && before && before.v >= minVisibility;
        const t0 = usePrev ? prev.time : sample.time;
        const p0 = usePrev ? { x: before.x * this.aspect, y: before.y } : p1;
        const from = note.time - windowSec;
        const to = note.time + windowSec;
        const t = rect
          ? closestTimeInsideRect(t0, p0, sample.time, p1, center, rect.halfW, rect.halfH, from, to, note.time)
          : closestTimeInside(t0, p0, sample.time, p1, center, r, from, to, note.time);
        if (t !== null && (best === null || Math.abs(t - note.time) < Math.abs(best - note.time))) best = t;
      });

      // 早めにターゲットへ着いて待っている場合は、ノーツの時刻まで結果を保留する。
      // 到達時刻にもそこにいれば「ぴったり」と判定するため
      const found = best as number | null;
      const held = this.candidates.get(i);
      const cand = found !== null && (held === undefined || Math.abs(found - note.time) < Math.abs(held - note.time)) ? found : held;
      if (cand === undefined) continue;
      if (sample.time >= note.time || Math.abs(cand - note.time) < 1e-9) {
        events.push(this.settle(i, cand));
      } else {
        this.candidates.set(i, cand);
      }
    }
    this.prev = sample;
    return events;
  }

  /**
   * 曲の時刻を進める。許容幅を過ぎてもヒットしなかったノーツを miss にして返す。
   * judgedUntil は「ここまでの姿勢はもう feed 済み」という時刻（認識の遅れのぶん、現在より少し前）。
   */
  advance(judgedUntil: number): JudgeEvent[] {
    const events: JudgeEvent[] = [];
    for (let i = this.cursor; i < this.notes.length; i++) {
      const note = this.notes[i]!;
      if (note.time + this.minWindow >= judgedUntil) break;
      if (this.grades[i] !== null) continue;
      if (note.time + this.windowOf(note) >= judgedUntil) continue; // 許容幅の長いノーツは、まだ間に合う
      const cand = this.candidates.get(i);
      if (cand !== undefined) {
        events.push(this.settle(i, cand));
      } else {
        this.grades[i] = 'miss';
        events.push({ noteIndex: i, note, grade: 'miss', errorSec: 0 });
      }
    }
    while (this.cursor < this.notes.length && this.grades[this.cursor] !== null) this.cursor++;
    return events;
  }

  /** ヒットを確定する */
  private settle(i: number, hitTime: number): JudgeEvent {
    const note = this.notes[i]!;
    const errorSec = hitTime - note.time;
    const perfectSec = this.targets[note.target]?.perfectSec ?? this.cfg.perfectSec;
    const grade: Grade = Math.abs(errorSec) <= perfectSec ? 'perfect' : 'good';
    this.grades[i] = grade;
    this.candidates.delete(i);
    return { noteIndex: i, note, grade, errorSec };
  }

  get finished(): boolean {
    return this.cursor >= this.notes.length;
  }
}
