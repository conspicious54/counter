import test from "node:test";
import assert from "node:assert/strict";
import {
  caffeineChoices,
  clockTime,
  dailyCaffeine,
  makeCaffeineEntry,
  markCaffeineFree,
  removeCaffeine,
  timestampAt,
} from "../lib/caffeine";
import { runBridgeCommand } from "../lib/agent-bridge";
import { validRecords } from "../lib/personal-sync";
import type { Data } from "../lib/types";

const now = new Date("2026-12-25T15:30:20");
const day = "2026-12-25";
const at = (time: string, on = day) => timestampAt(on, time);

test("records how much and what time, in order, for the chosen day", () => {
  const late = makeCaffeineEntry({ name: "Tea", mg: 47, day, at: at("14:05") }, now);
  const early = makeCaffeineEntry({ name: "Coffee", mg: 95, day, at: at("07:15") }, now);
  const other = makeCaffeineEntry(
    { mg: 200, day: "2026-12-24", at: at("09:00", "2026-12-24") },
    now,
  );
  const total = dailyCaffeine([late, early, other], day);
  assert.equal(total.mg, 142);
  assert.equal(total.count, 2);
  assert.deepEqual(
    total.drinks.map((d) => clockTime(new Date(d.timestamp))),
    ["07:15", "14:05"],
  );
  assert.equal(total.last, late.timestamp);
  assert.equal(other.name, "Caffeine");
});

test("logs at the current time by default and rejects impossible input", () => {
  assert.equal(makeCaffeineEntry({ mg: 95, day }, now).timestamp, now.toISOString());
  for (const mg of [0, -5, NaN, 5000]) assert.throws(() => makeCaffeineEntry({ mg, day }, now));
  assert.throws(() => makeCaffeineEntry({ mg: 95, day, at: at("18:00") }, now), /happened yet/);
  assert.throws(() => timestampAt(day, "25:00"));
  assert.throws(() => timestampAt(day, ""));
});

test("editing keeps the id, and removing keeps a synced tombstone", () => {
  const entry = makeCaffeineEntry({ name: "Coffee", mg: 95, day }, now);
  const edited = makeCaffeineEntry({ name: "Coffee", mg: 190, day, at: at("08:00") }, now, entry);
  assert.equal(edited.id, entry.id);
  const removed = removeCaffeine([edited], entry.id);
  assert.equal(removed.length, 1);
  assert.equal(dailyCaffeine(removed, day).count, 0);
  assert.equal(validRecords([{ kind: "caffeine", id: entry.id, payload: removed[0] }]).length, 1);
});

test("one-tap buttons keep the usual three in order and learn amounts and other drinks", () => {
  const show = (...entries: Parameters<typeof caffeineChoices>[0] & object) =>
    caffeineChoices(entries).map((c) => `${c.name} ${c.mg}`);
  const drink = (name: string, mg: number, time: string) =>
    makeCaffeineEntry({ name, mg, day, at: at(time) }, now);
  const usual = ["Green Tea 30", "Performance Gum 60", "Celsius 200"];
  assert.deepEqual(show(), usual);
  // The latest amount wins, whatever order entries were added in, and the position never moves.
  assert.deepEqual(show(drink("celsius", 270, "11:00"), drink("Celsius", 200, "08:00")), [
    "Green Tea 30",
    "Performance Gum 60",
    "Celsius 270",
  ]);
  const coffee = drink("Coffee", 95, "07:00");
  assert.deepEqual(show(coffee), usual);
  assert.deepEqual(show(coffee, drink("Coffee", 190, "09:00")), [...usual, "Coffee 190"]);
  assert.deepEqual(show(coffee, ...removeCaffeine([drink("Coffee", 95, "09:00")], "x")), [
    ...usual,
    "Coffee 95",
  ]);
  // Caffeine-free markers never become buttons.
  assert.deepEqual(
    caffeineChoices([...markCaffeineFree([], day), ...markCaffeineFree([], "2026-01-02")]),
    caffeineChoices(),
  );
  const unnamed = () => makeCaffeineEntry({ mg: 100, day }, now);
  assert.deepEqual(show(unnamed(), unnamed()), usual);
});

test("Claude can log, fix and remove caffeine", () => {
  const data: Data = {
    entries: [],
    foods: [],
    recipes: [],
    targets: { calories: 0, protein: 0, carbs: 0, fat: 0 },
    installationId: "test",
  };
  const run = (d: Data, request: object) => {
    const out = runBridgeCommand(d, request, now);
    return { ...out, reply: out.result as any };
  };
  const logged = run(data, { command: "caffeine", mg: 95, name: "Coffee", time: "08:10" });
  assert.equal(logged.reply.ok, true, JSON.stringify(logged.reply));
  assert.equal(logged.reply.day.caffeineMg, 95);
  assert.equal(clockTime(new Date(logged.reply.logged.time)), "08:10");
  const id = logged.reply.logged.caffeineId;
  const fixed = run(logged.next!, { command: "caffeine", id, mg: 190 });
  assert.equal(fixed.reply.day.caffeineMg, 190);
  assert.equal(fixed.reply.updated.time, logged.reply.logged.time);
  assert.equal(fixed.reply.updated.name, "Coffee");
  const gone = run(fixed.next!, { command: "remove", id });
  assert.equal(gone.reply.day.caffeineMg, 0);
  assert.equal(run(gone.next!, { command: "caffeine", id, mg: 10 }).reply.ok, false);
  assert.equal(run(data, { command: "caffeine", mg: 95, date: "2026-12-24" }).reply.ok, false);
  assert.equal(run(data, { command: "caffeine", mg: 95, time: "17:00" }).reply.ok, false);
  assert.equal(run(data, { command: "caffeine" }).reply.ok, false);
});
