import { describe, expect, it } from 'vitest';
import { renderBeat } from '../audio/beatSynth';
import { loadConfig } from '../config';
import type { PoseFrame } from '../pose/landmarks';
import { layoutTargets, measureBody } from './body';
import { DIFFICULTIES, flattenNotes, generateChart, type Chart } from './chart';
import { PlaySession } from './session';
import { makePose, poseForNotes } from './testPose';

const cfg = loadConfig('');
const ASPECT = 0.75;
const targets = layoutTargets(measureBody(makePose(), ASPECT), ASPECT, cfg.targets);
const analysis = renderBeat({ bpm: 120, sampleRate: 2000 }).analysis;

function chartOf(difficulty: 'easy' | 'normal' | 'hard'): Chart {
  return generateChart(analysis, {
    difficulty: DIFFICULTIES[difficulty],
    safety: cfg.chart.safety,
    seed: 3,
    leadInSec: cfg.chart.leadInSec,
    tailSec: cfg.chart.tailSec,
  });
}

const playerPose = (chart: Chart, t: number, reach: number, lateSec: number) =>
  poseForNotes(chart.notes, targets, t - lateSec, reach);

/** fps 回/秒で姿勢を撮影し、delaySec 遅れて届く環境でプレイする */
function play(chart: Chart, fps: number, delaySec: number, lateSec = 0) {
  const s = new PlaySession(chart, targets, ASPECT, cfg);
  const pending: { arrive: number; pose: PoseFrame; capture: number }[] = [];
  let nextCapture = 0;
  for (let now = 0; now < analysis.duration + 1; now += 1 / 60) {
    if (now >= nextCapture) {
      pending.push({
        arrive: now + delaySec,
        capture: now,
        pose: { joints: playerPose(chart, now, 0.12, lateSec), timeMs: now * 1000 },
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
  it('確定した判定は takeGrades で1回だけ受け取れる（効果音用）', () => {
    const chart = chartOf('normal');
    const s = play(chart, 30, 0.05);
    const grades = s.takeGrades();
    expect(grades).toHaveLength(flattenNotes(chart.notes).length);
    expect(grades.every((g) => g === 'perfect')).toBe(true);
    expect(s.takeGrades()).toHaveLength(0);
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
    expect(good.good).toBeGreaterThan(good.total * 0.85);
    expect(good.meanErrorSec).toBeGreaterThan(0.1);
    const miss = play(chart, 30, 0.05, 0.6).summary();
    expect(miss.miss).toBeGreaterThan(miss.total * 0.8);
  });

  it('スワイプは、始点と終点をそれぞれ判定する', () => {
    const chart: Chart = { notes: [{ time: 2, target: 2, slideTo: 0, slideSec: 1 }] };
    const run = (pose: (t: number) => ReturnType<typeof makePose>) => {
      const s = new PlaySession(chart, targets, ASPECT, cfg);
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

  it('スワイプは、終点が判定されるまで画面に出る', () => {
    const chart: Chart = { notes: [{ time: 2, target: 2, slideTo: 0, slideSec: 1 }] };
    const s = new PlaySession(chart, targets, ASPECT, cfg);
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

  it('動かなければ全部 MISS で、スコアは 0', () => {
    const chart = chartOf('normal');
    const s = new PlaySession(chart, targets, ASPECT, cfg);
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
    const s = new PlaySession(chart, targets, ASPECT, cfg);
    for (let now = 0; now < analysis.duration + 1; now += 1 / 30) s.update(now);
    expect(s.allJudged).toBe(true);
  });

  it('ノーツは到達の少し前から画面に出て、中心からターゲットへ進む', () => {
    const chart = chartOf('easy');
    const s = new PlaySession(chart, targets, ASPECT, cfg);
    const first = chart.notes[0]!;
    expect(s.visibleNotes(first.time - cfg.noteApproachSec - 0.1)).toHaveLength(0);
    const half = s.visibleNotes(first.time - cfg.noteApproachSec / 2);
    expect(half[0]!.target).toBe(first.target);
    expect(half[0]!.progress).toBeCloseTo(0.5);
  });
});
