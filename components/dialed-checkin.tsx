"use client";

import { useState } from "react";
import type { Data } from "@/lib/types";
import type { DialedStatus } from "@/lib/dialed-sync";
import { caffeineDays, dialedDays } from "@/lib/dialed-payload";
import { applyCompletions, markDialedLog, type LogKind } from "@/lib/dialed-completion";

export function DialedCheckin({ data, day, status }: { data: Data; day: string; status: DialedStatus }) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{ status: DialedStatus } | null>(null);
  if (!status.configured && status.state !== "pending")
    return <p role="status" className="dialed-checkin">{status.message}</p>;
  const food = data.entries.filter((entry) => entry.day === day && entry.food.source !== "Demo");
  const drinks = (data.caffeine ?? []).filter((entry) => entry.day === day);
  const entries = {
    nutrition: food.some((entry) => !entry.deleted) ? dialedDays(food, [])[0] : undefined,
    caffeine: drinks.some((entry) => !entry.deleted && !entry.none) ? caffeineDays(drinks)[0] : undefined,
  };
  const toggle = (kind: LogKind) => {
    const entry = entries[kind];
    if (!entry) return null;
    let complete = false;
    try {
      complete = !!applyCompletions(data.installationId, [entry])[0][kind]?.complete;
    } catch {
      return <p key={kind}>Device storage unavailable. Review this log in Dialed.</p>;
    }
    return (
      <label key={kind}>
        <input type="checkbox" checked={complete} onChange={(event) => {
          try {
            markDialedLog(data.installationId, entry, kind, event.target.checked);
            setError("");
            setPending({ status });
          } catch {
            setError("Could not save this confirmation. Check device storage.");
          }
        }} />
        {kind === "nutrition" ? "All food logged" : "All caffeine logged"}
      </label>
    );
  };
  if (!entries.nutrition && !entries.caffeine && status.state === "synced") return null;
  return (
    <section className="dialed-checkin" aria-label="Dialed scoring">
      <strong>Dialed</strong>
      <span role="status">{pending?.status === status ? "Confirmation queued" : status.message}</span>
      {toggle("nutrition")}
      {toggle("caffeine")}
      {(entries.nutrition || entries.caffeine) && (
        <p>Confirm finished logs here for Dialed scoring. Changes to totals or doses reopen that log.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
