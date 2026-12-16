// Signal Court core: normalization + deterministic verdicts.
// No LLM, no prediction. Every verdict is a pure function of the evidence
// shown on the card, so a judge can re-derive it by hand.
//
// Field mapping verified against live Centaur API payloads (2026-12-16):
// - GET /v2/events        data.results[]: id, type(open/increase/decrease/close),
//                         direction, price, timeOfEvent, positionId, traderId, assetId, messageId
// - GET /v2/feed          data.results[]: id(=messageId), writtenAt, source.text,
//                         trader{id,name}, events[] (with nested asset{id,symbol,name})
// - GET /v2/positions/open data.results[]: id, direction, openAt, openPrice,
//                         currentPrice, currentReturnPercentage, traderId, assetId
// - GET /v2/theses        data.theses[]: assetId, side, title, mustBeTrue, wrongIf,
//                         importance, backerCount, status
// - GET /v2/traders/stats?traderIds=1,2  data.results[]: traderId, source{displayName,handle},
//                         summary.timeBasedPerformances["30D"]{positionsCount,
//                         winRatePercentage, averageReturnPercentage}
// - GET /v2/assets?assetIds=1,839        data.results[]: id, symbol, name

export const VERDICTS = ["SUPPORTED", "CONTESTED", "INVALIDATED", "STALE", "INSUFFICIENT EVIDENCE"];

const ADVERSE_INVALIDATION_PCT = 8; // price moved this far against entry => thesis broken
const FRESH_MS = 2 * 60 * 60 * 1000;
const AGING_MS = 24 * 60 * 60 * 1000;
const MIN_SAMPLE = 5; // minimum tracked positions before track record counts as evidence

export function freshnessOf(ts, now = Date.now()) {
  if (!ts) return "unknown";
  const age = now - ts;
  if (age < FRESH_MS) return "fresh";
  if (age < AGING_MS) return "aging";
  return "stale";
}

// ---- extraction: Centaur wraps lists as {success, data:{results|theses}} ----
export function asArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  for (const k of ["results", "theses", "data", "items", "feed", "events", "positions", "traders", "messages", "rows"]) {
    if (Array.isArray(payload[k])) return payload[k];
    if (payload[k] && typeof payload[k] === "object") {
      const inner = asArray(payload[k]);
      if (inner.length) return inner;
    }
  }
  return [];
}

const pick = (o, keys) => { for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k]; return undefined; };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : undefined; };
const tsOf = (v) => { const t = typeof v === "number" ? v : Date.parse(v ?? ""); return Number.isFinite(t) ? t : undefined; };

export function normalizeEvent(raw) {
  const trader = raw.trader ?? raw.author ?? {};
  const asset = raw.asset ?? raw.instrument ?? {};
  return {
    id: String(pick(raw, ["id", "eventId"]) ?? Math.random().toString(36).slice(2)),
    positionId: pick(raw, ["positionId"]) ?? (raw.currentReturnPercentage !== undefined ? raw.id : undefined),
    messageId: raw.messageId,
    traderId: pick(raw, ["traderId"]) ?? trader.id,
    traderName: pick(raw, ["traderName", "traderHandle", "handle"]) ?? trader.name ?? trader.handle,
    assetId: pick(raw, ["assetId"]) ?? asset.id,
    asset: pick(raw, ["assetSymbol", "symbol", "ticker"]) ?? asset.symbol ?? asset.ticker,
    assetName: asset.name,
    direction: String(pick(raw, ["direction", "side"]) ?? "").toLowerCase() || undefined,
    action: String(pick(raw, ["type", "action", "eventType"]) ?? "").toLowerCase() || undefined,
    entryPrice: num(pick(raw, ["openPrice", "entryPrice", "price"])),
    returnPct: num(pick(raw, ["currentReturnPercentage", "returnPercent", "returnPct", "pnlPercent"])),
    openedAt: tsOf(pick(raw, ["timeOfEvent", "openAt", "openedAt", "createdAt", "writtenAt", "timestamp"])),
    status: String(pick(raw, ["status", "positionStatus"]) ?? "").toLowerCase() || undefined,
    priceStatus: pick(raw, ["priceStatus", "openPriceStatus"]),
    sourceText: pick(raw, ["sourceText", "text", "preview"]) ?? raw.source?.text ?? raw.source?.preview?.text,
  };
}

export function normalizeStats(raw) {
  // Live shape: summary.timeBasedPerformances["30D"]; sample shape: flat fields.
  const perf = raw.summary?.timeBasedPerformances?.["30D"] ?? {};
  return {
    traderId: raw.traderId ?? raw.trader?.id,
    traderName: raw.source?.displayName ?? raw.source?.handle ?? pick(raw, ["traderName", "handle"]) ?? raw.trader?.name,
    winRate: num(pick(perf, ["winRatePercentage"]) ?? pick(raw, ["winRate", "win_rate"])),
    sampleSize: num(pick(perf, ["positionsCount"]) ?? pick(raw, ["sampleSize", "positionsCount", "trackedPositions", "count", "totalPositions"])),
    avgReturn30d: num(pick(perf, ["averageReturnPercentage"]) ?? pick(raw, ["avgReturn30d", "averageReturn30d", "roi30d", "return30d"])),
  };
}

export function normalizeThesis(raw) {
  return {
    assetId: pick(raw, ["assetId"]) ?? raw.asset?.id,
    asset: pick(raw, ["assetSymbol", "symbol"]) ?? raw.asset?.symbol,
    direction: String(pick(raw, ["side", "direction"]) ?? "").toLowerCase() || undefined,
    title: pick(raw, ["title", "summary", "thesis"]),
    mustBeTrue: raw.mustBeTrue,
    wrongIf: raw.wrongIf,
    importance: num(raw.importance) ?? 0,
    backerCount: num(raw.backerCount),
    status: raw.status,
  };
}

// Build one court case per signal, joining event + feed + stats + positioning + theses + assets.
export function buildCases({ events = [], feed = [], openPositions = [], stats = [], theses = [], assets = [], positioningComplete = true }, now = Date.now()) {
  const assetById = new Map(assets.map((a) => [String(a.id), a]));
  const symbolOf = (e) => e.asset ?? assetById.get(String(e.assetId))?.symbol ?? (e.assetId !== undefined ? `asset#${e.assetId}` : "—");

  // Feed rows join trader name + source post + asset symbol onto bare events.
  const feedByMessage = new Map();
  const feedByEvent = new Map();
  for (const row of feed) {
    const info = {
      traderName: row.trader?.name ?? row.source?.identity?.displayName,
      sourceText: row.source?.text,
    };
    if (row.id) feedByMessage.set(String(row.id), info);
    for (const fe of row.events ?? []) {
      feedByEvent.set(String(fe.id), { ...info, asset: fe.asset?.symbol, assetName: fe.asset?.name });
    }
  }

  const statsByTrader = new Map();
  for (const s of stats.map(normalizeStats)) {
    if (s.traderId !== undefined) statsByTrader.set(String(s.traderId), s);
    if (s.traderName) statsByTrader.set(String(s.traderName).toLowerCase(), s);
  }

  const open = openPositions.map(normalizeEvent);
  const openByPosition = new Map(open.filter((p) => p.positionId !== undefined).map((p) => [String(p.positionId), p]));
  const thesisList = theses.map(normalizeThesis).filter((t) => t.assetId !== undefined || t.asset);
  const sameAssetThesis = (t, e, symbol) =>
    (t.assetId !== undefined && e.assetId !== undefined && String(t.assetId) === String(e.assetId)) || (t.asset && t.asset === symbol);

  return events.map(normalizeEvent)
    .filter((e) => e.direction === "long" || e.direction === "short")
    .map((e) => {
      const joined = feedByEvent.get(e.id) ?? (e.messageId ? feedByMessage.get(String(e.messageId)) : undefined) ?? {};
      const symbol = joined.asset ?? symbolOf(e);
      const traderName = e.traderName ?? joined.traderName ?? (e.traderId !== undefined ? `trader#${e.traderId}` : "Unknown trader");
      const position = e.positionId !== undefined ? openByPosition.get(String(e.positionId)) : undefined;
      const returnPct = e.returnPct ?? position?.returnPct;

      const st = statsByTrader.get(String(e.traderId)) ?? statsByTrader.get(String(traderName).toLowerCase());
      const sameAsset = open.filter((p) => (p.assetId !== undefined && e.assetId !== undefined)
        ? String(p.assetId) === String(e.assetId) : symbolOf(p) === symbol);
      const withMe = sameAsset.filter((p) => p.direction === e.direction).length;
      const againstMe = sameAsset.filter((p) => p.direction && p.direction !== e.direction).length;
      const opposingShare = withMe + againstMe > 0 ? againstMe / (withMe + againstMe) : undefined;
      const supportingTheses = thesisList.filter((t) => sameAssetThesis(t, e, symbol) && t.direction === e.direction);
      const opposingTheses = thesisList.filter((t) => sameAssetThesis(t, e, symbol) && t.direction && t.direction !== e.direction);
      const leadThesis = [...supportingTheses].sort((a, b) => b.importance - a.importance)[0];
      const freshness = freshnessOf(e.openedAt, now);
      const closed = e.status === "closed" || e.action === "close" || e.action === "closed";
      const adverse = returnPct !== undefined && returnPct <= -ADVERSE_INVALIDATION_PCT;

      const evidence = [];
      if (st?.sampleSize !== undefined) evidence.push(`Track record (30D): ${st.sampleSize} scored positions${st.winRate !== undefined ? `, win rate ${fmtPct(st.winRate)}` : ""}${st.avgReturn30d !== undefined ? `, avg return ${fmtSigned(st.avgReturn30d)}` : ""}`);
      if (e.entryPrice !== undefined) evidence.push(`${cap(e.action ?? "trade")} ${e.direction} ${symbol} at ${fmtPrice(e.entryPrice)}${returnPct !== undefined ? `, position ${fmtSigned(returnPct)} since entry` : ""}`);
      if (withMe + againstMe > 0) evidence.push(`Open positioning on ${symbol}: ${withMe} ${e.direction} vs ${againstMe} opposite (${positioningComplete ? "complete" : "partial"} count of ${open.length} open positions)`);
      if (leadThesis?.title) evidence.push(`Leading Centaur thesis (${leadThesis.backerCount ?? "?"} backers): ${leadThesis.title}`);
      if (opposingTheses.length) evidence.push(`${opposingTheses.length} opposing thesis on ${symbol}`);

      let verdict, reason;
      if (closed || adverse) {
        verdict = "INVALIDATED";
        reason = closed ? "Close event on Centaur: the trader closed the position — the signal no longer stands." : `Price moved ${fmtSigned(returnPct)} against entry, past the Signal Court ${ADVERSE_INVALIDATION_PCT}% invalidation rule.`;
      } else if (!st || (st.sampleSize ?? 0) < MIN_SAMPLE) {
        verdict = "INSUFFICIENT EVIDENCE";
        reason = `Track record sample ${st?.sampleSize ?? 0} is below the ${MIN_SAMPLE}-position minimum; the court does not judge on anecdotes.`;
      } else if (freshness === "unknown") {
        verdict = "INSUFFICIENT EVIDENCE";
        reason = "Event timestamp unavailable; freshness cannot be verified, so the court does not support this signal.";
      } else if (freshness === "stale") {
        verdict = "STALE";
        reason = "Signal is older than 24h with no fresher event; treat as history, not a live signal.";
      } else if ((positioningComplete && opposingShare !== undefined && opposingShare >= 0.4) || opposingTheses.length > supportingTheses.length) {
        verdict = "CONTESTED";
        reason = positioningComplete && opposingShare !== undefined && opposingShare >= 0.4
          ? `${Math.round(opposingShare * 100)}% of complete open positioning on ${symbol} is against this direction (Signal Court 40% rule).`
          : "Opposing theses outnumber supporting ones on this asset.";
      } else {
        verdict = "SUPPORTED";
        reason = "Passed all Signal Court checks (sample, freshness, positioning, invalidation). A check result, not a price prediction.";
      }

      return {
        id: e.id, traderName, asset: symbol, assetId: e.assetId, direction: e.direction,
        action: e.action, entryPrice: e.entryPrice, priceStatus: e.priceStatus, returnPct,
        openedAt: e.openedAt, freshness, verdict, reason, evidence,
        trackRecord: st ? { winRate: st.winRate, sampleSize: st.sampleSize, avgReturn30d: st.avgReturn30d } : null,
        positioning: { withMe, againstMe },
        thesis: {
          // Real Centaur thesis when one matches asset+side; explicit generated
          // invalidation otherwise — never presented as Centaur's own words.
          mustBeTrue: leadThesis?.mustBeTrue ?? `${symbol} ${e.direction === "long" ? "holds above" : "stays below"} the entry zone while ${traderName}'s position remains open and positioning does not flip against it.`,
          wrongIf: leadThesis?.wrongIf ?? `${traderName} closes, price moves ${ADVERSE_INVALIDATION_PCT}% against entry, or opposing positioning reaches 40% of open positions on ${symbol}.`,
          source: leadThesis?.mustBeTrue ? "centaur-thesis" : "product-rule",
          title: leadThesis?.title,
        },
        sourceText: typeof (e.sourceText ?? joined.sourceText) === "string"
          ? (e.sourceText ?? joined.sourceText).replace(/<[^>]*>/g, "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 280) : undefined,
        positionId: e.positionId,
      };
    })
    .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))
    // One card per position/signal: repeated events for the same position
    // (e.g. open + increase, or the same event delivered twice) must not
    // render as duplicate adjacent cards. Newest event wins, so a later
    // close still invalidates instead of sitting beside its own open.
    .filter(dedupCards())
    .map(({ positionId, ...c }) => c);
}

function dedupCards() {
  const seen = new Set();
  return (c) => {
    const keys = [
      c.positionId !== undefined ? `pos:${c.positionId}` : null,
      `id:${c.id}`,
      // Visible-duplicate signature: same trader/asset/direction at the
      // exact same entry price is the same signal re-delivered, whatever
      // the event type or timestamp jitter.
      c.entryPrice !== undefined ? `sig:${c.traderName}|${c.asset}|${c.direction}|${c.entryPrice}` : null,
    ].filter(Boolean);
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k));
    return true;
  };
}

const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;
const fmtPct = (v) => `${v <= 1 ? Math.round(v * 100) : Math.round(v)}%`;
// Entry prices display at most 6 significant figures everywhere (card,
// evidence, share text, share-card PNG): 97400.123456 -> "97,400.1",
// 0.000012345678 -> "0.0000123457". Never the raw float.
const fmtPrice = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  if (n === 0) return "0";
  const rounded = Number(n.toPrecision(6));
  if (Math.abs(rounded) < 1e-15) return rounded.toPrecision(6).replace(/\.?0+(e|$)/, "$1");
  // Expand the 6-significant-figure decimal string directly; toFixed on the
  // binary float would re-expose float noise (97400.10000000000582...).
  const [mantissa, exp] = Math.abs(n).toPrecision(6).split("e");
  const digits = mantissa.replace(".", "");
  const point = (mantissa.split(".")[0].length) + Number(exp ?? 0);
  const plain = point <= 0 ? `0.${"0".repeat(-point)}${digits}`
    : point >= digits.length ? digits + "0".repeat(point - digits.length)
    : `${digits.slice(0, point)}.${digits.slice(point)}`;
  const [int, rawFrac = ""] = plain.split(".");
  const frac = rawFrac.replace(/0+$/, "");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${rounded < 0 ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`;
};
const fmtSigned = (v) => `${v > 0 ? "+" : ""}${Number(v).toFixed(1)}%`;

// ---- clearly-labeled sample data for development without a key ----
export function samplePayload(now = Date.now()) {
  const h = 3600e3;
  const events = [
    { id: "s1", traderId: 1, traderName: "SampleTraderA", assetSymbol: "BTC", direction: "long", action: "open", entryPrice: 97400, returnPercent: 2.4, openedAt: now - 0.6 * h, status: "open", sourceText: "Sample post text — not a real trader call." },
    { id: "s2", traderId: 2, traderName: "SampleTraderB", assetSymbol: "ETH", direction: "short", action: "open", entryPrice: 3410, returnPercent: -1.2, openedAt: now - 3 * h, status: "open" },
    { id: "s3", traderId: 3, traderName: "SampleTraderC", assetSymbol: "SOL", direction: "long", action: "open", entryPrice: 212, returnPercent: -9.6, openedAt: now - 5 * h, status: "open" },
    { id: "s4", traderId: 4, traderName: "SampleTraderD", assetSymbol: "HYPE", direction: "long", action: "open", entryPrice: 38.2, returnPercent: 4.1, openedAt: now - 30 * h, status: "open" },
    { id: "s5", traderId: 5, traderName: "SampleTraderE", assetSymbol: "ZEC", direction: "long", action: "open", entryPrice: 512, returnPercent: 0.8, openedAt: now - 1 * h, status: "open" },
    { id: "s6", traderId: 1, traderName: "SampleTraderA", assetSymbol: "BTC", direction: "long", action: "close", entryPrice: 96100, returnPercent: 5.9, openedAt: now - 8 * h, status: "closed" },
  ];
  const openPositions = [
    ...Array.from({ length: 7 }, (_, i) => ({ id: `p-btc-l${i}`, assetSymbol: "BTC", direction: "long" })),
    ...Array.from({ length: 2 }, (_, i) => ({ id: `p-btc-s${i}`, assetSymbol: "BTC", direction: "short" })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: `p-eth-s${i}`, assetSymbol: "ETH", direction: "short" })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `p-eth-l${i}`, assetSymbol: "ETH", direction: "long" })),
    { id: "p-sol-l", assetSymbol: "SOL", direction: "long" },
    { id: "p-hype-l", assetSymbol: "HYPE", direction: "long" },
    { id: "p-zec-l", assetSymbol: "ZEC", direction: "long" },
  ];
  const stats = [
    { traderId: 1, winRate: 0.58, sampleSize: 64, avgReturn30d: 12.4 },
    { traderId: 2, winRate: 0.51, sampleSize: 41, avgReturn30d: 3.1 },
    { traderId: 3, winRate: 0.47, sampleSize: 88, avgReturn30d: -2.0 },
    { traderId: 4, winRate: 0.62, sampleSize: 27, avgReturn30d: 18.9 },
    { traderId: 5, winRate: 1.0, sampleSize: 2, avgReturn30d: 40.0 },
  ];
  const theses = [
    { assetSymbol: "BTC", direction: "long", title: "Sample supporting thesis" },
    { assetSymbol: "ETH", direction: "long", title: "Sample opposing thesis" },
  ];
  return { events, openPositions, stats, theses };
}

export function shareText(c) {
  return `⚖️ SIGNAL COURT verdict: ${c.verdict}\n${c.traderName} ${c.direction.toUpperCase()} ${c.asset}` +
    (c.entryPrice ? ` @ ${fmtPrice(c.entryPrice)}` : "") + `\n${c.reason}\n${c.thesis.wrongIf}\n#SignalCourt @centaur_io`;
}
export { fmtPrice };
