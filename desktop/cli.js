#!/usr/bin/env node
"use strict";
// calcounter: log food into the CalCounter Mac app from the command line (used by Claude Code).
// Talks to the running app over its private local bridge; opens the app in the background if needed.
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const BRIDGE = path.join(
  os.homedir(),
  "Library",
  "Application Support",
  "CalCounter",
  "bridge.json",
);
const HELP = `calcounter: log food in the CalCounter Mac app

  calcounter today                    Today's foods, totals and what's left of your targets
  calcounter day 2026-12-14           Same, for another day
  calcounter foods [words…]           Saved foods (most-logged first) and saved meals
  calcounter add '<json>'             Log one meal (use - to read the JSON from stdin)
  calcounter update <entryId> <quantity> [unit]
  calcounter caffeine <mg> [drink] [--at 14:30] [--date YYYY-MM-DD]
                                      Log caffeine (now, unless --at gives the time)
  calcounter caffeine --id <caffeineId> [mg] [drink] [--at 14:30]
                                      Change a caffeine entry
  calcounter remove <entryId|mealId|caffeineId>

add JSON is a list of items, or {"items": [...], "date": "YYYY-MM-DD"}. Each item is one of:
  {"foodId": "…", "quantity": 2, "unit": "piece"}             a saved food (ids from foods)
  {"recipe": "Breakfast bowl", "scale": 1}                    a saved meal, by name or id
  {"food": {"name": "…", "brand": "…",
            "basis": {"quantity": 100, "unit": "g"},           what the nutrition numbers are per
            "nutrients": {"calories": 0, "protein": 0, "carbs": 0, "fat": 0},
            "portions": {"piece": {"quantity": 50, "unit": "g"}},   optional extra units
            "sources": ["https://…"]},
   "quantity": 150, "unit": "g"}                               a food looked up on the web
Units: g ml serving piece cup tbsp tsp scoop slice oz. A food takes its basis unit, oz for gram
foods, and any unit listed in its portions.`;

function fail(message) {
  process.stderr.write(`calcounter: ${message}\n`);
  process.exit(1);
}

function readBridge() {
  try {
    const bridge = JSON.parse(fs.readFileSync(BRIDGE, "utf8"));
    process.kill(bridge.pid, 0);
    return bridge;
  } catch {
    return null;
  }
}

async function connect() {
  const running = readBridge();
  if (running) return running;
  // This tool runs on the app's own executable with ELECTRON_RUN_AS_NODE set; the app must not
  // inherit it, or it starts as plain Node and quits.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const opened = spawnSync("open", ["-g", "-a", "CalCounter", "--args", "--background"], {
    encoding: "utf8",
    env,
  });
  if (opened.status !== 0) fail("couldn't open CalCounter. Is CalCounter.app in /Applications?");
  for (let i = 0; i < 120; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const bridge = readBridge();
    if (bridge) return bridge;
  }
  fail("CalCounter opened but its bridge didn't start. Quit and reopen CalCounter.");
}

function post(bridge, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: bridge.port,
        path: "/command",
        method: "POST",
        timeout: 45000,
        headers: {
          authorization: `Bearer ${bridge.token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(data),
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error(`unexpected reply (${res.statusCode})`));
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("CalCounter didn't answer in time")));
    req.on("error", reject);
    req.end(data);
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`add needs valid JSON (${error.message}).`);
  }
}

function request(args) {
  const [command, ...rest] = args;
  switch (command) {
    case "today":
      return { command: "today" };
    case "day":
      if (!rest[0]) fail("day needs a date like 2026-12-14.");
      return { command: "day", date: rest[0] };
    case "foods": {
      const at = rest.indexOf("--limit");
      const limit = at >= 0 ? Number(rest.splice(at, 2)[1]) : undefined;
      return { command: "foods", query: rest.join(" "), ...(limit ? { limit } : {}) };
    }
    case "add": {
      if (!rest[0]) fail("add needs JSON (or - to read it from stdin).");
      const body = parseJson(rest[0] === "-" ? fs.readFileSync(0, "utf8") : rest.join(" "));
      return Array.isArray(body) ? { command: "add", items: body } : { ...body, command: "add" };
    }
    case "update": {
      const quantity = Number(rest[1]);
      if (!rest[0] || !Number.isFinite(quantity)) fail("update needs an entry id and a quantity.");
      return {
        command: "update",
        entryId: rest[0],
        quantity,
        ...(rest[2] ? { unit: rest[2] } : {}),
      };
    }
    case "caffeine": {
      const option = (name) => {
        const at = rest.indexOf(name);
        if (at < 0) return undefined;
        const [, value] = rest.splice(at, 2);
        if (!value) fail(`${name} needs a value.`);
        return value;
      };
      const [id, time, date] = [option("--id"), option("--at"), option("--date")];
      const hasAmount = rest.length > 0 && Number.isFinite(Number(rest[0]));
      if (!hasAmount && !id) fail("caffeine needs an amount in mg, like: caffeine 95 Coffee");
      const mg = hasAmount ? Number(rest.shift()) : undefined;
      const name = rest.join(" ") || undefined;
      return { command: "caffeine", id, mg, name, time: time?.padStart(5, "0"), date };
    }
    case "remove":
      if (!rest[0]) fail("remove needs an entry, meal or caffeine id (from today).");
      return { command: "remove", id: rest[0] };
    case undefined:
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(`${HELP}\n`);
      process.exit(0);
    default:
      fail(`unknown command "${command}". Run calcounter help.`);
  }
}

(async () => {
  const body = request(process.argv.slice(2));
  let bridge = await connect();
  let reply;
  try {
    reply = await post(bridge, body);
  } catch (error) {
    if (error.code !== "ECONNREFUSED") fail(error.message);
    // A stale bridge file from an app that has since quit: reopen and retry once.
    fs.rmSync(BRIDGE, { force: true });
    bridge = await connect();
    reply = await post(bridge, body).catch((e) => fail(e.message));
  }
  process.stdout.write(`${JSON.stringify(reply, null, 2)}\n`);
  process.exit(reply && reply.ok ? 0 : 1);
})();
