import type { AppConfig } from '../config';
import { slidePoint, type Target } from '../game/body';
import { LM, TRACKED_POINTS, type Joint, type PoseFrame } from '../pose/landmarks';
import { computeViewport, toScreen, type Point, type Viewport } from './viewport';

interface ScreenJoint extends Point {
  v: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const PERFECT_COLOR = '#ffe066';
const GOOD_COLOR = '#8dffb0';
/** 判定の演出を出している時間（秒） */
const EFFECT_SEC = 0.7;

/** 0〜1 の決まった乱数（同じ引数なら同じ値）。火花の散り方を毎フレーム同じにするために使う */
function hash(a: number, b: number): number {
  const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

/** 加算合成で重ねる発光スプライト（放射グラデーションによるぼかし）を作る */
function makeGlowSprite(color: string, size = 128): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const [r, gr, b] = hexToRgb(color);
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.12, `rgba(${r},${gr},${b},0.95)`);
  grad.addColorStop(0.4, `rgba(${r},${gr},${b},0.3)`);
  grad.addColorStop(1, `rgba(${r},${gr},${b},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/**
 * カメラ映像は描かず、関節点から人型シルエットを描く。
 * 体は別レイヤーに不透明で描いてからまとめて半透明で合成する
 * （パーツの重なりが濃くならないようにするため）。
 */
export class StageRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly body: HTMLCanvasElement;
  private readonly bodyCtx: CanvasRenderingContext2D;
  private readonly handGlow: HTMLCanvasElement;
  private readonly footGlow: HTMLCanvasElement;
  private readonly perfectGlow: HTMLCanvasElement;
  private readonly goodGlow: HTMLCanvasElement;
  private readonly trails: Point[][] = TRACKED_POINTS.map(() => []);
  private lastPoseTime = -1;
  private unit = 60;
  viewport: Viewport = { x: 0, y: 0, w: 0, h: 0 };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly cfg: AppConfig,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.body = document.createElement('canvas');
    this.bodyCtx = this.body.getContext('2d')!;
    this.handGlow = makeGlowSprite(cfg.render.handGlowColor);
    this.footGlow = makeGlowSprite(cfg.render.footGlowColor);
    this.perfectGlow = makeGlowSprite(PERFECT_COLOR);
    this.goodGlow = makeGlowSprite(GOOD_COLOR);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  get width(): number {
    return this.canvas.width;
  }

  get height(): number {
    return this.canvas.height;
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, this.cfg.render.maxDpr);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (w === this.body.width && h === this.body.height && w === this.canvas.width && h === this.canvas.height) {
      return;
    }
    this.canvas.width = this.body.width = w;
    this.canvas.height = this.body.height = h;
    for (const t of this.trails) t.length = 0;
  }

  draw(pose: PoseFrame | null, videoW: number, videoH: number): void {
    const { ctx, cfg } = this;
    const W = this.canvas.width;
    const H = this.canvas.height;
    this.viewport = computeViewport(videoW, videoH, W, H, cfg.render.fit);

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#05060d';
    ctx.fillRect(0, 0, W, H);

    if (!pose) {
      for (const t of this.trails) t.length = 0;
      return;
    }

    const pts = pose.joints.map((j) => this.project(j));
    this.updateUnit(pts);

    this.drawBody(pts);
    ctx.globalAlpha = cfg.render.silhouetteAlpha;
    ctx.drawImage(this.body, 0, 0);
    ctx.globalAlpha = 1;

    this.drawGlow(pts, pose.timeMs);

    if (cfg.debug) this.drawDebug(pts);
  }

  private project(j: Joint): ScreenJoint {
    const p = toScreen(this.viewport, j.x, j.y, this.cfg.render.mirror);
    return { x: p.x, y: p.y, v: j.v };
  }

  /** 体の太さの基準（肩幅）。横向きで肩幅がつぶれたときは胴の長さから補う */
  private updateUnit(p: ScreenJoint[]): void {
    const ls = p[LM.LEFT_SHOULDER];
    const rs = p[LM.RIGHT_SHOULDER];
    const lh = p[LM.LEFT_HIP];
    const rh = p[LM.RIGHT_HIP];
    const min = this.cfg.render.limbVisibility;
    if (!ls || !rs || ls.v < min || rs.v < min) return;
    let u = Math.hypot(ls.x - rs.x, ls.y - rs.y);
    if (lh && rh && lh.v >= min && rh.v >= min) {
      const torso = Math.hypot((ls.x + rs.x - lh.x - rh.x) / 2, (ls.y + rs.y - lh.y - rh.y) / 2);
      u = Math.max(u, torso * 0.55);
    }
    if (u > 4) this.unit = u;
  }

  private drawBody(p: ScreenJoint[]): void {
    const g = this.bodyCtx;
    const u = this.unit;
    const min = this.cfg.render.limbVisibility;
    g.clearRect(0, 0, this.body.width, this.body.height);
    g.fillStyle = g.strokeStyle = this.cfg.render.silhouetteColor;
    g.lineCap = 'round';
    g.lineJoin = 'round';

    const ok = (i: number): ScreenJoint | null => {
      const j = p[i];
      return j && j.v >= min ? j : null;
    };
    const chain = (width: number, ...idx: number[]) => {
      g.lineWidth = width;
      let prev: ScreenJoint | null = null;
      for (const i of idx) {
        const cur = ok(i);
        if (prev && cur) {
          g.beginPath();
          g.moveTo(prev.x, prev.y);
          g.lineTo(cur.x, cur.y);
          g.stroke();
        }
        prev = cur;
      }
    };

    const ls = ok(LM.LEFT_SHOULDER);
    const rs = ok(LM.RIGHT_SHOULDER);
    const lh = ok(LM.LEFT_HIP);
    const rh = ok(LM.RIGHT_HIP);

    // 胴体
    if (ls && rs && lh && rh) {
      g.lineWidth = u * 0.34;
      g.beginPath();
      g.moveTo(ls.x, ls.y);
      g.lineTo(rs.x, rs.y);
      g.lineTo(rh.x, rh.y);
      g.lineTo(lh.x, lh.y);
      g.closePath();
      g.fill();
      g.stroke();
    } else {
      chain(u * 0.34, LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER);
    }

    // 腕と手
    chain(u * 0.3, LM.LEFT_SHOULDER, LM.LEFT_ELBOW, LM.LEFT_WRIST);
    chain(u * 0.3, LM.RIGHT_SHOULDER, LM.RIGHT_ELBOW, LM.RIGHT_WRIST);
    chain(u * 0.26, LM.LEFT_WRIST, LM.LEFT_INDEX);
    chain(u * 0.26, LM.RIGHT_WRIST, LM.RIGHT_INDEX);

    // 脚と足
    chain(u * 0.4, LM.LEFT_HIP, LM.LEFT_KNEE, LM.LEFT_ANKLE);
    chain(u * 0.4, LM.RIGHT_HIP, LM.RIGHT_KNEE, LM.RIGHT_ANKLE);
    chain(u * 0.28, LM.LEFT_ANKLE, LM.LEFT_FOOT_INDEX);
    chain(u * 0.28, LM.RIGHT_ANKLE, LM.RIGHT_FOOT_INDEX);

    // 頭と首
    const le = ok(LM.LEFT_EAR);
    const re = ok(LM.RIGHT_EAR);
    const nose = ok(LM.NOSE);
    const head: Point | null =
      le && re ? { x: (le.x + re.x) / 2, y: (le.y + re.y) / 2 } : nose;
    if (head) {
      if (ls && rs) {
        g.lineWidth = u * 0.26;
        g.beginPath();
        g.moveTo((ls.x + rs.x) / 2, (ls.y + rs.y) / 2);
        g.lineTo(head.x, head.y);
        g.stroke();
      }
      g.beginPath();
      g.arc(head.x, head.y, u * 0.36, 0, Math.PI * 2);
      g.fill();
    }
  }

  /** 両手首・両足首を加算合成で光らせる。残像を付けて動きを見やすくする */
  private drawGlow(p: ScreenJoint[], poseTimeMs: number): void {
    const { ctx, cfg } = this;
    const isNewPose = poseTimeMs !== this.lastPoseTime;
    this.lastPoseTime = poseTimeMs;
    const size = this.unit * 1.5;

    ctx.globalCompositeOperation = 'lighter';
    TRACKED_POINTS.forEach((tp, k) => {
      const trail = this.trails[k]!;
      const j = p[tp.index];
      if (!j || j.v < cfg.render.glowVisibility) {
        trail.length = 0;
        return;
      }
      if (isNewPose) {
        trail.push({ x: j.x, y: j.y });
        if (trail.length > cfg.render.trailLength) trail.shift();
      }
      const sprite = tp.kind === 'hand' ? this.handGlow : this.footGlow;
      const n = trail.length;
      for (let i = 0; i < n - 1; i++) {
        const t = trail[i]!;
        const f = (i + 1) / n;
        const s = size * (0.35 + 0.45 * f);
        ctx.globalAlpha = 0.5 * f;
        ctx.drawImage(sprite, t.x - s / 2, t.y - s / 2, s, s);
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(sprite, j.x - size / 2, j.y - size / 2, size, size);
    });
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  /** 加算合成で光る輪を描く（ターゲットや進み具合の表示に使う） */
  private glowRing(x: number, y: number, r: number, color: string, alpha: number, from = 0, to = Math.PI * 2): void {
    const { ctx } = this;
    const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    // 太く薄い線と細く濃い線を重ねて、ぼかしの代わりにする（shadowBlur は重い）
    for (const [width, a] of [
      [10, 0.18],
      [5, 0.35],
      [2, 1],
    ] as const) {
      ctx.globalAlpha = alpha * a;
      ctx.lineWidth = width * dpr;
      ctx.beginPath();
      ctx.arc(x, y, r, from, to);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  /** ターゲット（判定円）を描く。draw() のあとに呼ぶ */
  drawTargets(targets: readonly Target[], alpha = 1): void {
    const { ctx, cfg, viewport: vp } = this;
    for (const t of targets) {
      if (t.move === 'jump') continue; // 跳ぶノーツは位置で取らないので、円は描かない
      const p = toScreen(vp, t.x, t.y, cfg.render.mirror);
      const isFoot = t.kind === 'foot';
      const color = isFoot ? cfg.render.footGlowColor : cfg.render.handGlowColor;
      const r = (isFoot ? t.footRadius : t.handRadius) * vp.h;
      ctx.globalAlpha = alpha * 0.1;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      this.glowRing(p.x, p.y, r, color, alpha);
    }
  }

  /**
   * 進み具合（0〜1）を輪で描く。draw() のあとに呼ぶ。
   * 中心は正規化座標、半径は映像の高さに対する割合。
   */
  drawProgress(nx: number, ny: number, radius: number, progress: number, color: string): void {
    const { cfg, viewport: vp } = this;
    const p = toScreen(vp, nx, ny, cfg.render.mirror);
    const r = radius * vp.h;
    this.glowRing(p.x, p.y, r, '#ffffff', 0.12);
    if (progress > 0) {
      const start = -Math.PI / 2;
      this.glowRing(p.x, p.y, r, color, 1, start, start + Math.PI * 2 * Math.min(1, progress));
    }
  }

  /**
   * 流れてくるノーツを描く。draw() と drawTargets() のあとに呼ぶ。
   * ノーツは origin（体の中心）から各ターゲットへまっすぐ進み、progress が 1 でターゲットに重なる。
   */
  drawNotes(
    targets: readonly Target[],
    origin: { x: number; y: number },
    notes: readonly { target: number; progress: number }[],
  ): void {
    const { ctx, cfg, viewport: vp } = this;
    const o = toScreen(vp, origin.x, origin.y, cfg.render.mirror);
    const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    for (const n of notes) {
      const t = targets[n.target];
      if (!t || n.progress < 0 || t.move === 'jump') continue;
      const p = toScreen(vp, t.x, t.y, cfg.render.mirror);
      const isFoot = t.kind === 'foot';
      const color = isFoot ? cfg.render.footGlowColor : cfg.render.handGlowColor;
      const r = (isFoot ? t.footRadius : t.handRadius) * vp.h;
      const k = Math.min(n.progress, 1.25);
      const x = o.x + (p.x - o.x) * k;
      const y = o.y + (p.y - o.y) * k;
      // 通りすぎたノーツは薄くしていく
      const fade = n.progress <= 1 ? 1 : Math.max(0, 1 - (n.progress - 1) * 4);

      // 進む方向の案内線
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.22 * fade;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      // 行き先のターゲットを、近づくほど明るく
      this.glowRing(p.x, p.y, r, color, (0.25 + 0.75 * Math.min(1, n.progress)) * fade);

      // ノーツ本体。近づくほど大きくなり、到達時にターゲットの輪とぴったり重なる
      const size = r * (0.35 + 0.65 * Math.min(1, n.progress));
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.9 * fade;
      const sprite = isFoot ? this.footGlow : this.handGlow;
      ctx.drawImage(sprite, x - size * 1.3, y - size * 1.3, size * 2.6, size * 2.6);
      this.glowRing(x, y, size, '#ffffff', 0.9 * fade);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  /**
   * スワイプ（ターゲットからターゲットへ手を動かすロングノーツ）を描く。drawNotes の前に呼ぶ。
   * 始点から終点へ、体の外側へふくらむ帯を引き、その上を玉が進む。progress が 1 で終点に着く。
   */
  drawSlides(
    targets: readonly Target[],
    origin: { x: number; y: number },
    slides: readonly { from: number; to: number; progress: number }[],
  ): void {
    const { ctx, cfg, viewport: vp } = this;
    const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    const color = cfg.render.handGlowColor;
    for (const s of slides) {
      const from = targets[s.from];
      const to = targets[s.to];
      if (!from || !to) continue;
      const b = toScreen(vp, to.x, to.y, cfg.render.mirror);
      const r = to.handRadius * vp.h;
      // 道筋は判定と同じもの（体の中心から遠ざかる向きにふくらむ曲線）
      const at = (k: number) => {
        const p = slidePoint(from, to, origin, k);
        return toScreen(vp, p.x, p.y, cfg.render.mirror);
      };
      const k = Math.max(0, Math.min(1, s.progress));
      const fade = s.progress <= 1 ? 1 : Math.max(0, 1 - (s.progress - 1) * 3);

      // 帯：これから通る部分を明るく、通りすぎた部分を暗く
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      ctx.strokeStyle = color;
      const band = (k0: number, k1: number, width: number, alpha: number) => {
        if (k1 <= k0) return;
        ctx.globalAlpha = alpha * fade;
        ctx.lineWidth = width;
        ctx.beginPath();
        const p0 = at(k0);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i <= 16; i++) {
          const p = at(k0 + ((k1 - k0) * i) / 16);
          ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      };
      band(0, k, r * 1.1, 0.06);
      band(k, 1, r * 1.1, 0.2);
      band(k, 1, 3 * dpr, 0.7);

      // 終点の輪と、向きを示す矢じり
      this.glowRing(b.x, b.y, r, color, (0.45 + 0.55 * k) * fade);
      const near = at(0.9);
      const ang = Math.atan2(b.y - near.y, b.x - near.x);
      const tip = at(0.97);
      const head = r * 0.55;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.8 * fade;
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(tip.x - head * Math.cos(ang - 0.6), tip.y - head * Math.sin(ang - 0.6));
      ctx.lineTo(tip.x, tip.y);
      ctx.lineTo(tip.x - head * Math.cos(ang + 0.6), tip.y - head * Math.sin(ang + 0.6));
      ctx.stroke();

      // 動く玉。始まってから終点まで、これに手を合わせる
      if (s.progress >= 0) {
        const p = at(k);
        const size = r;
        ctx.globalAlpha = 0.9 * fade;
        ctx.drawImage(this.handGlow, p.x - size * 1.3, p.y - size * 1.3, size * 2.6, size * 2.6);
        this.glowRing(p.x, p.y, size, '#ffffff', 0.9 * fade);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt';
  }

  /**
   * 跳ぶノーツを描く。体の中心から足元へ横棒が下りてきて、床の線に重なる瞬間に跳ぶ（縄とびの縄のイメージ）。
   * 位置で取るノーツと見分けられるよう、色と形を変え、「JUMP」の文字を添える。
   */
  drawJumpNotes(
    targets: readonly Target[],
    origin: { x: number; y: number },
    notes: readonly { target: number; progress: number }[],
  ): void {
    const { ctx, cfg, viewport: vp } = this;
    const color = '#b6ff5c';
    const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    const o = toScreen(vp, origin.x, origin.y, cfg.render.mirror);
    // 棒の幅は、左右の踏み出しターゲットの外側まで
    let half = this.unit;
    for (const t of targets) {
      if (t.move !== 'step') continue;
      const p = toScreen(vp, t.x, t.y, cfg.render.mirror);
      half = Math.max(half, Math.abs(p.x - o.x) + t.footRadius * vp.h);
    }
    ctx.lineCap = 'round';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const n of notes) {
      const t = targets[n.target];
      if (!t || t.move !== 'jump' || n.progress < 0) continue;
      const floor = toScreen(vp, t.x, t.y, cfg.render.mirror);
      const k = Math.min(n.progress, 1);
      const fade = n.progress <= 1 ? 1 : Math.max(0, 1 - (n.progress - 1) * 4);
      const line = (y: number, w: number, width: number, alpha: number, stroke: string) => {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = alpha * fade;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(floor.x - w, y);
        ctx.lineTo(floor.x + w, y);
        ctx.stroke();
      };
      // 床の線（ここに棒が重なる瞬間に跳ぶ）。近づくほど明るく
      line(floor.y, half, 10 * dpr, 0.12 + 0.2 * k, color);
      line(floor.y, half, 3 * dpr, 0.35 + 0.65 * k, color);
      // 下りてくる棒。近づくほど幅が広がり、到達時に床の線とぴったり重なる
      const y = o.y + (floor.y - o.y) * Math.min(n.progress, 1.1);
      const w = half * (0.25 + 0.75 * k);
      line(y, w, 14 * dpr, 0.3, color);
      line(y, w, 5 * dpr, 0.95, '#ffffff');
      // 文字
      const size = Math.max(14, this.unit * 0.42);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = fade;
      ctx.font = `800 ${size}px system-ui, sans-serif`;
      ctx.lineWidth = size * 0.18;
      ctx.strokeStyle = '#05060d';
      ctx.strokeText('JUMP', floor.x, y - size * 0.8);
      ctx.fillStyle = color;
      ctx.fillText('JUMP', floor.x, y - size * 0.8);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt';
  }

  /**
   * 判定の演出（閃光・広がる輪・飛び散る火花・文字）。age は発生からの秒数。
   * id は演出の通し番号で、火花の散り方を1つずつ変えるのに使う
   */
  drawEffects(
    targets: readonly Target[],
    effects: readonly { target: number; grade: 'perfect' | 'good' | 'miss'; age: number; id?: number }[],
  ): void {
    const { ctx, cfg, viewport: vp } = this;
    const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const e of effects) {
      const t = targets[e.target];
      if (!t || e.age < 0 || e.age > EFFECT_SEC) continue;
      const p = toScreen(vp, t.x, t.y, cfg.render.mirror);
      const jump = t.move === 'jump';
      const r = jump ? this.unit * 0.45 : (t.kind === 'foot' ? t.footRadius : t.handRadius) * vp.h;
      const k = e.age / EFFECT_SEC;
      // 最初に勢いよく広がり、だんだん止まる
      const out = 1 - (1 - k) ** 3;
      const perfect = e.grade === 'perfect';
      const color = perfect ? PERFECT_COLOR : e.grade === 'good' ? GOOD_COLOR : '#ff6b7a';
      if (e.grade !== 'miss') {
        const sprite = perfect ? this.perfectGlow : this.goodGlow;
        ctx.globalCompositeOperation = 'lighter';

        // 閃光：取った瞬間にターゲットが強く光る
        const flash = Math.max(0, 1 - e.age / 0.16);
        if (flash > 0) {
          const s = r * (perfect ? 5.5 : 4) * (0.6 + 0.4 * flash);
          ctx.globalAlpha = flash;
          ctx.drawImage(sprite, p.x - s / 2, p.y - s / 2, s, s);
          ctx.globalAlpha = flash * 0.5;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fill();
        }

        // 跳ぶノーツは、床の線が左右へ走る
        if (jump) {
          const w = this.unit * (1 + 3 * out);
          for (const [width, a] of [
            [14, 0.3],
            [4, 1],
          ] as const) {
            ctx.globalAlpha = (1 - k) * a;
            ctx.strokeStyle = color;
            ctx.lineWidth = width * dpr;
            ctx.beginPath();
            ctx.moveTo(p.x - w, p.y);
            ctx.lineTo(p.x + w, p.y);
            ctx.stroke();
          }
        }

        // 火花：四方へ飛び散り、少し落ちながら消える
        const count = perfect ? 14 : 8;
        const seed = e.id ?? e.target;
        for (let i = 0; i < count; i++) {
          const ang = ((i + hash(seed, i)) / count) * Math.PI * 2;
          const reach = r * (perfect ? 3.2 : 2.2) * (0.55 + 0.45 * hash(seed + 7, i));
          const d = r * 0.6 + reach * out;
          const x = p.x + Math.cos(ang) * d;
          const y = p.y + Math.sin(ang) * d * (jump ? 0.5 : 1) - (jump ? r * 2 * out : 0) + r * 0.8 * k * k;
          const s = r * (perfect ? 2.2 : 1.6) * (1 - k * 0.8) * (0.6 + 0.6 * hash(seed + 13, i));
          ctx.globalAlpha = Math.min(1, (1 - k) * 1.6);
          ctx.drawImage(sprite, x - s / 2, y - s / 2, s, s);
        }
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;

        // 広がる輪
        this.glowRing(p.x, p.y, r * (1 + out * 1.4), color, 1 - k);
        if (perfect) this.glowRing(p.x, p.y, r * (1 + out * 2.4), '#ffffff', (1 - k) * 0.7);
      }
      // 文字は出た瞬間だけ大きく、すぐ元の大きさに戻る
      const pop = 1 + (e.grade === 'miss' ? 0 : 0.7) * Math.max(0, 1 - e.age / 0.12);
      const size = Math.max(14, this.unit * (e.grade === 'miss' ? 0.3 : 0.42)) * pop;
      ctx.font = `800 ${size}px system-ui, sans-serif`;
      ctx.globalAlpha = 1 - k * k;
      ctx.lineWidth = size * 0.18;
      ctx.strokeStyle = '#05060d';
      const label = e.grade === 'perfect' ? 'PERFECT' : e.grade === 'good' ? 'GOOD' : 'MISS';
      // 画面の外にはみ出さないよう、文字の位置を内側に寄せる
      const half = ctx.measureText(label).width / 2 + 4;
      const tx = Math.max(half, Math.min(this.canvas.width - half, p.x));
      const ty = Math.max(size, p.y - r - size * 0.4 - k * size * 0.8);
      ctx.strokeText(label, tx, ty);
      ctx.fillStyle = color;
      ctx.fillText(label, tx, ty);
    }
    ctx.globalAlpha = 1;
  }

  /** 拍に合わせて体の中心から広がる輪。phase は拍の中の位置（0〜1） */
  drawBeatPulse(origin: { x: number; y: number }, phase: number, strong: boolean): void {
    const o = toScreen(this.viewport, origin.x, origin.y, this.cfg.render.mirror);
    const a = (1 - phase) * (strong ? 0.5 : 0.25);
    if (a > 0.01) this.glowRing(o.x, o.y, this.unit * (0.2 + 0.5 * phase), '#ffffff', a);
  }

  /**
   * もも上げの区間を描く。足の下を流れていく、じゅうたんのような面で表す。
   * 面は体の中心から足元へ向かって広がりながら流れ、先頭が床の線に着いたら開始。
   * そのあと面のうしろの端が通りすぎるまで、足の下を流れ続ける。そのあいだ、ももを上げて足踏みする。
   * head と tail は面の先頭とうしろの端の位置（0 で体の中心、1 で床の線）。
   */
  drawDash(
    targets: readonly Target[],
    origin: { x: number; y: number },
    dash: { head: number; tail: number; active: boolean; steps: number; goal: number; sinceStep: number },
    timeSec: number,
  ): void {
    const jumpTarget = targets.find((t) => t.move === 'jump');
    if (!jumpTarget) return;
    const { ctx, cfg, viewport: vp } = this;
    const color = '#ff9d3c';
    const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    const o = toScreen(vp, origin.x, origin.y, cfg.render.mirror);
    const floor = toScreen(vp, jumpTarget.x, jumpTarget.y, cfg.render.mirror);
    let half = this.unit;
    for (const t of targets) {
      if (t.move !== 'step') continue;
      const p = toScreen(vp, t.x, t.y, cfg.render.mirror);
      half = Math.max(half, Math.abs(p.x - o.x) + t.footRadius * vp.h);
    }
    // 面は床の線を少し通りすぎたところ（足の下）で消える
    const END = 1.3;
    const yAt = (k: number) => o.y + (floor.y - o.y) * k;
    const wAt = (k: number) => half * (0.25 + 0.75 * k);
    const hit = Math.max(0, 1 - dash.sinceStep / 0.18);
    const from = Math.max(0, dash.tail);
    const to = Math.min(END, dash.head);

    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    // 床の線（ここが足の位置）
    ctx.strokeStyle = color;
    for (const [width, a] of [
      [10, 0.2],
      [3, 0.8],
    ] as const) {
      ctx.globalAlpha = a;
      ctx.lineWidth = width * dpr;
      ctx.beginPath();
      ctx.moveTo(floor.x - half, floor.y);
      ctx.lineTo(floor.x + half, floor.y);
      ctx.stroke();
    }

    if (to > from) {
      // 面：手前（下）ほど明るい。1歩ごとに全体が光る
      const grad = ctx.createLinearGradient(0, yAt(from), 0, yAt(to));
      grad.addColorStop(0, 'rgba(255,157,60,0.10)');
      grad.addColorStop(1, 'rgba(255,157,60,0.42)');
      ctx.globalAlpha = 0.75 + 0.25 * hit;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(floor.x - wAt(from), yAt(from));
      ctx.lineTo(floor.x + wAt(from), yAt(from));
      ctx.lineTo(floor.x + wAt(to), yAt(to));
      ctx.lineTo(floor.x - wAt(to), yAt(to));
      ctx.closePath();
      ctx.fill();

      // 面の上のしま模様：面と一緒に流れる
      const gap = 0.11;
      ctx.strokeStyle = '#ffd9a8';
      ctx.lineWidth = 3 * dpr;
      for (let k = dash.head - gap; k > from; k -= gap) {
        if (k >= to) continue;
        ctx.globalAlpha = 0.25 + 0.35 * Math.min(1, k) + 0.3 * hit;
        ctx.beginPath();
        ctx.moveTo(floor.x - wAt(k) * 0.92, yAt(k));
        ctx.lineTo(floor.x + wAt(k) * 0.92, yAt(k));
        ctx.stroke();
      }

      // 面の両わきと、先頭・うしろの端
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 3 * dpr;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(floor.x + side * wAt(from), yAt(from));
        ctx.lineTo(floor.x + side * wAt(to), yAt(to));
        ctx.stroke();
      }
      for (const k of [dash.head, dash.tail]) {
        if (k < 0 || k > END) continue;
        ctx.strokeStyle = '#ffffff';
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = 5 * dpr;
        ctx.beginPath();
        ctx.moveTo(floor.x - wAt(k), yAt(k));
        ctx.lineTo(floor.x + wAt(k), yAt(k));
        ctx.stroke();
      }
    }

    const label = (text: string, y: number, size: number, fill: string) => {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.font = `800 ${size}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = size * 0.18;
      ctx.strokeStyle = '#05060d';
      ctx.strokeText(text, floor.x, y);
      ctx.fillStyle = fill;
      ctx.fillText(text, floor.x, y);
    };
    if (!dash.active) {
      // 予告：面の先頭に文字を添える
      const size = Math.max(14, this.unit * 0.42);
      label('もも上げ', yAt(Math.max(0, Math.min(1, dash.head))) - size * 0.8, size, color);
    } else {
      // 区間中：歩数を大きく出す。文字は小さく弾ませる
      const done = dash.steps >= dash.goal;
      const big = Math.min(this.canvas.width, this.canvas.height) * 0.13 * (1 + 0.25 * hit);
      const y = this.canvas.height * 0.24;
      const bounce = Math.sin(timeSec * 12) * big * 0.02;
      label('もも上げ！', y - big * 0.85 + bounce, big * 0.4, color);
      label(`${dash.steps}`, y, big, done ? PERFECT_COLOR : '#ffffff');
      label(done ? 'OK!' : `目標 ${dash.goal}`, y + big * 0.75, big * 0.32, done ? PERFECT_COLOR : '#ffffffcc');
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt';
  }

  /**
   * フィーバー中の背景。画面のふちを金色に光らせ、体の中心から光の筋を出す。
   * strength は 0〜1（入りと終わりでなめらかに変える）、pulse は拍の頭で 1、次の拍へ向けて 0
   */
  drawFever(origin: { x: number; y: number }, strength: number, pulse: number, timeSec: number): void {
    if (strength <= 0) return;
    const { ctx } = this;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const o = toScreen(this.viewport, origin.x, origin.y, this.cfg.render.mirror);
    ctx.globalCompositeOperation = 'lighter';

    // 光の筋：ゆっくり回る
    const rays = 14;
    const len = Math.hypot(W, H);
    ctx.fillStyle = PERFECT_COLOR;
    ctx.globalAlpha = strength * (0.035 + 0.035 * pulse);
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2 + timeSec * 0.25;
      const half = 0.07;
      ctx.beginPath();
      ctx.moveTo(o.x, o.y);
      ctx.lineTo(o.x + Math.cos(a - half) * len, o.y + Math.sin(a - half) * len);
      ctx.lineTo(o.x + Math.cos(a + half) * len, o.y + Math.sin(a + half) * len);
      ctx.closePath();
      ctx.fill();
    }

    // ふちの光：拍に合わせて脈打つ
    const depth = Math.min(W, H) * (0.16 + 0.08 * pulse);
    ctx.globalAlpha = strength * (0.25 + 0.3 * pulse);
    const edge = (x0: number, y0: number, x1: number, y1: number, x: number, y: number, w: number, h: number) => {
      const g = ctx.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, 'rgba(255,190,50,0.9)');
      g.addColorStop(1, 'rgba(255,190,50,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
    };
    edge(0, 0, depth, 0, 0, 0, depth, H);
    edge(W, 0, W - depth, 0, W - depth, 0, depth, H);
    edge(0, 0, 0, depth, 0, 0, W, depth);
    edge(0, H, 0, H - depth, 0, H - depth, W, depth);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  /**
   * 手をかざして押すボタン。輪と文字を描き、かざしているあいだは進み具合の輪を重ねる。
   * 中心は正規化座標、半径は映像の高さに対する割合
   */
  drawMenuButton(nx: number, ny: number, radius: number, label: string, progress: number): void {
    const { ctx, cfg, viewport: vp } = this;
    const p = toScreen(vp, nx, ny, cfg.render.mirror);
    const r = radius * vp.h;
    const color = '#ffffff';
    ctx.globalAlpha = 0.12 + 0.2 * progress;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    this.glowRing(p.x, p.y, r, color, 0.45);
    if (progress > 0) {
      const start = -Math.PI / 2;
      this.glowRing(p.x, p.y, r * 1.12, PERFECT_COLOR, 1, start, start + Math.PI * 2 * Math.min(1, progress));
    }
    const lines = label.split('\n');
    const size = Math.max(11, r * 0.42);
    ctx.font = `800 ${size}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = size * 0.2;
    ctx.strokeStyle = '#05060d';
    ctx.fillStyle = '#ffffff';
    lines.forEach((line, i) => {
      const y = p.y + (i - (lines.length - 1) / 2) * size * 1.15;
      ctx.strokeText(line, p.x, y);
      ctx.fillText(line, p.x, y);
    });
  }

  /** 区切りの演出。画面の上寄りに「50 COMBO!」などの文字を出し、輪を大きく広げる。age は発生からの秒数 */
  drawBurst(origin: { x: number; y: number }, text: string, age: number): void {
    if (age < 0 || age > 1.2) return;
    const { ctx } = this;
    const k = age / 1.2;
    const out = 1 - (1 - k) ** 3;
    const o = toScreen(this.viewport, origin.x, origin.y, this.cfg.render.mirror);
    const reach = Math.max(this.canvas.width, this.canvas.height) * 0.6;
    this.glowRing(o.x, o.y, this.unit * 0.5 + reach * out, PERFECT_COLOR, (1 - k) * 0.8);
    this.glowRing(o.x, o.y, this.unit * 0.3 + reach * 0.7 * out, '#ffffff', (1 - k) * 0.5);

    const pop = 1 + 0.6 * Math.max(0, 1 - age / 0.15);
    const size = Math.min(this.canvas.width, this.canvas.height) * 0.1 * pop;
    const y = this.canvas.height * 0.24;
    ctx.font = `800 ${size}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = Math.min(1, (1 - k) * 2.5);
    ctx.lineWidth = size * 0.16;
    ctx.strokeStyle = '#05060d';
    ctx.strokeText(text, this.canvas.width / 2, y);
    ctx.fillStyle = PERFECT_COLOR;
    ctx.fillText(text, this.canvas.width / 2, y);
    ctx.globalAlpha = 1;
  }

  /** 画面の中央に大きな文字を出す（カウントダウンなど） */
  drawCenterText(text: string, alpha = 1): void {
    const { ctx } = this;
    const size = Math.min(this.canvas.width, this.canvas.height) * 0.28;
    ctx.font = `800 ${size}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = alpha;
    ctx.lineWidth = size * 0.08;
    ctx.strokeStyle = '#05060d';
    ctx.strokeText(text, this.canvas.width / 2, this.canvas.height * 0.4);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, this.canvas.width / 2, this.canvas.height * 0.4);
    ctx.globalAlpha = 1;
  }

  /** デバッグ用：映像の範囲と全関節点（色は信頼度：赤=低い、緑=高い） */
  private drawDebug(p: ScreenJoint[]): void {
    const { ctx, viewport: vp } = this;
    ctx.strokeStyle = '#ffffff40';
    ctx.lineWidth = 1;
    ctx.strokeRect(vp.x + 0.5, vp.y + 0.5, vp.w - 1, vp.h - 1);
    for (const j of p) {
      const hue = Math.round(Math.max(0, Math.min(1, j.v)) * 120);
      ctx.fillStyle = `hsl(${hue} 100% 55%)`;
      ctx.beginPath();
      ctx.arc(j.x, j.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
