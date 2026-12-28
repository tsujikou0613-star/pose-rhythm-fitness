import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { layoutMenu, layoutTargets, measureBody } from './body';
import { DwellButtons } from './dwell';
import { FeverMeter } from './fever';
import { MovementMeter, estimateBodyHeight } from './movement';
import { addPlay, bestKey, dayKey, emptyBook, formatDistance, formatDuration, parseBook, streakDays, totals, type PlayRecord } from './records';
import { ScoreKeeper } from './score';
import { makePose } from './testPose';

const cfg = loadConfig('');

describe('フィーバー', () => {
  const fc = { hitsToFill: 4, goodGain: 0.5, missLoss: 2, durationSec: 8, multiplier: 2 };

  it('PERFECT を決まった数だけ取ると始まり、決まった時間で終わる', () => {
    const f = new FeverMeter(fc);
    expect(f.onGrade('perfect', 0)).toBe(false);
    expect(f.onGrade('perfect', 1)).toBe(false);
    expect(f.onGrade('perfect', 2)).toBe(false);
    expect(f.gauge).toBeCloseTo(0.75);
    expect(f.multiplier(3)).toBe(1);
    expect(f.onGrade('perfect', 3)).toBe(true);
    expect(f.isActive(3)).toBe(true);
    expect(f.multiplier(10.9)).toBe(2);
    expect(f.remaining(7)).toBeCloseTo(0.5);
    expect(f.isActive(11)).toBe(false);
    expect(f.multiplier(11)).toBe(1);
    expect(f.count).toBe(1);
  });

  it('GOOD は半分だけたまり、MISS で減る。0 より下にはならない', () => {
    const f = new FeverMeter(fc);
    f.onGrade('good', 0);
    expect(f.gauge).toBeCloseTo(0.125);
    f.onGrade('perfect', 0);
    f.onGrade('perfect', 0);
    f.onGrade('miss', 0);
    expect(f.gauge).toBeCloseTo(0.125);
    f.onGrade('miss', 0);
    expect(f.gauge).toBe(0);
  });

  it('フィーバー中はゲージがたまらず、終わったら空からためなおす', () => {
    const f = new FeverMeter(fc);
    for (let i = 0; i < 4; i++) f.onGrade('perfect', i);
    for (let i = 0; i < 10; i++) expect(f.onGrade('perfect', 4 + i * 0.5)).toBe(false);
    expect(f.gauge).toBe(0);
    expect(f.onGrade('perfect', 12)).toBe(false);
    expect(f.gauge).toBeCloseTo(0.25);
  });

  it('倍率を掛けると点数が倍になる', () => {
    const ev = { noteIndex: 0, note: { time: 0, target: 0 }, grade: 'perfect' as const, errorSec: 0 };
    const a = new ScoreKeeper(10, cfg.score);
    const b = new ScoreKeeper(10, cfg.score);
    expect(b.apply(ev, 2)).toBe(a.apply(ev) * 2);
  });
});

describe('運動量', () => {
  const p = (x: number, y: number, v = 1) => ({ x, y, v });

  it('動いた道のりを、身長を 1 として足し合わせる', () => {
    const m = new MovementMeter(0.5, 1, 0.4);
    m.feed([p(0.5, 0.5)]);
    m.feed([p(0.5, 0.4)]); // 0.1 ÷ 0.5 = 身長の 0.2
    m.feed([p(0.6, 0.4)]);
    expect(m.total).toBeCloseTo(0.4);
  });

  it('横の動きは映像の縦横比で直す', () => {
    const m = new MovementMeter(0.5, 0.75, 0.4);
    m.feed([p(0.2, 0.5)]);
    m.feed([p(0.4, 0.5)]);
    expect(m.total).toBeCloseTo((0.2 * 0.75) / 0.5);
  });

  it('細かいぶれは数えないが、少しずつでも動き続ければ数える', () => {
    const m = new MovementMeter(0.5, 1, 0.4);
    for (let i = 0; i < 100; i++) m.feed([p(0.5 + (i % 2) * 0.004, 0.5)]);
    expect(m.total).toBe(0);
    for (let i = 0; i <= 50; i++) m.feed([p(0.5, 0.5 - i * 0.004)]);
    expect(m.total).toBeGreaterThan(0.35);
    expect(m.total).toBeLessThanOrEqual(0.4 + 1e-9);
  });

  it('見えない点と、一瞬で大きく飛んだ点は数えない', () => {
    const m = new MovementMeter(0.5, 1, 0.4);
    m.feed([p(0.5, 0.5)]);
    m.feed([p(0.5, 0.3, 0.1)]);
    m.feed([p(0.5, 0.3)]);
    expect(m.total).toBe(0);
    m.feed([p(0.5, 0.9)]); // 身長の 1.2 倍の移動は認識の飛び
    expect(m.total).toBe(0);
  });

  it('身長は肩と足首の高さから見積もる', () => {
    expect(estimateBodyHeight(0.3, 0.9)).toBeCloseTo(0.6 / 0.82);
    expect(estimateBodyHeight(0.9, 0.3)).toBe(0);
  });
});

describe('記録', () => {
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
  const rec = (over: Partial<PlayRecord> = {}): PlayRecord => ({
    at: at(2026, 12, 28),
    songKey: 'beat/120',
    title: '内蔵ビート',
    difficulty: 'normal',
    jump: true,
    score: 1000,
    rank: 'B',
    hitRate: 0.8,
    maxCombo: 20,
    playSec: 100,
    moveM: 50,
    completed: true,
    ...over,
  });

  it('はじめての記録はベストになり、点が高いときだけ更新する', () => {
    const a = addPlay(emptyBook(), rec());
    expect(a.isBest).toBe(true);
    expect(a.previous).toBeNull();
    const b = addPlay(a.book, rec({ score: 900 }));
    expect(b.isBest).toBe(false);
    expect(b.previous?.score).toBe(1000);
    const c = addPlay(b.book, rec({ score: 1500, rank: 'A' }));
    expect(c.isBest).toBe(true);
    expect(c.book.best[bestKey('beat/120', 'normal', true)]).toMatchObject({ score: 1500, rank: 'A' });
    expect(c.book.plays).toHaveLength(3);
  });

  it('ベストは曲・難しさ・ジャンプ設定ごとに分ける', () => {
    let book = addPlay(emptyBook(), rec()).book;
    for (const over of [{ difficulty: 'hard' }, { jump: false }, { songKey: 'song/a' }]) {
      const r = addPlay(book, rec({ score: 10, ...over }));
      expect(r.isBest).toBe(true);
      book = r.book;
    }
    expect(Object.keys(book.best)).toHaveLength(4);
  });

  it('途中でやめた回はベストにしないが、運動量には数える', () => {
    const r = addPlay(emptyBook(), rec({ completed: false, score: 9999 }));
    expect(r.isBest).toBe(false);
    expect(totals(r.book)).toEqual({ plays: 1, sec: 100, moveM: 50 });
  });

  it('日ごとに合計し、連続日数を数える', () => {
    let book = emptyBook();
    for (const d of [24, 26, 27, 28, 28]) book = addPlay(book, rec({ at: at(2026, 12, d) })).book;
    expect(book.days[dayKey(at(2026, 12, 28))]).toEqual({ plays: 2, sec: 200, moveM: 100 });
    expect(streakDays(book, at(2026, 12, 28, 23))).toBe(3);
    // 今日まだ遊んでいなくても、昨日まで続いていれば途切れていない
    expect(streakDays(book, at(2026, 12, 29, 1))).toBe(3);
    expect(streakDays(book, at(2026, 12, 30))).toBe(0);
    expect(streakDays(emptyBook(), at(2026, 12, 28))).toBe(0);
  });

  it('月や年をまたいでも連続日数を数えられる', () => {
    let book = emptyBook();
    for (const t of [at(2026, 12, 30), at(2026, 12, 31), at(2027, 1, 1)]) book = addPlay(book, rec({ at: t })).book;
    expect(streakDays(book, at(2027, 1, 1))).toBe(3);
  });

  it('履歴は古いものから捨てる', () => {
    let book = emptyBook();
    for (let i = 0; i < 230; i++) book = addPlay(book, rec({ score: i })).book;
    expect(book.plays).toHaveLength(200);
    expect(book.plays[0]!.score).toBe(30);
  });

  it('保存した記録を読み戻せる。壊れていたら空にする', () => {
    const book = addPlay(emptyBook(), rec()).book;
    expect(parseBook(JSON.stringify(book))).toEqual(book);
    for (const bad of [null, '', '{', 'null', '[]', '{"version":2}']) expect(parseBook(bad)).toEqual(emptyBook());
  });

  it('時間と道のりを読みやすい形にする', () => {
    expect(formatDuration(42)).toBe('42秒');
    expect(formatDuration(200)).toBe('3分20秒');
    expect(formatDuration(180)).toBe('3分');
    expect(formatDuration(3720)).toBe('1時間2分');
    expect(formatDistance(123.4)).toBe('123 m');
    expect(formatDistance(1234)).toBe('1.2 km');
  });
});

describe('手をかざして押すボタン', () => {
  const dc = { holdMs: 900, repeatMs: 1300, graceMs: 200, minVisibility: 0.4 };
  const buttons = [
    { id: 'a', x: 0.2, y: 0.5, radius: 0.05 },
    { id: 'b', x: 0.8, y: 0.5, radius: 0.05 },
  ];
  const hand = (x: number, y: number, v = 1) => [{ x, y, v }];
  /** from から to まで 50ms ごとに手を置き続け、押された時刻を集める */
  const hold = (d: DwellButtons, x: number, from: number, to: number, v = 1) => {
    const pressed: number[] = [];
    for (let t = from; t <= to; t += 50) if (d.update(buttons, hand(x, 0.5, v), 0.75, t).pressed) pressed.push(t);
    return pressed;
  };

  it('かざし続けると押され、そのまま続けると間を置いてくり返す', () => {
    const d = new DwellButtons(dc);
    expect(hold(d, 0.2, 0, 3600)).toEqual([900, 2200, 3500]);
  });

  it('途中で手を離すと最初からやり直しになる', () => {
    const d = new DwellButtons(dc);
    expect(hold(d, 0.2, 0, 600)).toEqual([]);
    expect(hold(d, 0.5, 650, 1200)).toEqual([]);
    expect(hold(d, 0.2, 1250, 2200)).toEqual([2150]);
  });

  it('一瞬外れただけなら途切れない', () => {
    const d = new DwellButtons(dc);
    hold(d, 0.2, 0, 400);
    hold(d, 0.5, 450, 500);
    expect(hold(d, 0.2, 550, 1000)).toEqual([900]);
  });

  it('進み具合が 0 から 1 へ増える', () => {
    const d = new DwellButtons(dc);
    d.update(buttons, hand(0.2, 0.5), 0.75, 0);
    const s = d.update(buttons, hand(0.2, 0.5), 0.75, 450);
    expect(s.progress.a).toBeCloseTo(0.5);
    expect(s.progress.b).toBe(0);
  });

  it('見えていない手や、円の外の手では押されない', () => {
    const d = new DwellButtons(dc);
    expect(hold(d, 0.2, 0, 2000, 0.1)).toEqual([]);
    expect(hold(d, 0.3, 3000, 5000)).toEqual([]);
  });

  it('画面が切り替わったときに手が入っていたボタンは、いったん離すまで反応しない', () => {
    const d = new DwellButtons(dc);
    d.reset();
    expect(hold(d, 0.2, 0, 3000)).toEqual([]);
    hold(d, 0.5, 3050, 3400);
    expect(hold(d, 0.2, 3450, 4500)).toEqual([4350]);
  });

  it('切り替えのとき手が入っていなかったボタンは、すぐ使える', () => {
    const d = new DwellButtons(dc);
    d.reset();
    hold(d, 0.5, 0, 100);
    expect(hold(d, 0.8, 150, 1200)).toEqual([1050]);
  });
});

describe('操作ボタンの配置', () => {
  const ASPECT = 0.75;
  const body = measureBody(makePose(), ASPECT);
  const spots = layoutMenu(body, ASPECT, cfg.targets, cfg.menu.radius);
  const by = (id: string) => spots.find((s) => s.id === id)!;

  it('前の曲は本人の左、次の曲は右、難しさは左の斜め上、測り直しは右の斜め上', () => {
    expect(by('measure').x).toBeLessThan(body.rightShoulder.x);
    expect(by('measure').y).toBeCloseTo(by('difficulty').y);
    // 鏡像化前の映像では、本人の左が x の大きい側
    expect(by('prev').x).toBeGreaterThan(body.leftShoulder.x);
    expect(by('next').x).toBeLessThan(body.rightShoulder.x);
    expect(by('difficulty').x).toBeGreaterThan(body.leftShoulder.x);
    expect(by('difficulty').y).toBeLessThan(by('prev').y);
  });

  it('ボタンどうしは重ならず、立っているだけの手や、両手を上げた手は入らない', () => {
    const d = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot((a.x - b.x) * ASPECT, a.y - b.y);
    for (const a of spots) for (const b of spots) if (a !== b) expect(d(a, b)).toBeGreaterThan(a.radius + b.radius);
    const wrists = (pose: ReturnType<typeof makePose>) => [pose[15]!, pose[16]!];
    for (const pose of [makePose(), makePose({ handsUp: true })]) {
      for (const w of wrists(pose)) for (const s of spots) expect(d(w, s)).toBeGreaterThan(s.radius);
    }
    // 上のターゲット（両手を上げるあたり）とも重ならない
    const targets = layoutTargets(body, ASPECT, cfg.targets);
    for (const t of targets.slice(0, 2)) {
      for (const id of ['difficulty', 'measure']) expect(d(t, by(id))).toBeGreaterThan(by(id).radius);
    }
  });
});
