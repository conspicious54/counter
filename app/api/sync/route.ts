import { handleSync } from "@/lib/personal-sync-handler";

// Development and non-Netlify hosts. On Netlify the same handler runs as the standalone
// function netlify/functions/calcounter-sync.mts, which /api/config points devices at.
export const dynamic = "force-dynamic";
export const GET = (req: Request) => handleSync(req);
export const POST = (req: Request) => handleSync(req);
