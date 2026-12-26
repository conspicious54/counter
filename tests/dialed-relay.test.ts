import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { GET, POST } from "../app/api/dialed/route";
import { issueSession, SESSION_COOKIE } from "../lib/personal-session";
import { dialedRelay } from "../lib/dialed-relay";

const token = "a".repeat(43);
const origin = "https://dialed.example.org";
const payload = {
  streamId: "counter",
  days: [{
    date: "2026-12-25",
    nutrition: { revision: 1, calories: 0, protein: null, carbs: 0, fat: 0 },
  }],
};

function relayRequest(authenticated = true) {
  return new NextRequest("https://counter.example.org/api/dialed", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: authenticated ? SESSION_COOKIE + "=" + issueSession("local-session") : "",
    },
    body: JSON.stringify(payload),
  });
}

test("no destination or bearer fallback when server settings are missing or invalid", async (t) => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.COUNTER_ACCESS_CODE = "local-session";
  process.env.DIALED_SERVICE_TOKEN = "sites-only";
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected call"); });
  async function paused() {
    assert.equal(dialedRelay(), null);
    assert.deepEqual(await (await GET()).json(), { configured: false });
    assert.match((await (await POST(relayRequest())).json()).error, /not configured/);
    assert.equal(fetch.mock.callCount(), 0);
  }
  delete process.env.DIALED_ORIGIN;
  delete process.env.DIALED_COUNTER_TOKEN;
  await paused();
  process.env.DIALED_ORIGIN = origin;
  await paused();
  process.env.DIALED_COUNTER_TOKEN = "bad";
  await paused();
  process.env.DIALED_COUNTER_TOKEN = token;
  delete process.env.DIALED_ORIGIN;
  await paused();
  for (const invalid of ["", " ", "broken", "http://example.org", origin + "/test", origin + "?token=x",
    "https://user:pass@example.org", "https://example.chatgpt.site", "https://example.chatgpt.site.:8443"]) {
    process.env.DIALED_ORIGIN = invalid;
    await paused();
  }
});

test("relay authenticates the Counter session and requires an acknowledgement from the Worker", async (t) => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.COUNTER_ACCESS_CODE = "local-session";
  process.env.DIALED_SERVICE_TOKEN = "sites-only";
  process.env.DIALED_ORIGIN = origin + "/";
  process.env.DIALED_COUNTER_TOKEN = token;
  const status = await (await GET()).json();
  assert.deepEqual(status, { configured: true, destination: dialedRelay()?.destination });
  assert.match(status.destination ?? "", /^[a-f0-9]{16}$/);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    calls++;
    assert.equal(url, origin + "/api/counter");
    assert.equal(options.redirect, "error");
    assert.deepEqual(options.headers, {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
      "x-dialed-updater": "counter",
    });
    assert.deepEqual(JSON.parse(String(options.body)), payload);
    return Response.json(calls === 1 ? {} : { synced: true });
  });
  assert.equal((await POST(relayRequest(false))).ok, false);
  assert.equal(calls, 0);
  assert.match((await (await POST(relayRequest())).json()).error, /did not confirm/);
  assert.deepEqual(await (await POST(relayRequest())).json(), { synced: true });
  assert.equal(calls, 2);
});

test("the relay refuses a stale or unsupported client destination before forwarding any data", async (t) => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.DIALED_ORIGIN = origin;
  process.env.DIALED_COUNTER_TOKEN = token;
  process.env.COUNTER_ACCESS_CODE = "local-session";
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected call"); });
  for (const stale of ["", "sites", "0000000000000000"]) {
    const request = relayRequest();
    request.headers.set("x-dialed-destination", stale);
    assert.match((await (await POST(request)).json()).error, /destination changed/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("the relay preserves a stream conflict and returns only requested dates", async (t) => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.COUNTER_ACCESS_CODE = "local-session";
  process.env.DIALED_ORIGIN = origin;
  process.env.DIALED_COUNTER_TOKEN = token;
  let legacy = false;
  t.mock.method(globalThis, "fetch", async () => Response.json(legacy ? { error: "unavailable" } : {
    error: "different installation", streamId: "private", conflictDates: [
      "2026-12-24", payload.days[0].date, false, "unrelated",
    ],
  }, { status: 409 }));
  const response = await POST(relayRequest());
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    error: "Some dates are linked to another CalCounter installation.",
    conflictDates: [payload.days[0].date],
  });
  legacy = true;
  const unknown = await POST(relayRequest());
  assert.equal(unknown.status, 409);
  assert.deepEqual(await unknown.json(), { error: "unavailable" });
});

test("the relay reports a protected manual field only if requested and never discloses existing values", async (t) => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.COUNTER_ACCESS_CODE = "local-session";
  process.env.DIALED_ORIGIN = origin;
  process.env.DIALED_COUNTER_TOKEN = token;
  const date = payload.days[0].date;
  t.mock.method(globalThis, "fetch", async () => Response.json({
    conflictDates: [date], conflicts: [
      { date, field: "nutrition", reason: "manual", calories: 2050 },
      { date, field: "weight", reason: "manual" },
      { date: "2026-12-24", field: "nutrition", reason: "manual" },
      { date, field: "private", reason: "manual" }, null,
    ],
  }, { status: 409 }));
  const response = await POST(relayRequest());
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: "Dialed kept existing manual readings.", conflictDates: [date], manual: [{ date, field: "nutrition" }],
  });
});
