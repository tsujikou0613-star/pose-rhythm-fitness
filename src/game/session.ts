import type { AppConfig } from '../config';
import { LM, TRACKED_POINTS, type PoseFrame } from '../pose/landmarks';
import { slidePoint, type Target, type Vec } from './body';
import { flattenNotes, type Chart, type Note } from './chart';
import { FeverMeter } from './fever';
import { JumpDetector } from './jump';
import { Judge, type Grade, type JudgeEvent, type LimbPoint } from './judge';
import { ScoreKeeper, type ScoreSummary } from './score';
import { StepCounter } from './steps';

// 1回のプレイ。譜面・判定・スコアをまとめ、描画に必要な情報を出す。画面や音には触れない。

/** 画面に出す判定の演出 */
export interface HitEffect {
  target: number;
  grade: Grade;
  /** 発生した曲の時刻（秒） */
  at: number;
  /** 通し番号（演出の火花の散り方を1つずつ変えるのに使う） */
  id: number;
}

/** 確定した判定1つ（効果音を鳴らす側へ渡す） */
export interface HitEvent {
  grade: Grade;
  /** 何で取るノーツか。slide はスワイプの終点、step はダッシュ区間の1歩、dash はダッシュ区間の結果 */
  kind: 'hand' | 'foot' | 'jump' | 'slide' | 'step' | 'dash';
  /** この判定のあとのコンボ数 */
  combo: number;
  /** MISS で切れたコンボ数（切れていなければ 0） */
  brokenCombo: number;
  /** フィーバー中に取ったか */
  fever: boolean;
  /** この判定でフィーバーに入ったか */
  feverStart: boolean;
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

/**
 * スワイプの道筋に置く通過点の位置（0 が始点、1 が終点）。
 * 玉がそこを通る時刻に、手もその近くを通っていなければ、終点は取れない。
 * 道筋の中央に1つ。始点・終点の輪から十分に離れているので、そこで待っているだけでは通ったことにならない。
 */
const SLIDE_CHECKPOINTS = [0.5];
/** 通過点の判定円の大きさ（手の判定円に対する倍率）。腕の振り方の個人差を吸収するため広め */
const SLIDE_CHECKPOINT_RADIUS = 1.4;
/**
 * 通過点を通る時刻のずれの上限（スワイプの長さに対する割合）。判定の許容幅より広くはしない。
 * 始点で待ってから終点へ飛ぶ動きも、先に終点へ行って待つ動きも、中央を通る時刻が大きくずれるので通らない。
 */
const SLIDE_CHECKPOINT_TIMING = 0.3;

/** 画面に出すダッシュ区間 */
export interface VisibleDash {
  /** 流れてくる面の先頭の位置。0 で体の中心を出発、1 で床の線に着く（＝区間の始まり）。そのあとは 1 より大きい */
  head: number;
  /** 面のうしろの端の位置。1 で床の線に着く（＝区間の終わり） */
  tail: number;
  active: boolean;
  /** 残り時間の割合（1 で始まったばかり、0 で終わり） */
  remaining: number;
  steps: number;
  /** PERFECT になる歩数 */
  goal: number;
  /** 最後に1歩を数えてからの秒数（足元を光らせるのに使う） */
  sinceStep: number;
}

interface DashState {
  time: number;
  sec: number;
  goal: number;
  steps: number;
  grade: Grade | null;
}

/** 判定の単位。mid はスワイプの通過点（点数はなく、終点を取れるかどうかだけに使う） */
interface JudgeNote {
  time: number;
  target: number;
  source: number;
  part: 'tap' | 'head' | 'tail' | 'mid';
}

interface Slide {
  note: Note;
  head: number;
  tail: number;
  mids: number[];
}

/**
 * 床の高さを決めるのにさかのぼる時間（秒）。1回のジャンプで浮いている時間（長くて 0.5 秒ほど）より長くする。
 * 長すぎると、カメラから離れる向きにゆっくり歩いただけでジャンプとみなしてしまう
 */
const JUMP_FLOOR_WINDOW_SEC = 0.7;
/**
 * 跳ぶノーツは、位置で取るふつうのターゲットと同じ判定のしくみに乗せる。
 * 画面の外に「ジャンプ中だけ手足が入る見えないターゲット」を置き、
 * ジャンプ中かどうかを表す仮の点を、そこ（JUMP_ON）か離れた場所（JUMP_OFF）に置く。
 */
const JUMP_ON = { x: -10, y: -10 };
const JUMP_OFF = { x: -20, y: -10 };

export class PlaySession {
  readonly score: ScoreKeeper;
  readonly fever: FeverMeter;
  readonly effects: HitEffect[] = [];
  /** まだ取り出されていない判定（効果音を鳴らす側が takeHits で受け取る） */
  private newHits: HitEvent[] = [];
  private effectCount = 0;
  private readonly judge: Judge;
  /** 判定の単位に分けたノーツ（スワイプは始点・通過点・終点に分かれる） */
  private readonly notes: readonly JudgeNote[];
  private readonly chartNotes: readonly Note[];
  private readonly slides: Slide[] = [];
  private readonly slideOfTail = new Map<number, Slide>();
  /** 玉に合わせて通れた通過点 */
  private readonly passedMids = new Set<number>();
  private readonly jump: JumpDetector | null = null;
  private readonly steps: StepCounter | null = null;
  private readonly dashes: DashState[];
  private readonly jumpIndex: number;
  private lastStepAt = -Infinity;
  private lastPoseTimeMs = -1;
  private lastSampleTime = -Infinity;
  /** これより前のノーツは描く必要がない */
  private firstVisible = 0;

  constructor(
    chart: Chart,
    private readonly targets: readonly Target[],
    aspect: number,
    private readonly cfg: AppConfig,
    /** ノーツが流れ出す中心。スワイプの道筋を決めるのに使う */
    origin: Vec,
  ) {
    // スワイプの通過点は、道筋の上に置いた「見えないターゲット」として判定にかける
    const judgeTargets: Target[] = [...targets];
    const jumpIndex = targets.findIndex((t) => t.move === 'jump');
    const jumpTarget = targets[jumpIndex];
    this.jumpIndex = jumpIndex;
    this.dashes = (chart.dashes ?? []).map((d) => ({
      time: d.time,
      sec: d.sec,
      goal: Math.max(2, Math.round(d.sec * cfg.dash.stepsPerSec)),
      steps: 0,
      grade: null,
    }));
    if (jumpTarget) {
      // 足踏みは、ジャンプより低い上げ方でも数える
      const stepRise = (jumpTarget.footRadius * cfg.dash.stepRise) / cfg.targets.jumpRise;
      this.steps = new StepCounter(stepRise, JUMP_FLOOR_WINDOW_SEC);
      this.jump = new JumpDetector(jumpTarget.footRadius, JUMP_FLOOR_WINDOW_SEC);
      judgeTargets[jumpIndex] = { ...jumpTarget, ...JUMP_ON, handRadius: 0.01, footRadius: 0 };
    }
    const notes: JudgeNote[] = flattenNotes(chart.notes);
    chart.notes.forEach((note, source) => {
      if (note.slideTo === undefined || note.slideSec === undefined) return;
      const from = targets[note.target];
      const to = targets[note.slideTo];
      if (!from || !to) return;
      for (const k of SLIDE_CHECKPOINTS) {
        const p = slidePoint(from, to, origin, k);
        notes.push({ time: note.time + note.slideSec * k, target: judgeTargets.length, source, part: 'mid' });
        judgeTargets.push({
          ...from,
          id: judgeTargets.length,
          x: p.x,
          y: p.y,
          handRadius: from.handRadius * SLIDE_CHECKPOINT_RADIUS,
          footRadius: 0,
        });
      }
    });
    notes.sort((a, b) => a.time - b.time);
    this.notes = notes;
    this.chartNotes = chart.notes;

    chart.notes.forEach((note, source) => {
      if (note.slideTo === undefined) return;
      const find = (part: JudgeNote['part']) =>
        notes.flatMap((f, i) => (f.source === source && f.part === part ? [i] : []));
      const slide: Slide = { note, head: find('head')[0]!, tail: find('tail')[0]!, mids: find('mid') };
      this.slides.push(slide);
      this.slideOfTail.set(slide.tail, slide);
    });
    this.judge = new Judge(notes, judgeTargets, aspect, cfg.judge);
    this.fever = new FeverMeter(cfg.fever);
    // ダッシュ区間は、1つを1ノーツぶんとして数える
    this.score = new ScoreKeeper(notes.filter((n) => n.part !== 'mid').length + this.dashes.length, cfg.score);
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
    if (this.jump) {
      const left = pose.joints[LM.LEFT_ANKLE];
      const right = pose.joints[LM.RIGHT_ANKLE];
      const min = this.cfg.judge.minVisibility;
      const visible = !!left && !!right && left.v >= min && right.v >= min;
      const airborne = this.jump.feed(captureSongTime, left?.y ?? 0, right?.y ?? 0, visible);
      limbs.push({ kind: 'hand', ...(airborne ? JUMP_ON : JUMP_OFF), v: 1 });
      // 足踏みは区間の外でも見続ける（床の高さと、上げ下ろしの状態を保つため）。数えるのは区間の中だけ
      const stepped = this.steps?.feed(captureSongTime, left?.y ?? 0, right?.y ?? 0, visible) ?? 0;
      const dash = this.dashes.find(
        (d) => d.grade === null && captureSongTime >= d.time && captureSongTime <= d.time + d.sec,
      );
      if (dash && stepped > 0) this.recordStep(dash, captureSongTime);
    }
    this.lastSampleTime = captureSongTime;
    this.record(this.judge.feed({ time: captureSongTime, limbs }), captureSongTime);
  }

  /** 毎フレーム呼ぶ。取り逃したノーツを MISS にする */
  update(songNow: number): void {
    // まだ届いていない姿勢でヒットする可能性があるあいだは MISS にしない。
    // ただし体を見失っているときは、0.5秒待って打ち切る
    const judgedUntil = Math.max(this.lastSampleTime, songNow - 0.5);
    this.record(this.judge.advance(judgedUntil), songNow);
    for (const d of this.dashes) {
      if (d.grade === null && judgedUntil > d.time + d.sec) this.finishDash(d, songNow);
    }
    while (this.effects.length > 0 && songNow - this.effects[0]!.at > 1) this.effects.shift();
  }

  private record(events: JudgeEvent[], at: number): void {
    for (let ev of events) {
      const part = this.notes[ev.noteIndex]!.part;
      if (part === 'mid') {
        // 通過点は点数にも演出にもしない。玉に合わせて通れたかだけを覚えておく
        const slideSec = this.slideSecOf(ev.noteIndex);
        if (ev.grade !== 'miss' && Math.abs(ev.errorSec) <= slideSec * SLIDE_CHECKPOINT_TIMING + 1e-9) {
          this.passedMids.add(ev.noteIndex);
        }
        continue;
      }
      if (part === 'tail' && ev.grade !== 'miss') {
        // 玉に合わせて道筋をなぞっていなければ、終点に手があっても取れない。
        // まだ結果の出ていない通過点は、この時点で終点にいる以上もう通れないので、通らなかったとみなす
        const slide = this.slideOfTail.get(ev.noteIndex)!;
        const traced = slide.mids.every((i) => this.passedMids.has(i));
        if (!traced) ev = { ...ev, grade: 'miss', errorSec: 0 };
      }
      const before = this.score.combo;
      // ゲージを満タンにした1つは倍にせず、その次から倍にする
      const multiplier = this.fever.multiplier(at);
      this.score.apply(ev, multiplier);
      const feverStart = this.fever.onGrade(ev.grade, at);
      this.effects.push({ target: ev.note.target, grade: ev.grade, at, id: this.effectCount++ });
      const target = this.targets[ev.note.target];
      this.newHits.push({
        grade: ev.grade,
        kind: target?.move === 'jump' ? 'jump' : part === 'tail' ? 'slide' : target?.kind === 'foot' ? 'foot' : 'hand',
        combo: this.score.combo,
        brokenCombo: ev.grade === 'miss' ? before : 0,
        fever: multiplier > 1 && ev.grade !== 'miss',
        feverStart,
      });
    }
  }

  /** ダッシュ区間の1歩。目標の歩数までは点が入り、コンボが伸び、フィーバーのゲージがたまる */
  private recordStep(dash: DashState, at: number): void {
    dash.steps++;
    this.lastStepAt = at;
    const counted = dash.steps <= dash.goal;
    const multiplier = this.fever.multiplier(at);
    let feverStart = false;
    if (counted) {
      this.score.step(this.cfg.dash.stepPoints, multiplier);
      feverStart = this.fever.add(this.cfg.dash.feverGain, at);
    }
    this.newHits.push({
      grade: 'perfect',
      kind: 'step',
      combo: this.score.combo,
      brokenCombo: 0,
      fever: counted && multiplier > 1,
      feverStart,
    });
  }

  /** ダッシュ区間の結果を、歩数から決める */
  private finishDash(dash: DashState, at: number): void {
    const grade: Grade = dash.steps >= dash.goal ? 'perfect' : dash.steps >= Math.ceil(dash.goal / 2) ? 'good' : 'miss';
    dash.grade = grade;
    const before = this.score.combo;
    const multiplier = this.fever.multiplier(at);
    this.score.apply({ noteIndex: -1, note: { time: dash.time + dash.sec, target: this.jumpIndex }, grade, errorSec: 0 }, multiplier);
    const feverStart = this.fever.onGrade(grade, at);
    if (this.jumpIndex >= 0) this.effects.push({ target: this.jumpIndex, grade, at, id: this.effectCount++ });
    this.newHits.push({
      grade,
      kind: 'dash',
      combo: this.score.combo,
      brokenCombo: grade === 'miss' ? before : 0,
      fever: multiplier > 1 && grade !== 'miss',
      feverStart,
    });
  }

  /** いま画面に出すダッシュ区間（予告中か、区間の途中のもの） */
  visibleDash(songNow: number): VisibleDash | null {
    const approach = this.cfg.noteApproachSec;
    for (const d of this.dashes) {
      if (d.grade !== null || songNow > d.time + d.sec) continue;
      if (d.time - approach > songNow) return null;
      return {
        head: 1 - (d.time - songNow) / approach,
        tail: 1 - (d.time + d.sec - songNow) / approach,
        active: songNow >= d.time,
        remaining: Math.max(0, Math.min(1, (d.time + d.sec - songNow) / d.sec)),
        steps: d.steps,
        goal: d.goal,
        sinceStep: songNow - this.lastStepAt,
      };
    }
    return null;
  }

  private slideSecOf(noteIndex: number): number {
    return this.chartNotes[this.notes[noteIndex]!.source]?.slideSec ?? 0;
  }

  /** 前回の呼び出しのあとに確定した判定を、確定した順に返す */
  takeHits(): HitEvent[] {
    const out = this.newHits;
    this.newHits = [];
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
      if (n.part === 'tail' || n.part === 'mid') continue; // スワイプの終点と通過点は visibleSlides が描く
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
    return this.judge.finished && this.dashes.every((d) => d.grade !== null);
  }

  summary(): ScoreSummary {
    return this.score.summary();
  }
}
