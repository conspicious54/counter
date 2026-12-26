// Commands an assistant (Claude Code through the Mac app's local bridge) can run
// against the food log. Pure functions: the page loads data, calls these, and commits.
import type { CaffeineEntry, Data, Entry, Food, Item, Nutrients, Unit } from "./types";
import { dailyCaffeine, makeCaffeineEntry, removeCaffeine, timestampAt } from "./caffeine";
import { dailyTotals, keys, localDay, scale, supportedUnits } from "./nutrition";

const UNITS: Unit[] = ["g", "ml", "serving", "piece", "cup", "tbsp", "tsp", "scoop", "slice", "oz"];
const BASIS_UNITS = ["g", "ml", "serving"] as const;
type BasisUnit = (typeof BASIS_UNITS)[number];

export type NewFood = {
  name: string;
  brand?: string;
  preparation?: string;
  basis: { quantity: number; unit: BasisUnit };
  nutrients: Nutrients;
  portions?: Partial<Record<Unit, { quantity: number; unit: BasisUnit }>>;
  sources?: string[];
};
export type AddItem =
  | { foodId: string; quantity: number; unit: Unit }
  | { food: NewFood; quantity: number; unit: Unit }
  | { recipe: string; scale?: number };
export type BridgeRequest =
  | { command: "today" | "day"; date?: string }
  | { command: "foods"; query?: string; limit?: number }
  | { command: "add"; items: AddItem[]; date?: string }
  | { command: "update"; entryId: string; quantity: number; unit?: Unit }
  | { command: "remove"; id: string }
  | {
      command: "caffeine";
      id?: string;
      mg?: number;
      name?: string;
      time?: string;
      date?: string;
    };
export type BridgeResult = { ok: true; [key: string]: unknown } | { ok: false; error: string };

const round = (n: number | null, digits = 1) =>
  n === null ? null : Math.round(n * 10 ** digits) / 10 ** digits;
const roundNutrients = (n: Nutrients) => ({
  calories: round(n.calories, 0),
  protein: round(n.protein),
  carbs: round(n.carbs),
  fat: round(n.fat),
});
const normal = (s = "") =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function fail(message: string): never {
  throw new Error(message);
}
function text(value: unknown, field: string, max = 160) {
  if (typeof value !== "string" || !value.trim()) fail(`${field} is required.`);
  if (value.length > max) fail(`${field} is too long.`);
  return value.trim();
}
function optionalText(value: unknown, field: string, max = 160) {
  return value === undefined || value === null || value === ""
    ? undefined
    : text(value, field, max);
}
function positive(value: unknown, field: string, max = 100000) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > max)
    fail(`${field} must be a number greater than zero.`);
  return value;
}
function unit(value: unknown, field = "unit"): Unit {
  if (!UNITS.includes(value as Unit)) fail(`${field} must be one of ${UNITS.join(", ")}.`);
  return value as Unit;
}
function basisUnit(value: unknown, field: string): BasisUnit {
  if (!BASIS_UNITS.includes(value as BasisUnit)) fail(`${field} must be g, ml or serving.`);
  return value as BasisUnit;
}
export function validDate(value: unknown, today: string) {
  if (value === undefined) return today;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    fail("date must look like YYYY-MM-DD.");
  if (Number.isNaN(new Date(value + "T12:00:00").getTime())) fail("date is not a real day.");
  if (value > today) fail("Foods can't be logged for a future day.");
  return value;
}

function newFood(input: unknown, existing: Food[]): Food {
  if (!input || typeof input !== "object") fail("food must be an object.");
  const f = input as Record<string, any>;
  const name = text(f.name, "food.name");
  const brand = optionalText(f.brand, "food.brand");
  const preparation = optionalText(f.preparation, "food.preparation");
  const basis = {
    quantity: positive(f.basis?.quantity, "food.basis.quantity"),
    unit: basisUnit(f.basis?.unit, "food.basis.unit"),
  };
  const nutrients = Object.fromEntries(
    keys.map((k) => {
      const v = f.nutrients?.[k];
      if (v === null || v === undefined) return [k, null];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 20000)
        fail(`food.nutrients.${k} must be a number of 0 or more, or null if unknown.`);
      return [k, v];
    }),
  ) as Nutrients;
  if (nutrients.calories === null) fail("food.nutrients.calories is required.");
  let portions: Food["portions"];
  if (f.portions !== undefined) {
    if (!f.portions || typeof f.portions !== "object") fail("food.portions must be an object.");
    portions = {};
    for (const [u, p] of Object.entries(f.portions as Record<string, any>)) {
      portions[unit(u, "food.portions key")] = {
        quantity: positive(p?.quantity, `food.portions.${u}.quantity`),
        unit: basisUnit(p?.unit, `food.portions.${u}.unit`),
      };
    }
  }
  const sources = Array.isArray(f.sources)
    ? f.sources
        .filter(
          (s: unknown) => typeof s === "string" && /^https?:\/\/\S+$/.test(s) && s.length < 500,
        )
        .slice(0, 5)
    : undefined;
  // Reuse the id of a food Claude logged before under the same name, brand and preparation.
  const match = existing.find(
    (x) =>
      x.source === "Web" &&
      normal(x.name) === normal(name) &&
      normal(x.brand) === normal(brand) &&
      normal(x.preparation) === normal(preparation),
  );
  return {
    id: match?.id || `web-${crypto.randomUUID()}`,
    name,
    ...(brand ? { brand } : {}),
    ...(preparation ? { preparation } : {}),
    source: "Web",
    basis,
    nutrients,
    ...(portions ? { portions } : {}),
    ...(sources?.length ? { webSources: sources } : {}),
  };
}

function resolveItems(data: Data, raw: unknown): Item[] {
  if (!Array.isArray(raw) || raw.length === 0) fail("items must be a non-empty list.");
  if (raw.length > 40) fail("Log at most 40 items at a time.");
  const items: Item[] = [];
  const learned: Food[] = [];
  for (const [index, value] of raw.entries()) {
    const at = `items[${index}]`;
    if (!value || typeof value !== "object") fail(`${at} must be an object.`);
    const v = value as Record<string, any>;
    if (v.recipe !== undefined) {
      const key = text(v.recipe, `${at}.recipe`);
      const recipe =
        data.recipes.find((r) => r.id === key) ||
        data.recipes.find((r) => normal(r.name) === normal(key));
      if (!recipe) fail(`${at}: no saved meal called "${key}". Run foods to see saved meals.`);
      const factor = v.scale === undefined ? 1 : positive(v.scale, `${at}.scale`, 50);
      for (const i of recipe.items) items.push({ ...i, quantity: i.quantity * factor });
      continue;
    }
    const quantity = positive(v.quantity, `${at}.quantity`);
    const u = unit(v.unit, `${at}.unit`);
    let food: Food;
    if (v.foodId !== undefined) {
      const id = text(v.foodId, `${at}.foodId`, 200);
      const saved = data.foods.find((f) => f.id === id);
      if (!saved) fail(`${at}: no saved food with id ${id}. Run foods to see saved foods.`);
      food = saved;
    } else {
      food = newFood(v.food, [...data.foods, ...learned]);
      learned.push(food);
    }
    if (!supportedUnits(food).includes(u))
      fail(`${at}: ${food.name} can be logged in ${supportedUnits(food).join(", ")}, not ${u}.`);
    items.push({ food, quantity, unit: u });
  }
  for (const item of items) scale(item);
  return items;
}

function describe(e: Entry) {
  return {
    entryId: e.id,
    mealId: e.groupId,
    time: e.timestamp,
    name: e.food.name,
    ...(e.food.brand ? { brand: e.food.brand } : {}),
    quantity: e.quantity,
    unit: e.unit,
    source: e.food.source,
    ...roundNutrients(scale(e)),
  };
}

function describeCaffeine(c: CaffeineEntry) {
  return { caffeineId: c.id, time: c.timestamp, name: c.name, mg: c.mg };
}

export function daySummary(data: Data, day: string) {
  const entries = data.entries
    .filter((e) => !e.deleted && e.day === day)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const total = roundNutrients(dailyTotals(data.entries, day));
  // From the rounded totals, so logged + remaining adds up to the target as shown.
  const remaining = Object.fromEntries(
    keys
      .filter((k) => data.targets[k] > 0 && total[k] !== null)
      .map((k) => [k, round(data.targets[k] - total[k]!, 1)]),
  );
  const caffeine = dailyCaffeine(data.caffeine, day);
  const water = (data.water || []).filter((w) => !w.deleted && w.day === day);
  return {
    date: day,
    totals: total,
    targets: data.targets,
    remaining,
    waterOunces: water.reduce((sum, w) => sum + w.ounces, 0),
    caffeineMg: caffeine.mg,
    caffeine: caffeine.drinks.map(describeCaffeine),
    entries: entries.map(describe),
  };
}

export function listFoods(data: Data, query = "", limit = 25) {
  const use = new Map<string, { count: number; last: string; quantity: number; unit: Unit }>();
  for (const e of data.entries) {
    if (e.deleted) continue;
    const u = use.get(e.food.id);
    if (!u) use.set(e.food.id, { count: 1, last: e.timestamp, quantity: e.quantity, unit: e.unit });
    else {
      u.count++;
      if (e.timestamp > u.last)
        Object.assign(u, { last: e.timestamp, quantity: e.quantity, unit: e.unit });
    }
  }
  const words = normal(query).split(" ").filter(Boolean);
  const matches = (s: string) => words.every((w) => normal(s).includes(w));
  const max = Math.min(Math.max(Math.floor(limit) || 25, 1), 100);
  const foods = data.foods
    .filter(
      (f) => f.source !== "Demo" && matches(`${f.name} ${f.brand || ""} ${f.preparation || ""}`),
    )
    .map((f) => ({ f, u: use.get(f.id) }))
    .sort(
      (a, b) =>
        (b.u?.count || 0) - (a.u?.count || 0) || (b.u?.last || "").localeCompare(a.u?.last || ""),
    )
    .slice(0, max)
    .map(({ f, u }) => ({
      foodId: f.id,
      name: f.name,
      ...(f.brand ? { brand: f.brand } : {}),
      ...(f.preparation ? { preparation: f.preparation } : {}),
      source: f.source,
      per: `${f.basis.quantity} ${f.basis.unit}`,
      ...roundNutrients(f.nutrients),
      units: supportedUnits(f),
      timesLogged: u?.count || 0,
      ...(u ? { lastLogged: u.last, usually: `${u.quantity} ${u.unit}` } : {}),
    }));
  const meals = data.recipes
    .filter((r) => matches(`${r.name} ${r.items.map((i) => i.food.name).join(" ")}`))
    .slice(0, max)
    .map((r) => {
      let total: ReturnType<typeof roundNutrients> | null = null;
      try {
        total = roundNutrients(
          r.items
            .map(scale)
            .reduce(
              (sum, n) =>
                Object.fromEntries(
                  keys.map((k) => [k, sum[k] === null || n[k] === null ? null : sum[k]! + n[k]!]),
                ) as Nutrients,
              { calories: 0, protein: 0, carbs: 0, fat: 0 } as Nutrients,
            ),
        );
      } catch {
        total = null;
      }
      return {
        recipe: r.name,
        recipeId: r.id,
        items: r.items.map((i) => `${i.quantity} ${i.unit} ${i.food.name}`),
        ...(total || {}),
      };
    });
  return { foods, meals };
}

// After a change, the day's totals are enough; the full entry list comes from today/day.
function dayTotals(data: Data, day: string) {
  const { entries, ...rest } = daySummary(data, day);
  return { ...rest, entryCount: entries.length };
}

// Runs one command. Returns the next data to commit (when it changed) and the reply.
export function runBridgeCommand(
  data: Data,
  request: unknown,
  now = new Date(),
): { next?: Data; result: BridgeResult; toast?: string } {
  try {
    if (!request || typeof request !== "object") fail("Send a command object.");
    const r = request as Record<string, any>;
    const today = localDay(now);
    switch (r.command) {
      case "today":
      case "day":
        return { result: { ok: true, ...daySummary(data, validDate(r.date, today)) } };
      case "foods":
        return {
          result: {
            ok: true,
            ...listFoods(data, typeof r.query === "string" ? r.query.slice(0, 200) : "", r.limit),
          },
        };
      case "add": {
        const day = validDate(r.date, today);
        const items = resolveItems(data, r.items);
        const groupId = crypto.randomUUID();
        const timestamp = now.toISOString();
        const fresh: Entry[] = items.map((i) => ({
          ...i,
          id: crypto.randomUUID(),
          timestamp,
          day,
          groupId,
        }));
        const foods = new Map(data.foods.map((f) => [f.id, f]));
        for (const i of items) foods.set(i.food.id, i.food);
        const next = { ...data, entries: [...data.entries, ...fresh], foods: [...foods.values()] };
        const names = items.map((i) => i.food.name);
        return {
          next,
          toast: `Claude logged ${names.length > 2 ? `${names.length} foods` : names.join(" + ")}`,
          result: { ok: true, added: fresh.map(describe), day: dayTotals(next, day) },
        };
      }
      case "update": {
        const id = text(r.entryId, "entryId", 200);
        const entry = data.entries.find((e) => e.id === id && !e.deleted);
        if (!entry) fail(`No entry with id ${id}. Run today to see entry ids.`);
        const changed = {
          ...entry,
          quantity: positive(r.quantity, "quantity"),
          unit: r.unit === undefined ? entry.unit : unit(r.unit),
        };
        scale(changed);
        const next = { ...data, entries: data.entries.map((e) => (e.id === id ? changed : e)) };
        return {
          next,
          toast: `Claude updated ${entry.food.name}`,
          result: { ok: true, updated: describe(changed), day: dayTotals(next, entry.day) },
        };
      }
      case "remove": {
        const id = text(r.id, "id", 200);
        const drink = data.caffeine?.find((c) => c.id === id && !c.deleted);
        if (drink) {
          const next = { ...data, caffeine: removeCaffeine(data.caffeine!, id) };
          return {
            next,
            toast: `Claude removed ${drink.name}`,
            result: { ok: true, removed: [drink.name], day: dayTotals(next, drink.day) },
          };
        }
        const doomed = data.entries.filter((e) => !e.deleted && (e.id === id || e.groupId === id));
        if (!doomed.length) fail(`No entry or meal with id ${id}. Run today to see ids.`);
        const next = {
          ...data,
          entries: data.entries.map((e) => (doomed.includes(e) ? { ...e, deleted: true } : e)),
        };
        return {
          next,
          toast: `Claude removed ${doomed.length > 1 ? `${doomed.length} foods` : doomed[0].food.name}`,
          result: {
            ok: true,
            removed: doomed.map((e) => e.food.name),
            day: dayTotals(next, doomed[0].day),
          },
        };
      }
      case "caffeine": {
        // With an id this changes that entry; anything not given stays as it was.
        const id = optionalText(r.id, "id", 200);
        const existing = id ? data.caffeine?.find((c) => c.id === id && !c.deleted) : undefined;
        if (id && !existing) fail(`No caffeine entry with id ${id}. Run today to see ids.`);
        const day = validDate(r.date ?? existing?.day, today);
        const time = optionalText(r.time, "time", 5);
        if (!time && !existing && day !== today) fail("time is needed for an earlier day.");
        if (!time && existing && day !== existing.day) fail("time is needed to change the day.");
        const entry = makeCaffeineEntry(
          {
            name: optionalText(r.name, "name", 80) ?? existing?.name,
            mg: positive(r.mg ?? existing?.mg, "mg"),
            day,
            at: time ? timestampAt(day, time) : existing ? new Date(existing.timestamp) : undefined,
          },
          now,
          existing,
        );
        const others = data.caffeine || [];
        const next = {
          ...data,
          caffeine: existing
            ? others.map((c) => (c.id === entry.id ? entry : c))
            : [...others, entry],
        };
        return {
          next,
          toast: `Claude ${existing ? "updated" : "logged"} ${entry.name} · ${entry.mg} mg`,
          result: {
            ok: true,
            [existing ? "updated" : "logged"]: describeCaffeine(entry),
            day: dayTotals(next, day),
          },
        };
      }
      default:
        fail("Unknown command. Use today, day, foods, add, update, caffeine or remove.");
    }
  } catch (e) {
    return { result: { ok: false, error: (e as Error).message } };
  }
}
