import { NextRequest, NextResponse } from "next/server";
import { guard, failure } from "@/lib/server";
import type { DialedDay } from "@/lib/dialed-payload";
import { dialedRelay } from "@/lib/dialed-relay";

export async function GET() {
  const relay = dialedRelay();
  return NextResponse.json(
    { configured: !!relay, destination: relay?.destination },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(req: NextRequest) {
  try {
    await guard(req, true, false);
    const relay = dialedRelay();
    if (!relay) throw new Error("Dialed sync is not configured yet.");
    const expected = req.headers.get("x-dialed-destination");
    if (expected !== null && relay.destination !== expected)
      throw new Error("Dialed destination changed. Rechecking sync settings.");
    if (Number(req.headers.get("content-length")) > 100000)
      throw new Error("Sync batch is too large.");
    const body = await req.json();
    if (!Array.isArray(body.days) || body.days.length > 30 || typeof body.streamId !== "string")
      throw new Error("Invalid sync batch.");
    const response = await fetch(relay.url, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...relay.credential,
        "x-dialed-updater": "counter",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      const message = result?.error
        ? String(result.error)
        : "Dialed sync unavailable. Your entries are saved and will retry.";
      if (response.status === 409) {
        const requested = new Map((body.days as DialedDay[]).map((day) => [day?.date, day]));
        const dates: unknown[] = Array.isArray(result?.conflictDates) ? result.conflictDates : [];
        const conflictDates = dates.filter((date): date is string =>
          typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) && requested.has(date),
        );
        // Expose only the reason and field for dates actually uploaded. Older
        // receivers returned just conflictDates for installation conflicts.
        const manual = conflictDates.flatMap((date) => {
          const day = requested.get(date);
          return (["nutrition", "weight"] as const).flatMap((field) =>
            day?.[field] && Array.isArray(result?.conflicts) &&
            result.conflicts.some((row: { date?: unknown; field?: unknown; reason?: unknown }) =>
              row?.date === date && row.field === field && row.reason === "manual")
              ? [{ date, field }] : []);
        });
        return NextResponse.json(
          manual.length
            ? { error: "Dialed kept existing manual readings.", conflictDates, manual }
            : conflictDates.length
              ? { error: "Some dates are linked to another CalCounter installation.", conflictDates }
              : { error: message },
          { status: 409, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw new Error(message);
    }
    const result = await response.json();
    if (body.dryRun ? result?.valid !== true : result?.synced !== true)
      throw new Error("Dialed did not confirm this batch. Sync will retry.");
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return failure(e);
  }
}
