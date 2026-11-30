import {
  describeDistribution,
  percentileRank,
  quantile,
  rankOf,
  sortAscending,
} from './percentiles';

describe('percentiles', () => {
  const scores = sortAscending([0.9, 0.4, 0.7, 0.7, 0.55]);

  it('sorts without touching the input', () => {
    const input = [3, 1, 2];
    expect(sortAscending(input)).toEqual([1, 2, 3]);
    expect(input).toEqual([3, 1, 2]);
  });

  it('places a score by the share below it, ties counting half', () => {
    expect(percentileRank(scores, 0.4)).toBe(10);
    expect(percentileRank(scores, 0.55)).toBe(30);
    expect(percentileRank(scores, 0.7)).toBe(60);
    expect(percentileRank(scores, 0.9)).toBe(90);
    expect(percentileRank([0.8], 0.8)).toBe(50);
    expect(percentileRank([], 0.8)).toBe(0);
  });

  it('ranks the best score first and lets ties share a rank', () => {
    expect(rankOf(scores, 0.9)).toBe(1);
    expect(rankOf(scores, 0.7)).toBe(2);
    expect(rankOf(scores, 0.55)).toBe(4);
    expect(rankOf(scores, 0.4)).toBe(5);
  });

  it('interpolates quantiles between neighbours', () => {
    expect(quantile(scores, 0)).toBe(0.4);
    expect(quantile(scores, 0.5)).toBe(0.7);
    expect(quantile(scores, 1)).toBe(0.9);
    expect(quantile([0, 1], 0.25)).toBe(0.25);
    expect(quantile(scores, 7)).toBe(0.9);
    expect(quantile([], 0.5)).toBeNull();
  });

  it('describes a distribution, and an empty one', () => {
    expect(describeDistribution(scores)).toEqual({
      count: 5,
      mean: 0.65,
      min: 0.4,
      max: 0.9,
      p10: 0.46,
      p25: 0.55,
      p50: 0.7,
      p75: 0.7,
      p90: 0.82,
    });
    expect(describeDistribution([])).toEqual({
      count: 0,
      mean: null,
      min: null,
      max: null,
      p10: null,
      p25: null,
      p50: null,
      p75: null,
      p90: null,
    });
  });
});
