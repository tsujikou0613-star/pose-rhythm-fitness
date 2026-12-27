import { describe, expect, it } from 'vitest';
import { beatSongBars, renderBeat } from './beatSynth';

describe('renderBeat（内蔵ビート）', () => {
  const r = renderBeat({ bpm: 120, sampleRate: 8000 });

  it('拍は BPM どおりの等間隔で、小節の頭から 0,1,2,3 と並ぶ', () => {
    expect(r.analysis.beats).toHaveLength(beatSongBars() * 4);
    r.analysis.beats.forEach((b, i) => {
      expect(b.time).toBeCloseTo(0.5 + i * 0.5, 6);
      expect(b.indexInBar).toBe(i % 4);
    });
  });

  it('拍の位置で実際に音が鳴り始める（キックの立ち上がり）', () => {
    const power = (t: number, len: number) => {
      let s = 0;
      const i0 = Math.round(t * 8000);
      for (let i = i0; i < i0 + len * 8000; i++) s += r.samples[i]! ** 2;
      return s;
    };
    for (const b of r.analysis.beats.filter((x) => x.indexInBar === 0)) {
      expect(power(b.time, 0.05)).toBeGreaterThan(power(b.time - 0.06, 0.05) * 2);
    }
  });

  it('音割れしない大きさに収まり、無音でもない', () => {
    let peak = 0;
    for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeLessThanOrEqual(0.86);
    expect(peak).toBeGreaterThan(0.3);
  });

  it('BPM を変えると拍の間隔が変わる', () => {
    const fast = renderBeat({ bpm: 150, sampleRate: 4000 });
    expect(fast.analysis.beats[1]!.time - fast.analysis.beats[0]!.time).toBeCloseTo(0.4, 6);
  });
});
