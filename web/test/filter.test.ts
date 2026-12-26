// Checks the browser filter against counts and parcel lists that Python worked out from the
// full-precision scores (scripts/build_web_data.py export writes both files).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Scores, PASSED, histogram, sift } from "../src/filter.ts";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const scores: Scores = read("../public/data/scores.json");
const cases: { minAcres: number; cutoffs: Record<string, number>; counts: number[]; apnSha1: string }[] = read("./expected.json");

for (const c of cases) {
  const cutoffs = Object.entries(c.cutoffs).map(([group, percent]) => ({ group, percent }));
  test(`${c.minAcres}+ acres, ${JSON.stringify(c.cutoffs)}`, () => {
    const got = sift(scores, c.minAcres, cutoffs);
    assert.deepEqual(got.counts, c.counts);
    const apns = scores.apn.filter((_, i) => got.status[i] === PASSED).sort();
    assert.equal(createHash("sha1").update(apns.join("\n")).digest("hex"), c.apnSha1);
  });
  test(`histograms add up: ${c.minAcres}+ acres, ${JSON.stringify(c.cutoffs)}`, () => {
    cutoffs.forEach((_, k) => {
      const total = histogram(scores, c.minAcres, cutoffs, k).reduce((a, b) => a + b, 0);
      assert.equal(total, c.counts[k]);
    });
  });
}
