import { describe, expect, it } from 'vitest';
import { renderBeat } from '../beatSynth';
import type { Beat } from '../track';
import { analyzeBeats, downmix } from './beatAnalysis';

const RATE = 22050;

/** 見つけた拍それぞれについて、いちばん近い正解の拍との差（秒） */
function errors(found: Beat[], truth: number[]): number[] {
  return found.map((b) => {
    let best = Infinity;
    for (const t of truth) if (Math.abs(b.time - t) < Math.abs(best)) best = b.time - t;
    return best;
  });
}
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;

function analyzeSynth(bpm: number) {
  const r = renderBeat({ bpm, sampleRate: RATE });
  const d = downmix([r.samples], RATE);
  return { truth: r.analysis, found: analyzeBeats(d.samples, d.rate) };
}

describe('analyzeBeats（合成したビートで確認）', () => {
  for (const bpm of [90, 100, 120, 128, 140, 150]) {
    it(`${bpm} BPM：テンポと拍の位置を正しく求める`, () => {
      const { truth, found } = analyzeSynth(bpm);
      expect(found.bpm).toBeGreaterThan(bpm * 0.99);
      expect(found.bpm).toBeLessThan(bpm * 1.01);
      // 曲の大半で拍が見つかっている
      expect(found.beats.length).toBeGreaterThan(truth.beats.length * 0.95);
      expect(found.beats.length).toBeLessThan(truth.beats.length * 1.05);
      // 最後の音の余韻に置かれた拍は対象外にする
      const end = truth.beats.at(-1)!.time + 0.1;
      const err = errors(found.beats.filter((x) => x.time < end), truth.beats.map((b) => b.time));
      // どの拍も正解の近くにあり、全体として早すぎも遅すぎもしない
      expect(Math.max(...err.map(Math.abs))).toBeLessThan(0.04);
      expect(Math.abs(mean(err))).toBeLessThan(0.012);
    });
  }

  it('小節の頭を、1拍目か3拍目に置く', () => {
    // 1・3拍目にキックが鳴る曲では、半小節のずれは音だけからは区別できない。
    // どちらでも「強い拍」なので、譜面づくりには支障がない
    for (const bpm of [100, 120, 128, 140]) {
      const { truth, found } = analyzeSynth(bpm);
      const heads = found.beats.filter((b) => b.indexInBar === 0);
      const strong = truth.beats.filter((b) => b.indexInBar % 2 === 0).map((b) => b.time);
      const ok = heads.filter((h) => strong.some((t) => Math.abs(t - h.time) < 0.05)).length;
      expect(ok / heads.length, `${bpm}`).toBeGreaterThan(0.95);
    }
  });

  it('盛り上がる部分ほど energy が高い', () => {
    const { truth, found } = analyzeSynth(120);
    const energyAt = (level: number) => {
      const times = truth.beats.filter((b) => b.energy === level).map((b) => b.time);
      return mean(found.beats.filter((b) => times.some((t) => Math.abs(t - b.time) < 0.05)).map((b) => b.energy));
    };
    expect(energyAt(1.0)).toBeGreaterThan(energyAt(0.3) + 0.4);
    expect(energyAt(1.0)).toBeGreaterThan(energyAt(0.55));
    expect(energyAt(0.55)).toBeGreaterThan(energyAt(0.3));
  });

  it('裏拍に音がある曲では offbeat が高い', () => {
    const { found } = analyzeSynth(120);
    expect(mean(found.beats.map((b) => b.offbeat))).toBeGreaterThan(0.4);
  });
});

/** 拍ごとに短い音が鳴るだけの音声を作る */
function clicks(times: number[], duration: number, withOffbeat = false): Float32Array {
  const out = new Float32Array(Math.ceil(duration * RATE));
  const hit = (t: number, gain: number, freq: number) => {
    const i0 = Math.round(t * RATE);
    for (let i = 0; i < RATE * 0.08 && i0 + i < out.length; i++) {
      out[i0 + i]! += Math.sin((2 * Math.PI * freq * i) / RATE) * Math.exp((-40 * i) / RATE) * gain;
    }
  };
  times.forEach((t, i) => {
    hit(t, 0.8, i % 4 === 0 ? 80 : 400);
    if (withOffbeat && i + 1 < times.length) hit((t + times[i + 1]!) / 2, 0.5, 2000);
  });
  return out;
}

describe('analyzeBeats（いろいろな曲）', () => {
  it('テンポが少しずつ速くなる曲でも、拍に追従する', () => {
    // 116 BPM から 124 BPM へ、60秒かけて速くなる
    const times: number[] = [];
    for (let t = 1; t < 60; ) {
      times.push(t);
      t += 60 / (116 + (8 * t) / 60);
    }
    const d = downmix([clicks(times, 61)], RATE);
    const found = analyzeBeats(d.samples, d.rate);
    const inside = found.beats.filter((b) => b.time > 3 && b.time < 58);
    expect(inside.length).toBeGreaterThan(times.length * 0.9);
    expect(Math.max(...errors(inside, times).map(Math.abs))).toBeLessThan(0.04);
  });

  it('無音で始まる曲では、音が始まる前に拍を置かない', () => {
    const times = Array.from({ length: 80 }, (_, i) => 5 + i * 0.5);
    const d = downmix([clicks(times, 46)], RATE);
    const found = analyzeBeats(d.samples, d.rate);
    expect(found.beats[0]!.time).toBeGreaterThan(4.5);
    expect(found.bpm).toBeCloseTo(120, 0);
  });

  it('裏拍に音がなければ offbeat は低く、あれば高い', () => {
    const times = Array.from({ length: 80 }, (_, i) => 1 + i * 0.5);
    const off = (withOffbeat: boolean) => {
      const d = downmix([clicks(times, 42, withOffbeat)], RATE);
      return mean(analyzeBeats(d.samples, d.rate).beats.map((b) => b.offbeat));
    };
    expect(off(false)).toBeLessThan(0.2);
    expect(off(true)).toBeGreaterThan(0.4);
  });

  it('低い音で始まる拍を小節の頭にする', () => {
    const times = Array.from({ length: 80 }, (_, i) => 1 + i * 0.5);
    const d = downmix([clicks(times, 42)], RATE);
    const found = analyzeBeats(d.samples, d.rate);
    const heads = found.beats.filter((b) => b.indexInBar === 0);
    const trueHeads = times.filter((_, i) => i % 4 === 0);
    expect(heads.filter((h) => trueHeads.some((t) => Math.abs(t - h.time) < 0.05)).length / heads.length).toBeGreaterThan(0.9);
  });

  it('裏拍にもキックが入るリズム（シンコペーション）でも、拍の頭を取り違えない', () => {
    for (const bpm of [84, 104, 126, 168]) {
      const beat = 60 / bpm;
      const duration = 50;
      const out = new Float32Array(duration * RATE);
      let seed = 7;
      const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
      const add = (t: number, len: number, f: (x: number) => number) => {
        const i0 = Math.round(t * RATE);
        for (let i = 0; i < len * RATE && i0 + i < out.length; i++) out[i0 + i]! += f(i / RATE);
      };
      const kick = (t: number) => add(t, 0.2, (x) => Math.sin(2 * Math.PI * 60 * x) * Math.exp(-14 * x) * 0.8);
      const snare = (t: number) => add(t, 0.15, (x) => rnd() * Math.exp(-25 * x) * 0.5);
      const hat = (t: number) => add(t, 0.04, (x) => rnd() * Math.exp(-90 * x) * 0.2);
      const truth: number[] = [];
      for (let i = 0; 1 + i * beat < duration - 2; i++) {
        const t = 1 + i * beat;
        truth.push(t);
        const b = i % 4;
        // キック：1拍目、2拍目の裏、3拍目 / スネア：2・4拍目 / ハイハット：8分
        if (b === 0 || b === 2) kick(t);
        if (b === 1) kick(t + beat / 2);
        if (b === 1 || b === 3) snare(t);
        hat(t);
        hat(t + beat / 2);
      }
      // うすく和音を鳴らしておく（無音の背景よりも実際の曲に近い）
      for (let i = 0; i < out.length; i++) out[i]! += 0.05 * Math.sin((2 * Math.PI * 220 * i) / RATE);
      const d = downmix([out], RATE);
      const found = analyzeBeats(d.samples, d.rate);
      // テンポは正しいか、ちょうど半分・倍（どれでも拍の位置は曲に合う）
      const ratio = found.bpm / bpm;
      expect([0.5, 1, 2].some((r) => Math.abs(ratio - r) < 0.02), `${bpm} → ${found.bpm}`).toBe(true);
      // 見つけた拍は、本当の拍（倍テンポで取った場合は 8分の位置）に乗っている
      const grid = ratio > 1.5 ? truth.flatMap((t) => [t, t + beat / 2]) : truth;
      const inside = found.beats.filter((x) => x.time > 3 && x.time < duration - 4);
      const off = errors(inside, grid).filter((e) => Math.abs(e) > 0.04).length;
      expect(off / inside.length, `${bpm}`).toBeLessThan(0.05);
    }
  });

  it('短すぎる音声や無音では、拍なしを返す', () => {
    expect(analyzeBeats(new Float32Array(RATE), RATE).beats).toHaveLength(0);
    expect(analyzeBeats(new Float32Array(RATE * 20), RATE).beats).toHaveLength(0);
  });

  it('ステレオをモノラルにまとめて間引く', () => {
    const l = new Float32Array(44100).fill(1);
    const r = new Float32Array(44100).fill(0);
    const d = downmix([l, r], 44100);
    expect(d.rate).toBe(11025);
    expect(d.samples.length).toBe(11025);
    expect(d.samples[100]).toBeCloseTo(0.5);
  });
});
