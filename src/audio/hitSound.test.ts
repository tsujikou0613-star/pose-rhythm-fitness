import { describe, expect, it } from 'vitest';
import { comboFreq, isMilestone } from './hitSound';

describe('効果音の音程とコンボの区切り', () => {
  it('コンボが続くと音程が上がり、2オクターブ上で頭打ちになる', () => {
    for (let c = 1; c < 10; c++) expect(comboFreq(c + 1)).toBeGreaterThan(comboFreq(c));
    expect(comboFreq(1)).toBeCloseTo(523.25, 1);
    for (let c = 1; c <= 300; c++) {
      expect(comboFreq(c)).toBeGreaterThanOrEqual(523);
      expect(comboFreq(c)).toBeLessThan(1800);
    }
  });

  it('コンボが 0 でも音程が決まる', () => {
    expect(comboFreq(0)).toBeCloseTo(523.25, 1);
  });

  it('区切りは 10・25・50・100、そのあとは 50 ごと', () => {
    const hits = [];
    for (let c = 1; c <= 260; c++) if (isMilestone(c)) hits.push(c);
    expect(hits).toEqual([10, 25, 50, 100, 150, 200, 250]);
  });
});
