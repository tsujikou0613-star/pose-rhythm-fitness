// 調整値はすべてここに集約する。
// 一部は URL パラメータで上書きできる（README の「デバッグ」参照）。

export type Delegate = 'GPU' | 'CPU';
export type FitMode = 'contain' | 'cover';

export interface AppConfig {
  debug: boolean;
  /** デバッグ時に、設定を自動で切り替えて性能を計測する */
  benchmark: boolean;
  /** 全身が映るのを待たずに計測を始める（PC での動作確認用） */
  benchmarkNow: boolean;
  camera: {
    /** カメラに要求する解像度（横長基準）。縦持ちでは端末側で縦横が入れ替わる */
    width: number;
    height: number;
    frameRate: number;
  };
  pose: {
    modelPath: string;
    wasmPath: string;
    delegate: Delegate;
    /** 認識を Web Worker で実行する（描画を止めない）。false ならメインスレッド */
    useWorker: boolean;
    /** 姿勢認識の最大呼び出し頻度。描画ループ（rAF）とは独立に制限する */
    maxDetectFps: number;
    minPoseDetectionConfidence: number;
    minPosePresenceConfidence: number;
    minTrackingConfidence: number;
    /** この時間（ms）認識結果が更新されなければ「見失った」とみなす */
    lostAfterMs: number;
  };
  /** One Euro フィルタ。座標は映像に対する正規化値（0〜1） */
  smoothing: {
    /** 静止時のカットオフ周波数(Hz)。小さいほどぶれが減り、遅延が増える */
    minCutoff: number;
    /** 速度に応じてカットオフを上げる係数。大きいほど速い動きの遅延が減る */
    beta: number;
    dCutoff: number;
  };
  render: {
    /** 描画解像度の上限（devicePixelRatio の上限）。負荷を抑える */
    maxDpr: number;
    /** 映像座標を画面へ写す方法。contain は全体が収まり、cover は画面を埋める */
    fit: FitMode;
    /** 鏡像表示 */
    mirror: boolean;
    silhouetteAlpha: number;
    silhouetteColor: string;
    /** 体のパーツを描く最低信頼度 */
    limbVisibility: number;
    /** 手首・足首を発光させる最低信頼度 */
    glowVisibility: number;
    handGlowColor: string;
    footGlowColor: string;
    /** 発光の残像の長さ（認識フレーム数） */
    trailLength: number;
  };
}

function num(params: URLSearchParams, key: string, fallback: number): number {
  const raw = params.get(key);
  if (raw === null || raw === '') return fallback;
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export function loadConfig(search: string): AppConfig {
  const p = new URLSearchParams(search);
  const delegate: Delegate = p.get('delegate')?.toUpperCase() === 'CPU' ? 'CPU' : 'GPU';
  const fit: FitMode = p.get('fit') === 'cover' ? 'cover' : 'contain';
  const debugRaw = p.get('debug');

  return {
    debug: debugRaw !== null && debugRaw !== '0',
    benchmark: p.get('bench') === '1' || p.get('bench') === 'now',
    benchmarkNow: p.get('bench') === 'now',
    camera: {
      width: num(p, 'w', 640),
      height: num(p, 'h', 480),
      frameRate: 30,
    },
    pose: {
      modelPath: 'models/pose_landmarker_lite.task',
      wasmPath: 'mediapipe/wasm',
      delegate,
      useWorker: p.get('worker') !== '0',
      maxDetectFps: num(p, 'fps', 30),
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      lostAfterMs: 500,
    },
    smoothing: {
      minCutoff: 1.5,
      beta: 8,
      dCutoff: 1,
    },
    render: {
      maxDpr: num(p, 'dpr', 1.5),
      fit,
      mirror: true,
      silhouetteAlpha: 0.38,
      silhouetteColor: '#7f8cff',
      limbVisibility: 0.3,
      glowVisibility: 0.5,
      handGlowColor: '#4fd8ff',
      footGlowColor: '#ff5fd2',
      trailLength: 6,
    },
  };
}
