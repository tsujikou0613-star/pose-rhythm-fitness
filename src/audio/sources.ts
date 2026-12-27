import { analyzeBeats, downmix } from './analysis/beatAnalysis';
import { renderBeat } from './beatSynth';
import type { Track, TrackSource } from './track';

/** 内蔵のビート（ドラムとベース）。BPM を指定して作る */
export class BeatTrackSource implements TrackSource {
  readonly title: string;
  constructor(private readonly bpm: number) {
    this.title = '内蔵ビート';
  }

  async load(ctx: BaseAudioContext): Promise<Track> {
    const r = renderBeat({ bpm: this.bpm, sampleRate: ctx.sampleRate });
    const buffer = ctx.createBuffer(1, r.samples.length, r.sampleRate);
    buffer.getChannelData(0).set(r.samples);
    return { title: this.title, buffer, analysis: r.analysis };
  }
}

function decode(ctx: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  // 古い Safari は Promise を返さないので、コールバックの形も受ける
  return new Promise((resolve, reject) => {
    const p = ctx.decodeAudioData(data, resolve, reject) as Promise<AudioBuffer> | undefined;
    p?.then(resolve, reject);
  });
}

/**
 * 端末の中にある曲ファイル。ファイルは端末の中で読み込んで解析し、外部には送らない。
 * 拍の位置・テンポ・盛り上がりを解析して、譜面の自動生成に渡す。
 */
export class FileTrackSource implements TrackSource {
  readonly title: string;
  constructor(private readonly file: File) {
    this.title = file.name.replace(/\.[^.]+$/, '');
  }

  async load(ctx: BaseAudioContext, onProgress?: (message: string) => void): Promise<Track> {
    onProgress?.('曲を読み込み中…');
    let buffer: AudioBuffer;
    try {
      buffer = await decode(ctx, await this.file.arrayBuffer());
    } catch {
      throw new Error('この曲ファイルは再生できませんでした\n（MP3・M4A・WAV などを選んでください）');
    }
    onProgress?.('曲のリズムを解析中…');
    // 案内を画面に出してから、重い計算を始める
    await new Promise((r) => setTimeout(r, 60));
    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
    const mono = downmix(channels, buffer.sampleRate);
    const analysis = analyzeBeats(mono.samples, mono.rate);
    if (analysis.beats.length < 16) {
      throw new Error('この曲からは拍を見つけられませんでした\n（リズムのはっきりした曲を選んでください）');
    }
    return { title: this.title, buffer, analysis };
  }
}
