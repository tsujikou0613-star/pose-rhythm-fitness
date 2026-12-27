import { TRACKED_POINTS, type PoseFrame } from '../pose/landmarks';
import type { TrackerStats } from '../pose/poseTracker';

/** fps・認識時間・関節点の信頼度を表示する（URL に ?debug=1 を付けたときだけ） */
export class DebugOverlay {
  private frames = 0;
  private windowStart = 0;
  private renderFps = 0;
  private maxFrameMs = 0;
  private lastFrameAt = 0;
  private lastTextAt = 0;

  constructor(private readonly el: HTMLElement) {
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
    if (nowMs - this.windowStart >= 1000) {
      this.renderFps = (this.frames * 1000) / (nowMs - this.windowStart);
      this.frames = 0;
      this.windowStart = nowMs;
    }

    // 文字の更新は負荷を抑えるため 4 回/秒
    if (nowMs - this.lastTextAt < 250) return;
    this.lastTextAt = nowMs;

    const lines = [
      `描画   ${this.renderFps.toFixed(1)} fps (最長 ${this.maxFrameMs.toFixed(0)} ms)`,
      `認識   ${stats.detectFps.toFixed(1)} fps [${stats.delegate}]`,
      `認識時間 ${stats.avgDetectMs.toFixed(1)} ms (直近 ${stats.lastDetectMs.toFixed(1)})`,
      `カメラ ${video.videoWidth}x${video.videoHeight}  画面 ${canvasW}x${canvasH}`,
      pose ? '姿勢   検出中' : '姿勢   なし',
    ];
    for (const tp of TRACKED_POINTS) {
      const v = pose?.joints[tp.index]?.v;
      lines.push(`${tp.label} ${v === undefined ? '----' : v.toFixed(2)}`);
    }
    this.el.textContent = lines.join('\n');
    this.maxFrameMs = 0;
  }
}
