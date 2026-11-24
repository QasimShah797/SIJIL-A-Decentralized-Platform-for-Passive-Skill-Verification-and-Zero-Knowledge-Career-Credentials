try {
  const ws = require("ws");
  globalThis.WebSocket = ws.WebSocket || ws;
} catch (err) {
  console.error("WebSocket polyfill failed:", err && err.message ? err.message : err);
  process.exit(1);
}
