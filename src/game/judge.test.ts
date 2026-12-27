import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { layoutTargets, measureBody } from './body';
import { Judge, closestTimeInside, type JudgeSample, type LimbPoint } from './judge';
import { ScoreKeeper } from './score';
import { makePose } from './testPose';

const cfg = loadConfig('');
const ASPECT = 0.75;
const targets = layoutTargets(measureBody(makePose(), ASPECT), ASPECT, cfg.targets);
const far = { x: 0.5, y: 0.5 };

/** 左手首・右手首・左足首・右足首の順。指定のない点は、どのターゲットにも入らない位置に置く */
function sample(time: number, pts: Partial<Record<'lh' | 'rh' | 'lf' | 'rf', { x: number; y: number; v?: number }>>): JudgeSample {
  const limb = (kind: LimbPoint['kind'], p?: { x: number; y: number; v?: number }): LimbPoint => ({
    kind,
    x: (p ?? far).x,
    y: (p ?? far).y,
    v: p?.v ?? 0.9,
  });
  return { time, limbs: [limb('hand', pts.lh), limb('hand', pts.rh), limb('foot', pts.lf), limb('foot', pts.rf)] };
}
const judgeOf = (notes: { time: number; target: number }[]) => new Judge(notes, targets, ASPECT, cfg.judge);
const T = (id: number) => targets[id]!;

describe('closestTimeInside', () => {
  const c = { x: 0, y: 0 };
  it('止まって円の中にいれば、ノーツの時刻そのものを返す', () => {
    expect(closestTimeInside(1, c, 1.1, c, c, 0.1, 0.8, 1.3, 1.05)).toBeCloseTo(1.05);
  });
  it('円を通り抜けた場合は、中にいた時間帯のうち最も近い時刻を返す', () => {
    // t=0〜1 で x=-1→1 に動く。円（半径0.1）の中にいるのは t=0.45〜0.55
    const t = closestTimeInside(0, { x: -1, y: 0 }, 1, { x: 1, y: 0 }, c, 0.1, 0, 1, 0.9);
    expect(t).toBeCloseTo(0.55);
  });
  it('円の外を通れば null', () => {
    expect(closestTimeInside(0, { x: -1, y: 0.5 }, 1, { x: 1, y: 0.5 }, c, 0.1, 0, 1, 0.5)).toBeNull();
  });
  it('中にいた時間帯が許容幅と重ならなければ null', () => {
    expect(closestTimeInside(0, { x: -1, y: 0 }, 1, { x: 1, y: 0 }, c, 0.1, 0.7, 1, 0.8)).toBeNull();
  });
});

describe('Judge', () => {
  it('ノーツの時刻に手がターゲットにあれば PERFECT', () => {
    const j = judgeOf([{ time: 5, target: 1 }]);
    const ev = j.feed(sample(5.02, { lh: T(1) }));
    expect(ev).toHaveLength(1);
    expect(ev[0]!.grade).toBe('perfect');
    expect(ev[0]!.errorSec).toBeCloseTo(0.02);
  });

  it('許容幅の中だが少し遅ければ GOOD、幅の外ならヒットしない', () => {
    const late = cfg.judge.perfectSec + 0.05;
    const j = judgeOf([{ time: 5, target: 1 }]);
    expect(j.feed(sample(5 + late, { lh: T(1) }))[0]!.grade).toBe('good');

    const j2 = judgeOf([{ time: 5, target: 1 }]);
    expect(j2.feed(sample(5 + cfg.judge.windowSec + 0.05, { lh: T(1) }))).toHaveLength(0);
  });

  it('4点のどれで取ってもヒットする（手用・足用の区別はない）', () => {
    for (const key of ['lh', 'rh', 'lf', 'rf'] as const) {
      const j = judgeOf([{ time: 5, target: 3 }]);
      expect(j.feed(sample(5, { [key]: T(3) })), key).toHaveLength(1);
    }
  });

  it('足元のしゃがみ用ターゲットは手でだけ取れる（立っている足首では取れない）', () => {
    const t = T(8);
    expect(judgeOf([{ time: 5, target: 8 }]).feed(sample(5, { lf: t, rf: t }))).toHaveLength(0);
    expect(judgeOf([{ time: 5, target: 8 }]).feed(sample(5, { rh: t }))).toHaveLength(1);
  });

  it('足首で取るときの判定円は手首より大きい', () => {
    const t = T(4);
    // 手の半径より外、足の半径より内側の位置
    const off = (t.handRadius + t.footRadius) / 2;
    const p = { x: t.x, y: t.y - off };
    expect(judgeOf([{ time: 5, target: 4 }]).feed(sample(5, { lh: p }))).toHaveLength(0);
    expect(judgeOf([{ time: 5, target: 4 }]).feed(sample(5, { lf: p }))).toHaveLength(1);
  });

  it('信頼度の低い点ではヒットしない', () => {
    const j = judgeOf([{ time: 5, target: 1 }]);
    expect(j.feed(sample(5, { lh: { ...T(1), v: 0.1 } }))).toHaveLength(0);
  });

  it('2回の姿勢のあいだにターゲットを通り抜けていればヒットする', () => {
    const t = T(4);
    const j = judgeOf([{ time: 5, target: 4 }]);
    // 円の左右、どちらも円の外
    const before = { x: t.x - 0.2, y: t.y };
    const after = { x: t.x + 0.2, y: t.y };
    expect(j.feed(sample(4.95, { rh: before }))).toHaveLength(0);
    const ev = j.feed(sample(5.05, { rh: after }));
    expect(ev).toHaveLength(1);
    expect(Math.abs(ev[0]!.errorSec)).toBeLessThan(0.05);
  });

  it('姿勢の間隔が長すぎるときは、あいだをつながない', () => {
    const t = T(4);
    const j = judgeOf([{ time: 5, target: 4 }]);
    j.feed(sample(4.6, { rh: { x: t.x - 0.2, y: t.y } }));
    expect(j.feed(sample(5.2, { rh: { x: t.x + 0.2, y: t.y } }))).toHaveLength(0);
  });

  it('早めに着いて待っていれば、ノーツの時刻に PERFECT になる', () => {
    const j = judgeOf([{ time: 5, target: 1 }]);
    expect(j.feed(sample(4.8, { lh: T(1) }))).toHaveLength(0);
    expect(j.feed(sample(4.9, { lh: T(1) }))).toHaveLength(0);
    const ev = j.feed(sample(5.03, { lh: T(1) }));
    expect(ev[0]!.grade).toBe('perfect');
    expect(ev[0]!.errorSec).toBeCloseTo(0);
  });

  it('早めに触れて離れた場合は、最後に触れていた時刻で判定する', () => {
    const j = judgeOf([{ time: 5, target: 1 }]);
    j.feed(sample(4.8, { lh: T(1) }));
    j.feed(sample(4.85, {}));
    const ev = j.feed(sample(5.05, {}));
    expect(ev).toHaveLength(1);
    expect(ev[0]!.grade).toBe('good');
    expect(ev[0]!.errorSec).toBeLessThan(-0.11);
  });

  it('早めに触れたあと体を見失っても、時間切れでヒットが確定する', () => {
    const j = judgeOf([{ time: 5, target: 1 }]);
    j.feed(sample(4.9, { lh: T(1) }));
    const ev = j.advance(6);
    expect(ev[0]!.grade).toBe('perfect');
  });

  it('許容幅を過ぎてもヒットしなければ MISS になる', () => {
    const j = judgeOf([{ time: 5, target: 1 }]);
    expect(j.advance(5.1)).toHaveLength(0);
    const ev = j.advance(5 + cfg.judge.windowSec + 0.01);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.grade).toBe('miss');
    expect(j.finished).toBe(true);
  });

  it('1つのノーツは1回だけ判定される', () => {
    const j = judgeOf([{ time: 5, target: 1 }]);
    expect(j.feed(sample(5, { lh: T(1) }))).toHaveLength(1);
    expect(j.feed(sample(5.03, { lh: T(1) }))).toHaveLength(0);
    expect(j.advance(6)).toHaveLength(0);
  });

  it('両手同時のノーツは、それぞれの手で取れる', () => {
    const j = judgeOf([
      { time: 5, target: 0 },
      { time: 5, target: 1 },
    ]);
    expect(j.feed(sample(5, { rh: T(0), lh: T(1) }))).toHaveLength(2);
  });

  it('立っているだけでは、どのノーツにもヒットしない', () => {
    const pose = makePose();
    const notes = targets.map((t, i) => ({ time: 5 + i, target: t.id }));
    const j = judgeOf(notes);
    const pt = (i: number) => ({ x: pose[i]!.x, y: pose[i]!.y });
    let hits = 0;
    for (let t = 4; t < 17; t += 0.05) {
      hits += j.feed(sample(t, { lh: pt(15), rh: pt(16), lf: pt(27), rf: pt(28) })).length;
    }
    expect(hits).toBe(0);
  });
});

describe('ScoreKeeper', () => {
  const ev = (grade: 'perfect' | 'good' | 'miss', errorSec = 0) => ({
    noteIndex: 0,
    note: { time: 0, target: 0 },
    grade,
    errorSec,
  });

  it('ヒット率・最大コンボ・内訳を集計する', () => {
    const s = new ScoreKeeper(5, cfg.score);
    for (const g of ['perfect', 'perfect', 'good', 'miss', 'perfect'] as const) s.apply(ev(g));
    const r = s.summary();
    expect(r.hitRate).toBeCloseTo(0.8);
    expect(r.maxCombo).toBe(3);
    expect([r.perfect, r.good, r.miss, r.total]).toEqual([3, 1, 1, 5]);
  });

  it('コンボが続くほど1ノーツの点数が上がり、MISS で戻る', () => {
    const s = new ScoreKeeper(100, cfg.score);
    const first = s.apply(ev('perfect'));
    let last = first;
    for (let i = 0; i < 30; i++) last = s.apply(ev('perfect'));
    expect(last).toBeGreaterThan(first);
    s.apply(ev('miss'));
    expect(s.apply(ev('perfect'))).toBe(first);
  });

  it('全部 PERFECT なら S、全部 MISS なら D', () => {
    const all = new ScoreKeeper(10, cfg.score);
    for (let i = 0; i < 10; i++) all.apply(ev('perfect'));
    expect(all.summary().rank).toBe('S');
    const none = new ScoreKeeper(10, cfg.score);
    for (let i = 0; i < 10; i++) none.apply(ev('miss'));
    expect(none.summary().rank).toBe('D');
  });

  it('タイミングの平均のずれを出す（判定タイミングの調整用）', () => {
    const s = new ScoreKeeper(3, cfg.score);
    s.apply(ev('good', 0.1));
    s.apply(ev('perfect', 0.02));
    s.apply(ev('miss'));
    expect(s.summary().meanErrorSec).toBeCloseTo(0.06);
  });
});
