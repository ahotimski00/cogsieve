// The sieve itself: compare precomputed scores with the cutoffs. No map or page code here,
// so test/filter.test.ts can check it against the Python results.

/** Columns from scores.json. Shares are tenths of a percent and acres are hundredths, both rounded down. */
export interface Scores {
  apn: string[];
  /** City, or the community for parcels outside one. */
  place: string[];
  acres: number[];
  [column: string]: string[] | number[];
}

export interface Cutoff {
  /** Score group: "lcmap", "slope" or "fire". */
  group: string;
  /** Lowest passing share, in whole percent. */
  percent: number;
}

/** What happened to a parcel. Also the feature state the map colors by. */
export const TOO_SMALL = 0;
export const FAILED = 1;
/** Passed every screen but the last one. With a single screen: scored above zero but below the cutoff. */
export const NEAR = 2;
export const PASSED = 3;

export interface Sifted {
  status: Uint8Array;
  /** Parcels left after the size step, then after each screen. */
  counts: number[];
  /** Total acres of the parcels that pass everything. */
  acres: number;
}

export function column(scores: Scores, name: string): number[] {
  return scores[name] as number[];
}

export function sift(scores: Scores, minAcres: number, cutoffs: Cutoff[]): Sifted {
  const n = scores.acres.length;
  const status = new Uint8Array(n);
  const counts = new Array<number>(cutoffs.length + 1).fill(0);
  const shares = cutoffs.map((c) => column(scores, `${c.group}_pass`));
  const floors = cutoffs.map((c) => c.percent * 10);
  const last = cutoffs.length - 1;
  let acres = 0;
  for (let i = 0; i < n; i++) {
    if (scores.acres[i] < minAcres * 100) continue;
    counts[0]++;
    let k = 0;
    while (k <= last && shares[k][i] >= floors[k]) counts[++k]++;
    if (k > last) {
      status[i] = PASSED;
      acres += scores.acres[i] / 100;
    } else {
      const near = k === last && (last > 0 || shares[k][i] > 0);
      status[i] = near ? NEAR : FAILED;
    }
  }
  return { status, counts, acres };
}

export const BINS = 20;

/** Parcels reaching screen k (big enough, passed the screens before it) in 5% wide bins of its share. */
export function histogram(scores: Scores, minAcres: number, cutoffs: Cutoff[], k: number): number[] {
  const bins = new Array<number>(BINS).fill(0);
  const share = column(scores, `${cutoffs[k].group}_pass`);
  const before = cutoffs.slice(0, k).map((c) => ({ col: column(scores, `${c.group}_pass`), floor: c.percent * 10 }));
  for (let i = 0; i < share.length; i++) {
    if (scores.acres[i] < minAcres * 100 || before.some((b) => b.col[i] < b.floor)) continue;
    bins[Math.min(BINS - 1, Math.floor(share[i] / (1000 / BINS)))]++;
  }
  return bins;
}
