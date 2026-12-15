import { test } from "node:test";
import assert from "node:assert/strict";
import { runBridgeCommand } from "../lib/agent-bridge";
import type { Data } from "../lib/types";

const now = new Date("2026-12-15T18:30:00");
const empty = (): Data => ({
  entries: [],
  foods: [],
  recipes: [],
  water: [],
  targets: { calories: 2200, protein: 180, carbs: 0, fat: 0 },
  installationId: "test",
});
const oats = {
  name: "Rolled oats",
  basis: { quantity: 100, unit: "g" },
  nutrients: { calories: 379, protein: 13.2, carbs: 67.7, fat: 6.5 },
  portions: { cup: { quantity: 81, unit: "g" } },
  sources: ["https://fdc.nal.usda.gov/food-details/173904/nutrients", "javascript:alert(1)"],
};
function add(data: Data, items: unknown[], extra: object = {}) {
  const out = runBridgeCommand(data, { command: "add", items, ...extra }, now);
  assert.equal(out.result.ok, true, JSON.stringify(out.result));
  return out;
}

test("logs a food found on the web and keeps it as a reusable food", () => {
  const { next, result, toast } = add(empty(), [{ food: oats, quantity: 50, unit: "g" }]);
  assert.ok(next);
  assert.equal(next.entries.length, 1);
  assert.equal(next.entries[0].day, "2026-12-15");
  assert.equal(next.foods[0].source, "Web");
  assert.deepEqual(next.foods[0].webSources, [oats.sources[0]]);
  const added = (result as any).added[0];
  assert.equal(added.calories, 190);
  assert.equal(added.protein, 6.6);
  assert.equal((result as any).day.remaining.calories, 2010);
  assert.equal(toast, "Claude logged Rolled oats");
});

test("logs saved foods by id with their verified portions, and saved meals by name", () => {
  let data = add(empty(), [{ food: oats, quantity: 50, unit: "g" }]).next!;
  data = { ...data, recipes: [{ id: "r1", name: "Breakfast bowl", items: [data.entries[0]] }] };
  const foodId = data.foods[0].id;
  data = add(data, [
    { foodId, quantity: 1, unit: "cup" },
    { recipe: "breakfast BOWL", scale: 2 },
  ]).next!;
  const today = data.entries.filter((e) => e.day === "2026-12-15");
  assert.equal(today.length, 3);
  assert.equal(today[1].quantity, 1);
  assert.equal(today[2].quantity, 100);
  assert.equal(today[1].groupId, today[2].groupId);
});

test("reuses the same food id when Claude logs a web food again", () => {
  const first = add(empty(), [{ food: oats, quantity: 50, unit: "g" }]).next!;
  const second = add(first, [
    { food: { ...oats, name: "rolled  OATS" }, quantity: 40, unit: "g" },
  ]).next!;
  assert.equal(second.foods.length, 1);
  assert.equal(second.entries[0].food.id, second.entries[1].food.id);
});

test("rejects unverified units, future days and incomplete foods without changing data", () => {
  const data = empty();
  const bad = [
    { command: "add", items: [{ food: oats, quantity: 2, unit: "slice" }] },
    { command: "add", items: [{ food: oats, quantity: 2, unit: "g" }], date: "2026-12-16" },
    {
      command: "add",
      items: [{ food: { ...oats, nutrients: { protein: 3 } }, quantity: 1, unit: "g" }],
    },
    { command: "add", items: [{ foodId: "missing", quantity: 1, unit: "g" }] },
    { command: "add", items: [] },
    { command: "launch" },
  ];
  for (const request of bad) {
    const out = runBridgeCommand(data, request, now);
    assert.equal(out.result.ok, false, JSON.stringify(request));
    assert.equal(out.next, undefined);
  }
  const unit = runBridgeCommand(data, bad[0], now).result as { error: string };
  assert.match(unit.error, /can be logged in g, cup, oz, not slice/);
});

test("logs to an earlier day, then updates and removes entries", () => {
  let data = add(empty(), [{ food: oats, quantity: 50, unit: "g" }], { date: "2026-12-14" }).next!;
  assert.equal(data.entries[0].day, "2026-12-14");
  const entryId = data.entries[0].id;
  const updated = runBridgeCommand(data, { command: "update", entryId, quantity: 80 }, now);
  data = updated.next!;
  assert.equal((updated.result as any).updated.calories, 303);
  data = add(data, [
    { food: oats, quantity: 30, unit: "g" },
    { food: { ...oats, name: "Banana", sources: [] }, quantity: 100, unit: "g" },
  ]).next!;
  const meal = data.entries[1].groupId;
  const removed = runBridgeCommand(data, { command: "remove", id: meal }, now);
  assert.deepEqual((removed.result as any).removed, ["Rolled oats", "Banana"]);
  assert.equal(removed.next!.entries.filter((e) => !e.deleted).length, 1);
});

test("lists common foods first and filters by search words", () => {
  let data = empty();
  data = add(data, [{ food: { ...oats, name: "Greek yogurt" }, quantity: 170, unit: "g" }]).next!;
  for (let i = 0; i < 3; i++) data = add(data, [{ food: oats, quantity: 50, unit: "g" }]).next!;
  const all = runBridgeCommand(data, { command: "foods" }, now).result as any;
  assert.deepEqual(
    all.foods.map((f: any) => [f.name, f.timesLogged, f.usually]),
    [
      ["Rolled oats", 3, "50 g"],
      ["Greek yogurt", 1, "170 g"],
    ],
  );
  const found = runBridgeCommand(data, { command: "foods", query: "yogurt" }, now).result as any;
  assert.deepEqual(
    found.foods.map((f: any) => f.name),
    ["Greek yogurt"],
  );
});
