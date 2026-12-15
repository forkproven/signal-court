import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
async function runServer(env) {
  const port = 4600 + Math.floor(Math.random() * 300);
  const child = spawn("node", ["server.mjs"], { cwd: root, env: { ...process.env, PORT: String(port), ...env }, stdio: "ignore" });
  try {
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(`http://localhost:${port}/healthz`); if (r.ok) break; } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const res = await fetch(`http://localhost:${port}/api/court`);
    return { status: res.status, body: await res.json() };
  } finally { child.kill(); }
}
const helper = (code) => { const d = mkdtempSync(join(tmpdir(), "sc-")); const p = join(d, "get.py"); writeFileSync(p, code); return p; };

test("sample mode labeled, never live", async () => {
  const { status, body } = await runServer({ CENTAUR_DISABLE_LIVE: "1" });
  assert.equal(status, 200); assert.equal(body.mode, "sample");
  assert.match(body.notice, /SAMPLE DATA/); assert.ok(body.cases.length >= 5);
});

test("live API error is honest 502, no sample fallback", async () => {
  const p = helper('import json;print(json.dumps({"http_error":503,"body":"down"}))');
  const { status, body } = await runServer({ CENTAUR_CONNECTOR_HELPER: p });
  assert.equal(status, 502); assert.equal(body.mode, "live");
  assert.match(body.error, /HTTP 503/); assert.deepEqual(body.cases, []);
});

test("live helper non-JSON is honest 502", async () => {
  const p = helper('print("not json")');
  const { status, body } = await runServer({ CENTAUR_CONNECTOR_HELPER: p });
  assert.equal(status, 502); assert.match(body.error, /non-JSON/);
});

test("live helper success paginates positioning to complete count", async () => {
  const p = helper(`
import json,sys
path=sys.argv[1]
def out(o): print(json.dumps(o))
ev={"id":11,"type":"open","direction":"long","price":100,"priceStatus":"final","timeOfEvent":"2999-01-01T00:00:00.000Z","positionId":7,"traderId":3,"assetId":1,"messageId":"m1"}
if path.startswith("/v2/events"): out({"success":True,"data":{"results":[ev],"meta":{}}})
elif path.startswith("/v2/feed"): out({"success":True,"data":{"results":[{"id":"m1","source":{"text":"Long BTC"},"trader":{"id":3,"name":"RealTrader"},"events":[{"id":11,"asset":{"id":1,"symbol":"BTC"}}]}],"meta":{}}})
elif path.startswith("/v2/theses"): out({"success":True,"data":{"theses":[]}})
elif "cursor=" in path: out({"success":True,"data":{"results":[{"id":8,"direction":"short","traderId":9,"assetId":1}],"meta":{"hasMore":False}}})
elif path.startswith("/v2/positions/open"): out({"success":True,"data":{"results":[{"id":7,"direction":"long","currentReturnPercentage":1,"traderId":3,"assetId":1}],"meta":{"hasMore":True,"nextCursor":"abc"}}})
elif path.startswith("/v2/traders/stats"): out({"success":True,"data":{"results":[{"traderId":3,"summary":{"timeBasedPerformances":{"30D":{"positionsCount":50,"winRatePercentage":60,"averageReturnPercentage":2}}}}]}})
elif path.startswith("/v2/assets"): out({"success":True,"data":{"results":[{"id":1,"symbol":"BTC"}]}})
else: out({"http_error":404,"body":path})
`);
  const { status, body } = await runServer({ CENTAUR_CONNECTOR_HELPER: p });
  assert.equal(status, 200); assert.equal(body.mode, "live");
  assert.equal(body.counts.openPositions, 2);
  assert.equal(body.counts.positioningComplete, true);
  assert.equal(body.cases[0].asset, "BTC");
});
