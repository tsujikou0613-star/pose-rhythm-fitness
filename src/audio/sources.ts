import { renderBeat } from './beatSynth';
import type { Track, TrackSource } from './track';

/** 内蔵のビート（ドラムとベース）。BPM を指定して作る */
export class BeatTrackSource implements TrackSource {
  readonly title: string;
  constructor(private readonly bpm: number) {
    this.title = `内蔵ビート ${bpm} BPM`;
  }

  async load(ctx: BaseAudioContext): Promise<Track> {
    const r = renderBeat({ bpm: this.bpm, sampleRate: ctx.sampleRate });
    const buffer = ctx.createBuffer(1, r.samples.length, r.sampleRate);
    buffer.getChannelData(0).set(r.samples);
    return { title: this.title, buffer, analysis: r.analysis };
  }
}
