#!/usr/bin/env node
// Browser Bridge — local HTTP queue between an AI agent (CLI/HTTP) and the
// companion Chrome extension. The extension long-polls /poll, executes the
// command through chrome.debugger, then POSTs the result to /result.
//
// Security model:
//   - bind only to 127.0.0.1 (never 0.0.0.0);
//   - accept the Host header only for 127.0.0.1 / localhost (DNS rebinding);
//   - reject any browser Origin except chrome-extension:// (drive-by requests
//     from a random website you happen to have open);
//   - no credentials, cookies, or tokens are stored.

import http from "node:http";

const PORT = Number(process.env.BRIDGE_PORT || 8787);
const HOST = "127.0.0.1";
const CMD_TIMEOUT_MS = Number(process.env.BRIDGE_TIMEOUT_MS || 60000);
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

let queue = [];
let pollWaiter = null;
let lastPollAt = 0;
const resultWaiters = new Map(); // id -> {resolve, timer}
let nextId = 1;

function corsHeaders(origin) {
  const headers = {
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-max-age": "600",
  };
  // Echo only an extension origin. Web pages never get CORS permission.
  if (origin) headers["access-control-allow-origin"] = origin;
  return headers;
}

function json(res, code, body, origin) {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...corsHeaders(origin),
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const data = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function originAllowed(origin) {
  if (!origin) return true; // CLI / curl / local script
  return /^(chrome|moz)-extension:\/\//i.test(origin);
}

function deliver(cmd) {
  if (pollWaiter) {
    const waiter = pollWaiter;
    pollWaiter = null;
    clearTimeout(waiter.timer);
    waiter.resolve(cmd);
    return true;
  }
  queue.push(cmd);
  return false;
}

function handleCmd(cmd) {
  const id = nextId++;
  const payload = { id, ...cmd };
  const promise = new Promise((resolve) => {
    const timer = setTimeout(() => {
      resultWaiters.delete(id);
      resolve({ ok: false, error: "timeout: no result from extension" });
    }, CMD_TIMEOUT_MS);
    resultWaiters.set(id, { resolve, timer });
  });
  deliver(payload);
  return promise;
}

function guard(req, res) {
  const host = String(req.headers.host || "").toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    json(res, 403, {
      error: `forbidden host "${host}"; the bridge only accepts ${HOST}:${PORT} or localhost:${PORT}`,
    });
    return null;
  }
  const origin = req.headers.origin;
  if (!originAllowed(origin)) {
    json(res, 403, {
      error: "forbidden origin; the bridge only accepts CLI clients and the Chrome extension",
    });
    return null;
  }
  return origin;
}

const server = http.createServer(async (req, res) => {
  const origin = guard(req, res);
  if (origin === null) return;

  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders(origin));
    return res.end();
  }

  if (url.pathname === "/health") {
    return json(
      res,
      200,
      {
        ok: true,
        connected: Date.now() - lastPollAt < 5000,
        lastPollAgoMs: lastPollAt ? Date.now() - lastPollAt : null,
        queued: queue.length,
        port: PORT,
      },
      origin
    );
  }

  if (url.pathname === "/poll") {
    lastPollAt = Date.now();
    if (queue.length > 0) return json(res, 200, queue.shift(), origin);

    const cmd = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pollWaiter && pollWaiter.resolve === resolve) pollWaiter = null;
        resolve(null);
      }, 25000);
      pollWaiter = { resolve, timer };
      req.on("close", () => {
        if (pollWaiter && pollWaiter.resolve === resolve) {
          clearTimeout(timer);
          pollWaiter = null;
        }
      });
    });

    if (!cmd) {
      res.writeHead(204, corsHeaders(origin));
      return res.end();
    }
    return json(res, 200, cmd, origin);
  }

  if (url.pathname === "/result" && req.method === "POST") {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return json(res, 400, { error: "bad json" }, origin);
    }
    const waiter = resultWaiters.get(body.id);
    if (waiter) {
      clearTimeout(waiter.timer);
      resultWaiters.delete(body.id);
      waiter.resolve(body);
    }
    return json(res, 200, { ok: true }, origin);
  }

  if (url.pathname === "/cmd" && req.method === "POST") {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return json(res, 400, { error: "bad json" }, origin);
    }
    if (!body || typeof body.type !== "string" || !body.type) {
      return json(res, 400, { error: "missing type" }, origin);
    }
    return json(res, 200, await handleCmd(body), origin);
  }

  return json(res, 404, { error: "not found" }, origin);
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(
      `[bridge] port ${PORT} is already in use. Stop the other instance or set BRIDGE_PORT.`
    );
    process.exit(1);
  }
  throw error;
});

server.listen(PORT, HOST, () => {
  console.log(`[bridge] listening on http://${HOST}:${PORT}`);
  console.log("[bridge] open the extension popup or wait a few seconds, then run: node ab.mjs ping");
});

function shutdown(signal) {
  console.log(`\n[bridge] ${signal} received, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
