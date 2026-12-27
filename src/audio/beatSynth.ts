import { makeRng } from '../util/rng';
import type { Beat, TrackAnalysis } from './track';

// 内蔵ビート（ドラムとベース）の合成。
// Web Audio のノードを使わず、波形を直接計算して1本の音声データにする。
// こうしておくと、曲ファイルとまったく同じ経路（AudioBuffer の再生）で鳴らせるうえ、
// 拍の位置が計算どおりに決まるので、譜面とのずれが原理的に起きない。

export interface BeatSynthOptions {
  bpm: number;
  sampleRate: number;
  /** 曲が始まるまでの無音（秒） */
  leadSilenceSec?: number;
}

export interface RenderedBeat {
  samples: Float32Array;
  sampleRate: number;
  analysis: TrackAnalysis;
}

/** 曲の構成。盛り上がり（energy）に応じて鳴らす楽器が増え、譜面のノーツも増える */
const SECTIONS: { bars: number; energy: number }[] = [
  { bars: 4, energy: 0.3 }, // イントロ
  { bars: 8, energy: 0.55 },
  { bars: 8, energy: 0.9 }, // サビ
  { bars: 4, energy: 0.35 }, // 息を整える
  { bars: 8, energy: 0.7 },
  { bars: 16, energy: 1.0 }, // サビ
  { bars: 4, energy: 0.4 }, // クールダウン
];

/** 小節ごとのベースの音（Hz）。Am - F - C - G */
const BASS_ROOTS = [55.0, 43.65, 65.41, 49.0];
/** 上もの（アルペジオ）の音。各小節の和音の構成音 */
const ARP_NOTES = [
  [220.0, 261.63, 329.63],
  [174.61, 220.0, 261.63],
  [196.0, 261.63, 329.63],
  [196.0, 246.94, 293.66],
];

export function beatSongBars(): number {
  return SECTIONS.reduce((s, x) => s + x.bars, 0);
}

function energyOfBar(bar: number): number {
  let b = bar;
  for (const s of SECTIONS) {
    if (b < s.bars) return s.energy;
    b -= s.bars;
  }
  return SECTIONS[SECTIONS.length - 1]!.energy;
}

export function renderBeat(opts: BeatSynthOptions): RenderedBeat {
  const { bpm, sampleRate: sr } = opts;
  const lead = opts.leadSilenceSec ?? 0.5;
  const beatSec = 60 / bpm;
  const bars = beatSongBars();
  const duration = lead + bars * 4 * beatSec + 1.5;
  const out = new Float32Array(Math.ceil(duration * sr));
  const rng = makeRng(12345);
  const noise = new Float32Array(sr); // 1秒ぶんの雑音を使い回す
  for (let i = 0; i < noise.length; i++) noise[i] = rng() * 2 - 1;

  const add = (startSec: number, lenSec: number, f: (t: number, i: number) => number) => {
    const i0 = Math.round(startSec * sr);
    const n = Math.min(Math.round(lenSec * sr), out.length - i0);
    for (let i = 0; i < n; i++) out[i0 + i]! += f(i / sr, i);
  };
  const kick = (t0: number, gain: number) =>
    add(t0, 0.3, (t) => {
      // 高い音から低い音へすばやく下がる正弦波
      const phase = 2 * Math.PI * (48 * t + (110 / 28) * (1 - Math.exp(-28 * t)));
      return Math.sin(phase) * Math.exp(-9 * t) * gain;
    });
  const snare = (t0: number, gain: number) =>
    add(t0, 0.2, (t, i) => {
      const hiss = noise[i % noise.length]! - noise[(i + 1) % noise.length]! * 0.6;
      return (hiss * 0.5 * Math.exp(-22 * t) + Math.sin(2 * Math.PI * 190 * t) * 0.35 * Math.exp(-30 * t)) * gain;
    });
  const hat = (t0: number, gain: number, decay: number) =>
    add(t0, 0.12, (t, i) => {
      const a = noise[(i * 3) % noise.length]!;
      const b = noise[(i * 3 + 1) % noise.length]!;
      return (a - b) * 0.25 * Math.exp(-decay * t) * gain;
    });
  const bass = (t0: number, freq: number, len: number, gain: number) =>
    add(t0, len, (t) => {
      const w = 2 * Math.PI * freq * t;
      // 小さいスピーカーでも聞こえるよう倍音を足す
      const s = Math.sin(w) + 0.5 * Math.sin(2 * w) + 0.3 * Math.sin(3 * w) + 0.15 * Math.sin(4 * w);
      const env = Math.min(1, t * 200) * Math.min(1, (len - t) * 60);
      return s * 0.16 * env * gain;
    });
  const pluck = (t0: number, freq: number, gain: number) =>
    add(t0, 0.25, (t) => {
      const w = 2 * Math.PI * freq * t;
      return (Math.sin(w) + 0.3 * Math.sin(2 * w)) * 0.07 * Math.exp(-12 * t) * Math.min(1, t * 400) * gain;
    });

  const beats: Beat[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const e = energyOfBar(bar);
    const root = BASS_ROOTS[bar % 4]!;
    const arp = ARP_NOTES[bar % 4]!;
    for (let b = 0; b < 4; b++) {
      const t = lead + (bar * 4 + b) * beatSec;
      beats.push({ time: t, energy: e, indexInBar: b, offbeat: 1 });
      const half = t + beatSec / 2;

      // キック：静かな部分は 1・3 拍、それ以外は毎拍
      if (e >= 0.5 || b % 2 === 0) kick(t, 0.9);
      // スネア：2・4 拍
      if (e >= 0.5 && b % 2 === 1) snare(t, 0.8);
      // ハイハット：拍と裏拍。盛り上がる部分は裏拍を強く
      hat(t, 0.5 + 0.3 * e, 60);
      hat(half, 0.6 + 0.5 * e, e >= 0.85 ? 25 : 50);
      // ベース：8分で刻む。静かな部分は拍の頭だけ
      if (e >= 0.5) {
        bass(t, root, beatSec * 0.45, 1);
        bass(half, b === 3 ? root * 1.5 : root * 2, beatSec * 0.4, 0.8);
      } else {
        bass(t, root, beatSec * 0.8, 0.9);
      }
      // 上もの：盛り上がる部分だけ
      if (e >= 0.65) {
        pluck(t, arp[b % 3]! * 2, e);
        pluck(half, arp[(b + 1) % 3]! * 2, e * 0.8);
      }
    }
  }

  // 音割れを防ぐ（なめらかに頭打ちにする）
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i]! * 1.1) * 0.85;
  return { samples: out, sampleRate: sr, analysis: { bpm, beats, duration } };
}
