import { slidePoint, type Target, type Vec } from './body';
import type { Dash, Note } from './chart';
import { LANDMARK_COUNT, LM, type Joint } from '../pose/landmarks';

// テスト用の合成ポーズ。腕を下ろして正面を向いて立っている人を作る。

export interface PoseOptions {
  /** 体の中心の x（正規化座標） */
  cx?: number;
  /** 鼻の y と、鼻から足首までの高さ（正規化座標） */
  top?: number;
  height?: number;
  aspect?: number;
  /** 両手を頭の上に上げる */
  handsUp?: boolean;
}

export function makePose(opts: PoseOptions = {}): Joint[] {
  const { cx = 0.5, top = 0.3, height = 0.5, aspect = 0.75, handsUp = false } = opts;
  const j: Joint[] = Array.from({ length: LANDMARK_COUNT }, () => ({ x: cx, y: top, v: 0.9 }));
  // 横方向の長さは「映像の高さ = 1」の単位で決め、正規化座標にするとき aspect で割る
  const set = (i: number, dx: number, dy: number) => {
    j[i] = { x: cx + (dx * height) / aspect, y: top + dy * height, v: 0.95 };
  };
  const sw = 0.12; // 肩幅の半分
  set(LM.NOSE, 0, 0);
  set(LM.LEFT_EAR, 0.04, 0);
  set(LM.RIGHT_EAR, -0.04, 0);
  set(LM.LEFT_SHOULDER, sw, 0.14);
  set(LM.RIGHT_SHOULDER, -sw, 0.14);
  if (handsUp) {
    set(LM.LEFT_ELBOW, sw + 0.02, -0.03);
    set(LM.RIGHT_ELBOW, -sw - 0.02, -0.03);
    set(LM.LEFT_WRIST, sw + 0.02, -0.2);
    set(LM.RIGHT_WRIST, -sw - 0.02, -0.2);
  } else {
    set(LM.LEFT_ELBOW, sw + 0.02, 0.31);
    set(LM.RIGHT_ELBOW, -sw - 0.02, 0.31);
    set(LM.LEFT_WRIST, sw + 0.03, 0.48);
    set(LM.RIGHT_WRIST, -sw - 0.03, 0.48);
  }
  set(LM.LEFT_HIP, 0.08, 0.5);
  set(LM.RIGHT_HIP, -0.08, 0.5);
  set(LM.LEFT_KNEE, 0.08, 0.75);
  set(LM.RIGHT_KNEE, -0.08, 0.75);
  set(LM.LEFT_ANKLE, 0.08, 1);
  set(LM.RIGHT_ANKLE, -0.08, 1);
  return j;
}

export function hide(j: Joint[], ...indices: number[]): Joint[] {
  const out = j.map((p) => ({ ...p }));
  for (const i of indices) out[i]!.v = 0.1;
  return out;
}

/**
 * 譜面どおりに動く人の姿勢。時刻 t の前後 reach 秒にあるノーツのターゲットへ手足を置く。
 * 右側のターゲットは右手・右足、左側は左手・左足で取る。skip が真を返したノーツは取らない。
 */
export function poseForNotes(
  notes: readonly Note[],
  targets: readonly Target[],
  t: number,
  reach = 0.12,
  skip: (index: number) => boolean = () => false,
  /** スワイプの道筋を決める中心。渡さなければ、始点と終点をまっすぐ結ぶ */
  origin?: Vec,
  /** ダッシュ区間。そのあいだは、1秒に stepsPerSec 歩の速さで足踏みする */
  dashes: readonly Dash[] = [],
  stepsPerSec = 4,
): Joint[] {
  const joints = makePose();
  const jumpTarget = targets.find((tg) => tg.move === 'jump');
  for (const d of dashes) {
    if (!jumpTarget || t < d.time || t > d.time + d.sec) continue;
    // 左右交互に、1歩の前半だけ足首を上げる
    const phase = (t - d.time) * stepsPerSec;
    if (phase % 1 < 0.5) {
      const ankle = Math.floor(phase) % 2 === 0 ? LM.LEFT_ANKLE : LM.RIGHT_ANKLE;
      joints[ankle] = { ...joints[ankle]!, y: joints[ankle]!.y - jumpTarget.footRadius * 2 };
    }
  }
  notes.forEach((n, i) => {
    if (skip(i)) return;
    const tg = targets[n.target];
    if (!tg) return;
    if (n.slideTo !== undefined && n.slideSec !== undefined) {
      // スワイプ：始点の側の手で、始点から終点へ一定の速さで動かす
      const to = targets[n.slideTo];
      if (!to || t < n.time - reach || t > n.time + n.slideSec + reach) return;
      const s = Math.max(0, Math.min(1, (t - n.time) / n.slideSec));
      const wrist = tg.side === 'left' ? LM.LEFT_WRIST : LM.RIGHT_WRIST;
      const p = origin ? slidePoint(tg, to, origin, s) : { x: tg.x + (to.x - tg.x) * s, y: tg.y + (to.y - tg.y) * s };
      joints[wrist] = { x: p.x, y: p.y, v: 0.9 };
      return;
    }
    if (Math.abs(n.time - t) > reach) return;
    if (tg.move === 'jump') {
      // 跳ぶ：両足首を、ジャンプとみなす高さの2倍だけ浮かせる
      for (const ankle of [LM.LEFT_ANKLE, LM.RIGHT_ANKLE]) {
        joints[ankle] = { ...joints[ankle]!, y: joints[ankle]!.y - tg.footRadius * 2 };
      }
      return;
    }
    const left = tg.side === 'left';
    const index = tg.kind === 'foot' ? (left ? LM.LEFT_ANKLE : LM.RIGHT_ANKLE) : left ? LM.LEFT_WRIST : LM.RIGHT_WRIST;
    joints[index] = { x: tg.x, y: tg.y, v: 0.9 };
  });
  return joints;
}
