import type { Delegate } from '../config';
import { LM, type PoseFrame } from '../pose/landmarks';
import type { PoseTracker } from '../pose/poseTracker';

// 自動計測。認識の設定（GPU/CPU、Worker/メインスレッド、カメラ解像度）を順に切り替え、
// それぞれの fps や認識時間を測って1つの表にまとめる。
// プレイヤーは全身を映したまま動いているだけでよく、終わってからスマホに近づいて結果を読む。

export interface BenchCase {
  label: string;
  delegate: Delegate;
  useWorker: boolean;
  width: number;
  height: number;
}

export interface BenchResult {
  label: string;
  /** 実際に動いた構成が要求と違った（GPU→CPU などに切り替わった）とき true */
  fellBack: boolean;
  failed: boolean;
  video: string;
  renderFps: number;
  detectFps: number;
  cameraFps: number | null;
  detectMs: number;
  latencyMs: number;
  foundPct: number;
}

export const BENCH_CASES: BenchCase[] = [
  { label: 'GPU/W 640', delegate: 'GPU', useWorker: true, width: 640, height: 480 },
  { label: 'GPU/M 640', delegate: 'GPU', useWorker: false, width: 640, height: 480 },
  { label: 'CPU/W 640', delegate: 'CPU', useWorker: true, width: 640, height: 480 },
  { label: 'GPU/W 320', delegate: 'GPU', useWorker: true, width: 320, height: 240 },
  { label: 'CPU/W 320', delegate: 'CPU', useWorker: true, width: 320, height: 240 },
];

/** 全身が映ってから計測を始めるまでの時間、切り替え直後に捨てる時間、1設定の計測時間 */
const READY_MS = 1500;
const WARMUP_MS = 2000;
const MEASURE_MS = 8000;
const ANKLE_VISIBILITY = 0.5;

interface Snapshot {
  at: number;
  frames: number;
  camera: number;
  detectCount: number;
  detectMsTotal: number;
  latencyMsTotal: number;
  foundCount: number;
}

type State = 'waiting' | 'switching' | 'warmup' | 'measuring' | 'done';

export class Benchmark {
  readonly results: BenchResult[] = [];
  private state: State = 'waiting';
  private index = -1;
  private stateSince = 0;
  private readySince = -1;
  private frames = 0;
  private snap: Snapshot | null = null;

  constructor(
    private readonly cases: BenchCase[],
    /** 指定の設定でカメラと認識を作り直す。失敗したら例外を投げる */
    private readonly switchTo: (c: BenchCase) => Promise<void>,
    /** 計測が終わったあと、通常の設定に戻す */
    private readonly restore: () => Promise<void>,
    private readonly camera: { count: number; supported: boolean },
    /** 全身が映るのを待たずに始める */
    private readonly startNow = false,
  ) {}

  get done(): boolean {
    return this.state === 'done';
  }

  /** 画面に大きく出す案内 */
  get message(): string {
    switch (this.state) {
      case 'waiting':
        return '性能を計測します\n全身を映してください';
      case 'done':
        return '計測完了\nスマホに近づいて\n画面を撮影してください';
      default: {
        if (this.index >= this.cases.length) return '計測の仕上げ中…';
        const perCase = WARMUP_MS + MEASURE_MS + 1500;
        const left = Math.ceil(((this.cases.length - this.index) * perCase) / 1000 / 5) * 5;
        return `計測中 ${this.index + 1}/${this.cases.length}\nそのまま動いていてください\n（あと約${left}秒）`;
      }
    }
  }

  /** 描画ループから毎フレーム呼ぶ。tracker は切り替え中は null */
  tick(nowMs: number, tracker: PoseTracker | null, pose: PoseFrame | null, video: HTMLVideoElement): void {
    this.frames++;
    switch (this.state) {
      case 'waiting': {
        if (this.startNow) {
          this.next();
          return;
        }
        const la = pose?.joints[LM.LEFT_ANKLE]?.v ?? 0;
        const ra = pose?.joints[LM.RIGHT_ANKLE]?.v ?? 0;
        if (la < ANKLE_VISIBILITY || ra < ANKLE_VISIBILITY) {
          this.readySince = -1;
        } else if (this.readySince < 0) {
          this.readySince = nowMs;
        } else if (nowMs - this.readySince >= READY_MS) {
          this.next();
        }
        return;
      }
      case 'warmup':
        if (tracker && nowMs - this.stateSince >= WARMUP_MS) {
          this.snap = this.snapshot(nowMs, tracker);
          this.state = 'measuring';
          this.stateSince = nowMs;
        }
        return;
      case 'measuring':
        if (tracker && this.snap && nowMs - this.stateSince >= MEASURE_MS) {
          this.record(this.snap, this.snapshot(nowMs, tracker), tracker, video);
          this.next();
        }
        return;
      default:
        return;
    }
  }

  private next(): void {
    this.index++;
    this.state = 'switching';
    const c = this.cases[this.index];
    if (!c) {
      this.restore()
        .catch((err: unknown) => console.error(err))
        .finally(() => {
          this.state = 'done';
        });
      return;
    }
    this.switchTo(c).then(
      () => {
        this.state = 'warmup';
        this.stateSince = performance.now();
      },
      (err: unknown) => {
        console.error(err);
        this.results.push({
          label: c.label,
          fellBack: false,
          failed: true,
          video: '',
          renderFps: 0,
          detectFps: 0,
          cameraFps: null,
          detectMs: 0,
          latencyMs: 0,
          foundPct: 0,
        });
        this.next();
      },
    );
  }

  private snapshot(nowMs: number, tracker: PoseTracker): Snapshot {
    const s = tracker.stats;
    return {
      at: nowMs,
      frames: this.frames,
      camera: this.camera.count,
      detectCount: s.detectCount,
      detectMsTotal: s.detectMsTotal,
      latencyMsTotal: s.latencyMsTotal,
      foundCount: s.foundCount,
    };
  }

  private record(a: Snapshot, b: Snapshot, tracker: PoseTracker, video: HTMLVideoElement): void {
    const c = this.cases[this.index]!;
    const sec = (b.at - a.at) / 1000;
    const detects = b.detectCount - a.detectCount;
    const per = (total: number) => (detects > 0 ? total / detects : 0);
    this.results.push({
      label: c.label,
      fellBack:
        tracker.stats.delegate !== c.delegate || (tracker.stats.mode === 'worker') !== c.useWorker,
      failed: false,
      video: `${video.videoWidth}x${video.videoHeight}`,
      renderFps: (b.frames - a.frames) / sec,
      detectFps: detects / sec,
      cameraFps: this.camera.supported ? (b.camera - a.camera) / sec : null,
      detectMs: per(b.detectMsTotal - a.detectMsTotal),
      latencyMs: per(b.latencyMsTotal - a.latencyMsTotal),
      foundPct: per(b.foundCount - a.foundCount) * 100,
    });
  }
}

/** 端末の GPU 名（取得できる場合のみ）。結果を読むときの参考情報 */
export function getGpuName(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return '不明';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return '不明';
  }
}
