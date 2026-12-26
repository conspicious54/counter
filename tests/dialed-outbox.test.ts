import test from "node:test";
import assert from "node:assert/strict";
import { applyCompletions, markDialedLog } from "../lib/dialed-completion";
import { caffeineDays, dialedDays, type DialedDay } from "../lib/dialed-payload";
import { BODY_WEIGHT_KEY } from "../lib/body-weight";
import { watchDialedSync } from "../lib/dialed-sync";
import { emptyData } from "../lib/store";
import type { Entry } from "../lib/types";
const worker = "8d03a9367e756faa";
const disk = new Map<string, string>(),
  windowEvents = new EventTarget(),
  documentEvents = new EventTarget();
Object.defineProperty(globalThis, "window", { value: windowEvents, configurable: true });
Object.defineProperty(globalThis, "document", {
  value: Object.assign(documentEvents, { visibilityState: "visible" }),
  configurable: true,
});
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => disk.get(k) || null,
    setItem: (k: string, v: string) => disk.set(k, v),
  },
  configurable: true,
});
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean) {
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await pause(20);
  }
  throw new Error("Sync did not finish");
}
test("durable outbox retries failures and sends latest edits without blocking the caller", async () => {
  const data = emptyData();
  const entry: Entry = {
    id: "e",
    groupId: "g",
    day: "2026-10-25",
    timestamp: "2026-10-25T15:00:00Z",
    quantity: 100,
    unit: "g",
    food: {
      id: "f",
      name: "Food",
      source: "Custom",
      basis: { quantity: 100, unit: "g" },
      nutrients: { calories: 150, protein: 4, carbs: 30, fat: 0 },
    },
  };
  data.entries = [entry];
  let calls: any[] = [],
    failed = false,
    synced = false;
  windowEvents.addEventListener("counter-dialed-status", (event: Event) => {
    const state = (event as CustomEvent).detail.state;
    failed ||= state === "error";
    synced ||= state === "synced";
  });
  const original = globalThis.fetch;
  globalThis.fetch = (async (path, options) => {
    if (!options?.method) return Response.json({ configured: true, destination: worker });
    calls.push(JSON.parse(String(options.body)));
    return calls.length === 1
      ? Response.json({ error: "temporary outage" }, { status: 503 })
      : receipt(calls.at(-1).days);
  }) as typeof fetch;
  const stop = watchDialedSync(() => data);
  try {
    assert.equal(calls.length, 0);
    await until(() => failed);
    let queue = JSON.parse(disk.get("counter.dialed-outbox.v1")!);
    assert.equal(queue.pending["2026-10-25"].day.nutrition.calories, 150);
    data.entries = [{ ...entry, quantity: 200 }];
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    await until(() => synced);
    assert.equal(calls[1].days[0].nutrition.calories, 300);
    queue = JSON.parse(disk.get("counter.dialed-outbox.v1")!);
    assert.equal(Object.keys(queue.pending).length, 0);
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    await pause(160);
    assert.equal(calls.length, 2);
  } finally {
    stop();
    globalThis.fetch = original;
  }
});

test("edits made during an upload are flushed immediately after it instead of waiting for the retry timer", async () => {
  disk.clear();
  const data = emptyData();
  data.entries = [
    {
      id: "e",
      groupId: "g",
      day: "2026-10-25",
      timestamp: "2026-10-25T15:00:00Z",
      quantity: 100,
      unit: "g",
      food: {
        id: "f",
        name: "Food",
        source: "Custom",
        basis: { quantity: 100, unit: "g" },
        nutrients: { calories: 150, protein: 4, carbs: 30, fat: 0 },
      },
    },
  ];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const calls: any[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (path, options) => {
    if (!options?.method) return Response.json({ configured: true, destination: worker });
    calls.push(JSON.parse(String(options.body)));
    if (calls.length === 1) await gate;
    return receipt(calls.at(-1).days);
  }) as typeof fetch;
  const stop = watchDialedSync(() => data);
  try {
    await until(() => calls.length === 1);
    data.entries = [{ ...data.entries[0], quantity: 200 }];
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    release();
    await until(() => calls.length === 2);
    assert.equal(calls[1].days[0].nutrition.calories, 300);
    await until(
      () => Object.keys(JSON.parse(disk.get("counter.dialed-outbox.v1")!).pending).length === 0,
    );
  } finally {
    release();
    stop();
    globalThis.fetch = original;
  }
});

test("changing the configured Worker replays saved totals just once", async () => {
  disk.clear();
  const data = emptyData();
  const day = "2026-12-25";
  data.entries = [{
    id: "food", groupId: "group", day, timestamp: day + "T14:00:00Z", quantity: 1, unit: "g",
    food: {
      id: "coffee", name: "Coffee", source: "Custom", basis: { quantity: 1, unit: "g" },
      nutrients: { calories: 3, protein: 0, carbs: 0, fat: 0 },
    },
  }];
  const key = "counter.dialed-outbox.v1";
  const calls: any[] = [];
  let destination = "ba62b4eb061167ae";
  const original = globalThis.fetch;
  globalThis.fetch = (async (_, options) => {
    if (!options?.method) return Response.json({ configured: true, destination });
    calls.push(JSON.parse(String(options.body)));
    return receipt(calls.at(-1).days);
  }) as typeof fetch;
  let stop = watchDialedSync(() => data);
  try {
    await until(() => calls.length === 1 && !!JSON.parse(disk.get(key)!).sent[day]);
    stop();
    destination = worker;
    stop = watchDialedSync(() => data);
    await until(() => calls.length === 2 && !!JSON.parse(disk.get(key)!).sent[day]);
    assert.equal(calls[1].days[0].nutrition.calories, 3);
    assert.ok(calls[1].days[0].nutrition.revision > calls[0].days[0].nutrition.revision);
    assert.equal(JSON.parse(disk.get(key)!).destination, worker);
    stop();
    stop = watchDialedSync(() => data);
    await pause(300);
    assert.equal(calls.length, 2);
  } finally {
    stop();
    globalThis.fetch = original;
  }
});

test("unsupported receivers get no uploads and a configured Worker retries only unconfirmed doses", async () => {
  disk.clear();
  const data = emptyData(), day = "2026-12-25";
  data.entries = [{
    id: "meal", groupId: "group", day, timestamp: day + "T13:00:00Z", quantity: 1, unit: "g",
    food: {
      id: "oats", name: "Oats", source: "Custom", basis: { quantity: 1, unit: "g" },
      nutrients: { calories: 3, protein: 0, carbs: 0, fat: 0 },
    },
  }];
  data.caffeine = [{ id: "cup", day, mg: 95, time: "08:05", label: "My coffee" }];
  const key = "counter.dialed-caffeine-outbox.v1";
  const queue = () => JSON.parse(disk.get(key)!);
  let host = "sites", confirm = false, failed = false;
  const meals: any[] = [], doses: any[] = [];
  let paused = false;
  const onStatus = (event: Event) => {
    const { state } = (event as CustomEvent).detail;
    failed ||= state === "error";
    paused ||= state === "unconfigured";
  };
  windowEvents.addEventListener("counter-dialed-status", onStatus);
  const original = globalThis.fetch;
  globalThis.fetch = (async (_, options) => {
    if (!options?.method) return Response.json({ configured: true, destination: host });
    const [payload] = JSON.parse(String(options.body)).days;
    if (payload.caffeine) {
      doses.push(payload);
      return Response.json({
        synced: true, accepted: confirm ? [{ date: day, caffeineRevision: payload.caffeine.revision }] : [],
      });
    }
    meals.push(payload);
    return receipt([payload]);
  }) as typeof fetch;
  let stop = watchDialedSync(() => data);
  try {
    await until(() => paused);
    assert.equal(meals.length, 0);
    assert.equal(doses.length, 0);
    assert.equal(queue().pending[day].day.caffeine.doses[0].mg, 95);
    stop();
    host = worker;
    stop = watchDialedSync(() => data);
    await until(() => failed);
    assert.equal(meals.length, 1);
    assert.equal(doses.length, 1);
    assert.equal(queue().pending[day].day.caffeine.doses[0].mg, 95);
    assert.deepEqual(doses[0].caffeine.doses, [{ time: "08:05", mg: 95 }]);
    assert.equal(doses[0].nutrition, undefined);
    confirm = true;
    windowEvents.dispatchEvent(new Event("online"));
    await until(() => doses.length === 2 && !!queue().sent[day]);
    assert.deepEqual(doses[0], doses[1]);
    data.caffeine[0].mg = 120;
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    await until(() => doses.length === 3 && !queue().pending[day]);
    assert.ok(doses[2].caffeine.revision > doses[1].caffeine.revision);
    data.caffeine[0].deleted = true;
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    await until(() => doses.length === 4 && !queue().pending[day]);
    assert.deepEqual(doses[3].caffeine.doses, []);
    assert.equal(meals.length, 1);
  } finally {
    stop();
    windowEvents.removeEventListener("counter-dialed-status", onStatus);
    globalThis.fetch = original;
  }
});

test("a rejected batch resends only clean dates and keeps conflicts queued across both streams", async (t) => {
  disk.clear();
  const data = emptyData();
  const days = Array.from({ length: 22 }, (_, i) => "2026-12-" + String(25 - i).padStart(2, "0"));
  data.entries = days.map((day) => ({
    id: day, groupId: day, day, timestamp: day + "T13:00:00Z", quantity: 1, unit: "g",
    food: {
      id: "oats", name: "Oats", source: "Custom", basis: { quantity: 1, unit: "g" },
      nutrients: { calories: 3, protein: 0, carbs: 0, fat: 0 },
    },
  }));
  data.caffeine = days.slice(0, 2).map((day) => ({ id: day, day, mg: 95, time: "08:05", label: "Coffee" }));
  const food = () => JSON.parse(disk.get("counter.dialed-outbox.v1")!);
  const doses = () => JSON.parse(disk.get("counter.dialed-caffeine-outbox.v1")!);
  const meals: string[][] = [], caffeine: string[][] = [];
  const conflicts = [days[0], days[19]];
  let resolved = false, notice: string[] | undefined, synced = false;
  const onStatus = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (detail.conflictDates) notice = detail.conflictDates;
    synced ||= detail.state === "synced";
  };
  windowEvents.addEventListener("counter-dialed-status", onStatus);
  t.mock.method(globalThis, "fetch", async (_: string, options?: RequestInit) => {
    if (!options?.method) return Response.json({ configured: true, destination: worker });
    const batch = JSON.parse(String(options.body)).days as DialedDay[];
    const dates = batch.map((item) => item.date);
    const isDose = !!batch[0].caffeine;
    (isDose ? caffeine : meals).push(dates);
    const conflictDates = isDose ? dates : dates.filter((date) => conflicts.includes(date));
    if (!resolved && conflictDates.length)
      return Response.json({ error: "conflict", conflictDates }, { status: 409 });
    return receipt(batch);
  });
  const stop = watchDialedSync(() => data);
  try {
    await until(() => !!notice);
    assert.equal(synced, false);
    assert.deepEqual(notice, [days[0], days[1], days[19]]);
    assert.deepEqual(meals, [days.slice(0, 20), days.slice(1, 19), days.slice(20)]);
    assert.deepEqual(caffeine, [days.slice(0, 2)]);
    assert.deepEqual(Object.keys(food().pending).sort(), [...conflicts].sort());
    assert.equal(Object.keys(food().sent).length, 20);
    assert.equal(Object.keys(doses().pending).length, 2);

    data.entries[1].quantity = 2;
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    await until(() => meals.length === 4);
    assert.deepEqual(meals[3], [days[1]]);
    assert.equal(caffeine.length, 1);
    assert.equal(synced, false);

    resolved = true;
    windowEvents.dispatchEvent(new Event("online"));
    await until(() => synced);
    assert.deepEqual(notice, []);
    assert.deepEqual(meals[4], conflicts);
    assert.deepEqual(caffeine[1], days.slice(0, 2));
    assert.deepEqual(food().pending, {});
    assert.deepEqual(doses().pending, {});
  } finally {
    stop();
    windowEvents.removeEventListener("counter-dialed-status", onStatus);
  }
});

test("a 409 without a matching date leaves the entire batch queued without a retry loop", async (t) => {
  disk.clear();
  const data = emptyData(), day = "2026-12-25";
  data.caffeine = [{ id: "cup", day, mg: 80, time: "08:15", label: "Tea" }];
  let failed = false, attempts = 0;
  const onStatus = (event: Event) => { failed ||= (event as CustomEvent).detail.state === "error"; };
  windowEvents.addEventListener("counter-dialed-status", onStatus);
  t.mock.method(globalThis, "fetch", async (_: string, options?: RequestInit) => {
    if (!options?.method) return Response.json({ configured: true, destination: worker });
    attempts++;
    return Response.json({ error: "conflict", conflictDates: ["2026-12-24"] }, { status: 409 });
  });
  const stop = watchDialedSync(() => data);
  try {
    await until(() => failed);
    assert.equal(attempts, 1);
    const queue = JSON.parse(disk.get("counter.dialed-caffeine-outbox.v1")!);
    assert.equal(queue.pending[day].day.caffeine.doses[0].mg, 80);
    assert.equal(queue.pending[day].conflictUntil, undefined);
  } finally {
    stop();
    windowEvents.removeEventListener("counter-dialed-status", onStatus);
  }
});

function receipt(days: DialedDay[]) {
  return Response.json({ synced: true, accepted: days.map(({ date, nutrition, caffeine, weight }) => ({
    date,
    nutritionRevision: nutrition?.revision,
    nutritionComplete: nutrition?.complete,
    caffeineRevision: caffeine?.revision,
    caffeineComplete: caffeine?.complete,
    weightId: weight?.id,
  })) });
}

function fixture() {
  const data = emptyData();
  const day = "2026-12-25";
  data.entries = [{
    id: "meal", groupId: "group", day, timestamp: day + "T13:00:00Z", quantity: 1, unit: "g",
    food: {
      id: "oats", name: "Oats", source: "Custom", basis: { quantity: 1, unit: "g" },
      nutrients: { calories: 3, protein: 0, carbs: 0, fat: 0 },
    },
  }];
  data.caffeine = [{ day, id: "cup", mg: 95, time: "10:05" }];
  return { data, day };
}

test("closing a log sends only that review, changes invalidate it, and weight never resends a meal", async (t) => {
  disk.clear();
  const { data, day } = fixture();
  const calls: DialedDay[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, options?: RequestInit) => {
    if (!options?.method) return Response.json({ configured: true, destination: worker });
    const batch = JSON.parse(String(options.body)).days;
    calls.push(...batch);
    return receipt(batch);
  });
  const stop = watchDialedSync(() => data);
  try {
    await until(() => calls.length === 2);
    const meal = dialedDays(data.entries, [])[0];
    const coffee = caffeineDays(data.caffeine)[0];
    markDialedLog(data.installationId, meal, "nutrition", true);
    await until(() => calls.length === 3);
    assert.equal(calls[2].nutrition?.complete, true);
    markDialedLog(data.installationId, coffee, "caffeine", true);
    await until(() => calls.length === 4);
    assert.equal(calls[3].caffeine?.complete, true);
    const recordedAt = new Date(2026, 11, 25, 10).toISOString();
    disk.set(BODY_WEIGHT_KEY, JSON.stringify([{ id: "scale", kilograms: 70, recordedAt }]));
    windowEvents.dispatchEvent(new Event("counter-body-saved"));
    await until(() => calls.length === 5);
    assert.deepEqual(calls[4], { date: day, weight: { id: "scale", kilograms: 70, recordedAt } });
    data.entries[0].quantity = 2;
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    await until(() => calls.length === 6);
    assert.equal(calls[5].nutrition?.calories, 6);
    assert.equal(calls[5].nutrition?.complete, undefined);
    assert.equal(applyCompletions(data.installationId, [meal])[0].nutrition?.complete, undefined);
    assert.equal(applyCompletions(data.installationId, [coffee])[0].caffeine?.complete, true);
    markDialedLog(data.installationId, coffee, "caffeine", false);
    await until(() => calls.length === 7);
    assert.equal(calls[6].caffeine?.complete, false);
    data.caffeine = [{ day, id: "cup", mg: 95, time: "10:05", deleted: true }];
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    await until(() => calls.length === 8);
    assert.deepEqual(calls[7].caffeine?.doses, []);
    assert.equal(calls[7].caffeine?.complete, undefined);
    data.caffeine.push({ day, id: "none", none: true });
    windowEvents.dispatchEvent(new Event("counter-data-saved"));
    await until(() => calls.length === 9);
    assert.deepEqual(calls[8].caffeine?.doses, []);
    assert.equal(calls[8].caffeine?.complete, true);
  } finally {
    stop();
  }
});

test("a receiver that omits a confirmation never clears that pending day", async (t) => {
  disk.clear();
  const { data, day } = fixture();
  data.entries.push({ ...data.entries[0], id: "more", day: "2026-12-24" });
  const calls: DialedDay[][] = [];
  let outdated = false;
  t.mock.method(globalThis, "fetch", async (_: string, options?: RequestInit) => {
    if (!options?.method) return Response.json({ configured: true, destination: worker });
    const batch = JSON.parse(String(options.body)).days;
    calls.push(batch);
    if (outdated) delete batch[0].nutrition.complete;
    return receipt(batch);
  });
  const q = () => JSON.parse(disk.get("counter.dialed-outbox.v1")!);
  const stop = watchDialedSync(() => data);
  try {
    await until(() => calls.length === 2);
    outdated = true;
    for (const entry of dialedDays(data.entries, []))
      markDialedLog(data.installationId, entry, "nutrition", true);
    await until(() => calls.length === 3 && Object.keys(q().pending).length === 1);
    assert.equal(q().pending[day].day.nutrition.complete, true);
    outdated = false;
    windowEvents.dispatchEvent(new Event("online"));
    await until(() => !q().pending[day]);
    assert.equal(calls[3].length, 1);
    assert.equal(calls[3][0].nutrition?.complete, true);
  } finally {
    stop();
  }
});

test("a foreground app holds every stream until the relay returns a valid Worker destination", async (t) => {
  disk.clear();
  const { data, day } = fixture();
  const recordedAt = new Date(2026, 11, 25, 10).toISOString();
  disk.set(BODY_WEIGHT_KEY, JSON.stringify([{ id: "scale", kilograms: 70, recordedAt }]));
  const statuses: string[] = [];
  const onStatus = (event: Event) => statuses.push((event as CustomEvent).detail.state);
  windowEvents.addEventListener("counter-dialed-status", onStatus);
  const calls: DialedDay[] = [];
  let config: unknown;
  t.mock.method(globalThis, "fetch", async (_: string, options?: RequestInit) => {
    if (!options?.method) return Response.json(config);
    assert.equal(new Headers(options.headers).get("x-dialed-destination"), worker);
    const batch = JSON.parse(String(options.body)).days;
    calls.push(...batch);
    return receipt(batch);
  });
  const stop = watchDialedSync(() => data);
  try {
    for (const invalid of [{ configured: false, destination: worker }, { configured: true },
      { configured: true, destination: "sites" }, { configured: true, destination: "unknown" }]) {
      statuses.length = 0;
      config = invalid;
      windowEvents.dispatchEvent(new Event("focus"));
      await until(() => statuses.includes("unconfigured"));
      assert.equal(calls.length, 0);
    }
    config = { configured: true, destination: worker };
    windowEvents.dispatchEvent(new Event("focus"));
    await until(() => statuses.includes("synced"));
    assert.equal(calls.length, 3);
    assert.equal(calls[0].nutrition?.calories, 3);
    assert.equal(calls[1].caffeine?.doses[0].mg, 95);
    assert.equal(calls[2].weight?.id, "scale");
    config = { configured: true, destination: "sites" };
    data.entries[0].quantity = 2;
    windowEvents.dispatchEvent(new Event("focus"));
    await until(() => statuses.at(-1) === "unconfigured");
    assert.equal(calls.length, 3);
    assert.equal(JSON.parse(disk.get("counter.dialed-outbox.v1")!).pending[day].day.nutrition.calories, 6);
    config = { configured: true, destination: worker };
    windowEvents.dispatchEvent(new Event("online"));
    await until(() => statuses.at(-1) === "synced");
    assert.equal(calls.length, 4);
    assert.equal(calls[3].nutrition?.calories, 6);
  } finally {
    stop();
    windowEvents.removeEventListener("counter-dialed-status", onStatus);
  }
});

test("a corrupt scale cache cannot block food or caffeine", async (t) => {
  disk.clear();
  disk.set(BODY_WEIGHT_KEY, "bad");
  const { data } = fixture();
  const calls: DialedDay[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, options?: RequestInit) => {
    if (!options?.method) return Response.json({ configured: true, destination: worker });
    const batch = JSON.parse(String(options.body)).days;
    calls.push(...batch);
    return receipt(batch);
  });
  const stop = watchDialedSync(() => data);
  try {
    await until(() => calls.length === 2);
    assert.equal(calls[0].nutrition?.calories, 3);
    assert.equal(calls[1].caffeine?.doses[0].mg, 95);
  } finally {
    stop();
  }
});

test("an in-flight receipt from a former Worker cannot clear another tab's new destination", async (t) => {
  disk.clear();
  const { data, day } = fixture();
  data.caffeine = [];
  const key = "counter.dialed-outbox.v1";
  const read = () => JSON.parse(disk.get(key)!);
  const newer = "fba2457a7f20272b";
  let host = worker, failed = false;
  const onStatus = (event: Event) => { failed ||= (event as CustomEvent).detail.state === "error"; };
  windowEvents.addEventListener("counter-dialed-status", onStatus);
  t.mock.method(globalThis, "fetch", async (_: string, options?: RequestInit) => {
    if (!options?.method) return Response.json({ configured: true, destination: host });
    const batch = JSON.parse(String(options.body)).days;
    assert.equal(new Headers(options.headers).get("x-dialed-destination"), host);
    if (host === worker) {
      host = newer;
      disk.set(key, JSON.stringify({ ...read(), destination: newer }));
    }
    return receipt(batch);
  });
  const stop = watchDialedSync(() => data);
  try {
    await until(() => failed);
    assert.ok(read().pending[day]);
    assert.equal(read().sent[day], undefined);
    windowEvents.dispatchEvent(new Event("online"));
    await until(() => !!read().sent[day]);
    assert.equal(read().destination, newer);
  } finally {
    stop();
    windowEvents.removeEventListener("counter-dialed-status", onStatus);
  }
});

test("one date can have independent manual and installation conflicts that clear on separate retries", async (t) => {
  disk.clear();
  const { data, day } = fixture();
  const recordedAt = new Date(2026, 11, 25, 10).toISOString();
  disk.set(BODY_WEIGHT_KEY, JSON.stringify([{ id: "scale", kilograms: 70, recordedAt }]));
  let step = 0;
  const notices: unknown[][] = [];
  const onStatus = (event: Event) => {
    const { conflicts } = (event as CustomEvent).detail;
    if (conflicts) notices.push(conflicts);
  };
  windowEvents.addEventListener("counter-dialed-status", onStatus);
  t.mock.method(globalThis, "fetch", async (_: string, options?: RequestInit) => {
    if (!options?.method) return Response.json({ configured: true, destination: worker });
    const [item] = JSON.parse(String(options.body)).days;
    if (step < 2 && item.caffeine)
      return Response.json({ conflictDates: [day] }, { status: 409 });
    if (step === 0 && (item.nutrition || item.weight))
      return Response.json({ conflictDates: [day], manual: [{ date: day, field: item.weight ? "weight" : "nutrition" }] },
        { status: 409 });
    return receipt([item]);
  });
  const stop = watchDialedSync(() => data);
  try {
    await until(() => notices.length === 1);
    const linked = { date: day, field: "caffeine", reason: "installation" };
    assert.deepEqual(notices[0], [
      { date: day, field: "nutrition", reason: "manual" }, linked,
      { date: day, field: "weight", reason: "manual" },
    ]);
    step = 1;
    windowEvents.dispatchEvent(new Event("online"));
    await until(() => notices.length === 2);
    assert.deepEqual(notices[1], [linked]);
    step = 2;
    windowEvents.dispatchEvent(new Event("online"));
    await until(() => notices.length === 3);
    assert.deepEqual(notices[2], []);
  } finally {
    stop();
    windowEvents.removeEventListener("counter-dialed-status", onStatus);
  }
});
