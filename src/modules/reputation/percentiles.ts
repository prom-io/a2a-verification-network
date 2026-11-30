/**
 * Order statistics for reputation scores. All functions take values sorted in
 * ascending order; sorting is left to the caller so one sort serves many
 * lookups.
 */

export function sortAscending(values: number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/** Index of the first element not less than `value` (binary search). */
function lowerBound(sorted: readonly number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound(sorted: readonly number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Percentile rank of `value` in the population, 0..100: the share of the
 * population below it, counting ties as half below. A population of one sits
 * at the 50th percentile; equal scores always share a percentile.
 */
export function percentileRank(sorted: readonly number[], value: number): number {
  if (sorted.length === 0) return 0;
  const below = lowerBound(sorted, value);
  const equal = upperBound(sorted, value) - below;
  return Number((((below + equal / 2) / sorted.length) * 100).toFixed(2));
}

/** Competition rank (1 = best) of `value` when higher is better: ties share a rank. */
export function rankOf(sorted: readonly number[], value: number): number {
  return sorted.length - upperBound(sorted, value) + 1;
}

/** Quantile `p` (0..1) with linear interpolation between neighbours. */
export function quantile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const clamped = Math.min(1, Math.max(0, p));
  const position = (sorted.length - 1) * clamped;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const value = sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
  return Number(value.toFixed(4));
}

export interface Distribution {
  count: number;
  mean: number | null;
  min: number | null;
  max: number | null;
  p10: number | null;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  p90: number | null;
}

export function describeDistribution(sorted: readonly number[]): Distribution {
  const count = sorted.length;
  const mean = count === 0 ? null : Number((sorted.reduce((sum, v) => sum + v, 0) / count).toFixed(4));
  return {
    count,
    mean,
    min: count === 0 ? null : sorted[0],
    max: count === 0 ? null : sorted[count - 1],
    p10: quantile(sorted, 0.1),
    p25: quantile(sorted, 0.25),
    p50: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
    p90: quantile(sorted, 0.9),
  };
}
