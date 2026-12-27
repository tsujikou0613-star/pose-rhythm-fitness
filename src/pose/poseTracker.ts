import type { AppConfig, Delegate } from '../config';
import { LANDMARK_COUNT, type Joint, type PoseFrame } from './landmarks';
import { createEngine, type EngineInit, type PoseEngine } from './poseEngine';
import { predictJoints } from './predict';
import { PoseSmoother } from './smoother';
import type { FromWorker, ToWorker } from './workerProtocol';

export interface TrackerStats {
  delegate: Delegate;
  /** 認識を実行している場所 */
  mode: 'worker' | 'main';
  /** 直近の認識1回にかかった時間(ms) */
  lastDetectMs: number;
  /** 認識時間の移動平均(ms) */
  avgDetectMs: number;
  /** 直近1秒の認識回数 */
  detectFps: number;
  /** 以下は起動からの累計（デバッグ表示の区間集計用） */
  detectCount: number;
  detectMsTotal: number;
  /** 撮影（の推定時刻）から認識結果を受け取るまでの時間(ms)の累計 */
  latencyMsTotal: number;
  /** ブラウザから実際の撮影時刻を取得できているか。false なら見積もりの値を使っている */
  captureTimeKnown: boolean;
  /** 体を検出できた認識の回数 */
  foundCount: number;
}

/** 認識の実行方法。submit は「認識中かどうか」を busy で示し、終わったら onResult を呼ぶ */
interface Backend {
  readonly delegate: Delegate;
  readonly mode: 'worker' | 'main';
  busy: boolean;
  submit(video: HTMLVideoElement, captureMs: number): void;
  onResult: (data: Float32Array | null, captureMs: number, detectMs: number) => void;
  dispose(): void;
}

const WORKER_INIT_TIMEOUT_MS = 30000;

function createWorkerBackend(init: EngineInit): Promise<Backend> {
  return new Promise<Backend>((resolve, reject) => {
    const worker = new Worker(new URL('./poseWorker.ts', import.meta.url), { type: 'module' });
    const post = (msg: ToWorker, transfer: Transferable[] = []) => worker.postMessage(msg, transfer);
    const pending = new Map<number, number>();
    let nextId = 1;
    let backend: Backend | null = null;

    const fail = (message: string) => {
      worker.terminate();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail('Worker の初期化がタイムアウトしました'), WORKER_INIT_TIMEOUT_MS);

    worker.onerror = (ev) => {
      clearTimeout(timer);
      if (backend) {
        console.error('姿勢認識 Worker でエラー', ev.message);
        backend.busy = false;
      } else {
        fail(ev.message || 'Worker を起動できません');
      }
    };

    worker.onmessage = (ev: MessageEvent<FromWorker>) => {
      const msg = ev.data;
      if (msg.type === 'error') {
        clearTimeout(timer);
        fail(msg.message);
      } else if (msg.type === 'ready') {
        clearTimeout(timer);
        const b: Backend = {
          delegate: msg.delegate,
          mode: 'worker',
          busy: false,
          onResult: () => {},
          dispose() {
            worker.terminate();
          },
          submit(video, captureMs) {
            b.busy = true;
            const id = nextId++;
            pending.set(id, captureMs);
            // フレームを取り出して Worker へ渡す（コピーではなく所有権の移動）
            createImageBitmap(video).then(
              (bitmap) => post({ type: 'frame', id, bitmap }, [bitmap]),
              () => {
                pending.delete(id);
                b.busy = false;
              },
            );
          },
        };
        backend = b;
        resolve(b);
      } else if (backend) {
        const captureMs = pending.get(msg.id);
        pending.delete(msg.id);
        backend.busy = false;
        if (captureMs !== undefined) backend.onResult(msg.data, captureMs, msg.detectMs);
      }
    };

    post({ type: 'init', init });
  });
}

function createMainBackend(engine: PoseEngine): Backend {
  const b: Backend = {
    delegate: engine.delegate,
    mode: 'main',
    busy: false,
    onResult: () => {},
    dispose() {
      engine.close();
    },
    submit(video, captureMs) {
      const t0 = performance.now();
      const data = engine.detect(video, t0);
      b.onResult(data, captureMs, performance.now() - t0);
    },
  };
  return b;
}

/**
 * 姿勢認識。認識は1回数十msかかる同期処理なので、Web Worker で実行して描画を止めない
 * （Worker が使えない環境ではメインスレッドで実行する）。
 * 描画ループから毎フレーム update() を呼び、次のすべてを満たすときだけ認識を始める。
 *  - 前の認識が終わっている
 *  - カメラの新しいフレームが届いている
 *  - 前回の開始から 1/maxDetectFps 秒以上たっている
 */
export class PoseTracker {
  readonly stats: TrackerStats;
  private latest: PoseFrame | null = null;
  private lastVideoTime = -1;
  private lastSubmitAt = -Infinity;
  private countWindowStart = 0;
  private countInWindow = 0;
  private attached = false;
  private disposed = false;
  private readonly smoother: PoseSmoother;

  private constructor(
    private readonly backend: Backend,
    private readonly cfg: AppConfig,
  ) {
    this.smoother = new PoseSmoother(cfg.smoothing);
    this.stats = {
      delegate: backend.delegate,
      mode: backend.mode,
      lastDetectMs: 0,
      avgDetectMs: 0,
      detectFps: 0,
      detectCount: 0,
      detectMsTotal: 0,
      latencyMsTotal: 0,
      captureTimeKnown: false,
      foundCount: 0,
    };
    backend.onResult = (data, captureMs, detectMs) => this.handleResult(data, captureMs, detectMs);
  }

  /** video を渡すと、新しいフレームが届くたびに自動で認識を始める（対応ブラウザのみ） */
  static async create(cfg: AppConfig, video?: HTMLVideoElement): Promise<PoseTracker> {
    const tracker = await PoseTracker.createBackend(cfg);
    if (video) tracker.attach(video);
    return tracker;
  }

  private static async createBackend(cfg: AppConfig): Promise<PoseTracker> {
    const base = new URL(import.meta.env.BASE_URL, location.href);
    const init: EngineInit = {
      wasmUrl: new URL(cfg.pose.wasmPath, base).href,
      modelUrl: new URL(cfg.pose.modelPath, base).href,
      delegate: cfg.pose.delegate,
      useModule: false,
      minPoseDetectionConfidence: cfg.pose.minPoseDetectionConfidence,
      minPosePresenceConfidence: cfg.pose.minPosePresenceConfidence,
      minTrackingConfidence: cfg.pose.minTrackingConfidence,
    };

    const canUseWorker =
      cfg.pose.useWorker &&
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof createImageBitmap !== 'undefined';

    if (canUseWorker) {
      try {
        return new PoseTracker(await createWorkerBackend({ ...init, useModule: true }), cfg);
      } catch (err) {
        console.warn('Worker での姿勢認識を開始できないため、メインスレッドで実行します', err);
      }
    }
    return new PoseTracker(createMainBackend(await createEngine(init)), cfg);
  }

  /** 認識を止めて資源を解放する（設定を変えて作り直すときに使う） */
  dispose(): void {
    this.disposed = true;
    this.backend.onResult = () => {};
    this.backend.dispose();
  }

  /**
   * 見失っていなければ最新の（平滑化済みの）姿勢を返す。
   * predict が true なら、撮影から今までの遅れのぶんだけ動きを先読みした位置にする。
   */
  getPose(nowMs: number, predict = true): PoseFrame | null {
    const f = this.latest;
    if (!f) return null;
    if (nowMs - f.timeMs > this.cfg.pose.lostAfterMs) return null;
    if (!predict) return f;
    const joints = predictJoints(f, nowMs, this.cfg.prediction);
    return joints === f.joints ? f : { ...f, joints };
  }

  /**
   * カメラの新しいフレームが届くたびに認識を始めるようにする。
   * 対応ブラウザでは実際の撮影時刻も取得でき、遅れを正確に測って予測に使える。
   */
  private attach(video: HTMLVideoElement): void {
    if (!('requestVideoFrameCallback' in video)) return;
    this.attached = true;
    const onFrame = (now: number, meta: VideoFrameCallbackMetadata) => {
      if (this.disposed) return;
      // 撮影時刻が取得でき、かつ妥当な範囲（今より前で、古すぎない）ならそれを使う
      const lag = meta.captureTime !== undefined ? now - meta.captureTime : NaN;
      const known = lag >= 0 && lag <= 500;
      this.stats.captureTimeKnown = known;
      this.trySubmit(video, now, known ? now - lag : now - this.cfg.prediction.cameraLatencyMs);
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  }

  /** 描画ループから毎フレーム呼ぶ。認識を始めたら true。フレーム通知を使える環境では何もしない */
  update(video: HTMLVideoElement, nowMs: number): boolean {
    if (this.attached) return false;
    if (video.currentTime === this.lastVideoTime) return false;
    this.lastVideoTime = video.currentTime;
    return this.trySubmit(video, nowMs, nowMs - this.cfg.prediction.cameraLatencyMs);
  }

  private trySubmit(video: HTMLVideoElement, nowMs: number, captureMs: number): boolean {
    if (this.backend.busy) return false;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return false;
    const minInterval = 1000 / this.cfg.pose.maxDetectFps;
    // 周期のゆらぎで1フレーム余計に待たないよう、少しだけ余裕を持たせる
    if (nowMs - this.lastSubmitAt < minInterval - 3) return false;
    this.lastSubmitAt = nowMs;
    this.backend.submit(video, captureMs);
    return true;
  }

  private handleResult(data: Float32Array | null, captureMs: number, detectMs: number): void {
    const nowMs = performance.now();
    const s = this.stats;
    s.lastDetectMs = detectMs;
    s.avgDetectMs = s.avgDetectMs === 0 ? detectMs : s.avgDetectMs * 0.9 + detectMs * 0.1;
    s.detectCount++;
    s.detectMsTotal += detectMs;
    s.latencyMsTotal += nowMs - captureMs;
    this.countInWindow++;
    if (nowMs - this.countWindowStart >= 1000) {
      s.detectFps = (this.countInWindow * 1000) / (nowMs - this.countWindowStart);
      this.countWindowStart = nowMs;
      this.countInWindow = 0;
    }

    if (!data) {
      // 見失ったら次に見つけたときに古い位置から滑らないようリセットする
      if (this.latest && captureMs - this.latest.timeMs > this.cfg.pose.lostAfterMs) {
        this.smoother.reset();
        this.latest = null;
      }
      return;
    }

    s.foundCount++;
    const raw: Joint[] = [];
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      raw.push({ x: data[i * 3]!, y: data[i * 3 + 1]!, v: data[i * 3 + 2]! });
    }
    // 平滑化と時刻は「フレームを取り出した時刻」を基準にする
    const joints = this.smoother.apply(raw, captureMs / 1000);
    this.latest = { joints, timeMs: captureMs, vel: this.smoother.velocity() };
  }
}
