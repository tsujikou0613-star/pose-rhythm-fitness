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
  leftHip: Vec;
  rightHip: Vec;
  hipCenter: Vec;
  /** 足首の高さ（床の目安） */
  ankleY: number;
}

export type TargetKind = 'hand' | 'foot';

/**
 * そのターゲットを取るための動き。譜面を作るときの安全制約に使う。
 *  reach: 腕を伸ばす / squat: しゃがんで手を下げる / step: 横へ踏み出す / raise: 横へ蹴り上げる
 *  jump: その場で跳ぶ（位置ではなく、両足が床から浮いたかで判定する特別なターゲット）
 *  kick: 腰の高さまで足を上げて蹴る（横長の帯に足首が入ったかで判定する特別なターゲット。向きは問わない）
 */
export type TargetMove = 'reach' | 'squat' | 'step' | 'raise' | 'jump' | 'kick';

export interface Target {
  id: number;
  kind: TargetKind;
  move: TargetMove;
  /** 本人から見た左右。鏡像表示なので、画面上でも同じ側に出る。center は体の真下 */
  side: 'left' | 'right' | 'center';
  /** 正規化座標での中心。jump では足元の床の位置（演出を出す場所） */
  x: number;
  y: number;
  /** 手で取るときの判定円の半径（映像の高さ = 1） */
  handRadius: number;
  /**
   * 足で取るときの判定円の半径。手より大きい。0 なら足では取れない。
   * jump では意味が違い、「両足首が床からこの高さ以上浮いたらジャンプ」とみなす高さ
   */
  footRadius: number;
  /**
   * 円ではなく長方形で判定するターゲット（蹴り）の、幅と高さの半分（映像の高さ = 1）。
   * 足首がこの中に入るか、通り抜ければ取れる
   */
  rect?: { halfW: number; halfH: number };
  /** このターゲットだけの許容幅（±秒）。なければ全体の設定を使う */
  windowSec?: number;
  perfectSec?: number;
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
    leftHip: { x: lh.x, y: lh.y },
    rightHip: { x: rh.x, y: rh.y },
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
    leftHip: vec((b) => b.leftHip),
    rightHip: vec((b) => b.rightHip),
    hipCenter: vec((b) => b.hipCenter),
    ankleY: mean((b) => b.ankleY),
  };
}

/**
 * ターゲット番号ごとの「取るための動き」と左右。layoutTargets が返す並びと同じ。
 * 譜面は体格に依存しないので、キャリブレーション前でもこの表だけで作れる。
 */
export const TARGET_TABLE: readonly { move: TargetMove; side: Target['side'] }[] = [
  { move: 'reach', side: 'right' },
  { move: 'reach', side: 'left' },
  { move: 'reach', side: 'right' },
  { move: 'reach', side: 'left' },
  { move: 'raise', side: 'right' },
  { move: 'raise', side: 'left' },
  { move: 'step', side: 'right' },
  { move: 'step', side: 'left' },
  { move: 'squat', side: 'center' },
  { move: 'jump', side: 'center' },
  { move: 'kick', side: 'center' },
];

/** ノーツが流れ出す中心（胴体の中心）。正規化座標 */
export function noteOrigin(body: BodyMeasure): Vec {
  return {
    x: (body.leftShoulder.x + body.rightShoulder.x + 2 * body.hipCenter.x) / 4,
    y: (body.leftShoulder.y + body.rightShoulder.y + 2 * body.hipCenter.y) / 4,
  };
}

/**
 * スワイプ（ターゲットからターゲットへ手を動かすロングノーツ）の道筋上の点。k が 0 で始点、1 で終点。
 * 腕は弧を描くので、体の中心（origin）から遠ざかる向きにふくらむ曲線にする。
 * 描画と判定で同じ道筋を使うため、ここで決める。座標は正規化座標。
 */
/** 道筋のふくらみ。腕を伸ばして弧を描く動きと、まっすぐ動かす動きの中間を通る大きさにしている */
const SLIDE_BULGE = 0.3;

export function slidePoint(from: Vec, to: Vec, origin: Vec, k: number): Vec {
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;
  const cx = mx + (mx - origin.x) * SLIDE_BULGE;
  const cy = my + (my - origin.y) * SLIDE_BULGE;
  const u = 1 - k;
  return {
    x: u * u * from.x + 2 * u * k * cx + k * k * to.x,
    y: u * u * from.y + 2 * u * k * cy + k * k * to.y,
  };
}

/**
 * 体格と立ち位置からターゲットを配置する（画面座標では固定しない）。
 * ノーツは胴体の中心から放射状に流れるので、中心から見た方向が重ならないように広げて置く。
 *  - 手（上段）：左右の肩を中心に、腕の届く円弧上へ（上寄り・真横）
 *  - 手（下段）：体の真下の足元、左右の踏み出しターゲットの間に1つ。しゃがんで手で取る。
 *    立っているだけの足首が入る位置なので、ここだけは足では取れない（足の判定円が 0）
 *  - 足（蹴り上げ）：股関節を中心に、脚の届く円弧上の斜め下・外側。横へ蹴り上げて取る
 *  - 足（踏み出し）：床の近く。横へ一歩踏み出して取る
 * 数が多いと人が追いきれないので、手は方向のはっきり違う上と横だけに絞っている。
 * 奥行きは判定できないので、前後方向の動きを使う配置はしない。
 * 番号は 右→左 の順で交互。
 *   0,1:上  2,3:横  4,5:蹴り上げる  6,7:踏み出す  8:しゃがむ  9:跳ぶ（円は描かない）
 */
export function layoutTargets(body: BodyMeasure, aspect: number, cfg: AppConfig['targets']): Target[] {
  const targets: Target[] = [];
  const handRadius = body.shoulderWidth * cfg.handRadius;
  const footRadius = body.shoulderWidth * cfg.footRadius;
  const add = (t: Pick<Target, 'kind' | 'move' | 'side' | 'x' | 'y'>) =>
    targets.push({ ...t, id: targets.length, handRadius, footRadius: t.move === 'squat' ? 0 : footRadius });
  // 鏡像化前の映像では、本人の左が x の大きい側になる
  const sides = [
    { side: 'right' as const, dir: -1, shoulder: body.rightShoulder, hip: body.rightHip },
    { side: 'left' as const, dir: 1, shoulder: body.leftShoulder, hip: body.leftHip },
  ];
  const rad = (deg: number) => (deg * Math.PI) / 180;

  const reach = body.armLength * cfg.handReach;
  for (const deg of cfg.handAnglesDeg) {
    for (const s of sides) {
      add({
        kind: 'hand',
        move: 'reach',
        side: s.side,
        x: s.shoulder.x + (s.dir * reach * Math.sin(rad(deg))) / aspect,
        y: s.shoulder.y - reach * Math.cos(rad(deg)),
      });
    }
  }

  const kick = body.legLength * cfg.footRaiseReach;
  for (const s of sides) {
    add({
      kind: 'foot',
      move: 'raise',
      side: s.side,
      x: s.hip.x + (s.dir * kick * Math.sin(rad(cfg.footRaiseDeg))) / aspect,
      y: s.hip.y + kick * Math.cos(rad(cfg.footRaiseDeg)),
    });
  }

  for (const s of sides) {
    add({
      kind: 'foot',
      move: 'step',
      side: s.side,
      x: body.hipCenter.x + (s.dir * body.legLength * cfg.footSide) / aspect,
      y: body.ankleY - body.legLength * cfg.footLift,
    });
  }

  add({
    kind: 'hand',
    move: 'squat',
    side: 'center',
    x: body.hipCenter.x,
    y: body.ankleY - body.legLength * cfg.lowHandHeight,
  });

  // 跳ぶ：位置で取るターゲットではないので、手の判定円は 0。足の欄には「浮いたとみなす高さ」を入れる
  targets.push({
    id: targets.length,
    kind: 'foot',
    move: 'jump',
    side: 'center',
    x: body.hipCenter.x,
    y: body.ankleY,
    handRadius: 0,
    footRadius: body.legLength * cfg.jumpRise,
  });

  // 蹴る：腰の高さの横長の帯。体の正面も含むので、どちらの足でどの向きに蹴ってもよい
  const kickHalfH = (body.legLength * (cfg.kickHigh - cfg.kickLow)) / 2;
  targets.push({
    id: targets.length,
    kind: 'foot',
    move: 'kick',
    side: 'center',
    x: body.hipCenter.x,
    y: body.ankleY - (body.legLength * (cfg.kickHigh + cfg.kickLow)) / 2,
    handRadius: 0,
    footRadius: kickHalfH,
    rect: { halfW: body.legLength * cfg.kickHalfWidth, halfH: kickHalfH },
    windowSec: cfg.kickWindowSec,
    perfectSec: cfg.kickPerfectSec,
  });

  return targets;
}

/** 手をかざして押すボタンの位置 */
export interface MenuSpot {
  id: 'prev' | 'next' | 'difficulty' | 'measure';
  x: number;
  y: number;
  radius: number;
}

/**
 * 離れたまま操作するためのボタンを配置する。
 *  - 前の曲：左手を真横へ / 次の曲：右手を真横へ / 難しさ：左手を斜め上へ
 *  - 体格の測り直し：右手を斜め上へ（遊ぶ人が交代したときに使う）
 * 両手を上げる（スタート）動きでは長くとどまらない位置にしている。
 */
export function layoutMenu(body: BodyMeasure, aspect: number, cfg: AppConfig['targets'], radiusScale: number): MenuSpot[] {
  const reach = body.armLength * cfg.handReach;
  const radius = body.shoulderWidth * cfg.handRadius * radiusScale;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const at = (shoulder: Vec, dir: number, deg: number) => ({
    x: shoulder.x + (dir * reach * Math.sin(rad(deg))) / aspect,
    y: shoulder.y - reach * Math.cos(rad(deg)),
  });
  return [
    { id: 'prev', ...at(body.leftShoulder, 1, 92), radius },
    { id: 'next', ...at(body.rightShoulder, -1, 92), radius },
    { id: 'difficulty', ...at(body.leftShoulder, 1, 45), radius },
    { id: 'measure', ...at(body.rightShoulder, -1, 45), radius },
  ];
}

/** ターゲットが（判定円を含めて）映像の枠内に収まっているか。収まらない側を返す */
export function targetsOverflow(
  targets: readonly Target[],
  aspect: number,
  margin: number,
): { left: boolean; right: boolean; top: boolean; bottom: boolean; any: boolean } {
  const o = { left: false, right: false, top: false, bottom: false, any: false };
  for (const t of targets) {
    if (t.move === 'jump' || t.move === 'kick') continue;
    const rx = t.handRadius / aspect;
    if (t.x - rx < margin) o.left = true;
    if (t.x + rx > 1 - margin) o.right = true;
    if (t.y - t.handRadius < margin) o.top = true;
    if (t.y > 1 - margin) o.bottom = true;
  }
  o.any = o.left || o.right || o.top || o.bottom;
  return o;
}
