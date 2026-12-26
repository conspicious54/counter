import { dialedRelay } from "./dialed-relay";
import { caffeineDays, dialedDays, type DialedDay } from "./dialed-payload";
import type { CaffeineRecord, Entry } from "./types";
import type { SyncRecord } from "./personal-sync";

// This source can update only the fallback fields it owns in Dialed.
// Direct device readings, confirmations, and manual readings take precedence.
export function sharedDays(records: SyncRecord[], revision: number): DialedDay[] {
  const entries = records.filter(r => r.kind === "entry").map(r => r.payload as Entry);
  const caffeine = records.filter(r => r.kind === "caffeine").map(r => r.payload as CaffeineRecord);
  const days = new Map<string, DialedDay>();
  for (const item of dialedDays(entries, [])) {
    if (item.nutrition) days.set(item.date, { date: item.date, nutrition: {...item.nutrition, revision} });
  }
  for (const item of caffeineDays(caffeine)) {
    const day = days.get(item.date) ?? {date: item.date};
    if (item.caffeine) day.caffeine = {...item.caffeine, revision};
    days.set(item.date, day);
  }
  return [...days.values()].sort((a,b) => b.date.localeCompare(a.date));
}

export async function deliverSharedLog(
  read: () => Promise<SyncRecord[]>,
  request: typeof fetch = fetch,
  relay = dialedRelay(),
) {
  if (!relay) throw Error("Dialed receiver configuration unavailable.");
  const revision = Date.now();
  const days = sharedDays(await read(), revision);
  // Even an empty log gets a private receipt. Never invent a meal or a
  // caffeine-free day, acknowledge a failed batch, or log private payloads.
  for (let index = 0; index < Math.max(1, days.length); index += 30) {
    const batch = days.slice(index, index + 30);
    const response = await request(relay.url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(18000),
      headers: { "Content-Type": "application/json", ...relay.credential, "x-dialed-updater": "counter" },
      body: JSON.stringify({streamId: "calcounter-cloud-v1", mode: "shared-log", days: batch}),
    });
    if (!response.ok) throw Error("Dialed did not accept the shared log (" + response.status + ").");
    const ack = await response.json();
    if (ack?.synced !== true || ack.checked !== batch.length) throw Error("Missing Dialed receipt.");
  }
}
