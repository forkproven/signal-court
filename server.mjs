// Signal Court server — zero dependencies, Node >= 18.
//
// Live data, two ways (key never reaches the browser):
//  1. Connector helper (local): CENTAUR_CONNECTOR_HELPER points at a script
//     that performs the authenticated GET itself via a credential surrogate,
//     e.g. centaur_get.py "/v2/events?limit=50" -> JSON on stdout.
//     The API key never appears in env, files, or this process.
//  2. Direct key (deploy): CENTAUR_API_KEY env, sent as x-api-key server-side.
// With neither, the app runs in clearly-labeled SAMPLE mode. In live mode
// errors are shown honestly — never silently replaced with sample data.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { asArray, buildCases, samplePayload } from "./lib/court.mjs";

const PORT = Number(process.env.PORT ?? 4173);
const API_KEY = process.env.CENTAUR_API_KEY;
const BASE = process.env.CENTAUR_BASE ?? "https://api.centaur.io/v2";
const DEFAULT_HELPER = join(homedir(), "workspace/custom-connectors/custom.centaur/bin/centaur_get.py");
const HELPER = process.env.CENTAUR_CONNECTOR_HELPER ?? (existsSync(DEFAULT_HELPER) ? DEFAULT_HELPER : undefined);
const LIVE = process.env.CENTAUR_DISABLE_LIVE !== "1" && Boolean(HELPER || API_KEY);
const CACHE_MS = 60_000;
const here = dirname(fileURLToPath(import.meta.url));

let cache = { at: 0, body: null };

function centaurViaHelper(path) {
  return new Promise((resolve, reject) => {
    execFile("python3", [HELPER, `/v2${path}`], { timeout: 45_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return reject(new Error(`connector helper failed for ${path}: ${err.message}`));
      let json;
      try { json = JSON.parse(stdout); } catch { return reject(new Error(`connector helper returned non-JSON for ${path}`)); }
      if (json.http_error) return reject(new Error(`Centaur ${path} -> HTTP ${json.http_error}`));
      if (json.success === false) return reject(new Error(`Centaur ${path} -> ${json.error?.message ?? "error"}`));
      resolve(json);
    });
  });
}

async function centaur(path) {
  if (HELPER) return centaurViaHelper(path);
  const res = await fetch(`${BASE}${path}`, {
    headers: { "x-api-key": API_KEY, accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Centaur ${path} -> HTTP ${res.status}`);
  return res.json();
}

const unique = (rows, key, cap) => [...new Set(rows.map((r) => r?.[key]).filter((v) => v !== undefined && v !== null))].slice(0, cap);

async function courtPayload() {
  if (!LIVE) {
    return {
      mode: "sample",
      updatedAt: new Date().toISOString(),
      notice: "SAMPLE DATA — development mode. Set CENTAUR_API_KEY (or CENTAUR_CONNECTOR_HELPER) for live Centaur data.",
      cases: buildCases(samplePayload()),
    };
  }
  if (cache.body && Date.now() - cache.at < CACHE_MS) return cache.body;

  // Core reads are required; enrichment reads must not kill the page.
  const [eventsPayload, feedPayload, thesesPayload] = await Promise.all([
    centaur("/events?limit=50"),
    centaur("/feed?limit=50").catch(() => null),
    centaur("/theses?limit=50").catch(() => null),
  ]);
  // Positioning must come from the complete open-position count, not page 1:
  // follow nextCursor until hasMore is false (cap 10 pages x 200 as a guard;
  // if the cap is hit, positioningComplete=false and the 40% rule is disabled).
  const openPositions = [];
  let cursor, positioningComplete = false;
  for (let page = 0; page < 10; page++) {
    const payload = await centaur(`/positions/open?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    openPositions.push(...asArray(payload));
    const meta = payload?.data?.meta ?? {};
    if (!meta.hasMore || !meta.nextCursor) { positioningComplete = true; break; }
    cursor = meta.nextCursor;
  }
  const events = asArray(eventsPayload);
  const theses = asArray(thesesPayload);

  // traders/stats requires an explicit traderIds list (422 without it);
  // assets resolves assetId -> symbol for events/positions/theses.
  const traderIds = unique(events, "traderId", 50);
  const assetIds = unique([...events, ...theses, ...openPositions], "assetId", 100); // event assets first: symbols must resolve
  const [statsPayload, assetsPayload] = await Promise.all([
    traderIds.length ? centaur(`/traders/stats?traderIds=${traderIds.join(",")}`).catch(() => null) : null,
    assetIds.length ? centaur(`/assets?limit=100&assetIds=${assetIds.join(",")}`).catch(() => null) : null,
  ]);

  const body = {
    mode: "live",
    updatedAt: new Date().toISOString(),
    notice: "LIVE API — Centaur data, cached 60s.",
    counts: { events: events.length, openPositions: openPositions.length, positioningComplete, theses: theses.length },
    cases: buildCases({
      events,
      feed: asArray(feedPayload),
      openPositions,
      stats: asArray(statsPayload),
      theses,
      assets: asArray(assetsPayload),
      positioningComplete,
    }),
  };
  cache = { at: Date.now(), body };
  return body;
}

const server = createServer(async (req, res) => {
  try {
    if (req.url === "/api/court") {
      const body = await courtPayload();
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(body));
    }
    if (req.url === "/healthz") { res.writeHead(200); return res.end("ok"); }
    if (req.url === "/lib/court.mjs") {
      const js = await readFile(join(here, "lib", "court.mjs"));
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      return res.end(js);
    }
    const html = await readFile(join(here, "public", "index.html"));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  } catch (err) {
    // Honest error state: no silent sample fallback in live mode.
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ mode: LIVE ? "live" : "sample", error: String(err.message ?? err), cases: [] }));
  }
});

server.listen(PORT, () => console.log(
  `Signal Court on http://localhost:${PORT} (${LIVE ? `LIVE via ${HELPER ? "connector helper" : "API key"}` : "SAMPLE"} mode)`));
