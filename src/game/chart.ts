import type { Beat, TrackAnalysis } from '../audio/track';
import { makeRng } from '../util/rng';
import { TARGET_TABLE, type TargetMove } from './body';

// 譜面（いつ・どのターゲットにノーツが来るか）と、その自動生成。
//
// 譜面は「拍の情報」（TrackAnalysis）だけから作る。手作業でノーツを置く必要はない。
//   1. 小節ごとに、曲の盛り上がりと難しさからノーツの数（リズムの型）を決める
//   2. ノーツごとに、取る動き（腕を伸ばす／踏み出す／蹴り上げる／しゃがむ／跳ぶ）を決める
//   3. 体に無理がかからないよう、安全制約に反する置き方は別の動きに置き換える

/** 譜面の1ノーツ。JSON にそのまま保存できる形（時刻とターゲット番号） */
export interface Note {
  /** 曲の先頭からの秒数。この時刻にターゲットへ到達する */
  time: number;
  target: number;
  /**
   * スワイプ（ロングノーツ）のとき、行き先のターゲット番号と、そこへ着くまでの秒数。
   * time に target で始まり、time + slideSec に slideTo へ着くように手を動かす。
   */
  slideTo?: number;
  slideSec?: number;
}

/** 判定の単位に分けたノーツ。スワイプは始点（head）と終点（tail）の2つになる */
export interface FlatNote {
  time: number;
  target: number;
  /** もとの譜面での番号 */
  source: number;
  part: 'tap' | 'head' | 'tail';
}

/** 譜面を判定の単位に分け、時刻の順に並べる */
export function flattenNotes(notes: readonly Note[]): FlatNote[] {
  const out: FlatNote[] = [];
  notes.forEach((n, source) => {
    if (n.slideTo === undefined || n.slideSec === undefined) {
      out.push({ time: n.time, target: n.target, source, part: 'tap' });
    } else {
      out.push({ time: n.time, target: n.target, source, part: 'head' });
      out.push({ time: n.time + n.slideSec, target: n.slideTo, source, part: 'tail' });
    }
  });
  // 同じ時刻のものは元の順を保つ（sort は安定）
  return out.sort((a, b) => a.time - b.time);
}

/** ダッシュ区間。そのあいだはノーツを出さず、その場の足踏みの回数を数える */
export interface Dash {
  /** 始まる時刻（曲の先頭からの秒数）と長さ（秒） */
  time: number;
  sec: number;
}

export interface Chart {
  notes: Note[];
  /** ダッシュ区間（時刻の順）。なければ省略できる */
  dashes?: Dash[];
}

/** 譜面の供給元。自動生成のほか、JSON で用意した譜面にも差し替えられるようにするための口 */
export interface ChartSource {
  create(analysis: TrackAnalysis): Chart;
}

export type DifficultyId = 'easy' | 'normal' | 'hard';

export interface Difficulty {
  label: string;
  /** ノーツの間隔の目安（秒）。小さいほど忙しい。BPM が違っても体感の忙しさがそろう */
  intervalSec: number;
  /** 下半身を使うノーツ（踏み出す・蹴り上げる・しゃがむ・跳ぶ）の割合の目安 */
  lowerShare: number;
  /** 盛り上がる小節の頭を、両手同時のノーツにする確率 */
  doubleRate: number;
  /** 小節の頭を、スワイプ（ターゲットからターゲットへ手を動かすロングノーツ）にする確率 */
  slideRate: number;
  /** 盛り上がる小節を、拍ごとに続けて跳ぶ区間（縄とびのような連続ジャンプ）にする確率 */
  jumpRunRate: number;
  /** 盛り上がる小節から、ダッシュ区間（その場の足踏み）を始める確率と、1曲あたりの上限 */
  dashRate: number;
  maxDashes: number;
}

export const DIFFICULTIES: Record<DifficultyId, Difficulty> = {
  easy: { label: 'やさしい', intervalSec: 1.3, lowerShare: 0.3, doubleRate: 0, slideRate: 0.12, jumpRunRate: 0.08, dashRate: 0.15, maxDashes: 1 },
  normal: { label: 'ふつう', intervalSec: 0.85, lowerShare: 0.38, doubleRate: 0.15, slideRate: 0.2, jumpRunRate: 0.2, dashRate: 0.3, maxDashes: 2 },
  hard: { label: 'はげしい', intervalSec: 0.58, lowerShare: 0.42, doubleRate: 0.25, slideRate: 0.25, jumpRunRate: 0.3, dashRate: 0.4, maxDashes: 3 },
};

/** 安全制約。時間はすべて秒 */
export interface SafetyRules {
  /** 足のノーツのあと、反対の足のノーツまで空ける時間（軸足を入れ替える余裕） */
  footSwitchSec: number;
  /** 足のノーツのあと、同じ足のノーツまで空ける時間 */
  footRepeatSec: number;
  /** 蹴り上げのあと、次の下半身のノーツまで空ける時間（足を下ろして立て直す余裕） */
  afterKickSec: number;
  /** 足・しゃがむノーツのあと、跳ぶノーツまで空ける時間（両足を床に戻して構える余裕） */
  jumpAfterLowerSec: number;
  /** 跳ぶノーツどうしの間隔（縄とびのように続けて跳べる長さ） */
  jumpRepeatSec: number;
  /** 跳んだあと、足・しゃがむノーツまで空ける時間（着地して立て直す余裕） */
  afterJumpSec: number;
  /** しゃがむノーツどうしの間隔 */
  squatRepeatSec: number;
  /** しゃがんだあと、次の足のノーツまで空ける時間（立ち上がる余裕） */
  afterSquatSec: number;
  /** 足のノーツのあと、しゃがむノーツまで空ける時間（両足を地面に戻す余裕） */
  squatAfterFootSec: number;
  /** しゃがんだあと、腕を伸ばすノーツまで空ける時間 */
  reachAfterSquatSec: number;
  /** ノーツどうしの最小間隔（8分のノーツを置けるかの判断にも使う） */
  minGapSec: number;
  /** ダッシュ区間の前後に空ける時間（構える・息を整える余裕） */
  dashGapSec: number;
  /** ダッシュ区間どうしの間隔 */
  dashRepeatSec: number;
}

export const DEFAULT_SAFETY: SafetyRules = {
  footSwitchSec: 0.9,
  footRepeatSec: 0.45,
  afterKickSec: 0.9,
  jumpAfterLowerSec: 0.9,
  jumpRepeatSec: 0.45,
  afterJumpSec: 0.9,
  squatRepeatSec: 1.0,
  afterSquatSec: 0.7,
  squatAfterFootSec: 0.7,
  reachAfterSquatSec: 0.45,
  minGapSec: 0.26,
  dashGapSec: 0.7,
  dashRepeatSec: 16,
};

export interface ChartOptions {
  difficulty: Difficulty;
  safety: SafetyRules;
  seed: number;
  /** 跳ぶノーツとダッシュ区間を使うか。使わないときは、足としゃがむノーツに置き換える */
  jump: boolean;
  /** 曲の最初と最後の、ノーツを置かない時間（秒） */
  leadInSec: number;
  tailSec: number;
}

const isLower = (m: TargetMove) => m !== 'reach';
const isFoot = (m: TargetMove) => m === 'step' || m === 'raise';
const EPS = 1e-6;

/** これまでに置いたノーツに対して、新しいノーツが安全制約を満たすか。満たさなければ理由を返す */
export function checkPlacement(
  placed: readonly { time: number; target: number }[],
  note: { time: number; target: number },
  rules: SafetyRules,
): string | null {
  const info = TARGET_TABLE[note.target];
  if (!info) return `ターゲット番号 ${note.target} は存在しない`;

  for (let i = placed.length - 1; i >= 0; i--) {
    const prev = placed[i]!;
    const gap = note.time - prev.time;
    if (gap > 2) break; // これより前のノーツは、どの制約にも関係しない
    const p = TARGET_TABLE[prev.target]!;

    if (gap < EPS) {
      // 同時押しは「左右の手で1つずつ、腕を伸ばすノーツ」だけ
      if (info.move !== 'reach' || p.move !== 'reach') return '下半身のノーツは同時に出さない';
      if (info.side === p.side) return '同じ側の手に同時のノーツは出さない';
      continue;
    }
    if (gap < rules.minGapSec - EPS) return 'ノーツの間隔が短すぎる';

    if (isFoot(info.move)) {
      if (isFoot(p.move)) {
        const need = p.side === info.side ? rules.footRepeatSec : rules.footSwitchSec;
        if (gap < need - EPS) return '足のノーツの間隔が短い';
      }
      if (p.move === 'squat' && gap < rules.afterSquatSec - EPS) return 'しゃがんだ直後の足のノーツ';
    }
    if (isLower(info.move) && p.move === 'raise' && gap < rules.afterKickSec - EPS) {
      return '蹴り上げの直後の下半身のノーツ';
    }
    if (info.move === 'jump') {
      if (p.move === 'jump' && gap < rules.jumpRepeatSec - EPS) return '跳ぶノーツの間隔が短い';
      if (isLower(p.move) && p.move !== 'jump' && gap < rules.jumpAfterLowerSec - EPS) {
        return '足・しゃがむノーツの直後の跳ぶノーツ';
      }
    } else if (isLower(info.move) && p.move === 'jump' && gap < rules.afterJumpSec - EPS) {
      return '跳んだ直後の下半身のノーツ';
    }
    if (info.move === 'squat') {
      if (p.move === 'squat' && gap < rules.squatRepeatSec - EPS) return 'しゃがむノーツの間隔が短い';
      if (isFoot(p.move) && gap < rules.squatAfterFootSec - EPS) return '足のノーツの直後のしゃがむノーツ';
    }
    if (info.move === 'reach' && p.move === 'squat' && gap < rules.reachAfterSquatSec - EPS) {
      return 'しゃがんだ直後の腕を伸ばすノーツ';
    }
  }
  return null;
}

/** 譜面全体が安全制約を満たしているか調べ、違反の一覧を返す（空なら問題なし） */
export function validateChart(chart: Chart, rules: SafetyRules): string[] {
  const problems: string[] = [];
  chart.notes.forEach((n, i) => {
    if (n.slideTo === undefined) return;
    const from = TARGET_TABLE[n.target];
    const to = TARGET_TABLE[n.slideTo];
    if (from?.move !== 'reach' || to?.move !== 'reach' || n.slideTo === n.target) {
      problems.push(`${i}: スワイプは、上段の手のターゲットどうしを結ぶ`);
    }
    if (!(n.slideSec !== undefined && n.slideSec > 0)) problems.push(`${i}: スワイプの長さがない`);
    const end = n.time + (n.slideSec ?? 0);
    if (chart.notes.some((m) => m !== n && m.time > n.time - EPS && m.time < end + EPS)) {
      problems.push(`${i}: スワイプの途中に別のノーツがある`);
    }
  });
  // ダッシュ区間：前後を含めてノーツがなく、区間どうしも離れている
  const dashes = chart.dashes ?? [];
  dashes.forEach((d, i) => {
    if (!(d.sec > 0)) problems.push(`ダッシュ ${i}: 長さがない`);
    const from = d.time - rules.dashGapSec + EPS;
    const to = d.time + d.sec + rules.dashGapSec - EPS;
    for (const n of chart.notes) {
      const end = n.time + (n.slideSec ?? 0);
      if (end > from && n.time < to) problems.push(`ダッシュ ${i} (t=${d.time.toFixed(2)}): 区間やその前後にノーツがある`);
    }
    const prev = dashes[i - 1];
    if (prev && d.time - (prev.time + prev.sec) < rules.dashRepeatSec - EPS) {
      problems.push(`ダッシュ ${i}: 前のダッシュ区間との間隔が短い`);
    }
  });
  // スワイプは始点と終点に分けて、ふつうのノーツと同じ決まりを確かめる
  const notes = flattenNotes(chart.notes);
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i]!;
    if (i > 0 && n.time < notes[i - 1]!.time - EPS) problems.push(`${i}: 時刻の順に並んでいない`);
    const why = checkPlacement(notes.slice(Math.max(0, i - 12), i), n, rules);
    if (why) problems.push(`${i} (t=${n.time.toFixed(2)}, target=${n.target}): ${why}`);
    const sameTime = notes.filter((m) => Math.abs(m.time - n.time) < EPS).length;
    if (sameTime > 2) problems.push(`${i}: 同時のノーツが3つ以上`);
  }
  return problems;
}

/**
 * 1小節（4拍＝8分で8マス）のリズムの型。ノーツの数ごとに用意する。
 * 1 のマスにノーツを置く。偶数番目が拍の頭、奇数番目が裏拍。
 */
const RHYTHMS: Record<number, number[][]> = {
  1: [[1, 0, 0, 0, 0, 0, 0, 0]],
  2: [[1, 0, 0, 0, 1, 0, 0, 0]],
  3: [
    [1, 0, 0, 0, 1, 0, 1, 0],
    [1, 0, 1, 0, 1, 0, 0, 0],
  ],
  4: [[1, 0, 1, 0, 1, 0, 1, 0]],
  5: [
    [1, 0, 1, 0, 1, 0, 1, 1],
    [1, 0, 1, 1, 1, 0, 1, 0],
  ],
  6: [
    [1, 0, 1, 1, 1, 0, 1, 1],
    [1, 1, 1, 0, 1, 1, 1, 0],
  ],
};

/** 手のノーツの並べ方。i 番目のノーツのターゲット番号を返す（0〜3：右上,左上,右横,左横） */
const HAND_PATTERNS: ((i: number, h: number) => number)[] = [
  // 同じ高さで左右交互
  (i, h) => h * 2 + (i % 2),
  // 右横から頭上を通って左横へ、往復
  (i) => [2, 0, 1, 3, 1, 0][i % 6]!,
  // 左右交互に、2つごとに高さを変える
  (i, h) => ((h + Math.floor(i / 2)) % 2) * 2 + (i % 2),
  // 上と横を交互に、左右も交互
  (i) => [0, 3, 1, 2][i % 4]!,
  // 片側で上→横、次に反対側
  (i) => [0, 2, 1, 3][i % 4]!,
];

/** スワイプの始点と終点の組（0〜3：右上,左上,右横,左横）。同じ側の上下と、頭上の左右 */
const SLIDES: [number, number][] = [
  [2, 0],
  [3, 1],
  [0, 2],
  [1, 3],
  [0, 1],
  [1, 0],
];

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s[Math.floor(s.length / 2)]!;
}

/** 拍の情報から譜面を自動生成する。同じ入力と種からは、いつも同じ譜面ができる */
export function generateChart(analysis: TrackAnalysis, opts: ChartOptions): Chart {
  const { difficulty: diff, safety } = opts;
  const rng = makeRng(opts.seed);
  const beats = analysis.beats;
  const notes: Note[] = [];
  const dashes: Dash[] = [];
  if (beats.length < 2) return { notes, dashes };

  const beatSec = median(beats.slice(1).map((b, i) => b.time - beats[i]!.time));
  const barSec = beatSec * 4;
  const canUseOffbeats = beatSec / 2 >= safety.minGapSec;
  const canUseEveryBeat = beatSec >= safety.minGapSec;
  const endTime = analysis.duration - opts.tailSec;

  // 小節ごとにまとめる（小節の頭 = indexInBar が 0 の拍）
  const bars: Beat[][] = [];
  for (const b of beats) {
    if (b.indexInBar === 0 || bars.length === 0) bars.push([]);
    bars[bars.length - 1]!.push(b);
  }

  let handPattern = HAND_PATTERNS[0]!;
  let handHeight = 0;
  let handIndex = 0;
  let lowerCount = 0;
  let footSide = rng() < 0.5 ? 0 : 1; // 0: 右, 1: 左
  let rhythm: number[] = RHYTHMS[2]![0]!;

  // 安全制約は、スワイプを始点と終点に分けた並びで確かめる
  const flat: { time: number; target: number }[] = [];
  /** スワイプの終点の時刻。それまでは別のノーツを置かない */
  let busyUntil = -Infinity;
  // スワイプは2拍かける。遅い曲では長くなりすぎるので1拍にする
  const slideSec = beatSec * 2 <= 1.4 ? beatSec * 2 : beatSec;

  const place = (time: number, target: number): boolean => {
    const n = { time, target };
    if (checkPlacement(flat, n, safety) !== null) return false;
    notes.push(n);
    flat.push(n);
    return true;
  };

  const placeSlide = (time: number): boolean => {
    const [from, to] = SLIDES[Math.floor(rng() * SLIDES.length)]!;
    const head = { time, target: from };
    const tail = { time: time + slideSec, target: to };
    if (checkPlacement(flat, head, safety) !== null) return false;
    if (checkPlacement([...flat, head], tail, safety) !== null) return false;
    notes.push({ time, target: from, slideTo: to, slideSec });
    flat.push(head, tail);
    busyUntil = tail.time;
    return true;
  };

  /** 下半身のノーツを1つ選ぶ。足（踏み出す・蹴り上げる）と跳ぶを多め、しゃがむを少なめに */
  const pickLower = (): number => {
    const r = rng();
    if (r < 0.18) return 8; // しゃがむ
    if (opts.jump && r < 0.46) return 9; // 跳ぶ
    footSide = 1 - footSide;
    return (r < 0.76 ? 6 : 4) + footSide; // 踏み出す / 蹴り上げる
  };

  /**
   * 連続ジャンプ：小節の残りの拍を、すべて跳ぶノーツにする。そのあいだ、ほかのノーツは出さない。
   * 拍の間隔が短すぎる曲では、1拍おきにする。
   */
  const placeJumpRun = (bar: Beat[], from: Beat): boolean => {
    const step = beatSec >= safety.jumpRepeatSec ? 1 : 2;
    const times = bar
      .filter((b) => b.indexInBar >= from.indexInBar && (b.indexInBar - from.indexInBar) % step === 0)
      .map((b) => b.time)
      .filter((t) => t <= endTime);
    if (times.length < 2) return false;
    const run: { time: number; target: number }[] = [];
    for (const time of times) {
      const n = { time, target: 9 };
      if (checkPlacement([...flat, ...run], n, safety) !== null) return false;
      run.push(n);
    }
    notes.push(...run);
    flat.push(...run);
    lowerCount += run.length;
    busyUntil = run[run.length - 1]!.time;
    return true;
  };

  // ダッシュ区間はおよそ4秒。小節の区切りに合わせ、最後の1拍は息を整える時間として空ける
  const dashBars = Math.max(1, Math.min(4, Math.round(4 / barSec)));
  const dashSec = dashBars * barSec - beatSec;

  bars.forEach((bar, barIndex) => {
    const energy = bar.reduce((s, b) => s + b.energy, 0) / bar.length;

    // 盛り上がる小節の頭から、ときどきダッシュ区間にする。そのあいだと前後は、ノーツを置かない
    const head = bar[0]!;
    const lastDash = dashes[dashes.length - 1];
    if (
      opts.jump &&
      head.indexInBar === 0 &&
      dashes.length < diff.maxDashes &&
      energy >= 0.6 &&
      dashSec >= 2 &&
      head.time >= opts.leadInSec &&
      head.time + dashSec <= endTime &&
      head.time > busyUntil + EPS &&
      (!lastDash || head.time - (lastDash.time + lastDash.sec) >= safety.dashRepeatSec) &&
      (flat.length === 0 || head.time - flat[flat.length - 1]!.time >= safety.dashGapSec - EPS) &&
      rng() < diff.dashRate
    ) {
      dashes.push({ time: head.time, sec: dashSec });
      busyUntil = head.time + dashSec + safety.dashGapSec - 2 * EPS;
    }

    // 2小節ごとに、リズムの型と手の並べ方を選び直す（同じ型を繰り返すと覚えやすく、音楽的になる）
    if (barIndex % 2 === 0) {
      // 盛り上がりに応じて、目安の 0.6〜1.25 倍の数にする
      const wanted = (barSec / diff.intervalSec) * (0.6 + 0.65 * energy);
      let count = Math.max(1, Math.min(6, Math.round(wanted)));
      if (!canUseOffbeats) count = Math.min(count, 4);
      if (!canUseEveryBeat) count = Math.min(count, 2);
      const options = RHYTHMS[count]!;
      rhythm = options[Math.floor(rng() * options.length)]!;
      handPattern = HAND_PATTERNS[Math.floor(rng() * HAND_PATTERNS.length)]!;
      handHeight = Math.floor(rng() * 2);
      handIndex = Math.floor(rng() * 2);
    }

    for (const beat of bar) {
      for (const half of [0, 1]) {
        const slot = beat.indexInBar * 2 + half;
        if (!rhythm[slot]) continue;
        // 裏拍のノーツは、曲のその位置に実際に音があるときだけ置く
        if (half === 1 && beat.offbeat < 0.3) continue;
        const time = beat.time + (half * beatSec) / 2;
        if (time < opts.leadInSec || time > endTime) continue;
        if (time <= busyUntil + EPS) continue; // スワイプ・連続ジャンプ・ダッシュの途中

        // 小節の頭を、ときどきスワイプにする
        if (beat.indexInBar === 0 && half === 0 && time + slideSec <= endTime && rng() < diff.slideRate) {
          if (placeSlide(time)) continue;
        }

        // 盛り上がる小節を、ときどき連続ジャンプにする
        if (opts.jump && beat.indexInBar === 0 && half === 0 && energy >= 0.65 && rng() < diff.jumpRunRate) {
          if (placeJumpRun(bar, beat)) continue;
        }

        // 下半身のノーツは拍の頭、それも 1 拍目と 3 拍目に置く（リズムを取りやすい位置）
        const strong = half === 0 && beat.indexInBar % 2 === 0;
        const lowerRatio = notes.length === 0 ? 0 : lowerCount / notes.length;
        if (strong && lowerRatio < diff.lowerShare && rng() < diff.lowerShare * 2.2) {
          if (place(time, pickLower())) {
            lowerCount++;
            continue;
          }
        }

        const target = handPattern(handIndex, handHeight);
        if (!place(time, target)) continue;
        handIndex++;
        // 盛り上がる小節の頭は、左右対称の両手同時に
        if (beat.indexInBar === 0 && half === 0 && energy >= 0.7 && rng() < diff.doubleRate) {
          place(time, target ^ 1);
        }
      }
    }
  });

  return { notes, dashes };
}

/** 自動生成による譜面の供給元 */
export class GeneratedChartSource implements ChartSource {
  constructor(private readonly opts: ChartOptions) {}
  create(analysis: TrackAnalysis): Chart {
    return generateChart(analysis, this.opts);
  }
}

/** JSON などで用意した譜面をそのまま使う供給元 */
export class FixedChartSource implements ChartSource {
  constructor(private readonly chart: Chart) {}
  create(): Chart {
    return this.chart;
  }
}

/** BPM が一定の曲の「拍の情報」を作る（内蔵ビートやテスト用） */
export function makeGridAnalysis(
  bpm: number,
  bars: number,
  energyOfBar: (bar: number) => number,
  firstBeatSec = 0,
  offbeat = 1,
): TrackAnalysis {
  const beatSec = 60 / bpm;
  const beats: Beat[] = [];
  for (let i = 0; i < bars * 4; i++) {
    beats.push({
      time: firstBeatSec + i * beatSec,
      energy: energyOfBar(Math.floor(i / 4)),
      indexInBar: i % 4,
      offbeat,
    });
  }
  return { bpm, beats, duration: firstBeatSec + bars * 4 * beatSec };
}
