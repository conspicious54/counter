import { test } from "node:test";
import assert from "node:assert/strict";
import {
  asDrink, caffeineChoices, dailyCaffeine, makeCaffeineEntry, markCaffeineFree,
  removeCaffeine, saveDrink, timestampAt,
} from "../lib/caffeine";
import { caffeineDays } from "../lib/dialed-payload";
import { daySummary, runBridgeCommand } from "../lib/agent-bridge";
import { mergeRecords, validRecords } from "../lib/personal-sync";
import { commit, emptyData, load } from "../lib/store";

const day = "2026-12-25";
const now = new Date("2026-12-26T19:00:00Z");
const timestamped = { id: "production", name: "Private name", day, mg: 95.5, timestamp: "2026-12-26T06:48:17.123Z" };
const clockOnly = { id: "legacy", label: "Private label", day, mg: 60, time: "08:05" };

test("both saved drink formats share one history, with exact local times and no labels in Dialed", () => {
  const mixed = [timestamped, clockOnly];
  const before = structuredClone(mixed);
  const total = dailyCaffeine(mixed, day);
  assert.equal(total.count, 2);
  assert.equal(total.mg, 155.5);
  assert.equal(total.lastTime, "23:48");
  assert.equal(total.drinks[0].name, clockOnly.label);
  // After the pinned drinks, repeated ones from either format get a button.
  assert.deepEqual(caffeineChoices([...mixed, ...mixed]).slice(3), [
    { name: timestamped.name, mg: 95.5 }, { name: clockOnly.label, mg: 60 },
  ]);
  const summary = daySummary({ ...emptyData(), caffeine: mixed }, day);
  assert.equal(summary.caffeineMg, 155.5);
  assert.equal(summary.lastCaffeineTime, "23:48");
  assert.deepEqual(caffeineDays(mixed), [{
    date: day, caffeine: { revision: 1, doses: [{ time: "08:05", mg: 60 }, { time: "23:48", mg: 95.5 }] },
  }]);
  assert.deepEqual(mixed, before);
});

test("Denver timestamps respect summer time and a new explicit clock stays fixed on other devices", () => {
  const summer = { ...timestamped, day: "2026-07-01", timestamp: "2026-07-01T20:01:59Z" };
  assert.equal(caffeineDays([summer])[0].caffeine?.doses[0].time, "14:01");
  assert.equal(caffeineDays([{ ...summer, time: "13:01" }])[0].caffeine?.doses[0].time, "13:01");
  const recorded = makeCaffeineEntry({ day, mg: 55.6, at: timestampAt(day, "00:03") }, now);
  assert.equal(caffeineDays([recorded])[0].caffeine?.doses[0].time, "00:03");
});

test("desktop changes preserve original seconds and IDs and remove stale caffeine-free markers", () => {
  const data = { ...emptyData(), caffeine: [timestamped] };
  const updated = runBridgeCommand(data, { command: "caffeine", id: timestamped.id, mg: 70.5 }, now);
  assert.ok(updated.next);
  const record = asDrink(updated.next.caffeine?.[0]);
  assert.equal(record?.timestamp, timestamped.timestamp);
  assert.equal(record?.id, timestamped.id);
  assert.deepEqual(caffeineDays(updated.next.caffeine)[0].caffeine?.doses, [{ time: "23:48", mg: 70.5 }]);
  const marked = markCaffeineFree([], day);
  const added = runBridgeCommand({ ...emptyData(), caffeine: marked },
    { command: "caffeine", name: "Tea", date: day, time: "10:00", mg: 55 }, now);
  assert.ok(added.next?.caffeine);
  assert.equal(added.next.caffeine[0].deleted, true);
  assert.equal(dailyCaffeine(added.next.caffeine, day).count, 1);
  const removed = removeCaffeine(added.next.caffeine, added.next.caffeine[1].id);
  assert.deepEqual(caffeineDays(removed), [{ date: day, caffeine: { revision: 1, doses: [] } }]);
});

test("empty days need an explicit confirmation and support undo, new drinks and deletion", () => {
  const marked = markCaffeineFree([], day);
  assert.equal(dailyCaffeine(marked, day).noCaffeine, true);
  assert.equal(dailyCaffeine(marked, day).lastTime, undefined);
  assert.deepEqual(caffeineChoices(marked), caffeineChoices([]));
  assert.equal(markCaffeineFree(marked, day).length, 1);
  assert.deepEqual(caffeineDays(marked), [{ date: day, caffeine: { revision: 1, doses: [], complete: true } }]);
  assert.deepEqual(caffeineDays(markCaffeineFree(marked, day, false)), [{ date: day, caffeine: { revision: 1, doses: [] } }]);
  assert.deepEqual(caffeineDays([]), []);
  const withCoffee = saveDrink(marked, timestamped);
  assert.equal(dailyCaffeine(withCoffee, day).noCaffeine, false);
  assert.equal(withCoffee[0].deleted, true);
  assert.throws(() => markCaffeineFree(withCoffee, day));
  assert.throws(() => markCaffeineFree([], "2026-02-29"));
  assert.throws(() => saveDrink(removeCaffeine(withCoffee, timestamped.id), timestamped, true));
});

test("a pre-caffeine device saves exactly one shared record per drink and keeps its deletion", () => {
  const legacy = emptyData();
  delete legacy.caffeine;
  const disk = new Map([["still.v1", JSON.stringify({ data: legacy, outbox: [] })]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
  } });
  const loaded = load();
  commit({ ...loaded, caffeine: saveDrink(loaded.caffeine, timestamped) });
  const backup = JSON.parse(JSON.stringify(load()));
  assert.deepEqual(backup.caffeine, [timestamped]);
  const pending = () => validRecords(JSON.parse(disk.get("still.v1")!).outbox);
  assert.equal(pending().length, 1);
  const saved = mergeRecords({ version: 1, records: {} }, pending());
  assert.deepEqual(saved.records["caffeine:" + timestamped.id].payload, timestamped);
  commit({ ...load(), caffeine: removeCaffeine(load().caffeine!, timestamped.id) });
  const synced = mergeRecords(saved, pending());
  assert.deepEqual(synced.records["caffeine:" + timestamped.id].payload, { ...timestamped, deleted: true });
  assert.equal(dailyCaffeine(load().caffeine, day).mg, 0);
});
