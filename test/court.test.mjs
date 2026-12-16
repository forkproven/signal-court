import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCases, samplePayload, freshnessOf, fmtPrice } from "../lib/court.mjs";

const now = Date.now();

test("sample payload produces all five verdicts deterministically", () => {
  const cases = buildCases(samplePayload(now), now);
  const byId = Object.fromEntries(cases.map((c) => [c.id, c.verdict]));
  assert.equal(byId.s1, "SUPPORTED");
  assert.equal(byId.s2, "CONTESTED");
  assert.equal(byId.s3, "INVALIDATED");
  assert.equal(byId.s4, "STALE");
  assert.equal(byId.s5, "INSUFFICIENT EVIDENCE");
  assert.equal(byId.s6, "INVALIDATED"); // closed position
});

test("every case carries thesis mustBeTrue + wrongIf and evidence", () => {
  for (const c of buildCases(samplePayload(now), now)) {
    assert.ok(c.thesis.mustBeTrue.length > 10);
    assert.ok(c.thesis.wrongIf.length > 10);
    assert.ok(Array.isArray(c.evidence));
  }
});

test("freshness bands", () => {
  assert.equal(freshnessOf(now - 30 * 60e3, now), "fresh");
  assert.equal(freshnessOf(now - 5 * 3600e3, now), "aging");
  assert.equal(freshnessOf(now - 30 * 3600e3, now), "stale");
});

test("unknown payload shapes degrade to no cases, not a crash", () => {
  assert.deepEqual(buildCases({ events: [{ weird: true }] }, now), []);
  assert.deepEqual(buildCases({}, now), []);
});

test("live Centaur payload shapes join into a real case", () => {
  const cases = buildCases({
    events: [{ id: 11, type: "open", direction: "long", price: 100, timeOfEvent: new Date(now - 3600e3).toISOString(), positionId: 7, traderId: 3, assetId: 1, messageId: "m1" }],
    feed: [{ id: "m1", writtenAt: new Date(now - 3600e3).toISOString(), source: { text: "Long BTC here" }, trader: { id: 3, name: "RealTrader" }, events: [{ id: 11, asset: { id: 1, symbol: "BTC", name: "Bitcoin" } }] }],
    openPositions: [{ id: 7, direction: "long", openAt: new Date(now - 3600e3).toISOString(), openPrice: 100, currentReturnPercentage: 2.5, traderId: 3, assetId: 1 }],
    stats: [{ traderId: 3, source: { displayName: "RealTrader", handle: "real" }, summary: { timeBasedPerformances: { "30D": { positionsCount: 120, winRatePercentage: 55, averageReturnPercentage: 1.2 } } } }],
    theses: [{ id: 9, assetId: 1, side: "long", title: "BTC thesis", mustBeTrue: "Demand holds.", wrongIf: "Demand breaks.", importance: 10, backerCount: 4, status: "active" }],
    assets: [{ id: 1, symbol: "BTC", name: "Bitcoin" }],
  }, now);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].asset, "BTC");
  assert.equal(cases[0].traderName, "RealTrader");
  assert.equal(cases[0].verdict, "SUPPORTED");
  assert.equal(cases[0].thesis.mustBeTrue, "Demand holds.");
  assert.equal(cases[0].thesis.source, "centaur-thesis");
  assert.equal(cases[0].returnPct, 2.5);
  assert.equal(cases[0].sourceText, "Long BTC here");
});

import { shareText, asArray } from "../lib/court.mjs";
import { readFileSync } from "node:fs";

const liveBase = (over = {}) => ({
  events: [{ id: 11, type: "open", direction: "long", price: 100, priceStatus: "provisional", timeOfEvent: new Date(now - 3600e3).toISOString(), positionId: 7, traderId: 3, assetId: 1, messageId: "m1" }],
  feed: [{ id: "m1", source: { text: "Long <script>alert(1)</script> BTC" }, trader: { id: 3, name: "RealTrader" }, events: [{ id: 11, asset: { id: 1, symbol: "BTC" } }] }],
  openPositions: [{ id: 7, direction: "long", openPrice: 100, currentReturnPercentage: 2.5, traderId: 3, assetId: 1 }],
  stats: [{ traderId: 3, summary: { timeBasedPerformances: { "30D": { positionsCount: 120, winRatePercentage: 55, averageReturnPercentage: 1.2 } } } }],
  theses: [], assets: [{ id: 1, symbol: "BTC" }], ...over,
});

test("product rule labeled when no Centaur thesis; priceStatus + sample carried", () => {
  const [c] = buildCases(liveBase(), now);
  assert.equal(c.thesis.source, "product-rule");
  assert.equal(c.priceStatus, "provisional");
  assert.equal(c.trackRecord.sampleSize, 120);
  assert.match(c.reason, /not a price prediction/);
});

test("close event invalidates; adverse 8% rule labeled Signal Court", () => {
  const closed = buildCases(liveBase({ events: [{ id: 12, type: "close", direction: "long", price: 110, timeOfEvent: new Date(now - 60e3).toISOString(), traderId: 3, assetId: 1 }] }), now)[0];
  assert.equal(closed.verdict, "INVALIDATED");
  assert.match(closed.reason, /Close event/);
  const adverse = buildCases(liveBase({ openPositions: [{ id: 7, direction: "long", currentReturnPercentage: -9, traderId: 3, assetId: 1 }] }), now)[0];
  assert.equal(adverse.verdict, "INVALIDATED");
  assert.match(adverse.reason, /Signal Court 8%/);
});

test("positioning 40% rule only on complete count", () => {
  const opp = Array.from({ length: 4 }, (_, i) => ({ id: 100 + i, direction: "short", traderId: 9, assetId: 1 }));
  const complete = buildCases(liveBase({ openPositions: [...liveBase().openPositions, ...opp], positioningComplete: true }), now)[0];
  assert.equal(complete.verdict, "CONTESTED");
  assert.match(complete.evidence.join(" "), /complete count of 5/);
  const partial = buildCases(liveBase({ openPositions: [...liveBase().openPositions, ...opp], positioningComplete: false }), now)[0];
  assert.equal(partial.verdict, "SUPPORTED");
  assert.match(partial.evidence.join(" "), /partial count of 5/);
});

test("source text sanitized; UI escapes every interpolation", () => {
  const [c] = buildCases(liveBase(), now);
  assert.ok(!c.sourceText.includes("<script>"));
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(html.includes("esc(c.sourceText)"));
  assert.ok(!html.includes("${c.sourceText}"));
  assert.ok(html.includes("Product rule (Signal Court)"));
  assert.ok(html.includes("price \" + esc(c.priceStatus)"));
});

test("share text carries verdict, reason, invalidation", () => {
  const [c] = buildCases(liveBase(), now);
  const t = shareText(c);
  assert.match(t, /SUPPORTED/); assert.match(t, /RealTrader LONG BTC/); assert.match(t, /@centaur_io/);
});

test("asArray unwraps Centaur envelopes and rejects junk", () => {
  assert.equal(asArray({ success: true, data: { results: [1, 2] } }).length, 2);
  assert.equal(asArray({ success: true, data: { theses: [1] } }).length, 1);
  assert.deepEqual(asArray(null), []); assert.deepEqual(asArray({ http_error: 422 }), []);
});

test("duplicate adjacent cards deduped: same position, same event, same signature", () => {
  const ev = (over) => ({ id: 21, type: "open", direction: "long", price: 97400.123456789, timeOfEvent: new Date(now - 3600e3).toISOString(), positionId: 42, traderId: 3, assetId: 1, ...over });
  const cases = buildCases(liveBase({ events: [
    ev({}),
    ev({ id: 22, type: "increase", timeOfEvent: new Date(now - 1800e3).toISOString() }), // same position, newer
    ev({}), // exact duplicate event
    ev({ id: 23, positionId: 43 }), // different position, identical visible signature
    ev({ id: 24, positionId: 44, price: 97500, timeOfEvent: new Date(now - 900e3).toISOString() }), // genuinely different signal
  ] }), now);
  assert.equal(cases.length, 2);
  assert.equal(cases[0].id, "24"); // newest distinct first
  assert.equal(cases[1].id, "22"); // newest event of position 42 wins
  assert.equal(cases[1].action, "increase");
});

test("later close replaces its own open instead of duplicating", () => {
  const cases = buildCases(liveBase({ events: [
    { id: 31, type: "open", direction: "long", price: 100, timeOfEvent: new Date(now - 7200e3).toISOString(), positionId: 7, traderId: 3, assetId: 1 },
    { id: 32, type: "close", direction: "long", price: 110, timeOfEvent: new Date(now - 60e3).toISOString(), positionId: 7, traderId: 3, assetId: 1 },
  ] }), now);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].verdict, "INVALIDATED");
});

test("entry price format: at most 6 significant figures everywhere", () => {
  assert.equal(fmtPrice(97400.123456789), "97,400.1");
  assert.equal(fmtPrice(1234.5678), "1,234.57");
  assert.equal(fmtPrice(692.485123456), "692.485");
  assert.equal(fmtPrice(0.017113603477489584), "0.0171136");
  assert.equal(fmtPrice(0.0000123456789), "0.0000123457");
  assert.equal(fmtPrice(100), "100");
  assert.equal(fmtPrice(0), "0");
  const [c] = buildCases(liveBase({ events: [{ id: 41, type: "open", direction: "long", price: 97400.123456789, timeOfEvent: new Date(now - 60e3).toISOString(), positionId: 7, traderId: 3, assetId: 1 }] }), now);
  assert.match(c.evidence.join(" "), /at 97,400\.1/);
  assert.ok(!c.evidence.join(" ").includes("97400.123"));
  assert.match(shareText(c), /@ 97,400\.1/);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('fmtPrice(c.entryPrice)')); // card + share-card PNG share the formatter
  assert.ok(!html.includes('" @ "+c.entryPrice')); // no raw float on share card
});

test("event without timestamp is never SUPPORTED", () => {
  const [c] = buildCases(liveBase({ events: [
    { id: 51, type: "open", direction: "long", price: 100, positionId: 9, traderId: 3, assetId: 1 },
  ] }), now);
  assert.equal(c.freshness, "unknown");
  assert.equal(c.verdict, "INSUFFICIENT EVIDENCE");
  assert.match(c.reason, /timestamp unavailable/);
});
