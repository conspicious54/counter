import { deliverSharedLog } from "../../lib/dialed-cloud";
import { readRecords } from "../../lib/personal-sync";

// Netlify runs schedules on published deploys. Use the existing personal
// store read-only. This job has no credentials to read the journal.
export default async function check() {
  if (process.env.CONTEXT && process.env.CONTEXT !== "production") return;
  try {
    await deliverSharedLog(readRecords);
  } catch {
    throw Error("CalCounter could not confirm shared log delivery. Check Dialed and the production settings.");
  }
}
export const config = { schedule: "*/15 * * * *" };
