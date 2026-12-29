import { describe, expect, it } from 'vitest';
import { renderBeat } from '../audio/beatSynth';
import { loadConfig } from '../config';
import { LM, type PoseFrame } from '../pose/landmarks';
import { layoutTargets, measureBody, noteOrigin, type Vec } from './body';
import { DIFFICULTIES, flattenNotes, generateChart, type Chart } from './chart';
import { ScoreKeeper } from './score';
import { PlaySession } from './session';
import { makePose, poseForNotes } from './testPose';

const cfg = loadConfig('');
const ASPECT = 0.75;
const body = measureBody(makePose(), ASPECT);
const targets = layoutTargets(body, ASPECT, cfg.targets);
const origin = noteOrigin(body);
const analysis = renderBeat({ bpm: 120, sampleRate: 2000 }).analysis;

function chartOf(difficulty: 'easy' | 'normal' | 'hard'): Chart {
  return generateChart(analysis, {
    difficulty: DIFFICULTIES[difficulty],
    safety: cfg.chart.safety,
    seed: 3,
    jump: true,
    leadInSec: cfg.chart.leadInSec,
    tailSec: cfg.chart.tailSec,
  });
}

const playerPose = (chart: Chart, t: number, reach: number, lateSec: number, skip?: (i: number) => boolean) =>
  poseForNotes(chart.notes, targets, t - lateSec, reach, skip);

/** fps 回/秒で姿勢を撮影し、delaySec 遅れて届く環境でプレイする */
function play(chart: Chart, fps: number, delaySec: number, lateSec = 0, skip?: (i: number) => boolean) {
  const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
  const pending: { arrive: number; pose: PoseFrame; capture: number }[] = [];
  let nextCapture = 0;
  for (let now = 0; now < analysis.duration + 1; now += 1 / 60) {
    if (now >= nextCapture) {
      pending.push({
        arrive: now + delaySec,
        capture: now,
        pose: { joints: playerPose(chart, now, 0.12, lateSec, skip), timeMs: now * 1000 },
      });
      nextCapture += 1 / fps;
    }
    while (pending.length > 0 && pending[0]!.arrive <= now) {
      const p = pending.shift()!;
      s.feedPose(p.pose, p.capture);
    }
    s.update(now);
  }
  return s;
}

describe('PlaySession（譜面・判定・スコアの通し）', () => {
  it('確定した判定は takeHits で1回だけ受け取れる（効果音用）', () => {
    const chart = chartOf('normal');
    const s = play(chart, 30, 0.05);
    const hits = s.takeHits();
    expect(hits).toHaveLength(flattenNotes(chart.notes).length);
    expect(hits.every((h) => h.grade === 'perfect')).toBe(true);
    // コンボは切れずに増えつづけ、ノーツの種類も伝わる
    hits.forEach((h, i) => expect(h.combo).toBeGreaterThanOrEqual(i === 0 ? 1 : hits[i - 1]!.combo));
    expect(hits.at(-1)!.combo).toBe(s.summary().maxCombo);
    expect(new Set(hits.map((h) => h.kind))).toEqual(new Set(['hand', 'foot', 'jump', 'kick', 'slide']));
    expect(s.takeHits()).toHaveLength(0);
  });

  it('取り続けるとフィーバーに入り、そのあいだは点数が倍になる', () => {
    const chart = chartOf('normal');
    const s = play(chart, 30, 0.05);
    const hits = s.takeHits();
    const starts = hits.flatMap((h, i) => (h.feverStart ? [i] : []));
    expect(starts[0]).toBe(cfg.fever.hitsToFill - 1);
    expect(s.fever.count).toBe(starts.length);
    // 満タンにした1つは倍にならず、その次から倍になる
    expect(hits[starts[0]!]!.fever).toBe(false);
    expect(hits[starts[0]! + 1]!.fever).toBe(true);
    // 倍なしで数えた点数より高い
    const plain = new ScoreKeeper(hits.length, cfg.score);
    for (const h of hits) plain.apply({ noteIndex: 0, note: { time: 0, target: 0 }, grade: h.grade, errorSec: 0 });
    expect(s.score.score).toBeGreaterThan(plain.score);
    expect(s.summary().rank).toBe('S');
  });

  it('MISS でコンボが切れると、切れたコンボ数が伝わる', () => {
    const chart = chartOf('normal');
    const s = play(chart, 30, 0.05, 0, (i) => i === 12);
    const miss = s.takeHits().find((h) => h.grade === 'miss')!;
    expect(miss.combo).toBe(0);
    expect(miss.brokenCombo).toBeGreaterThan(0);
  });

  it('自動生成した譜面は、譜面どおりに動けば全部 PERFECT で取れる', () => {
    for (const d of ['easy', 'normal', 'hard'] as const) {
      const chart = chartOf(d);
      const r = play(chart, 30, 0.05).summary();
      // スワイプは始点と終点の2つとして数える
      expect(chart.notes.some((n) => n.slideTo !== undefined), d).toBe(true);
      expect(r.total, d).toBe(flattenNotes(chart.notes).length);
      expect(r.perfect, d).toBe(r.total);
      expect(r.rank, d).toBe('S');
    }
  });

  it('認識が遅い端末（12回/秒、遅れ 0.15 秒）でも、譜面どおりに動けば全部取れる', () => {
    const r = play(chartOf('normal'), 12, 0.15).summary();
    expect(r.miss).toBe(0);
    expect(r.hitRate).toBe(1);
  });

  it('少し遅れて動くと GOOD、大きく遅れると MISS になる', () => {
    const chart = chartOf('easy');
    const good = play(chart, 30, 0.05, 0.3).summary();
    // スワイプの終点は、動いている手が輪に入った時点で取れるので、遅れが小さく出ることがある
    expect(good.miss).toBe(0);
    // 連続ジャンプも、遅れて跳んだ1つ前のジャンプが次の拍に近くなることがある
    expect(good.good).toBeGreaterThan(good.total * 0.7);
    expect(good.meanErrorSec).toBeGreaterThan(0.1);
    const miss = play(chart, 30, 0.05, 0.6).summary();
    expect(miss.miss).toBeGreaterThan(miss.total * 0.8);
  });

  it('スワイプは、始点と終点をそれぞれ判定する', () => {
    const chart: Chart = { notes: [{ time: 2, target: 2, slideTo: 0, slideSec: 1 }] };
    const run = (pose: (t: number) => ReturnType<typeof makePose>) => {
      const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
      for (let now = 0; now < 5; now += 1 / 30) {
        s.feedPose({ joints: pose(now), timeMs: now * 1000 }, now);
        s.update(now);
      }
      return s.summary();
    };
    // 始点から終点まで手を動かす
    const full = run((t) => poseForNotes(chart.notes, targets, t));
    expect([full.total, full.perfect]).toEqual([2, 2]);
    // 始点だけ取って手を下ろす
    const headOnly = run((t) => poseForNotes([{ time: 2, target: 2 }], targets, t));
    expect([headOnly.perfect, headOnly.miss]).toEqual([1, 1]);
  });

  it('スワイプは、玉に合わせてなぞらないと終点が取れない', () => {
    const chart: Chart = { notes: [{ time: 2, target: 2, slideTo: 0, slideSec: 1 }] };
    const run = (handAt: (t: number) => number | null) => {
      const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
      for (let now = 0; now < 5; now += 1 / 30) {
        const target = handAt(now);
        const notes = target === null ? [] : [{ time: now, target }];
        s.feedPose({ joints: poseForNotes(notes, targets, now), timeMs: now * 1000 }, now);
        s.update(now);
      }
      return s.summary();
    };
    // 始点で待ち、終わりぎわに終点へ飛ぶ
    const jump = run((t) => (t < 1.8 ? null : t < 2.9 ? 2 : 0));
    expect([jump.perfect, jump.miss]).toEqual([1, 1]);
    // 始点を取ったら、すぐ終点へ行って待つ
    const rush = run((t) => (t < 1.8 ? null : t < 2.1 ? 2 : 0));
    expect([rush.perfect, rush.miss]).toEqual([1, 1]);
    // 始点を取らず、終点にだけ手を置く
    const tailOnly = run((t) => (t < 2.8 ? null : 0));
    expect(tailOnly.miss).toBe(2);
  });

  it('スワイプは、腕をまっすぐ動かしても、弧を描いて動かしても取れる', () => {
    const chart: Chart = { notes: [{ time: 2, target: 2, slideTo: 0, slideSec: 1 }] };
    for (const o of [origin, undefined]) {
      const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
      for (let now = 0; now < 5; now += 1 / 30) {
        s.feedPose({ joints: poseForNotes(chart.notes, targets, now, 0.12, () => false, o), timeMs: now * 1000 }, now);
        s.update(now);
      }
      expect(s.summary().perfect).toBe(2);
    }
    // 少し早め・少し遅めになぞっても取れる
    for (const late of [-0.15, 0.15]) {
      const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
      for (let now = 0; now < 5; now += 1 / 30) {
        s.feedPose({ joints: poseForNotes(chart.notes, targets, now - late), timeMs: now * 1000 }, now);
        s.update(now);
      }
      expect(s.summary().miss, String(late)).toBe(0);
    }
  });

  it('スワイプは、終点が判定されるまで画面に出る', () => {
    const chart: Chart = { notes: [{ time: 2, target: 2, slideTo: 0, slideSec: 1 }] };
    const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
    expect(s.visibleSlides(0)).toHaveLength(0);
    const before = s.visibleSlides(1.5);
    expect(before).toHaveLength(1);
    expect(before[0]!.progress).toBeLessThan(0);
    expect(s.visibleSlides(2.5)[0]!.progress).toBeCloseTo(0.5, 6);
    // 始点のノーツは流れてくるが、終点はノーツとしては出さない
    expect(s.visibleNotes(1.5).map((n) => n.target)).toEqual([2]);
    s.update(10);
    expect(s.visibleSlides(10)).toHaveLength(0);
  });

  describe('蹴り', () => {
    const KICK = 10;
    const band = targets[KICK]!;
    const chart: Chart = { notes: [{ time: 2, target: KICK }] };
    /** 時刻ごとの足首の位置（[左, 右]。null なら立ったまま）を与えてプレイする */
    const run = (ankles: (t: number) => [Vec | null, Vec | null], fps = 30) => {
      const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
      for (let now = 0; now < 4; now += 1 / fps) {
        const joints = makePose();
        const [l, r] = ankles(now);
        if (l) joints[LM.LEFT_ANKLE] = { ...l, v: 0.9 };
        if (r) joints[LM.RIGHT_ANKLE] = { ...r, v: 0.9 };
        s.feedPose({ joints, timeMs: now * 1000 }, now);
        s.update(now);
      }
      return s;
    };
    const stand = makePose();
    const floorY = stand[LM.RIGHT_ANKLE]!.y;
    /** at の前後 hold 秒だけ、足首を (x, 床から leg×height の高さ) へ上げる */
    const kickAt = (at: number, x: number, height: number, hold = 0.1) => (t: number): Vec | null =>
      Math.abs(t - at) <= hold ? { x, y: floorY - body.legLength * height } : null;

    it('帯は腰の高さにあり、体の正面をまたいで左右に広がる', () => {
      expect(band.move).toBe('kick');
      expect(band.y).toBeGreaterThan(body.hipCenter.y - body.legLength * 0.2);
      expect(band.y).toBeLessThan(body.hipCenter.y + body.legLength * 0.3);
      expect(band.x).toBeCloseTo(body.hipCenter.x);
      expect(band.rect!.halfW).toBeGreaterThan(body.legLength * 0.8);
    });

    it('どちらの足で、正面・右・左のどこへ蹴っても取れる', () => {
      const side = band.rect!.halfW / ASPECT;
      for (const x of [band.x, band.x - side * 0.8, band.x + side * 0.8]) {
        const right = run((t) => [null, kickAt(2, x, 0.9)(t)]);
        expect(right.summary().perfect, `右足 x=${x}`).toBe(1);
        const left = run((t) => [kickAt(2, x, 0.9)(t), null]);
        expect(left.summary().perfect, `左足 x=${x}`).toBe(1);
      }
      expect(run((t) => [null, kickAt(2, band.x, 0.9)(t)]).takeHits()[0]!.kind).toBe('kick');
    });

    it('足を止めておかなくても、通り抜ければ取れる（認識が遅い端末でも）', () => {
      // 0.07 秒だけ腰の高さにある蹴り。15回/秒だと、帯の中にいる瞬間が写らないことがある
      for (const fps of [30, 15, 10]) {
        const s = run((t) => [null, kickAt(2.03, band.x, 0.9, 0.035)(t)], fps);
        const r = s.summary();
        expect(r.perfect + r.good, `${fps}`).toBe(1);
      }
    });

    it('タイミングは広めに取る：0.15 秒ずれても PERFECT、0.35 秒ずれても GOOD、0.6 秒ずれたら MISS', () => {
      for (const sign of [-1, 1]) {
        expect(run((t) => [null, kickAt(2 + sign * 0.15, band.x, 0.9, 0.04)(t)]).summary().perfect).toBe(1);
        expect(run((t) => [null, kickAt(2 + sign * 0.33, band.x, 0.9, 0.04)(t)]).summary().good).toBe(1);
        expect(run((t) => [null, kickAt(2 + sign * 0.6, band.x, 0.9, 0.04)(t)]).summary().miss).toBe(1);
      }
    });

    it('立ったまま、ひざの高さまでの蹴り、ジャンプでは取れない', () => {
      expect(run(() => [null, null]).summary().miss).toBe(1);
      expect(run((t) => [null, kickAt(2, band.x - 0.1, 0.45)(t)]).summary().miss).toBe(1);
      const jump = (t: number): Vec | null => kickAt(2, stand[LM.RIGHT_ANKLE]!.x, 0.2)(t);
      expect(run((t) => [jump(t), jump(t)]).summary().miss).toBe(1);
    });

    it('手を腰の高さに置いていても取れない', () => {
      const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
      for (let now = 0; now < 4; now += 1 / 30) {
        const joints = makePose();
        joints[LM.RIGHT_WRIST] = { x: band.x, y: band.y, v: 0.9 };
        s.feedPose({ joints, timeMs: now * 1000 }, now);
        s.update(now);
      }
      expect(s.summary().miss).toBe(1);
    });

    it('蹴りの許容幅が長くても、ほかのノーツの MISS は遅れない', () => {
      const mixed: Chart = { notes: [{ time: 2, target: KICK }, { time: 2.7, target: 0 }] };
      const s = new PlaySession(mixed, targets, ASPECT, cfg, origin);
      s.feedPose({ joints: makePose(), timeMs: 0 }, 0);
      s.update(2.85); // 2.35 秒までの姿勢は届いているとみなす時刻
      expect(s.summary().miss).toBe(0); // 蹴りはまだ間に合う
      s.update(2.95);
      expect(s.summary().miss).toBe(1);
      s.update(3.5);
      expect(s.summary().miss).toBe(2);
    });
  });

  it('跳ぶノーツは、両足が浮いたときだけ取れる', () => {
    const chart: Chart = { notes: [{ time: 2, target: 9 }] };
    const jumpRise = targets[9]!.footRadius;
    const run = (lift: (t: number) => [number, number]) => {
      const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
      for (let now = 0; now < 4; now += 1 / 30) {
        const joints = makePose();
        const [l, r] = lift(now);
        joints[LM.LEFT_ANKLE]!.y -= l;
        joints[LM.RIGHT_ANKLE]!.y -= r;
        s.feedPose({ joints, timeMs: now * 1000 }, now);
        s.update(now);
      }
      return s.summary();
    };
    const air = (t: number) => (Math.abs(t - 2) < 0.15 ? jumpRise * 2 : 0);
    // 両足で跳ぶ
    expect(run((t) => [air(t), air(t)]).perfect).toBe(1);
    // 片足だけ上げる（蹴り上げ・踏み出し）
    expect(run((t) => [air(t), 0]).miss).toBe(1);
    // 立ったまま
    expect(run(() => [0, 0]).miss).toBe(1);
    // 浮き方が足りない
    expect(run((t) => [air(t) * 0.2, air(t) * 0.2]).miss).toBe(1);
    // 手を足元に下ろしても取れない
    const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
    for (let now = 0; now < 4; now += 1 / 30) {
      const joints = makePose();
      joints[LM.LEFT_WRIST] = { x: targets[9]!.x, y: targets[9]!.y, v: 0.9 };
      s.feedPose({ joints, timeMs: now * 1000 }, now);
      s.update(now);
    }
    expect(s.summary().miss).toBe(1);
  });

  it('立ち位置が前後にずれて床の高さが変わっても、跳んでいないのに取れたりしない', () => {
    const chart: Chart = { notes: [{ time: 2, target: 9 }] };
    const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
    for (let now = 0; now < 4; now += 1 / 30) {
      const joints = makePose();
      // 4秒かけてゆっくり、足首が画面の上へずれていく（カメラから離れていく）
      const drift = targets[9]!.footRadius * 3 * (now / 4);
      joints[LM.LEFT_ANKLE]!.y -= drift;
      joints[LM.RIGHT_ANKLE]!.y -= drift;
      s.feedPose({ joints, timeMs: now * 1000 }, now);
      s.update(now);
    }
    expect(s.summary().miss).toBe(1);
  });

  it('動かなければ全部 MISS で、スコアは 0', () => {
    const chart = chartOf('normal');
    const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
    for (let now = 0; now < analysis.duration + 1; now += 1 / 30) {
      s.feedPose({ joints: makePose(), timeMs: now * 1000 }, now);
      s.update(now);
    }
    const r = s.summary();
    expect(r.miss).toBe(flattenNotes(chart.notes).length);
    expect(r.score).toBe(0);
    expect(s.allJudged).toBe(true);
  });

  it('体を見失っていても、ノーツは時間切れで MISS になり、曲が終われる', () => {
    const chart = chartOf('easy');
    const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
    for (let now = 0; now < analysis.duration + 1; now += 1 / 30) s.update(now);
    expect(s.allJudged).toBe(true);
  });

  it('ノーツは到達の少し前から画面に出て、中心からターゲットへ進む', () => {
    const chart = chartOf('easy');
    const s = new PlaySession(chart, targets, ASPECT, cfg, origin);
    const first = chart.notes[0]!;
    expect(s.visibleNotes(first.time - cfg.noteApproachSec - 0.1)).toHaveLength(0);
    const half = s.visibleNotes(first.time - cfg.noteApproachSec / 2);
    expect(half[0]!.target).toBe(first.target);
    expect(half[0]!.progress).toBeCloseTo(0.5);
  });
});
