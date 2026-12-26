import { createHash } from "node:crypto";

// Only explicit server configuration can select the receiver for health data.
export function dialedRelay() {
  const origin = process.env.DIALED_ORIGIN?.trim();
  if (!origin || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(origin)) return null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  const token = process.env.DIALED_COUNTER_TOKEN;
  if (url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || /(^|\.)chatgpt\.site\.?$/i.test(url.hostname) ||
      !token || !/^[a-zA-Z0-9_-]{32,}$/.test(token)) return null;
  return {
    // A destination change invalidates the device's local acknowledgements.
    // Neither the Worker address nor a token is needed by the browser.
    destination: createHash("sha256").update(url.origin).digest("hex").slice(0, 16),
    url: url.origin + "/api/counter",
    credential: { Authorization: "Bearer " + token } as Record<string, string>,
  };
}
