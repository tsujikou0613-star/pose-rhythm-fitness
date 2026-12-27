import type { Joint, PoseFrame } from './landmarks';

// 動きの予測。
// 画面に出る姿勢は、カメラの取り込みと認識にかかった時間だけ「過去の体」になっている。
// 手足の速度から、その時間ぶん先の位置を計算して、体感の遅れを打ち消す。

export interface PredictParams {
  /** 予測の強さ。0 で予測なし、1 で遅れを全部打ち消す。大きいほど急停止時の行きすぎが増える */
  gain: number;
  /** 先読みする時間の上限(ms)。認識が詰まったときに飛びすぎないようにする */
  maxLeadMs: number;
  /** これより信頼度の低い関節点は予測しない（位置が怪しいものを伸ばすと暴れる） */
  minVisibility: number;
}

/** frame.timeMs（撮影時刻の推定）から nowMs まで、各関節点を速度の向きに進める */
export function predictJoints(frame: PoseFrame, nowMs: number, p: PredictParams): Joint[] {
  const vel = frame.vel;
  if (!vel || p.gain <= 0) return frame.joints;
  const leadSec = (Math.max(0, Math.min(nowMs - frame.timeMs, p.maxLeadMs)) * p.gain) / 1000;
  if (leadSec === 0) return frame.joints;
  return frame.joints.map((j, i) => {
    if (j.v < p.minVisibility) return j;
    return { x: j.x + (vel[i * 2] ?? 0) * leadSec, y: j.y + (vel[i * 2 + 1] ?? 0) * leadSec, v: j.v };
  });
}
