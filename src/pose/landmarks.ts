// MediaPipe Pose Landmarker の 33 関節点のうち、このアプリで使うもの。
// left/right は「本人から見た」左右。
export const LM = {
  NOSE: 0,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_FOOT_INDEX: 31,
  RIGHT_FOOT_INDEX: 32,
} as const;

export const LANDMARK_COUNT = 33;

/** 判定と発光に使う4点（両手首・両足首） */
export const TRACKED_POINTS = [
  { index: LM.LEFT_WRIST, label: '左手首', kind: 'hand' },
  { index: LM.RIGHT_WRIST, label: '右手首', kind: 'hand' },
  { index: LM.LEFT_ANKLE, label: '左足首', kind: 'foot' },
  { index: LM.RIGHT_ANKLE, label: '右足首', kind: 'foot' },
] as const;

/** 関節点。x,y は映像に対する正規化座標（0〜1、鏡像化前）、v は信頼度（0〜1） */
export interface Joint {
  x: number;
  y: number;
  v: number;
}

export interface PoseFrame {
  joints: Joint[];
  /** カメラがその映像を撮影した時刻の推定値（performance.now() と同じ基準のミリ秒） */
  timeMs: number;
  /** 各関節点の速度 [vx, vy]×33（正規化座標/秒）。動きの予測に使う */
  vel?: Float32Array;
}
