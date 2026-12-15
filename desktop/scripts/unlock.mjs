// One-time unlock for the CalCounter Mac app, so you never type the access code.
// Reads COUNTER_ACCESS_CODE from the project's .env.local, signs a 180-day session the
// same way /api/unlock does, checks it against the site, and hands it to the app.
import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const origin = new URL(process.env.COUNTER_URL || "https://dumbcount.netlify.app/").origin;
const envFile = process.env.COUNTER_ENV_FILE || join(here, "..", "..", ".env.local");

let secret;
try {
  const line = readFileSync(envFile, "utf8")
    .split("\n")
    .find((l) => l.trim().startsWith("COUNTER_ACCESS_CODE="));
  secret = line
    ?.slice(line.indexOf("=") + 1)
    .trim()
    .replace(/^(['"])(.*)\1$/, "$2");
} catch {
  /* reported below */
}
if (!secret) {
  console.error(`No COUNTER_ACCESS_CODE in ${envFile}. Unlock once in the app instead.`);
  process.exit(1);
}

const payload = `${Math.floor(Date.now() / 1000) + 180 * 24 * 60 * 60}.${randomBytes(16).toString("hex")}`;
const token = `${payload}.${createHmac("sha256", secret).update(payload).digest("hex")}`;

// Ask the site whether this session unlocks it (the local .env.local must match the site's).
const check = await fetch(`${origin}/api/config`, {
  headers: { cookie: `counter-session=${token}` },
})
  .then((r) => r.json())
  .catch(() => null);
if (!check) console.warn(`Couldn't reach ${origin} to check; saving the session anyway.`);
else if (check.locked) {
  console.error(
    `${origin} rejected this session: the access code in .env.local doesn't match the site's. Unlock once in the app instead.`,
  );
  process.exit(1);
}

const folder = join(homedir(), "Library", "Application Support", "CalCounter");
mkdirSync(folder, { recursive: true });
const file = join(folder, "session.json");
rmSync(`${file}.tmp`, { force: true });
writeFileSync(`${file}.tmp`, JSON.stringify({ origin, token }), { mode: 0o600 });
renameSync(`${file}.tmp`, file);

// Restart the app so it picks the session up (not when pointed at a development server).
if (process.env.COUNTER_URL) {
  console.log("Saved. Start the development app to apply it.");
  process.exit(0);
}
try {
  execFileSync("osascript", [
    "-e",
    'if application "CalCounter" is running then quit app "CalCounter"',
  ]);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  execFileSync("open", ["-a", "CalCounter"]);
  console.log("CalCounter is unlocked for 180 days and has been reopened.");
} catch {
  console.log("Saved. Quit and reopen CalCounter to finish unlocking.");
}
