import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeRecords, readRecords, saveRecords, validRecords } from "../lib/personal-sync";

// The storage path is read on each call, so this points the development file store at a temp file.
process.env.COUNTER_SYNC_FILE = join(mkdtempSync(join(tmpdir(), "cc-sync-")), "sync.json");

const smoothie = { kind: "recipe", id: "r1", payload: { id: "r1", name: "Smoothie", items: [] } };

test("accepts only known record kinds with object payloads", () => {
  assert.equal(validRecords([smoothie]).length, 1);
  for (const bad of [
    [{ kind: "user", id: "1", payload: {} }],
    [{ kind: "food", id: "", payload: {} }],
    [{ kind: "food", id: "1", payload: null }],
    [{ kind: "food", id: "1", payload: [] }],
    "records",
    Array(501).fill(smoothie),
  ])
    assert.throws(() => validRecords(bad));
});

test("newer writes replace the same record and keep the others", () => {
  const doc = mergeRecords({ version: 1, records: {} }, [
    smoothie,
    { kind: "food", id: "f1", payload: { name: "Banana" } },
  ]);
  const next = mergeRecords(doc, [
    { ...smoothie, payload: { ...smoothie.payload, name: "Green smoothie" } },
  ]);
  assert.equal(Object.keys(next.records).length, 2);
  assert.equal((next.records["recipe:r1"].payload as { name: string }).name, "Green smoothie");
});

test("two devices writing at once both land in the shared copy", async () => {
  const phone = Array.from({ length: 40 }, (_, i) => ({
    kind: "entry",
    id: `p${i}`,
    payload: { i },
  }));
  const mac = Array.from({ length: 40 }, (_, i) => ({
    kind: "entry",
    id: `m${i}`,
    payload: { i },
  }));
  await Promise.all([saveRecords(phone), saveRecords(mac), saveRecords([smoothie])]);
  const ids = (await readRecords()).map((r) => r.id).sort();
  assert.equal(ids.length, 81);
  assert.ok(ids.includes("r1") && ids.includes("p39") && ids.includes("m0"));
});

test("the sync handler refuses locked devices and serves unlocked ones", async () => {
  const { handleSync } = await import("../lib/personal-sync-handler");
  const { issueSession } = await import("../lib/personal-session");
  process.env.COUNTER_ACCESS_CODE = "test-only-code";
  const url = "https://counter.example/.netlify/functions/calcounter-sync";
  assert.equal((await handleSync(new Request(url))).status, 401);
  const wrong = { cookie: `counter-session=${issueSession("another-code")}` };
  assert.equal((await handleSync(new Request(url, { headers: wrong }))).status, 401);
  const headers = { cookie: `theme=dark; counter-session=${issueSession("test-only-code")}` };
  const foreign = { ...headers, origin: "https://evil.example", host: "counter.example" };
  assert.equal((await handleSync(new Request(url, { headers: foreign }))).status, 401);
  const saved = await handleSync(
    new Request(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ records: [{ kind: "food", id: "h1", payload: { name: "Oats" } }] }),
    }),
  );
  assert.equal(saved.status, 200);
  const read = await (await handleSync(new Request(url, { headers }))).json();
  assert.ok(read.records.some((r: { id: string }) => r.id === "h1"));
});
