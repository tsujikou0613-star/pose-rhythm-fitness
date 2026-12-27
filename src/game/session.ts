import type { AppConfig } from '../config';
import { TRACKED_POINTS, type PoseFrame } from '../pose/landmarks';
import type { Target } from './body';
import { flattenNotes, type Chart, type FlatNote, type Note } from './chart';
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

/** 画面に出すスワイプ（始点から終点へ手を動かすロングノーツ） */
export interface VisibleSlide {
  from: number;
  to: number;
  /** 0 で始点、1 で終点。始まる前は負 */
  progress: number;
  /** 始点がもう判定されたか（されたあとは、動く玉だけを追えばよい） */
  started: boolean;
}

export class PlaySession {
  readonly score: ScoreKeeper;
  readonly effects: HitEffect[] = [];
  /** まだ取り出されていない判定（効果音を鳴らす側が takeGrades で受け取る） */
  private newGrades: Grade[] = [];
  private readonly judge: Judge;
  /** 判定の単位に分けたノーツ（スワイプは始点と終点の2つ） */
  private readonly notes: readonly FlatNote[];
  private readonly slides: { note: Note; head: number; tail: number }[] = [];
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
    this.notes = flattenNotes(chart.notes);
    chart.notes.forEach((note, source) => {
      if (note.slideTo === undefined) return;
      const head = this.notes.findIndex((f) => f.source === source && f.part === 'head');
      const tail = this.notes.findIndex((f) => f.source === source && f.part === 'tail');
      this.slides.push({ note, head, tail });
    });
    this.judge = new Judge(this.notes, targets, aspect, cfg.judge);
    this.score = new ScoreKeeper(this.notes.length, cfg.score);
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
      if (n.part === 'tail') continue; // スワイプの終点は visibleSlides が描く
      out.push({ target: n.target, progress: 1 - (n.time - songNow) / approach });
    }
    return out;
  }

  /** いま画面に出すスワイプ（終点がまだ判定されていないもの） */
  visibleSlides(songNow: number): VisibleSlide[] {
    const approach = this.cfg.noteApproachSec;
    const out: VisibleSlide[] = [];
    for (const s of this.slides) {
      if (s.note.time - approach > songNow) break;
      if (this.judge.grades[s.tail] !== null) continue;
      out.push({
        from: s.note.target,
        to: s.note.slideTo!,
        progress: (songNow - s.note.time) / s.note.slideSec!,
        started: this.judge.grades[s.head] !== null,
      });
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
