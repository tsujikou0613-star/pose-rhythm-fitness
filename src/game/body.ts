import type { AppConfig } from '../config';
import { LM, type Joint } from '../pose/landmarks';

// 体格の計測とターゲットの配置。
//
// 座標は「映像に対する正規化座標」（x,y とも 0〜1、鏡像化前）で持つ。
// ただし映像は縦長なので x と y で 1 あたりの長さが違う。長さを測るときは
// x に縦横比（幅÷高さ）を掛けて「映像の高さを 1 とする単位」にそろえる。

export interface Vec {
  x: number;
  y: number;
}

/** キャリブレーションで測る体格。長さの単位は「映像の高さ = 1」 */
export interface BodyMeasure {
  shoulderWidth: number;
  armLength: number;
  legLength: number;
  /** 以下は正規化座標 */
  leftShoulder: Vec;
  rightShoulder: Vec;
  hipCenter: Vec;
  /** 足首の高さ（床の目安） */
  ankleY: number;
}

export type TargetKind = 'hand' | 'foot';

/**
 * そのターゲットを取るための動き。譜面を作るときの安全制約に使う。
 *  reach: 腕を伸ばす / squat: しゃがんで手を下げる / step: 横へ踏み出す / raise: 足を上げる
 */
export type TargetMove = 'reach' | 'squat' | 'step' | 'raise';

export interface Target {
  id: number;
  kind: TargetKind;
  move: TargetMove;
  /** 本人から見た左右。鏡像表示なので、画面上でも同じ側に出る */
  side: 'left' | 'right';
  /** 正規化座標での中心 */
  x: number;
  y: number;
  /** 手で取るときの判定円の半径（映像の高さ = 1） */
  handRadius: number;
  /** 足で取るときの判定円の半径。手より大きい */
  footRadius: number;
}

function dist(a: Joint, b: Joint, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

/** 関節点から体格を測る。腕と脚は関節ごとの長さの和なので、曲げていても測れる */
export function measureBody(j: readonly Joint[], aspect: number): BodyMeasure {
  const p = (i: number): Joint => j[i] ?? { x: 0, y: 0, v: 0 };
  const ls = p(LM.LEFT_SHOULDER);
  const rs = p(LM.RIGHT_SHOULDER);
  const lh = p(LM.LEFT_HIP);
  const rh = p(LM.RIGHT_HIP);
  const limb = (a: number, b: number, c: number) => dist(p(a), p(b), aspect) + dist(p(b), p(c), aspect);

  return {
    shoulderWidth: dist(ls, rs, aspect),
    armLength:
      (limb(LM.LEFT_SHOULDER, LM.LEFT_ELBOW, LM.LEFT_WRIST) +
        limb(LM.RIGHT_SHOULDER, LM.RIGHT_ELBOW, LM.RIGHT_WRIST)) /
      2,
    legLength:
      (limb(LM.LEFT_HIP, LM.LEFT_KNEE, LM.LEFT_ANKLE) + limb(LM.RIGHT_HIP, LM.RIGHT_KNEE, LM.RIGHT_ANKLE)) / 2,
    leftShoulder: { x: ls.x, y: ls.y },
    rightShoulder: { x: rs.x, y: rs.y },
    hipCenter: { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 },
    ankleY: (p(LM.LEFT_ANKLE).y + p(LM.RIGHT_ANKLE).y) / 2,
  };
}

/** 複数回の計測を平均する（キャリブレーション中のぶれを均す） */
export function averageBody(samples: readonly BodyMeasure[]): BodyMeasure {
  const n = samples.length;
  const mean = (f: (b: BodyMeasure) => number) => samples.reduce((s, b) => s + f(b), 0) / n;
  const vec = (f: (b: BodyMeasure) => Vec): Vec => ({ x: mean((b) => f(b).x), y: mean((b) => f(b).y) });
  return {
    shoulderWidth: mean((b) => b.shoulderWidth),
    armLength: mean((b) => b.armLength),
    legLength: mean((b) => b.legLength),
    leftShoulder: vec((b) => b.leftShoulder),
    rightShoulder: vec((b) => b.rightShoulder),
    hipCenter: vec((b) => b.hipCenter),
    ankleY: mean((b) => b.ankleY),
  };
}

/**
 * 体格と立ち位置からターゲットを配置する（画面座標では固定しない）。
 *  - 手（上段）：左右の肩を中心に、腕の届く円弧上へ（上寄り・斜め上・真横）
 *  - 手（下段）：ひざの少し上の高さ。立ったままでは届かないので、しゃがんで取る
 *  - 足（踏み出し）：左右の床近く。横へ一歩踏み出して取る
 *  - 足（上げる）：ひざ下の高さ。ももを上げて取る
 * 奥行きは判定できないので、前後方向の動きを使う配置はしない。
 * 番号は 右→左 の順で交互。
 *   0,1:上  2,3:斜め上  4,5:横  6,7:しゃがむ  8,9:踏み出す  10,11:足を上げる
 */
export function layoutTargets(body: BodyMeasure, aspect: number, cfg: AppConfig['targets']): Target[] {
  const targets: Target[] = [];
  const handRadius = body.shoulderWidth * cfg.handRadius;
  const footRadius = body.shoulderWidth * cfg.footRadius;
  // 鏡像化前の映像では、本人の左が x の大きい側になる
  const sides = [
    { side: 'right' as const, dir: -1, shoulder: body.rightShoulder },
    { side: 'left' as const, dir: 1, shoulder: body.leftShoulder },
  ];

  const reach = body.armLength * cfg.handReach;
  for (const deg of cfg.handAnglesDeg) {
    const rad = (deg * Math.PI) / 180;
    for (const s of sides) {
      targets.push({
        id: targets.length,
        kind: 'hand',
        move: 'reach',
        side: s.side,
        x: s.shoulder.x + (s.dir * reach * Math.sin(rad)) / aspect,
        y: s.shoulder.y - reach * Math.cos(rad),
        handRadius,
        footRadius,
      });
    }
  }

  for (const s of sides) {
    targets.push({
      id: targets.length,
      kind: 'hand',
      move: 'squat',
      side: s.side,
      x: s.shoulder.x + (s.dir * body.armLength * cfg.lowHandSide) / aspect,
      y: body.ankleY - body.legLength * cfg.lowHandHeight,
      handRadius,
      footRadius,
    });
  }

  for (const s of sides) {
    targets.push({
      id: targets.length,
      kind: 'foot',
      move: 'step',
      side: s.side,
      x: body.hipCenter.x + (s.dir * body.legLength * cfg.footSide) / aspect,
      y: body.ankleY - body.legLength * cfg.footLift,
      handRadius,
      footRadius,
    });
  }

  for (const s of sides) {
    targets.push({
      id: targets.length,
      kind: 'foot',
      move: 'raise',
      side: s.side,
      x: body.hipCenter.x + (s.dir * body.legLength * cfg.footRaiseSide) / aspect,
      y: body.ankleY - body.legLength * cfg.footRaiseHeight,
      handRadius,
      footRadius,
    });
  }
  return targets;
}

/** ターゲットが（判定円を含めて）映像の枠内に収まっているか。収まらない側を返す */
export function targetsOverflow(
  targets: readonly Target[],
  aspect: number,
  margin: number,
): { left: boolean; right: boolean; top: boolean; bottom: boolean; any: boolean } {
  const o = { left: false, right: false, top: false, bottom: false, any: false };
  for (const t of targets) {
    const rx = t.handRadius / aspect;
    if (t.x - rx < margin) o.left = true;
    if (t.x + rx > 1 - margin) o.right = true;
    if (t.y - t.handRadius < margin) o.top = true;
    if (t.y > 1 - margin) o.bottom = true;
  }
  o.any = o.left || o.right || o.top || o.bottom;
  return o;
}
