import { NextRequest, NextResponse } from "next/server";
import { validSession, SESSION_COOKIE } from "@/lib/personal-session";
import { readRecords, saveRecords, validRecords } from "@/lib/personal-sync";

const noStore = { "Cache-Control": "no-store" };

// Only a device unlocked with the personal access code can read or write the shared copy.
// The session cookie is SameSite=Strict, so other sites can't send it.
function authorize(req: NextRequest) {
  const code = process.env.COUNTER_ACCESS_CODE;
  if (!code) return "Personal sync isn't set up on this site.";
  if (!validSession(req.cookies.get(SESSION_COOKIE)?.value, code))
    return "Unlock CalCounter on this device to sync it.";
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== req.headers.get("host"))
    return "Cross-origin requests are not allowed.";
  return null;
}

export async function GET(req: NextRequest) {
  const denied = authorize(req);
  if (denied) return NextResponse.json({ error: denied }, { status: 401, headers: noStore });
  try {
    return NextResponse.json({ records: await readRecords() }, { headers: noStore });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 503, headers: noStore });
  }
}

export async function POST(req: NextRequest) {
  const denied = authorize(req);
  if (denied) return NextResponse.json({ error: denied }, { status: 401, headers: noStore });
  if (Number(req.headers.get("content-length")) > 4_000_000)
    return NextResponse.json(
      { error: "Sync batch is too large." },
      { status: 413, headers: noStore },
    );
  let records;
  try {
    records = validRecords((await req.json())?.records);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400, headers: noStore });
  }
  try {
    await saveRecords(records);
    return NextResponse.json({ ok: true, saved: records.length }, { headers: noStore });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 503, headers: noStore });
  }
}
