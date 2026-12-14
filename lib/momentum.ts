// Momentum layer for the token launch radar (Node 22, standard library only).
//
// The calibrated model in lib/model.ts ranks pre-token protocols by expected
// launch size. This module adds the second read a launch hunter actually
// trades on: velocity. A protocol whose signals are accelerating into its
// token generation event is a different bet from one coasting on a large but
// stale following, even when the model scores them alike.
//
// Everything here is a pure function over plain number series, so the board
// builder, the dashboard and the tests can share one definition of momentum
// instead of three near-copies drifting apart.

/** One sampled signal: when it was seen, and how strong it was. */
export interface SignalPoint {
  /** Milliseconds since the epoch. */
  at: number;
  /** Signal strength in whatever unit the caller sampled (mentions, TVL, users). */
  value: number;
}

/** The momentum read of one series, all fields finite and JSON-safe. */
export interface MomentumDigest {
  /** Samples that went into the read. */
  samples: number;
  /** Mean of the series. */
  mean: number;
  /** Population standard deviation of the series. */
  spread: number;
  /** Least-squares slope per day, in value units. */
  slopePerDay: number;
  /** Slope normalised by the mean: fractional growth per day. */
  growthPerDay: number;
  /** Share of consecutive steps that rose, 0..1. */
  upShare: number;
  /** Largest single-step jump, as a multiple of the spread. */
  biggestJump: number;
  /** A 0..100 momentum score: growth, consistency and jump, blended. */
  score: number;
}

const DAY_MS = 86_400_000;

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Mean and population spread of a series; empty series read as zeros. */
export function meanSpread(values: number[]): { mean: number; spread: number } {
  const clean = values.map(finite);
  if (clean.length === 0) return { mean: 0, spread: 0 };
  const mean = clean.reduce((sum, v) => sum + v, 0) / clean.length;
  const variance = clean.reduce((sum, v) => sum + (v - mean) ** 2, 0) / clean.length;
  return { mean, spread: Math.sqrt(variance) };
}

/**
 * Least-squares slope of value against time, rescaled to one day.
 * A series spanning no time, or a single point, has no velocity: slope 0.
 */
export function slopePerDay(points: SignalPoint[]): number {
  const clean = points
    .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.value))
    .sort((a, b) => a.at - b.at);
  if (clean.length < 2) return 0;
  const t0 = clean[0]!.at;
  const xs = clean.map((p) => (p.at - t0) / DAY_MS);
  const ys = clean.map((p) => p.value);
  const { mean: meanX } = meanSpread(xs);
  const { mean: meanY } = meanSpread(ys);
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < clean.length; i += 1) {
    numerator += (xs[i]! - meanX) * (ys[i]! - meanY);
    denominator += (xs[i]! - meanX) ** 2;
  }
  return denominator === 0 ? 0 : numerator / denominator;
}

/** Share of consecutive steps that strictly rose; flat series read 0. */
export function upShare(values: number[]): number {
  const clean = values.map(finite);
  if (clean.length < 2) return 0;
  let ups = 0;
  for (let i = 1; i < clean.length; i += 1) {
    if (clean[i]! > clean[i - 1]!) ups += 1;
  }
  return ups / (clean.length - 1);
}

/** Largest absolute step, measured in spreads so units cancel out. */
export function biggestJump(values: number[]): number {
  const clean = values.map(finite);
  const { spread } = meanSpread(clean);
  if (clean.length < 2 || spread === 0) return 0;
  let biggest = 0;
  for (let i = 1; i < clean.length; i += 1) {
    biggest = Math.max(biggest, Math.abs(clean[i]! - clean[i - 1]!));
  }
  return biggest / spread;
}

/**
 * Blend growth, consistency and jump into one 0..100 score.
 * Growth saturates at +10% a day, consistency is the up-share, and a jump
 * past three spreads stops adding: one spike is news, not momentum.
 */
export function momentumScore(growthPerDay: number, share: number, jump: number): number {
  const growthPart = clamp(growthPerDay / 0.1, -1, 1) * 55;
  const sharePart = clamp(share, 0, 1) * 30;
  const jumpPart = clamp(jump / 3, 0, 1) * 15;
  return Math.round(clamp(50 + growthPart + sharePart + jumpPart - 22.5, 0, 100) * 10) / 10;
}

/** The full momentum read of a sampled series. */
export function momentumDigest(points: SignalPoint[]): MomentumDigest {
  const values = points.map((p) => finite(p.value));
  const { mean, spread } = meanSpread(values);
  const slope = slopePerDay(points);
  const growth = mean === 0 ? 0 : slope / Math.abs(mean);
  const share = upShare(values);
  const jump = biggestJump(values);
  return {
    samples: values.length,
    mean: Math.round(mean * 1e6) / 1e6,
    spread: Math.round(spread * 1e6) / 1e6,
    slopePerDay: Math.round(slope * 1e6) / 1e6,
    growthPerDay: Math.round(growth * 1e6) / 1e6,
    upShare: Math.round(share * 1e6) / 1e6,
    biggestJump: Math.round(jump * 1e6) / 1e6,
    score: momentumScore(growth, share, jump),
  };
}

/** One human line for the run report: score first, then why. */
export function momentumLine(label: string, digest: MomentumDigest): string {
  const growthPct = (digest.growthPerDay * 100).toFixed(2);
  const sharePct = Math.round(digest.upShare * 100);
  return `${label}: momentum ${digest.score}/100 over ${digest.samples} samples, growth ${growthPct}%/day, ${sharePct}% of steps up, biggest jump ${digest.biggestJump.toFixed(2)} spreads`;
}
