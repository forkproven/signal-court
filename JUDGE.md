# Judge in 60 seconds

**Click first:** the public snapshot demo —
https://forkproven.github.io/signal-court/
(real Centaur data captured 2026-12-16, labeled SNAPSHOT with its capture
time; it is not live). For live mode, run the server (README, ~10 minutes)
with a free Centaur key; the banner then reads LIVE API.

**What to look at**

1. The banner: LIVE API, SNAPSHOT, or SAMPLE DATA — the mode is never hidden,
   and live failure shows an honest error, never a silent sample fallback.
2. Filter **CONTESTED**, open a case: evidence lines, then **Must be true** /
   **Wrong if**, labeled either *Centaur thesis* (verbatim `mustBeTrue` /
   `wrongIf`) or *Product rule (Signal Court)*.
3. **Copy verdict** and **Share card PNG** on any case.

**The five verdicts** (deterministic product rules, first that fires wins)

| Verdict | Rule |
|---|---|
| `INVALIDATED` | Closed, or price moved ≥ 8% against entry |
| `INSUFFICIENT EVIDENCE` | Track-record sample < 5, or event timestamp unavailable |
| `STALE` | Older than 24h with nothing fresher |
| `CONTESTED` | ≥ 40% of the complete open-position count opposes, or opposing theses outnumber supporting |
| `SUPPORTED` | Passed all checks — a check result, not a price prediction |

No LLM, no hidden score. Every verdict is re-derivable by hand from the card.

**Centaur data drives it** — six endpoints joined per case:
`GET /v2/events`, `GET /v2/feed`, `GET /v2/traders/stats`,
`GET /v2/positions/open` (all pages via cursor; the 40% rule runs only when
`positioningComplete: true`), `GET /v2/theses`, `GET /v2/assets`.
Base `https://api.centaur.io/v2`, auth header `x-api-key`, key server-side only.

**Evidence snapshot (2026-12-16):** partner-tier batch examined 200 live
events → 145 distinct cases after dedup, against 1,824 open positions
(`positioningComplete: true`), 100 feed posts, 50 theses; 15 API calls,
0 errors. Raw JSON: `evidence/snapshot-2026-12-16.json`; audit it with
`node evidence/audit-snapshot.mjs` (no key; recomputes all counts and
the verdict distribution from the raw JSON). Earlier read
(2026-12-16 screenshot): 50 live events examined → 38 distinct cases after
dedup, 1,772 open positions with `positioningComplete: true`.
Live counts move as traders trade.

**Tests:** `npm test` — 19/19 passing.

**Honest limits:** returns are price movement since entry, not realized PnL;
positioning is read open positions, not the pending `/assets/positioning`
release; snapshot demo is captured data, not live; not financial advice.
