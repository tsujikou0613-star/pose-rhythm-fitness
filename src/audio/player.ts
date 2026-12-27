// 曲の再生と時刻合わせ。
//
// ゲーム内の「曲の時刻」はすべて AudioContext.currentTime を基準にする。
// 画面の時計（performance.now）は音の時計と少しずつずれるので、判定や描画に直接は使わない。
// ただし、カメラの撮影時刻は performance.now で得られるため、
// 2つの時計の対応を毎フレーム測っておき、撮影時刻を曲の時刻に換算できるようにする。

export class TrackPlayer {
  private source: AudioBufferSourceNode | null = null;
  private startAt = 0;
  private durationSec = 0;
  /** (AudioContext の時刻) − (performance.now の秒) の推定値 */
  private clockOffset: number | null = null;
  private readonly gain: GainNode;

  constructor(readonly ctx: AudioContext) {
    this.gain = ctx.createGain();
    this.gain.connect(ctx.destination);
  }

  /** delaySec 秒後に曲の先頭から再生を始める */
  start(buffer: AudioBuffer, delaySec: number): void {
    this.stop();
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain);
    this.gain.gain.setValueAtTime(1, this.ctx.currentTime);
    this.startAt = this.ctx.currentTime + delaySec;
    this.durationSec = buffer.duration;
    src.start(this.startAt);
    this.source = src;
  }

  stop(): void {
    if (!this.source) return;
    try {
      this.source.stop();
    } catch {
      // すでに止まっている
    }
    this.source.disconnect();
    this.source = null;
  }

  /** 音量を sec 秒かけて下げてから止める */
  fadeOut(sec: number): void {
    const src = this.source;
    if (!src) return;
    const t = this.ctx.currentTime;
    this.gain.gain.setValueAtTime(1, t);
    this.gain.gain.linearRampToValueAtTime(0, t + sec);
    this.source = null;
    try {
      src.stop(t + sec + 0.05);
    } catch {
      // すでに止まっている
    }
    src.onended = () => src.disconnect();
  }

  get playing(): boolean {
    return this.source !== null;
  }

  get duration(): number {
    return this.durationSec;
  }

  /** スピーカーから音が出るまでの遅れ（秒）。ブラウザが教えてくれる範囲で */
  private outputDelay(): number {
    const c = this.ctx as AudioContext & { outputLatency?: number };
    const v = c.outputLatency || c.baseLatency || 0;
    return Number.isFinite(v) ? Math.min(v, 0.5) : 0;
  }

  /**
   * 毎フレーム呼ぶ。2つの時計の対応を測り直す。
   * currentTime は細かい段差で進むので、差の最大値（＝段差が進んだ直後の値）を採用し、
   * 時計のずれに追従できるよう、ごくゆっくり下げていく。
   */
  sync(perfNowMs: number): void {
    const off = this.ctx.currentTime - perfNowMs / 1000;
    if (this.clockOffset === null || off > this.clockOffset || this.clockOffset - off > 0.1) {
      this.clockOffset = off;
    } else {
      this.clockOffset -= 0.00002;
    }
  }

  /** いま耳に聞こえている音の、曲の時刻（秒）。再生開始前は負 */
  songTime(perfNowMs: number): number {
    return this.songTimeAt(perfNowMs);
  }

  /** performance.now の時刻（ms）を、そのとき聞こえていた曲の時刻（秒）に換算する */
  songTimeAt(perfMs: number): number {
    if (this.clockOffset === null) this.sync(perfMs);
    return perfMs / 1000 + (this.clockOffset ?? 0) - this.startAt - this.outputDelay();
  }
}
