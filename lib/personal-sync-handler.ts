// The /api/sync request handler, in plain Request/Response so it runs both as a Next.js route
// (development) and as a standalone Netlify Function (production: netlify/functions).
import { validSession, SESSION_COOKIE } from "./personal-session";
import { readRecords, saveRecords, validRecords } from "./personal-sync";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

function cookie(req: Request, name: string) {
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
}

// Only a device unlocked with the personal access code can read or write the shared copy.
// The session cookie is SameSite=Strict, so other sites can't send it.
function denied(req: Request) {
  const code = process.env.COUNTER_ACCESS_CODE;
  if (!code) return "Personal sync isn't set up on this site.";
  if (!validSession(cookie(req, SESSION_COOKIE), code))
    return "Unlock CalCounter on this device to sync it.";
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== req.headers.get("host"))
    return "Cross-origin requests are not allowed.";
  return null;
}

const failed = (e: unknown) =>
  `${e instanceof Error ? e.message : "Cloud sync failed."}${e instanceof Error && e.name !== "Error" ? ` (${e.name})` : ""}`;

export async function handleSync(req: Request): Promise<Response> {
  const reason = denied(req);
  if (reason) return json({ error: reason }, 401);
  if (req.method === "GET") {
    try {
      return json({ records: await readRecords() });
    } catch (e) {
      return json({ error: failed(e) }, 503);
    }
  }
  if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
  if (Number(req.headers.get("content-length")) > 4_000_000)
    return json({ error: "Sync batch is too large." }, 413);
  let records;
  try {
    records = validRecords((await req.json())?.records);
  } catch (e) {
    return json({ error: failed(e) }, 400);
  }
  try {
    await saveRecords(records);
    return json({ ok: true, saved: records.length });
  } catch (e) {
    return json({ error: failed(e) }, 503);
  }
}
