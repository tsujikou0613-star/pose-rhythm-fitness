// ノーツを取ったときの効果音。
//
// 短い音をその場で合成して鳴らす（音声ファイルは使わない）。
// 1つの音は「アタック（ノイズの破裂）」「胴鳴り（低い音が落ちる）」「音程のある鐘の音」を重ねて作る。
// 判定は姿勢の認識が終わってから確定するので、音は体の動きより少し遅れて鳴る。
// 遅れを目立たせないよう、立ち上がりの速い音にしている。

export type HitGrade = 'perfect' | 'good' | 'miss';
/** 何で取ったノーツか。音の重さを変える */
export type HitKind = 'hand' | 'foot' | 'jump' | 'slide' | 'step' | 'dash';

export interface HitSoundEvent {
  grade: HitGrade;
  kind: HitKind;
  /** この判定のあとのコンボ数 */
  combo: number;
  /** MISS で切れたコンボ数（切れていなければ 0） */
  brokenCombo: number;
  /** フィーバー中に取ったか */
  fever?: boolean;
  /** この判定でフィーバーに入ったか */
  feverStart?: boolean;
}

/** コンボが続くと音程が上がっていく（ド・レ・ミ・ソ・ラの5音。どの曲にも濁りにくい） */
const SCALE = [0, 2, 4, 7, 9];
const BASE_FREQ = 523.25;
/** この数に達したら、区切りのファンファーレを鳴らす */
const MILESTONES = [10, 25, 50, 100];
/** これ以上のコンボが切れたら、切れた音を鳴らす */
const BREAK_FROM = 10;

/** コンボ数から鐘の音程を決める。2オクターブ上がったら、上の1オクターブをくり返す */
export function comboFreq(combo: number): number {
  const step = Math.max(0, combo - 1);
  const i = step < 10 ? step : 5 + (step % 5);
  const semitone = SCALE[i % 5]! + 12 * Math.floor(i / 5);
  return BASE_FREQ * 2 ** (semitone / 12);
}

/** コンボの区切り（10・25・50・100、以降は50ごと）かどうか */
export function isMilestone(combo: number): boolean {
  return MILESTONES.includes(combo) || (combo > 100 && combo % 50 === 0);
}

export class HitSound {
  private readonly out: GainNode;
  /** 残響の代わりの、短いやまびこ */
  private readonly echo: GainNode;
  private readonly noise: AudioBuffer;

  /** volume は 0〜1。0 なら鳴らさない */
  constructor(
    private readonly ctx: AudioContext,
    private volume: number,
  ) {
    // 重なって鳴っても割れないよう、最後に音量をならす
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 6;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    limiter.connect(ctx.destination);

    this.out = ctx.createGain();
    this.out.gain.value = volume;
    this.out.connect(limiter);

    const delay = ctx.createDelay(0.5);
    delay.delayTime.value = 0.11;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.28;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 3200;
    this.echo = ctx.createGain();
    this.echo.gain.value = 0.22;
    this.echo.connect(delay);
    delay.connect(damp);
    damp.connect(feedback);
    feedback.connect(delay);
    damp.connect(this.out);

    const len = Math.floor(ctx.sampleRate * 0.4);
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }

  setVolume(volume: number): void {
    this.volume = volume;
    this.out.gain.value = volume;
  }

  /** ボタンを押した音（手をかざす操作の手ごたえ） */
  tick(): void {
    if (this.volume <= 0) return;
    const t = this.ctx.currentTime;
    this.burst(t, 'highpass', 4000, 0.03, 0.4);
    this.bell(t, 1046.5, 0.14, 0.4, true);
    this.bell(t + 0.06, 1568, 0.2, 0.35, true);
  }

  play(ev: HitSoundEvent): void {
    if (this.volume <= 0) return;
    const t = this.ctx.currentTime;
    if (ev.grade === 'miss') {
      if (ev.brokenCombo >= BREAK_FROM) this.comboBreak(t);
      return;
    }
    if (ev.kind === 'step') {
      // ダッシュ区間の1歩：短く軽い音。歩数が増えると音程が上がる
      this.burst(t, 'highpass', 3000, 0.03, 0.35);
      this.thump(t, 200, 70, 0.1, 0.55);
      this.bell(t, comboFreq(ev.combo), 0.1, 0.22, false);
      if (ev.feverStart) this.feverStart(t + 0.05);
      return;
    }
    const perfect = ev.grade === 'perfect';
    const heavy = ev.kind === 'foot' || ev.kind === 'jump' || ev.kind === 'dash';
    const freq = comboFreq(ev.combo);

    // アタック。PERFECT は高く鋭く、GOOD は低くこもらせる
    this.burst(t, perfect ? 'highpass' : 'bandpass', perfect ? 5200 : 1800, perfect ? 0.045 : 0.035, perfect ? 0.55 : 0.32);
    // 胴鳴り。足とジャンプは重く
    if (heavy) this.thump(t, 150, 42, 0.24, perfect ? 1 : 0.7);
    else this.thump(t, 260, 90, 0.11, perfect ? 0.6 : 0.4);

    if (perfect) {
      this.bell(t, freq, 0.34, 0.5, true);
      this.bell(t + 0.05, freq * 2, 0.22, 0.22, true); // 1オクターブ上のきらめき
    } else {
      this.bell(t, freq / 2, 0.18, 0.55, false);
    }

    if (ev.kind === 'jump') this.sweep(t, 500, 3200, 0.2, 0.3);
    // ダッシュ区間をやり切った音
    if (ev.kind === 'dash') this.fanfare(t + 0.04);
    if (ev.kind === 'slide') {
      // なぞり切った音：駆け上がる3音
      this.sweep(t, 1200, 6000, 0.22, 0.22);
      this.bell(t + 0.06, freq * 1.5, 0.26, 0.3, true);
      this.bell(t + 0.12, freq * 2, 0.36, 0.3, true);
    }
    // フィーバー中は、さらに高いきらめきを足す
    if (ev.fever) this.bell(t + 0.03, freq * 3, 0.2, 0.18, true);
    if (ev.feverStart) this.feverStart(t + 0.05);
    else if (isMilestone(ev.combo)) this.fanfare(t + 0.08);
  }

  /** 音程のある鐘の音。基音に倍音を重ね、わずかにずらした音を足して厚みを出す */
  private bell(t0: number, freq: number, decay: number, level: number, bright: boolean): void {
    const partials: [number, number, OscillatorType][] = bright
      ? [
          [1, 1, 'triangle'],
          [1.004, 0.5, 'sine'],
          [2, 0.35, 'sine'],
          [3.01, 0.14, 'sine'],
        ]
      : [
          [1, 1, 'triangle'],
          [2, 0.12, 'sine'],
        ];
    for (const [ratio, gain, type] of partials) {
      const osc = this.ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq * ratio;
      // 高い倍音ほど早く消える
      this.shape(osc, t0, 0.003, decay / Math.sqrt(ratio), level * gain, true);
    }
  }

  /** 低い音が素早く落ちる「ドン」 */
  private thump(t0: number, from: number, to: number, decay: number, level: number): void {
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(from, t0);
    osc.frequency.exponentialRampToValueAtTime(to, t0 + decay * 0.6);
    this.shape(osc, t0, 0.002, decay, level, false);
  }

  /** ノイズの短い破裂 */
  private burst(t0: number, type: BiquadFilterType, freq: number, decay: number, level: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = 0.8;
    src.connect(filter);
    this.shape(src, t0, 0.001, decay, level, true, filter);
  }

  /** ノイズが駆け上がる「シュッ」 */
  private sweep(t0: number, from: number, to: number, decay: number, level: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.6;
    filter.frequency.setValueAtTime(from, t0);
    filter.frequency.exponentialRampToValueAtTime(to, t0 + decay);
    src.connect(filter);
    this.shape(src, t0, decay * 0.35, decay, level, true, filter);
  }

  /** コンボの区切り：ド・ミ・ソ・ドと駆け上がる */
  private fanfare(t0: number): void {
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => {
      this.bell(t0 + i * 0.07, f, i === 3 ? 0.7 : 0.3, 0.42, true);
    });
    this.sweep(t0, 2000, 9000, 0.4, 0.16);
  }

  /** フィーバーに入った音：駆け上がるノイズと、明るい和音 */
  private feverStart(t0: number): void {
    this.sweep(t0, 300, 8000, 0.5, 0.3);
    this.thump(t0 + 0.42, 180, 45, 0.3, 0.9);
    [1046.5, 1318.5, 1568, 2093, 2637].forEach((f, i) => {
      this.bell(t0 + 0.42 + i * 0.015, f, 0.9, 0.3, true);
    });
  }

  /** 長いコンボが切れた音：低く下がる */
  private comboBreak(t0: number): void {
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(330, t0);
    osc.frequency.exponentialRampToValueAtTime(165, t0 + 0.22);
    this.shape(osc, t0, 0.01, 0.28, 0.4, false);
  }

  /** 音量の山（素早く立ち上がり、指数的に消える）を付けて鳴らし、鳴り終わったら片づける */
  private shape(
    src: OscillatorNode | AudioBufferSourceNode,
    t0: number,
    attack: number,
    decay: number,
    level: number,
    withEcho: boolean,
    tail: AudioNode = src,
  ): void {
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0, t0);
    env.gain.linearRampToValueAtTime(level, t0 + attack);
    env.gain.exponentialRampToValueAtTime(0.001, t0 + attack + decay);
    tail.connect(env);
    env.connect(this.out);
    if (withEcho) env.connect(this.echo);
    src.start(t0);
    src.stop(t0 + attack + decay + 0.03);
    src.onended = () => {
      src.disconnect();
      if (tail !== src) tail.disconnect();
      env.disconnect();
    };
  }
}
