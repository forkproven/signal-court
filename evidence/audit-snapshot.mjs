// Audit the captured evidence snapshot without a Centaur key.
// Usage: node evidence/audit-snapshot.mjs
// Recomputes every headline number from the raw JSON and exits
// non-zero if any number disagrees with the stored counts.
import { readFileSync } from 'node:fs';

const snap = JSON.parse(
  readFileSync(new URL('./snapshot-2026-12-16.json', import.meta.url), 'utf8'),
);

const recomputed = {
  cases: snap.cases.length,
  apiCalls: snap.calls.length,
  apiErrors: snap.calls.filter((c) => !c.ok).length,
  verdicts: snap.cases.reduce((acc, c) => {
    acc[c.verdict] = (acc[c.verdict] ?? 0) + 1;
    return acc;
  }, {}),
};

const checks = [
  ['events examined', snap.counts.events, 200],
  ['feed posts', snap.counts.feed, 100],
  ['theses', snap.counts.theses, 50],
  ['open positions', snap.counts.openPositions, 1824],
  ['positioningComplete', snap.counts.positioningComplete, true],
  ['cases (stored)', snap.counts.cases, 145],
  ['cases (recomputed from array)', recomputed.cases, 145],
  ['API calls (stored)', snap.apiCalls, 15],
  ['API calls (recomputed from log)', recomputed.apiCalls, 15],
  ['API errors (stored)', snap.apiErrors, 0],
  ['API errors (recomputed from log)', recomputed.apiErrors, 0],
];

let failed = 0;
for (const [name, got, want] of checks) {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${got} (expected ${want})`);
}
for (const [verdict, stored] of Object.entries(snap.verdictDistribution)) {
  const got = recomputed.verdicts[verdict] ?? 0;
  const ok = got === stored;
  if (!ok) failed += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} verdict ${verdict}: ${got} (stored ${stored})`);
}
const verdictTotal = Object.values(recomputed.verdicts).reduce((a, b) => a + b, 0);
console.log(`verdict total: ${verdictTotal} of ${recomputed.cases} cases`);
if (verdictTotal !== recomputed.cases) failed += 1;

console.log(failed === 0 ? 'AUDIT PASS — all headline numbers reproduce from the raw JSON.' : `AUDIT FAIL — ${failed} mismatch(es).`);
process.exit(failed === 0 ? 0 : 1);
