import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyCaffeine, localTime, updateCaffeine } from "../lib/caffeine";
import { caffeineDays } from "../lib/dialed-payload";
import { daySummary } from "../lib/agent-bridge";
import { mergeRecords, validRecords } from "../lib/personal-sync";
import { commit, emptyData, load } from "../lib/store";

const day = "2026-12-25";
const morning = { mg: 85, time: "08:05", label: "First coffee" };
const afternoon = { mg: 100, time: "15:15" };

test("a selected day's milligrams, local times and labels stay independent of food and water", () => {
  assert.equal(localTime(new Date(2026, 11, 25, 0, 5)), "00:05");
  const later = updateCaffeine(undefined, day, afternoon);
  const entries = updateCaffeine(later, day, morning);
  const next = updateCaffeine(entries, "2026-12-26", { time: "00:03", mg: 60 });
  const daily = dailyCaffeine(next, day);
  assert.equal(daily.mg, 185);
  assert.equal(daily.lastTime, "15:15");
  assert.deepEqual(daily.drinks.map((d) => d.time), ["08:05", "15:15"]);
  assert.equal(daily.drinks[0].label, "First coffee");
  const data = emptyData();
  const summary = daySummary({ ...data, caffeine: next }, day);
  assert.equal(summary.caffeineMg, 185);
  assert.equal(summary.lastCaffeineTime, "15:15");
  assert.equal(summary.waterOunces, 0);
  assert.deepEqual(summary.totals, daySummary(data, day).totals);
  assert.equal(dailyCaffeine(next, "2026-12-26").mg, 60);
});

test("edits keep the id, deletions clear the day, and Dialed gets no private labels", () => {
  const entries = updateCaffeine([], day, morning);
  const id = entries[0].id;
  const edited = updateCaffeine(entries, day, { ...morning, id, time: "23:59", mg: 123 });
  assert.equal(entries[0].mg, 85);
  assert.equal(edited[0].id, id);
  assert.deepEqual(caffeineDays(edited), [
    { date: day, caffeine: { revision: 1, doses: [{ mg: 123, time: "23:59" }] } },
  ]);
  const removed = updateCaffeine(edited, day, { id, deleted: true });
  assert.equal(removed[0].deleted, true);
  assert.equal(dailyCaffeine(removed, day).mg, 0);
  assert.deepEqual(caffeineDays(removed), [{ date: day, caffeine: { revision: 1, doses: [] } }]);
  assert.throws(() => updateCaffeine(removed, day, { id, ...morning }));
  assert.deepEqual(caffeineDays(), []);
});

test("invalid amounts, dates, times and stale edits fail before a save", () => {
  for (const mg of [0, -10, NaN, 3.5, 5001])
    assert.throws(() => updateCaffeine([], day, { ...morning, mg }));
  for (const time of ["", "24:00", "2:30", "09:92", "06:05:00"])
    assert.throws(() => updateCaffeine([], day, { ...morning, time }));
  assert.throws(() => updateCaffeine([], "2026-02-29", morning));
  assert.throws(() => updateCaffeine([], day, { ...morning, id: "old" }));
  const full = Array.from({ length: 60 }, (_, i) => ({ id: String(i), day, ...morning }));
  assert.throws(() => updateCaffeine(full, day, afternoon));
  assert.equal(updateCaffeine(full, day, { ...afternoon, id: "12" })[12].mg, 100);
});

test("a pre-caffeine device record upgrades, reloads, exports and syncs a deletion", () => {
  const legacy = emptyData();
  delete legacy.caffeine;
  const disk = new Map([["still.v1", JSON.stringify({ data: legacy, outbox: [] })]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
  } });
  const loaded = load();
  commit({ ...loaded, caffeine: updateCaffeine(loaded.caffeine, day, morning) });
  const backup = JSON.parse(JSON.stringify(load()));
  const drink = backup.caffeine[0];
  assert.equal(drink.label, "First coffee");
  const pending = () => validRecords(JSON.parse(disk.get("still.v1")!).outbox);
  const saved = mergeRecords({ version: 1, records: {} }, pending());
  assert.deepEqual(saved.records["caffeine:" + drink.id].payload, drink);
  commit({ ...load(), caffeine: updateCaffeine(load().caffeine, day, { id: drink.id, deleted: true }) });
  const synced = mergeRecords(saved, pending());
  assert.deepEqual(synced.records["caffeine:" + drink.id].payload, { ...drink, deleted: true });
  assert.equal(dailyCaffeine(load().caffeine, day).mg, 0);
});

test("explicit caffeine-free days sync as empty without inventing drinks or times", () => {
  const marked = updateCaffeine([], day, { none: true });
  assert.equal(dailyCaffeine(marked, day).noCaffeine, true);
  assert.equal(dailyCaffeine(marked, day).lastTime, undefined);
  assert.equal(updateCaffeine(marked, day, { none: true }).length, 1);
  assert.deepEqual(caffeineDays(marked), [{ date: day, caffeine: { revision: 1, doses: [], complete: true } }]);
  assert.deepEqual(caffeineDays([]), []);
  const withCoffee = updateCaffeine(marked, day, morning);
  assert.equal(dailyCaffeine(withCoffee, day).noCaffeine, false);
  assert.equal(withCoffee[0].deleted, true);
  assert.throws(() => updateCaffeine(withCoffee, day, { none: true }));
  assert.equal(dailyCaffeine(withCoffee, day).mg, 85);
});
