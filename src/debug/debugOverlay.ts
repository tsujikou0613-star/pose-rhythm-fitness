import { TRACKED_POINTS, type PoseFrame } from '../pose/landmarks';
import type { TrackerStats } from '../pose/poseTracker';

/** 集計する区間の長さと、残す区間の数 */
const BUCKET_MS = 5000;
const HISTORY = 8;

interface Bucket {
  renderFps: number;
  detectFps: number;
  cameraFps: number | null;
  detectMs: number;
  latencyMs: number;
  maxFrameMs: number;
  foundPct: number;
}

interface Snapshot {
  at: number;
  frames: number;
  camera: number;
  detectCount: number;
  detectMsTotal: number;
  latencyMsTotal: number;
  foundCount: number;
}

function pad(v: number | null, width: number, digits = 0): string {
  return (v === null ? '--' : v.toFixed(digits)).padStart(width);
}

/**
 * fps・認識時間・関節点の信頼度を表示する（URL に ?debug=1 を付けたときだけ）。
 * プレイ中は画面から離れていて数値が読めないので、5秒ごとの集計を履歴として残し、
 * あとでスマホに近づいて読めるようにする。
 */
export class DebugOverlay {
  private frames = 0;
  private maxFrameMs = 0;
  private lastFrameAt = 0;
  private lastTextAt = 0;
  private snap: Snapshot | null = null;
  private readonly history: Bucket[] = [];

  constructor(
    private readonly el: HTMLElement,
    private readonly camera: { count: number; supported: boolean },
  ) {
    el.hidden = false;
  }

  update(
    nowMs: number,
    stats: TrackerStats,
    pose: PoseFrame | null,
    video: HTMLVideoElement,
    canvasW: number,
    canvasH: number,
  ): void {
    if (this.lastFrameAt > 0) {
      this.maxFrameMs = Math.max(this.maxFrameMs, nowMs - this.lastFrameAt);
    }
    this.lastFrameAt = nowMs;
    this.frames++;

    if (!this.snap) {
      this.snap = this.takeSnapshot(nowMs, stats);
    } else if (nowMs - this.snap.at >= BUCKET_MS) {
      const next = this.takeSnapshot(nowMs, stats);
      const sec = (next.at - this.snap.at) / 1000;
      const detects = next.detectCount - this.snap.detectCount;
      this.history.unshift({
        renderFps: (next.frames - this.snap.frames) / sec,
        detectFps: detects / sec,
        cameraFps: this.camera.supported ? (next.camera - this.snap.camera) / sec : null,
        detectMs: detects > 0 ? (next.detectMsTotal - this.snap.detectMsTotal) / detects : 0,
        latencyMs: detects > 0 ? (next.latencyMsTotal - this.snap.latencyMsTotal) / detects : 0,
        maxFrameMs: this.maxFrameMs,
        foundPct: detects > 0 ? ((next.foundCount - this.snap.foundCount) / detects) * 100 : 0,
      });
      if (this.history.length > HISTORY) this.history.pop();
      this.snap = next;
      this.maxFrameMs = 0;
    }

    // 文字の更新は負荷を抑えるため 2 回/秒
    if (nowMs - this.lastTextAt < 500) return;
    this.lastTextAt = nowMs;

    const lines = [
      `build ${__BUILD_ID__}`,
      `カメラ ${video.videoWidth}x${video.videoHeight} 画面 ${canvasW}x${canvasH} [${stats.delegate}/${stats.mode}]`,
      `認識 ${stats.detectFps.toFixed(1)}fps ${stats.avgDetectMs.toFixed(0)}ms  姿勢 ${pose ? 'あり' : 'なし'}`,
      TRACKED_POINTS.map((tp) => {
        const v = pose?.joints[tp.index]?.v;
        return `${tp.label.replace('首', '')}${v === undefined ? '--' : v.toFixed(2)}`;
      }).join(' '),
      '',
      `${BUCKET_MS / 1000}秒ごとの平均（上が新しい）`,
      '秒前 描画 認識 ｶﾒﾗ 認識ms 遅延ms 最長ms 検出%',
    ];
    this.history.forEach((b, i) => {
      lines.push(
        `${pad((i + 1) * (BUCKET_MS / 1000), 3)} ${pad(b.renderFps, 5)} ${pad(b.detectFps, 4)} ` +
          `${pad(b.cameraFps, 4)} ${pad(b.detectMs, 6)} ${pad(b.latencyMs, 6)} ${pad(b.maxFrameMs, 6)} ${pad(b.foundPct, 5)}`,
      );
    });
    this.el.textContent = lines.join('\n');
  }

  private takeSnapshot(nowMs: number, stats: TrackerStats): Snapshot {
    return {
      at: nowMs,
      frames: this.frames,
      camera: this.camera.count,
      detectCount: stats.detectCount,
      detectMsTotal: stats.detectMsTotal,
      latencyMsTotal: stats.latencyMsTotal,
      foundCount: stats.foundCount,
    };
  }
}
