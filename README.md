# ⚖️ Signal Court

**Every trader signal from [Centaur](https://www.centaur.io), tried in public.**
Evidence first, thesis stated, invalidation explicit, verdict deterministic.
No prediction, no vibes — a signal either survives cross-examination or it doesn't.

Built for the Centaur Builder Challenge. Zero dependencies, Node ≥ 18, one page.

## Judge in 60 seconds

Public snapshot demo (real Centaur data captured 2026-12-16, labeled
SNAPSHOT, not live): https://forkproven.github.io/signal-court/
Then filter CONTESTED, open a case, check the Must be true / Wrong if label
(Centaur thesis vs Product rule), and try Copy verdict / Share card PNG.
Full guide: [JUDGE.md](JUDGE.md).

## Run it in 10 minutes

```bash
git clone https://github.com/forkproven/signal-court && cd signal-court
node server.mjs            # SAMPLE mode: clearly-labeled demo data, no key needed
# open http://localhost:4173
```

Go live with real Centaur data (free key: sign up at app.centaur.io → Settings → API Keys):

```bash
CENTAUR_API_KEY=your_key node server.mjs   # LIVE mode
```

The key stays server-side; the browser only ever talks to `/api/court`.
Responses are cached 60 seconds, so a demo never hammers the API.
Alternatively, `CENTAUR_CONNECTOR_HELPER=/path/to/getter.py node server.mjs`
delegates each authenticated GET to a local credential-surrogate helper
(`getter.py "/v2/events?limit=50"` prints JSON), so no key exists in env or
files at all — that is how the live screenshot below was produced.
If the live API fails, the page shows an honest error — it never silently
falls back to sample data.

Tests: `npm test` — 19/19 passing (15 in `test/court.test.mjs`, 4 in `test/server.test.mjs`).

## How a case is tried

Each signal card joins six Centaur endpoints:

| Evidence | Endpoint |
|---|---|
| The signal itself (trade event) | `GET /v2/events?limit=50` |
| Source post + trader name join | `GET /v2/feed?limit=50` |
| Trader track record (30D win rate, sample, avg return) | `GET /v2/traders/stats?traderIds=…` |
| Open positioning for/against the direction | `GET /v2/positions/open?limit=200`, all pages via cursor |
| Supporting vs opposing theses (`mustBeTrue`/`wrongIf`) | `GET /v2/theses?limit=50` |
| Asset symbol resolution | `GET /v2/assets?assetIds=…` |

Base `https://api.centaur.io/v2`, auth header `x-api-key`.

Every card states **Must be true** and **Wrong if**. When a live Centaur
thesis matches the asset and side, those are Centaur's own `mustBeTrue` /
`wrongIf` fields verbatim; otherwise the court states its own explicit
invalidation rule (labeled in the API payload as `thesis.source`). Plus
freshness (`fresh` < 2h, `aging` < 24h, `stale` after).

![Signal Court live](screenshot-live.png)

Earlier live read (50 events, before the partner-tier batch below) —
verified live 2026-12-16 (screenshot above, taken after the dedup fix):
50 live events examined → 38 distinct cases after dedup (one card per
position; a later close replaces its own open), the complete open-position
count (1,772 positions, all pages, `positioningComplete: true`), and 50 theses —
18 SUPPORTED, 4 CONTESTED, 15 INVALIDATED, 1 INSUFFICIENT EVIDENCE.
18 cards carry a real Centaur thesis; 20 are labeled Product rule.
Live counts move as traders trade; the numbers here are the screenshot's read.
Test suite: 19/19 passing (`npm test` — 15 tests in `test/court.test.mjs`
plus 4 in `test/server.test.mjs`), covering all five verdicts,
freshness, live payload shapes, empty/foreign payloads, API error states,
thesis vs product rule, complete-count positioning, close events,
source sanitization, dedup, entry-price formatting, and share text.

## The verdicts (Signal Court product rules, deterministic, re-derivable by hand)

| Verdict | Rule |
|---|---|
| `INVALIDATED` | Trader closed the position, or price moved ≥ 8% against entry |
| `INSUFFICIENT EVIDENCE` | Track-record sample < 5 tracked positions, or event timestamp unavailable |
| `STALE` | Signal older than 24h with nothing fresher |
| `CONTESTED` | ≥ 40% of the complete open-position count opposes it, or opposing theses outnumber supporting |
| `SUPPORTED` | Passed all checks above — a check result, not a price prediction |

Rules run in that order; the first that fires is the verdict, and the card
shows the exact evidence that fired it. No LLM, no hidden score.

## Share cards

Every case has **Copy verdict** (ready-to-post text) and **Share card PNG**
(1200×630, rendered client-side) so a verdict can be quoted anywhere.

Partner-tier evidence batch 2026-12-16: 200 live events examined → 145
distinct cases after dedup, 1,824 open positions (`positioningComplete:
true`), 100 feed posts, 50 theses, 15 API calls, 0 errors — raw JSON in
`evidence/snapshot-2026-12-16.json`, browsable in the snapshot demo above.
Audit those numbers yourself, no key needed:
`node evidence/audit-snapshot.mjs` recomputes every headline count
(200/145/1,824/100/50/15/0 and the verdict distribution) from the raw
JSON and exits non-zero on any mismatch.

## Honest limits

- Returns are price movement since entry (Centaur's definition), not realized PnL.
- Positioning is computed from open positions we can read, not the pending
  `/assets/positioning` release.
- Sample mode exists only for development without a key, and is
  labeled `SAMPLE DATA` everywhere it appears.
- Not financial advice. The court judges evidence quality, not future price.

## Layout

```
server.mjs        zero-dep server, cache, live/sample modes, honest errors
lib/court.mjs     normalization + verdict engine + labeled sample payload
public/index.html one-page UI, filters, share cards
test/             node --test suite for the verdict rules
```
