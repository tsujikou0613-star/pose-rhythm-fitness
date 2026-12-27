import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { AppConfig, Delegate } from '../config';
import type { Joint, PoseFrame } from './landmarks';
import { PoseSmoother } from './smoother';

export interface TrackerStats {
  delegate: Delegate;
  /** 直近の認識1回にかかった時間(ms) */
  lastDetectMs: number;
  /** 認識時間の移動平均(ms) */
  avgDetectMs: number;
  /** 直近1秒の認識回数 */
  detectFps: number;
  /** 以下は起動からの累計（デバッグ表示の区間集計用） */
  detectCount: number;
  detectMsTotal: number;
  /** 体を検出できた認識の回数 */
  foundCount: number;
}

/**
 * 初回の認識はシェーダーの準備などで数秒かかることがある。
 * 開始前の「準備中」のうちに空の画像で1回実行して済ませておく。
 */
function warmUp(landmarker: PoseLandmarker): void {
  const blank = document.createElement('canvas');
  blank.width = blank.height = 256;
  blank.getContext('2d')?.fillRect(0, 0, 256, 256);
  landmarker.detectForVideo(blank, 1);
}

/**
 * 姿勢認識。detectForVideo は同期処理でメインスレッドを止めるため、
 * 描画ループから毎フレーム update() を呼び、次の両方を満たすときだけ認識する。
 *  - カメラの新しいフレームが届いている
 *  - 前回の認識から 1/maxDetectFps 秒以上たっている
 */
export class PoseTracker {
  readonly stats: TrackerStats;
  private latest: PoseFrame | null = null;
  private lastVideoTime = -1;
  private lastDetectAt = -Infinity;
  private lastTimestamp = 1;
  private countWindowStart = 0;
  private countInWindow = 0;
  private readonly smoother: PoseSmoother;

  private constructor(
    private readonly landmarker: PoseLandmarker,
    private readonly cfg: AppConfig,
    delegate: Delegate,
  ) {
    this.smoother = new PoseSmoother(cfg.smoothing);
    this.stats = {
      delegate,
      lastDetectMs: 0,
      avgDetectMs: 0,
      detectFps: 0,
      detectCount: 0,
      detectMsTotal: 0,
      foundCount: 0,
    };
  }

  static async create(cfg: AppConfig): Promise<PoseTracker> {
    const base = import.meta.env.BASE_URL;
    // wasm とモデルはリポジトリ同梱のものを同一オリジンから読む（外部CDNに依存しない）
    const fileset = await FilesetResolver.forVisionTasks(base + cfg.pose.wasmPath);

    const make = (delegate: Delegate) =>
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: base + cfg.pose.modelPath, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: cfg.pose.minPoseDetectionConfidence,
        minPosePresenceConfidence: cfg.pose.minPosePresenceConfidence,
        minTrackingConfidence: cfg.pose.minTrackingConfidence,
        outputSegmentationMasks: false,
      });

    let landmarker: PoseLandmarker;
    let delegate = cfg.pose.delegate;
    try {
      landmarker = await make(delegate);
      warmUp(landmarker);
    } catch (err) {
      if (delegate !== 'GPU') throw err;
      console.warn('GPU での初期化に失敗したため CPU に切り替えます', err);
      delegate = 'CPU';
      landmarker = await make(delegate);
      warmUp(landmarker);
    }
    return new PoseTracker(landmarker, cfg, delegate);
  }

  /** 見失っていなければ最新の（平滑化済みの）姿勢を返す */
  getPose(nowMs: number): PoseFrame | null {
    if (!this.latest) return null;
    if (nowMs - this.latest.timeMs > this.cfg.pose.lostAfterMs) return null;
    return this.latest;
  }

  /** 描画ループから毎フレーム呼ぶ。認識を実行したら true */
  update(video: HTMLVideoElement, nowMs: number): boolean {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return false;
    if (video.currentTime === this.lastVideoTime) return false;
    const minInterval = 1000 / this.cfg.pose.maxDetectFps;
    // rAF の周期ゆらぎで1フレーム余計に待たないよう、少しだけ余裕を持たせる
    if (nowMs - this.lastDetectAt < minInterval - 3) return false;

    this.lastVideoTime = video.currentTime;
    this.lastDetectAt = nowMs;

    // タイムスタンプは単調増加でなければならない
    const ts = Math.max(nowMs, this.lastTimestamp + 1);
    this.lastTimestamp = ts;

    const t0 = performance.now();
    const result = this.landmarker.detectForVideo(video, ts);
    const elapsed = performance.now() - t0;

    this.stats.lastDetectMs = elapsed;
    this.stats.avgDetectMs =
      this.stats.avgDetectMs === 0 ? elapsed : this.stats.avgDetectMs * 0.9 + elapsed * 0.1;
    this.stats.detectCount++;
    this.stats.detectMsTotal += elapsed;
    this.countInWindow++;
    if (nowMs - this.countWindowStart >= 1000) {
      this.stats.detectFps = (this.countInWindow * 1000) / (nowMs - this.countWindowStart);
      this.countWindowStart = nowMs;
      this.countInWindow = 0;
    }

    const landmarks = result.landmarks[0];
    if (!landmarks || landmarks.length === 0) {
      // 見失ったら次に見つけたときに古い位置から滑らないようリセットする
      if (this.latest && nowMs - this.latest.timeMs > this.cfg.pose.lostAfterMs) {
        this.smoother.reset();
        this.latest = null;
      }
      return true;
    }

    this.stats.foundCount++;
    const raw: Joint[] = landmarks.map((lm) => ({ x: lm.x, y: lm.y, v: lm.visibility ?? 0 }));
    this.latest = { joints: this.smoother.apply(raw, nowMs / 1000), timeMs: nowMs };
    return true;
  }
}
