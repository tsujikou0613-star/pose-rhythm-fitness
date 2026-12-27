import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Delegate } from '../config';
import { LANDMARK_COUNT } from './landmarks';

// MediaPipe Pose Landmarker の生成と呼び出し。
// メインスレッドと Web Worker の両方から使うので、DOM には依存しない書き方にしている。

export interface EngineInit {
  /** wasm を置いたディレクトリとモデルファイルの絶対URL */
  wasmUrl: string;
  modelUrl: string;
  delegate: Delegate;
  /** wasm を ES モジュールとして読むか（モジュール Worker の中では必須） */
  useModule: boolean;
  minPoseDetectionConfidence: number;
  minPosePresenceConfidence: number;
  minTrackingConfidence: number;
}

export interface PoseEngine {
  delegate: Delegate;
  /** 1人分の関節点を [x, y, 信頼度] × 33 の配列で返す。検出できなければ null */
  detect(source: TexImageSource, timestampMs: number): Float32Array | null;
  close(): void;
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export async function createEngine(init: EngineInit): Promise<PoseEngine> {
  // wasm とモデルはリポジトリ同梱のものを同一オリジンから読む（外部CDNに依存しない）
  const fileset = await FilesetResolver.forVisionTasks(init.wasmUrl, init.useModule);

  const make = (delegate: Delegate) =>
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: init.modelUrl, delegate },
      canvas: makeCanvas(1, 1),
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: init.minPoseDetectionConfidence,
      minPosePresenceConfidence: init.minPosePresenceConfidence,
      minTrackingConfidence: init.minTrackingConfidence,
      outputSegmentationMasks: false,
    });

  // 初回の認識はシェーダーの準備などで数秒かかることがある。
  // 開始前の「準備中」のうちに空の画像で1回実行して済ませておく。
  const warmUp = (lm: PoseLandmarker) => {
    const blank = makeCanvas(256, 256);
    (blank.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null)
      ?.fillRect(0, 0, 256, 256);
    lm.detectForVideo(blank, 1);
  };

  let delegate = init.delegate;
  let landmarker: PoseLandmarker;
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

  // タイムスタンプは単調増加でなければならない
  let lastTs = 1;
  return {
    delegate,
    detect(source, timestampMs) {
      lastTs = Math.max(timestampMs, lastTs + 1);
      const lms = landmarker.detectForVideo(source, lastTs).landmarks[0];
      if (!lms || lms.length < LANDMARK_COUNT) return null;
      const out = new Float32Array(LANDMARK_COUNT * 3);
      for (let i = 0; i < LANDMARK_COUNT; i++) {
        const lm = lms[i]!;
        out[i * 3] = lm.x;
        out[i * 3 + 1] = lm.y;
        out[i * 3 + 2] = lm.visibility ?? 0;
      }
      return out;
    },
    close() {
      landmarker.close();
    },
  };
}
