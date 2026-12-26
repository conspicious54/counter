"use strict";
// A private command line into the running app, for Claude Code's `calcounter` tool.
// Listens on 127.0.0.1 only, on a random port, and requires a random token that is
// written to an owner-only file (bridge.json) in the app's data folder.
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const MAX_BODY = 256 * 1024;
const COMMANDS = new Set(["today", "day", "foods", "add", "update", "caffeine", "remove"]);

function writePrivate(file, contents) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.rmSync(temp, { force: true });
  fs.writeFileSync(temp, contents, { mode: 0o600 });
  fs.renameSync(temp, file);
}

function startBridge({ userData, run }) {
  const file = path.join(userData, "bridge.json");
  const token = crypto.randomBytes(32).toString("hex");
  const expected = Buffer.from(`Bearer ${token}`);
  let port = 0;
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      if (res.writableEnded) return;
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST" || req.url !== "/command")
      return send(404, { ok: false, error: "Not found." });
    // Browsers always send Origin on POST; the CLI never does. Host guards against DNS rebinding.
    if (req.headers.origin || req.headers.host !== `127.0.0.1:${port}`)
      return send(403, { ok: false, error: "Forbidden." });
    const auth = Buffer.from(req.headers.authorization || "");
    if (auth.length !== expected.length || !crypto.timingSafeEqual(auth, expected))
      return send(401, { ok: false, error: "Not authorized." });
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        send(413, { ok: false, error: "Request too large." });
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", async () => {
      if (res.writableEnded) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(400, { ok: false, error: "Send a JSON command." });
      }
      if (!body || typeof body !== "object" || !COMMANDS.has(body.command))
        return send(400, {
          ok: false,
          error: `command must be one of ${[...COMMANDS].join(", ")}.`,
        });
      try {
        const result = await run(body);
        send(result && result.ok ? 200 : 422, result || { ok: false, error: "No answer." });
      } catch (error) {
        send(503, { ok: false, error: error.message || "CalCounter could not run that." });
      }
    });
  });
  server.listen(0, "127.0.0.1", () => {
    port = server.address().port;
    writePrivate(file, JSON.stringify({ port, token, pid: process.pid }));
  });
  return () => {
    server.close();
    try {
      if (JSON.parse(fs.readFileSync(file, "utf8")).token === token) fs.rmSync(file);
    } catch {
      /* already gone */
    }
  };
}

module.exports = { startBridge, writePrivate };
