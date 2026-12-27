/**
 * 実数の信号の振幅スペクトルを求める（基数2の FFT）。
 * re は長さが2のべき乗の配列で、中身は書き換わる。結果は mag（長さ n/2）に入る。
 */
export class Fft {
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly rev: Uint32Array;
  private readonly im: Float32Array;

  constructor(readonly size: number) {
    if (size & (size - 1)) throw new Error('FFT の長さは2のべき乗にする');
    this.cos = new Float32Array(size / 2);
    this.sin = new Float32Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.im = new Float32Array(size);
  }

  magnitudes(re: Float32Array, mag: Float32Array): void {
    const n = this.size;
    const { im, rev, cos, sin } = this;
    im.fill(0);
    for (let i = 0; i < n; i++) {
      const j = rev[i]!;
      if (j > i) {
        const t = re[i]!;
        re[i] = re[j]!;
        re[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < half; k++) {
          const c = cos[k * step]!;
          const s = sin[k * step]!;
          const a = i + k;
          const b = a + half;
          const tr = re[b]! * c + im[b]! * s;
          const ti = im[b]! * c - re[b]! * s;
          re[b] = re[a]! - tr;
          im[b] = im[a]! - ti;
          re[a] = re[a]! + tr;
          im[a] = im[a]! + ti;
        }
      }
    }
    for (let i = 0; i < n / 2; i++) mag[i] = Math.hypot(re[i]!, im[i]!);
  }
}
