import { describe, expect, it } from 'vitest';
import { TARGET_TABLE } from './body';
import {
  DEFAULT_SAFETY,
  DIFFICULTIES,
  checkPlacement,
  generateChart,
  makeGridAnalysis,
  validateChart,
  type ChartOptions,
  type DifficultyId,
} from './chart';

const opts = (difficulty: DifficultyId, seed = 1): ChartOptions => ({
  difficulty: DIFFICULTIES[difficulty],
  safety: DEFAULT_SAFETY,
  seed,
  leadInSec: 3,
  tailSec: 2,
});
/** 盛り上がりが波のように変わる曲 */
const song = (bpm: number, bars = 40) => makeGridAnalysis(bpm, bars, (b) => 0.3 + 0.6 * ((b % 16) / 15));
const isLower = (target: number) => TARGET_TABLE[target]!.move !== 'reach';

describe('checkPlacement（安全制約）', () => {
  const at = (time: number, target: number) => ({ time, target });

  it('下側の左右のターゲットを同時に出さない', () => {
    expect(checkPlacement([at(5, 8)], at(5, 9), DEFAULT_SAFETY)).not.toBeNull();
    expect(checkPlacement([at(5, 6)], at(5, 7), DEFAULT_SAFETY)).not.toBeNull();
    expect(checkPlacement([at(5, 10)], at(5, 8), DEFAULT_SAFETY)).not.toBeNull();
  });

  it('足のノーツの直後は、反対の足のノーツまで間隔を空ける', () => {
    expect(checkPlacement([at(5, 8)], at(5.5, 9), DEFAULT_SAFETY)).not.toBeNull();
    expect(checkPlacement([at(5, 8)], at(6, 9), DEFAULT_SAFETY)).toBeNull();
  });

  it('同じ足の繰り返しは短い間隔でも置ける', () => {
    expect(checkPlacement([at(5, 8)], at(5.5, 8), DEFAULT_SAFETY)).toBeNull();
  });

  it('蹴り上げやしゃがみの直後に、下半身のノーツを続けない', () => {
    expect(checkPlacement([at(5, 6)], at(5.5, 6), DEFAULT_SAFETY)).not.toBeNull();
    expect(checkPlacement([at(5, 10)], at(5.5, 8), DEFAULT_SAFETY)).not.toBeNull();
    expect(checkPlacement([at(5, 10)], at(5.5, 10), DEFAULT_SAFETY)).not.toBeNull();
    expect(checkPlacement([at(5, 8)], at(5.5, 10), DEFAULT_SAFETY)).not.toBeNull();
  });

  it('両手同時は、左右の腕を伸ばすノーツの組だけ', () => {
    expect(checkPlacement([at(5, 0)], at(5, 1), DEFAULT_SAFETY)).toBeNull();
    expect(checkPlacement([at(5, 0)], at(5, 2), DEFAULT_SAFETY)).not.toBeNull();
    expect(checkPlacement([at(5, 0)], at(5, 10), DEFAULT_SAFETY)).not.toBeNull();
  });

  it('手のノーツは足のノーツの直後にも置ける', () => {
    expect(checkPlacement([at(5, 8)], at(5.5, 1), DEFAULT_SAFETY)).toBeNull();
  });
});

describe('generateChart', () => {
  it('どの BPM・難しさ・種でも安全制約を満たす', () => {
    for (const bpm of [70, 90, 100, 120, 128, 140, 160, 180]) {
      for (const d of ['easy', 'normal', 'hard'] as const) {
        for (let seed = 1; seed <= 8; seed++) {
          const chart = generateChart(song(bpm), opts(d, seed));
          expect(validateChart(chart, DEFAULT_SAFETY), `${bpm}bpm ${d} seed${seed}`).toEqual([]);
          expect(chart.notes.length).toBeGreaterThan(10);
        }
      }
    }
  });

  it('同じ曲と種からは同じ譜面ができ、種を変えると変わる', () => {
    const a = generateChart(song(120), opts('normal', 7));
    const b = generateChart(song(120), opts('normal', 7));
    const c = generateChart(song(120), opts('normal', 8));
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it('ノーツはすべて拍か裏拍の位置にある', () => {
    const analysis = song(120);
    const half = 60 / 120 / 2;
    for (const n of generateChart(analysis, opts('hard')).notes) {
      const k = n.time / half;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
    }
  });

  it('曲の最初と最後にはノーツを置かない', () => {
    const analysis = song(120);
    const chart = generateChart(analysis, opts('normal'));
    expect(chart.notes[0]!.time).toBeGreaterThanOrEqual(3);
    expect(chart.notes.at(-1)!.time).toBeLessThanOrEqual(analysis.duration - 2);
  });

  it('難しいほどノーツが多い', () => {
    const count = (d: DifficultyId) => generateChart(song(120), opts(d)).notes.length;
    expect(count('easy')).toBeLessThan(count('normal'));
    expect(count('normal')).toBeLessThan(count('hard'));
  });

  it('BPM が違っても、1秒あたりのノーツ数はおおむね同じ（難しさが BPM に左右されない）', () => {
    const density = (bpm: number) => {
      const a = song(bpm, Math.round((80 * bpm) / 240));
      return generateChart(a, opts('normal')).notes.length / a.duration;
    };
    const base = density(120);
    for (const bpm of [90, 100, 140, 160]) {
      expect(density(bpm) / base).toBeGreaterThan(0.6);
      expect(density(bpm) / base).toBeLessThan(1.6);
    }
  });

  it('盛り上がる部分のほうがノーツが多い', () => {
    const bars = 32;
    const analysis = makeGridAnalysis(120, bars, (b) => (b < 16 ? 0.2 : 0.95));
    const chart = generateChart(analysis, { ...opts('normal'), leadInSec: 0, tailSec: 0 });
    const mid = analysis.duration / 2;
    const quiet = chart.notes.filter((n) => n.time < mid).length;
    const loud = chart.notes.filter((n) => n.time >= mid).length;
    expect(loud).toBeGreaterThan(quiet * 1.3);
  });

  it('全身を使う：下半身のノーツが目安に近い割合で入り、全種類の動きが出る', () => {
    for (const d of ['easy', 'normal', 'hard'] as const) {
      const notes = generateChart(song(120, 60), opts(d)).notes;
      const ratio = notes.filter((n) => isLower(n.target)).length / notes.length;
      expect(ratio, d).toBeGreaterThan(DIFFICULTIES[d].lowerShare * 0.5);
      expect(ratio, d).toBeLessThan(DIFFICULTIES[d].lowerShare * 1.4);
      const moves = new Set(notes.map((n) => TARGET_TABLE[n.target]!.move));
      expect([...moves].sort(), d).toEqual(['raise', 'reach', 'squat', 'step']);
    }
  });

  it('裏拍に音のない曲では、裏拍にノーツを置かない', () => {
    const analysis = makeGridAnalysis(100, 40, () => 0.9, 0, 0);
    const beat = 60 / 100;
    for (const n of generateChart(analysis, opts('hard')).notes) {
      const k = n.time / beat;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
    }
  });

  it('やさしいでは両手同時のノーツが出ない', () => {
    const notes = generateChart(song(120), opts('easy')).notes;
    for (let i = 1; i < notes.length; i++) expect(notes[i]!.time).toBeGreaterThan(notes[i - 1]!.time);
  });
});
