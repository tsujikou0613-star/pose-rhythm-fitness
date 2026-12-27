// ノーツを取ったときの効果音。
//
// 短い音をその場で合成して鳴らす（音声ファイルは使わない）。
// 判定は姿勢の認識が終わってから確定するので、音は体の動きより少し遅れて鳴る。
// 遅れを目立たせないよう、立ち上がりの速い、短い音にしている。

export type HitGrade = 'perfect' | 'good' | 'miss';

interface Tone {
  freq: number;
  /** 鳴り始めを遅らせる時間（秒） */
  delay: number;
  /** 音が消えるまでの時間（秒） */
  decay: number;
  level: number;
  type: OscillatorType;
}

/** PERFECT：高く明るい2音（5度上へ跳ねる）。GOOD：低めの1音。MISS：鳴らさない */
const TONES: Record<HitGrade, Tone[]> = {
  perfect: [
    { freq: 1318.5, delay: 0, decay: 0.16, level: 1, type: 'triangle' },
    { freq: 1975.5, delay: 0.045, decay: 0.2, level: 0.8, type: 'triangle' },
    { freq: 2637, delay: 0, decay: 0.05, level: 0.25, type: 'sine' },
  ],
  good: [{ freq: 784, delay: 0, decay: 0.12, level: 0.7, type: 'triangle' }],
  miss: [],
};

export class HitSound {
  private readonly out: GainNode;

  /** volume は 0〜1。0 なら鳴らさない */
  constructor(
    private readonly ctx: AudioContext,
    private readonly volume: number,
  ) {
    this.out = ctx.createGain();
    this.out.gain.value = volume;
    this.out.connect(ctx.destination);
  }

  play(grade: HitGrade): void {
    if (this.volume <= 0) return;
    const now = this.ctx.currentTime;
    for (const tone of TONES[grade]) {
      const t0 = now + tone.delay;
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      osc.type = tone.type;
      osc.frequency.value = tone.freq;
      env.gain.setValueAtTime(0, t0);
      env.gain.linearRampToValueAtTime(tone.level, t0 + 0.004);
      env.gain.exponentialRampToValueAtTime(0.001, t0 + tone.decay);
      osc.connect(env);
      env.connect(this.out);
      osc.start(t0);
      osc.stop(t0 + tone.decay + 0.02);
      osc.onended = () => {
        osc.disconnect();
        env.disconnect();
      };
    }
  }
}
