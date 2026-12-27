import { TRACKED_POINTS, type PoseFrame } from '../pose/landmarks';
import type { TrackerStats } from '../pose/poseTracker';
import type { BenchResult } from './benchmark';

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
  /** 自動計測の結果。あれば履歴の代わりに表示する */
  benchResults: readonly BenchResult[] = [];
  /** 自動計測の表の上に出す1行（GPU 名など） */
  benchNote = '';
  private frames = 0;
  private maxFrameMs = 0;
  private lastFrameAt = 0;
  private lastTextAt = 0;
  private snap: Snapshot | null = null;
  private history: Bucket[] = [];

  constructor(
    private readonly el: HTMLElement,
    private readonly camera: { count: number; supported: boolean },
  ) {
    el.hidden = false;
  }

  /** 認識を作り直したとき（累計がゼロに戻る）に呼ぶ */
  resetHistory(): void {
    this.snap = null;
    this.history = [];
  }

  update(
    nowMs: number,
    stats: TrackerStats | null,
    pose: PoseFrame | null,
    video: HTMLVideoElement,
    canvasW: number,
    canvasH: number,
    trackingLabel: string,
  ): void {
    if (this.lastFrameAt > 0) {
      this.maxFrameMs = Math.max(this.maxFrameMs, nowMs - this.lastFrameAt);
    }
    this.lastFrameAt = nowMs;
    this.frames++;

    if (stats) {
      if (!this.snap) {
        this.snap = this.takeSnapshot(nowMs, stats);
      } else if (nowMs - this.snap.at >= BUCKET_MS) {
        const next = this.takeSnapshot(nowMs, stats);
        const sec = (next.at - this.snap.at) / 1000;
        const detects = next.detectCount - this.snap.detectCount;
        const per = (total: number) => (detects > 0 ? total / detects : 0);
        this.history.unshift({
          renderFps: (next.frames - this.snap.frames) / sec,
          detectFps: detects / sec,
          cameraFps: this.camera.supported ? (next.camera - this.snap.camera) / sec : null,
          detectMs: per(next.detectMsTotal - this.snap.detectMsTotal),
          latencyMs: per(next.latencyMsTotal - this.snap.latencyMsTotal),
          maxFrameMs: this.maxFrameMs,
          foundPct: per(next.foundCount - this.snap.foundCount) * 100,
        });
        if (this.history.length > HISTORY) this.history.pop();
        this.snap = next;
        this.maxFrameMs = 0;
      }
    }

    // 文字の更新は負荷を抑えるため 2 回/秒
    if (nowMs - this.lastTextAt < 500) return;
    this.lastTextAt = nowMs;

    const lines = [
      `build ${__BUILD_ID__}`,
      `カメラ ${video.videoWidth}x${video.videoHeight} 画面 ${canvasW}x${canvasH}` +
        (stats ? ` [${stats.delegate}/${stats.mode}]` : ' [切替中]'),
      stats
        ? `認識 ${stats.detectFps.toFixed(1)}fps ${stats.avgDetectMs.toFixed(0)}ms  姿勢 ${pose ? 'あり' : 'なし'}`
        : '認識 --',
      // 遅延ms は撮影から認識結果が届くまで。撮影時刻をブラウザから取れない場合は見積もりを含む
      `追従 ${trackingLabel}  撮影時刻 ${stats?.captureTimeKnown ? '実測' : '見積もり'}`,
      TRACKED_POINTS.map((tp) => {
        const v = pose?.joints[tp.index]?.v;
        return `${tp.label.replace('首', '')}${v === undefined ? '--' : v.toFixed(2)}`;
      }).join(' '),
      '',
    ];

    if (this.benchResults.length > 0) {
      if (this.benchNote) lines.push(this.benchNote);
      lines.push('自動計測の結果（W=Worker M=メイン）');
      lines.push('設定       描画 認識 ｶﾒﾗ 認識ms 遅延ms 検出%');
      for (const r of this.benchResults) {
        const label = (r.label + (r.fellBack ? '*' : '')).padEnd(10);
        lines.push(
          r.failed
            ? `${label} 失敗`
            : `${label}${pad(r.renderFps, 5)} ${pad(r.detectFps, 4)} ${pad(r.cameraFps, 4)} ` +
                `${pad(r.detectMs, 6)} ${pad(r.latencyMs, 6)} ${pad(r.foundPct, 5)}`,
        );
      }
      if (this.benchResults.some((r) => r.fellBack)) lines.push('* 指定どおりに動かず別の方式で実行');
    } else {
      lines.push(`${BUCKET_MS / 1000}秒ごとの平均（上が新しい）`);
      lines.push('秒前 描画 認識 ｶﾒﾗ 認識ms 遅延ms 最長ms 検出%');
      this.history.forEach((b, i) => {
        lines.push(
          `${pad((i + 1) * (BUCKET_MS / 1000), 3)} ${pad(b.renderFps, 5)} ${pad(b.detectFps, 4)} ` +
            `${pad(b.cameraFps, 4)} ${pad(b.detectMs, 6)} ${pad(b.latencyMs, 6)} ${pad(b.maxFrameMs, 6)} ${pad(b.foundPct, 5)}`,
        );
      });
    }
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
