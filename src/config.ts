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
  /** カメラを使わず、合成した姿勢で動かす（カメラのない環境での動作確認用） */
  fakePose: boolean;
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
  calibration: {
    /** 条件を満たした状態をこの時間（ms）続けると完了 */
    holdMs: number;
    /** 条件を一瞬外しただけでやり直しにならないための猶予（ms） */
    graceMs: number;
    /** 両手首・両足首・頭に必要な信頼度 */
    minVisibility: number;
    /** 映像の端からこの割合より内側に、体とターゲットが収まっている必要がある */
    frameMargin: number;
    /** 体の高さ（頭〜足首）が映像の高さに占める最小の割合。これより小さいと「近づいて」 */
    minBodyHeight: number;
    /** 待機中にこの時間（ms）体を見失ったら、キャリブレーションからやり直す */
    lostResetMs: number;
  };
  gesture: {
    /** 両手を上げた状態をこの時間（ms）続けると成立 */
    holdMs: number;
    graceMs: number;
  };
  /** ターゲットの配置。長さは体格（腕・脚の長さ、肩幅）に対する比率 */
  targets: {
    /** 手のターゲットまでの距離（腕の長さ×この値、肩から） */
    handReach: number;
    /** 手のターゲットの方向。真上を0度として外側へ傾ける角度。左右対称に置く */
    handAnglesDeg: number[];
    /**
     * しゃがんで取る手のターゲット。立ったまま腕を下ろしても届かない低さに置く。
     * 高さは床から（脚の長さ×lowHandHeight）、横位置は肩から外側へ（腕の長さ×lowHandSide）。
     */
    lowHandHeight: number;
    lowHandSide: number;
    /** 横へ踏み出して取る足のターゲット。横位置（脚の長さ×この値、腰の中心から）と床からの高さ */
    footSide: number;
    footLift: number;
    /** 足を上げて取る足のターゲット（もも上げ）。横位置と床からの高さ（どちらも脚の長さ×この値） */
    footRaiseSide: number;
    footRaiseHeight: number;
    /** 判定円の半径（肩幅×この値）。足は手より大きくする */
    handRadius: number;
    footRadius: number;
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
    fakePose: p.get('fake') === '1',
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
    calibration: {
      holdMs: 2500,
      graceMs: 300,
      minVisibility: 0.5,
      frameMargin: 0.02,
      minBodyHeight: 0.3,
      lostResetMs: 3000,
    },
    gesture: {
      holdMs: 700,
      graceMs: 200,
    },
    targets: {
      handReach: 0.9,
      handAnglesDeg: [8, 50, 92],
      lowHandHeight: 0.6,
      lowHandSide: 0.65,
      footSide: 0.75,
      footLift: 0.08,
      footRaiseSide: 0.2,
      footRaiseHeight: 0.45,
      handRadius: 0.4,
      footRadius: 0.65,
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
