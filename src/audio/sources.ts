import { analyzeBeats, downmix } from './analysis/beatAnalysis';
import { renderBeat } from './beatSynth';
import type { Track, TrackAnalysis, TrackSource } from './track';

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
 * 端末の中に保存してある曲。データは端末の中で読み込んで解析し、外部には送らない。
 * 拍の位置・テンポ・盛り上がりを解析して、譜面の自動生成に渡す。
 * 一度解析した結果（analysis）を渡せば、解析をやり直さない。
 */
export class StoredTrackSource implements TrackSource {
  constructor(
    readonly title: string,
    private readonly getData: () => Promise<ArrayBuffer>,
    private readonly analysis?: TrackAnalysis,
    /** 新しく解析したときに呼ぶ（結果を保存するため） */
    private readonly onAnalyzed?: (analysis: TrackAnalysis) => void,
  ) {}

  async load(ctx: BaseAudioContext, onProgress?: (message: string) => void): Promise<Track> {
    onProgress?.('曲を読み込み中…');
    const data = await this.getData();
    let buffer: AudioBuffer;
    try {
      buffer = await decode(ctx, data);
    } catch {
      throw new Error('この曲ファイルは再生できませんでした\n（MP3・M4A・WAV などを選んでください）');
    }
    if (this.analysis) return { title: this.title, buffer, analysis: this.analysis };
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
    this.onAnalyzed?.(analysis);
    return { title: this.title, buffer, analysis };
  }
}
