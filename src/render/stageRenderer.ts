import type { AppConfig } from '../config';
import type { Target } from '../game/body';
import { LM, TRACKED_POINTS, type Joint, type PoseFrame } from '../pose/landmarks';
import { computeViewport, toScreen, type Point, type Viewport } from './viewport';

interface ScreenJoint extends Point {
  v: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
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
