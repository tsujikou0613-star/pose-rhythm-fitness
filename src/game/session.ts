import type { AppConfig } from '../config';
import { TRACKED_POINTS, type PoseFrame } from '../pose/landmarks';
import type { Target } from './body';
import type { Chart, Note } from './chart';
import { Judge, type Grade, type JudgeEvent, type LimbPoint } from './judge';
import { ScoreKeeper, type ScoreSummary } from './score';

// 1回のプレイ。譜面・判定・スコアをまとめ、描画に必要な情報を出す。画面や音には触れない。

/** 画面に出す判定の演出 */
export interface HitEffect {
  target: number;
  grade: Grade;
  /** 発生した曲の時刻（秒） */
  at: number;
}

export interface VisibleNote {
  target: number;
  /** 0 で中心を出発、1 でターゲットに到達 */
  progress: number;
}

export class PlaySession {
  readonly score: ScoreKeeper;
  readonly effects: HitEffect[] = [];
  /** まだ取り出されていない判定（効果音を鳴らす側が takeGrades で受け取る） */
  private newGrades: Grade[] = [];
  private readonly judge: Judge;
  private readonly notes: readonly Note[];
  private lastPoseTimeMs = -1;
  private lastSampleTime = -Infinity;
  /** これより前のノーツは描く必要がない */
  private firstVisible = 0;

  constructor(
    chart: Chart,
    targets: readonly Target[],
    aspect: number,
    private readonly cfg: AppConfig,
  ) {
    this.notes = chart.notes;
    this.judge = new Judge(chart.notes, targets, aspect, cfg.judge);
    this.score = new ScoreKeeper(chart.notes.length, cfg.score);
  }

  /**
   * 新しい姿勢を判定にかける。同じ姿勢は1回だけ処理する。
   * captureSongTime は、その姿勢が撮影された瞬間の曲の時刻（判定タイミングの補正も済ませた値）。
   * 画面に出るのが遅れても、撮影された時刻で判定するので、認識の遅さで不利にならない。
   */
  feedPose(pose: PoseFrame, captureSongTime: number): void {
    if (pose.timeMs === this.lastPoseTimeMs) return;
    this.lastPoseTimeMs = pose.timeMs;
    const limbs: LimbPoint[] = TRACKED_POINTS.map((tp) => {
      const j = pose.joints[tp.index];
      return { kind: tp.kind, x: j?.x ?? 0, y: j?.y ?? 0, v: j?.v ?? 0 };
    });
    this.lastSampleTime = captureSongTime;
    this.record(this.judge.feed({ time: captureSongTime, limbs }), captureSongTime);
  }

  /** 毎フレーム呼ぶ。取り逃したノーツを MISS にする */
  update(songNow: number): void {
    // まだ届いていない姿勢でヒットする可能性があるあいだは MISS にしない。
    // ただし体を見失っているときは、0.5秒待って打ち切る
    const judgedUntil = Math.max(this.lastSampleTime, songNow - 0.5);
    this.record(this.judge.advance(judgedUntil), songNow);
    while (this.effects.length > 0 && songNow - this.effects[0]!.at > 1) this.effects.shift();
  }

  private record(events: JudgeEvent[], at: number): void {
    for (const ev of events) {
      this.score.apply(ev);
      this.effects.push({ target: ev.note.target, grade: ev.grade, at });
      this.newGrades.push(ev.grade);
    }
  }

  /** 前回の呼び出しのあとに確定した判定を、確定した順に返す */
  takeGrades(): Grade[] {
    const out = this.newGrades;
    this.newGrades = [];
    return out;
  }

  /** いま画面に出すノーツ（まだ判定されていないもの） */
  visibleNotes(songNow: number): VisibleNote[] {
    const approach = this.cfg.noteApproachSec;
    const out: VisibleNote[] = [];
    while (this.firstVisible < this.notes.length && this.judge.grades[this.firstVisible] !== null) {
      this.firstVisible++;
    }
    for (let i = this.firstVisible; i < this.notes.length; i++) {
      const n = this.notes[i]!;
      if (n.time - approach > songNow) break;
      if (this.judge.grades[i] !== null) continue;
      out.push({ target: n.target, progress: 1 - (n.time - songNow) / approach });
    }
    return out;
  }

  get allJudged(): boolean {
    return this.judge.finished;
  }

  summary(): ScoreSummary {
    return this.score.summary();
  }
}
