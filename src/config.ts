// 調整値はすべてここに集約する。
// 一部は URL パラメータで上書きできる（README の「デバッグ」参照）。

import type { DifficultyId, SafetyRules } from './game/chart';
import type { FeverConfig } from './game/fever';
import type { JudgeConfig } from './game/judge';
import type { ScoreConfig } from './game/score';

export type Delegate = 'GPU' | 'CPU';
export type FitMode = 'contain' | 'cover';

/**
 * 体の動きへの追従の速さ。速くするほど遅れは減るが、手足の震えや急停止時の行きすぎが増える。
 *  smooth: 予測なし・強めの平滑化 / standard: 中間 / fast: 遅れをほぼ全部打ち消す
 */
export type TrackingPreset = 'smooth' | 'standard' | 'fast';

export const TRACKING_PRESETS: Record<TrackingPreset, { label: string; gain: number; minCutoff: number }> = {
  smooth: { label: 'なめらか', gain: 0, minCutoff: 1.5 },
  standard: { label: '標準', gain: 0.7, minCutoff: 2.5 },
  fast: { label: '速い', gain: 1, minCutoff: 4 },
};

export function isTrackingPreset(v: unknown): v is TrackingPreset {
  return typeof v === 'string' && v in TRACKING_PRESETS;
}

/** 追従の速さを設定に反映する（認識を作る前に呼ぶ） */
export function applyTrackingPreset(cfg: AppConfig, preset: TrackingPreset): void {
  const p = TRACKING_PRESETS[preset];
  cfg.tracking = preset;
  cfg.prediction.gain = p.gain;
  cfg.smoothing.minCutoff = p.minCutoff;
}

export interface AppConfig {
  debug: boolean;
  /** デバッグ時に、設定を自動で切り替えて性能を計測する */
  benchmark: boolean;
  /** 全身が映るのを待たずに計測を始める（PC での動作確認用） */
  benchmarkNow: boolean;
  /** カメラを使わず、合成した姿勢で動かす（カメラのない環境での動作確認用） */
  fakePose: boolean;
  /** 合成した姿勢で、手をかざす操作も試す（?fake=menu で難しさと次の曲、?fake=measure で体格の測り直し） */
  fakeMenu: 'menu' | 'measure' | null;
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
    /** 速度の推定に使うローパスのカットオフ(Hz) */
    velocityCutoffHz: number;
  };
  tracking: TrackingPreset;
  /** 動きの予測（撮影から表示までの遅れを、手足の速度から先読みして打ち消す） */
  prediction: {
    /** 予測の強さ。0 で予測なし、1 で遅れを全部打ち消す */
    gain: number;
    /** 先読みする時間の上限(ms) */
    maxLeadMs: number;
    /** 撮影時刻を取得できない環境で使う、カメラの遅れの見積もり(ms) */
    cameraLatencyMs: number;
    /** これより信頼度の低い関節点は予測しない */
    minVisibility: number;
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
     * しゃがんで取る手のターゲット。体の中心の真下、床から（脚の長さ×この値）の高さに1つ置く。
     * 足元（左右の踏み出しターゲットの間）まで下げる。足では取れない。
     */
    lowHandHeight: number;
    /** 横へ踏み出して取る足のターゲット。横位置（脚の長さ×この値、腰の中心から）と床からの高さ */
    footSide: number;
    footLift: number;
    /**
     * 横へ蹴り上げて取る足のターゲット。股関節を中心に、真下から外側へ footRaiseDeg 度、
     * 距離は（脚の長さ×footRaiseReach）。足の判定円が大きいので、実際にはこれより低い蹴りでも届く
     */
    footRaiseDeg: number;
    footRaiseReach: number;
    /** 両足首が床からこの高さ（脚の長さ×この値）以上浮いたら、ジャンプとみなす */
    jumpRise: number;
    /** 判定円の半径（肩幅×この値）。足は手より大きくする */
    handRadius: number;
    footRadius: number;
  };
  judge: JudgeConfig;
  score: ScoreConfig;
  fever: FeverConfig;
  /** ダッシュ区間（その場の足踏み） */
  dash: {
    /** 足首が床からこの高さ（脚の長さ×この値）以上浮いたら、1歩と数える */
    stepRise: number;
    /** 1秒あたりこの歩数で PERFECT（区間の長さ×この値が目標の歩数）。その半分で GOOD */
    stepsPerSec: number;
    /** 1歩の点数。目標の歩数までしか入らない */
    stepPoints: number;
    /** 1歩でたまるフィーバーのゲージ（PERFECT を 1 として） */
    feverGain: number;
  };
  /** 手をかざして押すボタン（離れたままの操作） */
  menu: {
    holdMs: number;
    repeatMs: number;
    graceMs: number;
    /** ボタンの半径（手の判定円×この値） */
    radius: number;
  };
  /** 運動量をメートルに直すときに使う身長（m）。目安 */
  bodyHeightM: number;
  /** ノーツが中心からターゲットまで移動する時間（秒）。小さいほど速い */
  noteApproachSec: number;
  /** ノーツを取ったときの効果音の音量（0〜1）。0 で鳴らさない */
  hitSoundVolume: number;
  chart: {
    difficulty: DifficultyId;
    /** 跳ぶノーツを使うか */
    jump: boolean;
    /** 曲の最初と最後の、ノーツを置かない時間（秒） */
    leadInSec: number;
    tailSec: number;
    safety: SafetyRules;
  };
  /** 内蔵ビートのテンポ */
  bpm: number;
  /**
   * 判定タイミングの補正（ms）。正にすると、遅れて動いても合うようになる。
   * スピーカーの音の遅れ（Bluetooth など）や、動き出しの癖を吸収する
   */
  judgeOffsetMs: number;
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
    fakePose: ['1', 'menu', 'measure'].includes(p.get('fake') ?? ''),
    fakeMenu: p.get('fake') === 'menu' ? 'menu' : p.get('fake') === 'measure' ? 'measure' : null,
    camera: {
      width: num(p, 'w', 640),
      height: num(p, 'h', 480),
      // 対応していればフレームの間隔が半分になり、遅れが減る。非対応なら 30fps で動く
      frameRate: 60,
    },
    pose: {
      modelPath: 'models/pose_landmarker_lite.task',
      wasmPath: 'mediapipe/wasm',
      delegate,
      useWorker: p.get('worker') !== '0',
      maxDetectFps: num(p, 'fps', 60),
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      lostAfterMs: 500,
    },
    smoothing: {
      minCutoff: TRACKING_PRESETS.standard.minCutoff,
      beta: 8,
      dCutoff: 1,
      velocityCutoffHz: 5,
    },
    tracking: 'standard',
    prediction: {
      gain: TRACKING_PRESETS.standard.gain,
      maxLeadMs: 180,
      cameraLatencyMs: 60,
      minVisibility: 0.3,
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
      handAnglesDeg: [8, 92],
      lowHandHeight: 0.14,
      footSide: 0.6,
      footLift: 0.08,
      footRaiseDeg: 55,
      footRaiseReach: 0.95,
      jumpRise: 0.06,
      handRadius: 0.4,
      footRadius: 0.65,
    },
    judge: {
      windowSec: 0.25,
      perfectSec: 0.11,
      minVisibility: 0.4,
      maxSegmentSec: 0.25,
    },
    score: {
      perfectPoints: 100,
      goodPoints: 50,
      comboForMaxBonus: 40,
      maxComboBonus: 2,
    },
    dash: {
      stepRise: 0.04,
      stepsPerSec: 2.5,
      stepPoints: 30,
      feverGain: 0.25,
    },
    fever: {
      hitsToFill: 20,
      goodGain: 0.5,
      missLoss: 1,
      durationSec: 8,
      multiplier: 2,
    },
    menu: {
      holdMs: 900,
      repeatMs: 1300,
      graceMs: 200,
      radius: 1.2,
    },
    bodyHeightM: 1.65,
    noteApproachSec: 1.3,
    hitSoundVolume: 0.45,
    chart: {
      difficulty: 'normal',
      jump: true,
      leadInSec: 4,
      tailSec: 2,
      safety: {
        footSwitchSec: 0.9,
        footRepeatSec: 0.45,
        afterKickSec: 0.9,
        jumpAfterLowerSec: 0.9,
        jumpRepeatSec: 0.45,
        afterJumpSec: 0.9,
        squatRepeatSec: 1.0,
        afterSquatSec: 0.7,
        squatAfterFootSec: 0.7,
        reachAfterSquatSec: 0.45,
        minGapSec: 0.26,
        dashGapSec: 0.7,
        dashRepeatSec: 16,
      },
    },
    bpm: 120,
    judgeOffsetMs: 0,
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
