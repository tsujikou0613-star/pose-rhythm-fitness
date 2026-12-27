import type { Beat, TrackAnalysis } from '../track';
import { Fft } from './fft';

// 曲の音声データから、拍の位置・テンポ・盛り上がりを求める。
// すべて端末の中で計算し、音声を外部に送ることはない。
//
// 手順
//   1. 音の立ち上がりの強さ（オンセット強度）を、約 12ms ごとに求める
//   2. オンセット強度の周期性から、テンポ（1拍の長さ）を見積もる
//   3. 「オンセットの強い位置を通る」「間隔がテンポに近い」の両方を満たす拍の並びを、
//      動的計画法で求める。テンポが少しずつ揺れる曲にも追従できる
//   4. 低音の立ち上がりが強い拍を小節の頭とみなす
//   5. 音量と音数から、拍ごとの盛り上がりを求める

export interface BeatAnalysisOptions {
  /** 見積もるテンポの範囲 */
  minBpm: number;
  maxBpm: number;
  /** この付近のテンポを優先する（倍や半分のテンポと迷ったときの決め手） */
  preferredBpm: number;
  /** 拍の間隔をテンポにそろえる強さ。大きいほど等間隔に近づく */
  tightness: number;
}

export const DEFAULT_BEAT_OPTIONS: BeatAnalysisOptions = {
  minBpm: 70,
  maxBpm: 190,
  preferredBpm: 120,
  tightness: 100,
};

const TARGET_RATE = 11025;
const FRAME = 512;
const HOP = 128;
/**
 * 検出した拍の時刻に足す補正（秒）。窓をかけて周波数を調べる都合で、
 * 立ち上がりが実際より少し早く検出されるぶんを打ち消す。合成したビートで合わせた値
 */
const ONSET_BIAS_SEC = 0.009;

interface Features {
  /** 1秒あたりのフレーム数 */
  rate: number;
  /** フレーム i の時刻（秒） */
  timeOf: (i: number) => number;
  onset: Float32Array;
  lowOnset: Float32Array;
  /** 帯域で重みを変えない立ち上がり（裏拍に音があるかを調べるのに使う） */
  anyOnset: Float32Array;
  loudness: Float32Array;
}

/** 複数チャンネルをモノラルにまとめながら、約 11kHz まで間引く */
export function downmix(channels: readonly Float32Array[], sampleRate: number): { samples: Float32Array; rate: number } {
  const factor = Math.max(1, Math.round(sampleRate / TARGET_RATE));
  const length = channels[0]?.length ?? 0;
  const n = Math.floor(length / factor);
  const out = new Float32Array(n);
  const scale = 1 / (factor * Math.max(1, channels.length));
  for (const ch of channels) {
    for (let i = 0; i < n; i++) {
      let s = 0;
      const base = i * factor;
      for (let k = 0; k < factor; k++) s += ch[base + k]!;
      out[i]! += s * scale;
    }
  }
  return { samples: out, rate: sampleRate / factor };
}

function extractFeatures(samples: Float32Array, rate: number): Features {
  const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1);
  const fft = new Fft(FRAME);
  const window = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
  const buf = new Float32Array(FRAME);
  const mag = new Float32Array(FRAME / 2);
  const prev = new Float32Array(FRAME / 2);
  const prevLog = new Float32Array(FRAME / 2);
  const flux = new Float32Array(frames);
  const lowFlux = new Float32Array(frames);
  const anyFlux = new Float32Array(frames);
  const loudness = new Float32Array(frames);
  const lowBins = Math.max(2, Math.round(160 / (rate / FRAME)));
  const midBins = Math.round(2000 / (rate / FRAME));

  for (let f = 0; f < frames; f++) {
    const base = f * HOP;
    let energy = 0;
    for (let i = 0; i < FRAME; i++) {
      const v = samples[base + i]!;
      energy += v * v;
      buf[i] = v * window[i]!;
    }
    loudness[f] = Math.sqrt(energy / FRAME);
    fft.magnitudes(buf, mag);
    // 低音・中音・高音に分けて立ち上がりを測り、帯域の広さで割ってから足し合わせる。
    // こうしないと、帯域の広いハイハットなどがキックやベースより強く出て、裏拍を拍と取り違える
    let low = 0;
    let mid = 0;
    let high = 0;
    let any = 0;
    for (let b = 1; b < FRAME / 2; b++) {
      // 平方根で軽く圧縮する。小さな音の立ち上がりも拾いつつ、
      // 大きな音（キックやスネア）が小さな音（ハイハットなど）より強く出るようにする
      const m = Math.sqrt(mag[b]!);
      const d = m - prev[b]!;
      if (d > 0) {
        if (b <= lowBins) low += d;
        else if (b <= midBins) mid += d;
        else high += d;
      }
      prev[b] = m;
      // 裏拍の音の有無を調べるほうは、小さな音も拾えるよう対数で強く圧縮する
      const lg = Math.log1p(mag[b]! * 30);
      if (lg > prevLog[b]!) any += lg - prevLog[b]!;
      prevLog[b] = lg;
    }
    low /= lowBins;
    mid /= midBins - lowBins;
    high /= FRAME / 2 - 1 - midBins;
    flux[f] = f === 0 ? 0 : low + mid + 0.4 * high;
    lowFlux[f] = f === 0 ? 0 : low;
    anyFlux[f] = f === 0 ? 0 : any;
  }

  const frameRate = rate / HOP;
  return {
    rate: frameRate,
    timeOf: (i) => (i * HOP + FRAME / 2) / rate + ONSET_BIAS_SEC,
    onset: normalizeOnset(flux, frameRate),
    lowOnset: normalizeOnset(lowFlux, frameRate),
    anyOnset: normalizeOnset(anyFlux, frameRate),
    loudness,
  };
}

/** まわりの平均を引いて立ち上がりだけを残し、大きさをそろえる */
function normalizeOnset(flux: Float32Array, frameRate: number): Float32Array {
  const n = flux.length;
  const out = new Float32Array(n);
  const half = Math.round(frameRate * 0.25);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < Math.min(n, half); i++) {
    sum += flux[i]!;
    count++;
  }
  for (let i = 0; i < n; i++) {
    const add = i + half;
    const drop = i - half - 1;
    if (add < n) {
      sum += flux[add]!;
      count++;
    }
    if (drop >= 0) {
      sum -= flux[drop]!;
      count--;
    }
    out[i] = Math.max(0, flux[i]! - sum / count);
  }
  let sq = 0;
  for (let i = 0; i < n; i++) sq += out[i]! * out[i]!;
  const std = Math.sqrt(sq / Math.max(1, n));
  if (std > 1e-9) for (let i = 0; i < n; i++) out[i] = out[i]! / std;
  return out;
}

/** 1拍の長さ（フレーム数、小数）を見積もる */
function estimatePeriod(onset: Float32Array, frameRate: number, o: BeatAnalysisOptions): number {
  const minLag = Math.floor((frameRate * 60) / o.maxBpm);
  const maxLag = Math.ceil((frameRate * 60) / o.minBpm);
  const n = onset.length;
  // 立ち上がりは 1〜2 フレームの鋭い山なので、少しぼかしてから周期を調べる。
  // ぼかさないと、1拍がフレームの整数倍にならないテンポで山どうしが重ならず、見落とす
  const raw = onset;
  onset = new Float32Array(n);
  const kernel = [1, 2, 3, 2, 1];
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let k = -2; k <= 2; k++) v += (raw[i + k] ?? 0) * kernel[k + 2]!;
    onset[i] = v / 9;
  }
  const ac = new Float32Array(maxLag * 4 + 2);
  for (let lag = 1; lag < ac.length; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += onset[i]! * onset[i + lag]!;
    ac[lag] = s / Math.max(1, n - lag);
  }
  // どの間隔でも同じように出る周期性（細かく刻む音によるもの）を差し引き、
  // 拍や小節に特有の周期性だけを比べる
  const floor = percentile(Array.from(ac.subarray(minLag)), 0.5);
  for (let lag = 0; lag < ac.length; lag++) ac[lag] = ac[lag]! - floor;
  const at = (lag: number): number => {
    const i = Math.floor(lag);
    const f = lag - i;
    return (ac[i] ?? 0) * (1 - f) + (ac[i + 1] ?? 0) * f;
  };
  // 1拍の長さの候補を 0.1 フレーム刻みで調べる。刻みが粗いと、4倍したときに小節の周期からずれてしまう
  let best = minLag;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag += 0.1) {
    const bpm = (frameRate * 60) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / o.preferredBpm) / 0.7) ** 2);
    // 2拍・4拍（1小節）ぶんの間隔でも周期性があれば、そのテンポである可能性が高い。
    // 1.5拍のような「拍ではない周期」は、その2倍・4倍が小節に合わないので、ここで落とせる
    const score = (at(lag) + 0.5 * at(lag * 2) + 0.5 * at(lag * 4)) * prior;
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  return best;
}

/** 動的計画法で拍のフレーム位置を求める */
function trackBeats(onset: Float32Array, period: number, tightness: number): number[] {
  const n = onset.length;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  const from = Math.round(period * 2);
  const to = Math.max(1, Math.round(period / 2));
  // 前の拍からの間隔ごとの減点を、あらかじめ計算しておく
  const penalty = new Float32Array(from + 1);
  for (let d = to; d <= from; d++) penalty[d] = -tightness * Math.log(d / period) ** 2;

  for (let t = 0; t < n; t++) {
    let best = 0;
    let bestPrev = -1;
    for (let d = to; d <= from && d <= t; d++) {
      const s = score[t - d]! + penalty[d]!;
      if (s > best) {
        best = s;
        bestPrev = t - d;
      }
    }
    score[t] = onset[t]! + best;
    back[t] = bestPrev;
  }

  // 曲の終わり近くで、最も良い並びの最後の拍を選ぶ
  let last = n - 1;
  for (let t = Math.max(0, n - Math.round(period)); t < n; t++) if (score[t]! > score[last]!) last = t;
  const beats: number[] = [];
  for (let t = last; t >= 0; t = back[t]!) beats.push(t);
  return beats.reverse();
}

/** 拍の時刻の細かなばらつきをならす（前後の拍に直線を当てはめる） */
function smoothTimes(times: number[], span = 4): number[] {
  return times.map((_, i) => {
    const a = Math.max(0, i - span);
    const b = Math.min(times.length - 1, i + span);
    const m = b - a + 1;
    if (m < 3) return times[i]!;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let k = a; k <= b; k++) {
      sx += k;
      sy += times[k]!;
      sxx += k * k;
      sxy += k * times[k]!;
    }
    const slope = (m * sxy - sx * sy) / (m * sxx - sx * sx);
    return (sy - slope * sx) / m + slope * i;
  });
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]!;
}

/** 値の列を、曲の中での相対的な位置（0〜1）に直す。ほぼ一定なら 0.6 にそろえる */
function relative(values: number[]): number[] {
  const lo = percentile(values, 0.1);
  const hi = percentile(values, 0.95);
  if (hi <= 1e-9 || (hi - lo) / hi < 0.12) return values.map(() => 0.6);
  return values.map((v) => Math.max(0, Math.min(1, (v - lo) / (hi - lo))));
}

/** モノラルの音声データを解析する */
export function analyzeBeats(
  samples: Float32Array,
  sampleRate: number,
  opts: BeatAnalysisOptions = DEFAULT_BEAT_OPTIONS,
): TrackAnalysis {
  const duration = samples.length / sampleRate;
  const f = extractFeatures(samples, sampleRate);
  const n = f.onset.length;
  if (n < f.rate * 4) return { bpm: 0, beats: [], duration };

  const period = estimatePeriod(f.onset, f.rate, opts);
  let frames = trackBeats(f.onset, period, opts.tightness);
  // 曲の前後の無音に置かれた拍を取り除く
  const typical = percentile(Array.from(f.loudness), 0.9);
  const audible = (fr: number) => {
    let m = 0;
    const r = Math.round(period / 4);
    for (let i = Math.max(0, fr - r); i <= Math.min(n - 1, fr + r); i++) m = Math.max(m, f.loudness[i]!);
    return m > typical * 0.05;
  };
  let first = 0;
  let last = frames.length - 1;
  while (first < last && !audible(frames[first]!)) first++;
  while (last > first && !audible(frames[last]!)) last--;
  frames = frames.slice(first, last + 1);
  if (frames.length < 8 || typical <= 1e-7) return { bpm: 0, beats: [], duration };
  const times = smoothTimes(frames.map(f.timeOf));

  const peakAround = (env: Float32Array, frame: number, r = 2): number => {
    let m = 0;
    for (let i = Math.max(0, frame - r); i <= Math.min(n - 1, frame + r); i++) m = Math.max(m, env[i]!);
    return m;
  };
  const meanOver = (env: Float32Array, from: number, to: number): number => {
    let s = 0;
    const a = Math.max(0, from);
    const b = Math.min(n, to);
    for (let i = a; i < b; i++) s += env[i]!;
    return b > a ? s / (b - a) : 0;
  };

  // 小節の頭：低音の立ち上がりが最も強い位置（4拍子と仮定）
  const phaseScore = [0, 0, 0, 0];
  frames.forEach((fr, i) => {
    phaseScore[i % 4]! += peakAround(f.lowOnset, fr) + 0.25 * peakAround(f.onset, fr);
  });
  const phase = phaseScore.indexOf(Math.max(...phaseScore));

  // 盛り上がり：前後2小節の音量と、音の立ち上がりの多さ
  const span = Math.round(period * 8);
  const loud = relative(frames.map((fr) => meanOver(f.loudness, fr - span, fr + span)));
  const busy = relative(frames.map((fr) => meanOver(f.onset, fr - span, fr + span)));

  // 裏拍：拍と拍の中間に、拍と比べてどれくらいの強さの立ち上がりがあるか
  const onBeat = percentile(frames.map((fr) => peakAround(f.anyOnset, fr)), 0.5);
  const beats: Beat[] = frames.map((fr, i) => {
    const next = frames[i + 1] ?? fr + Math.round(period);
    const mid = Math.round((fr + next) / 2);
    return {
      time: times[i]!,
      energy: 0.6 * loud[i]! + 0.4 * busy[i]!,
      indexInBar: (((i - phase) % 4) + 4) % 4,
      offbeat: onBeat > 1e-9 ? Math.min(1, peakAround(f.anyOnset, mid, 1) / onBeat) : 0,
    };
  });

  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  const bpm = 60 / percentile(gaps, 0.5);
  return { bpm: Math.round(bpm * 10) / 10, beats, duration };
}
