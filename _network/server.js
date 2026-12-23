/**
 * Network & Internet Ready Node.js Server for ISL Bidirectional Demo.
 *
 * Supports 3 Demo Topologies:
 *   1. Same LAN / Wi-Fi / Hotspot (binds 0.0.0.0:3000, exposes LAN IPs)
 *   2. Two separate Docker machines (full CORS enabled on all API + SSE routes so
 *      Prof's local Docker UI at localhost:3000 can connect directly to your IP!)
 *   3. Over the Internet (via Cloudflare Quick Tunnel in docker-compose.internet.yml)
 */

"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const {
  resolveDataDir,
  loadAlphabets,
  loadWords,
  buildPlaybackItems,
} = require("./data_loader");

const PORT = parseInt(process.env.PORT || "3000", 10);
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.join(__dirname, "public");

// ================= NETWORK IP DISCOVERY =================
function getLanIps() {
  const ips = new Set();
  if (process.env.HOST_LAN_IP) {
    for (const part of process.env.HOST_LAN_IP.split(/[,\s]+/)) {
      if (part.trim()) ips.add(part.trim());
    }
  }
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const iface of list || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        // Skip Docker internal 172.17.0.0/12 bridge addresses when possible
        if (!/^172\.(1[6-9]|2\d|3[0-1])\./.test(iface.address)) {
          ips.add(iface.address);
        }
      }
    }
  }
  return Array.from(ips);
}

// ================= LOAD LANDMARK DATASETS =================
const dataDir = resolveDataDir();
const alphabetsDict = loadAlphabets(path.join(dataDir, "alphabets.data"));
const wordsDict = loadWords(path.join(dataDir, "words.data"));
const datasetJsonBuffer = Buffer.from(
  JSON.stringify({ alphabets: alphabetsDict, words: wordsDict }),
  "utf8"
);
console.log(
  `[DATA] Loaded ${Object.keys(wordsDict).length} words and ${Object.keys(alphabetsDict).length} alphabets`
);

// ================= PERSISTENT PYTHON SPACY WORKER =================
class NlpBridge {
  constructor() {
    this.proc = null;
    this.ready = false;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = "";
    this.start();
  }

  start() {
    const pythonCmd = process.env.PYTHON_BIN || "python3";
    const workerPath = path.join(__dirname, "nlp_worker.py");
    this.proc = spawn(pythonCmd, [workerPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf("\n")) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.ready) {
            this.ready = true;
            console.log("[NLP] Persistent SpaCy worker ready.");
            continue;
          }
          const resolver = this.pending.get(msg.id);
          if (resolver) {
            this.pending.delete(msg.id);
            if (msg.error) resolver.reject(new Error(msg.error));
            else resolver.resolve(msg.gloss || "");
          }
        } catch (err) {
          console.error("[NLP] Parse error:", err.message);
        }
      }
    });

    this.proc.stderr.on("data", (d) => {
      process.stderr.write(`[NLP stderr] ${d}`);
    });

    this.proc.on("exit", (code) => {
      this.ready = false;
      console.error(`[NLP] Worker exited (${code}). Restarting in 2s...`);
      for (const [, p] of this.pending) {
        p.reject(new Error("NLP worker restarted"));
      }
      this.pending.clear();
      setTimeout(() => this.start(), 2000);
    });
  }

  convertToIsl(text) {
    return new Promise((resolve, reject) => {
      if (!this.proc || !this.proc.stdin.writable) {
        return reject(new Error("NLP worker unavailable"));
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error("NLP conversion timed out"));
        }
      }, 15000);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      this.proc.stdin.write(JSON.stringify({ id, text }) + "\n");
    });
  }
}

const nlp = new NlpBridge();

// ================= REAL-TIME MESSAGE STORE & SSE =================
const messages = [];
let nextMsgId = 1;
let clearedSeq = 0;
const sseClients = new Set();

function broadcastEvent(eventName, payload) {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(": ping\n\n");
    } catch (_) {
      sseClients.delete(res);
    }
  }
}, 20000);

// ================= CORS & HTTP HELPERS =================
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  // Allows Chrome Private Network Access when connecting across LAN IPs
  "Access-Control-Allow-Private-Network": "true",
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        reject(new Error("Body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function serveFile(filePath, res) {
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, CORS_HEADERS);
    return res.end("Forbidden");
  }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, CORS_HEADERS);
      return res.end("Not Found");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      ...CORS_HEADERS,
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(content);
  });
}

// ================= HTTP SERVER =================
const server = http.createServer(async (req, res) => {
  // Handle CORS preflight for cross-machine Docker connections
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/") {
    const roleParam = url.searchParams.get("role");
    if (roleParam === "normal" || roleParam === "disabled") {
      const srv = url.searchParams.get("server");
      const target = srv ? `/${roleParam}?server=${encodeURIComponent(srv)}` : `/${roleParam}`;
      res.writeHead(302, { Location: target });
      return res.end();
    }
    return serveFile(path.join(PUBLIC_DIR, "index.html"), res);
  }

  if (req.method === "GET" && pathname === "/disabled") {
    return serveFile(path.join(PUBLIC_DIR, "disabled.html"), res);
  }
  if (req.method === "GET" && pathname === "/normal") {
    return serveFile(path.join(PUBLIC_DIR, "normal.html"), res);
  }

  // Healthcheck + server identity
  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, {
      ok: true,
      nlpReady: nlp.ready,
      hostname: os.hostname(),
      port: PORT,
      lanIps: getLanIps(),
      wordsCount: Object.keys(wordsDict).length,
      alphabetsCount: Object.keys(alphabetsDict).length,
    });
  }

  // Network discovery info for copy-paste IP UI
  if (req.method === "GET" && pathname === "/api/network-info") {
    const lanIps = getLanIps();
    return sendJson(res, 200, {
      port: PORT,
      hostname: os.hostname(),
      lanIps,
      urls: lanIps.map((ip) => ({
        ip,
        base: `http://${ip}:${PORT}`,
        disabled: `http://${ip}:${PORT}/disabled`,
        normal: `http://${ip}:${PORT}/normal`,
      })),
    });
  }

  // Full landmark dataset
  if (req.method === "GET" && pathname === "/api/dataset") {
    res.writeHead(200, {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": datasetJsonBuffer.length,
    });
    return res.end(datasetJsonBuffer);
  }

  if (req.method === "GET" && pathname === "/api/dictionary") {
    return sendJson(res, 200, {
      words: Object.keys(wordsDict).sort(),
      alphabets: Object.keys(alphabetsDict).sort(),
    });
  }

  if (req.method === "GET" && pathname === "/api/messages") {
    const after = parseInt(url.searchParams.get("after") || "0", 10) || 0;
    const subset = after > 0 ? messages.filter((m) => m.id > after) : messages;
    return sendJson(res, 200, { messages: subset, clearedSeq });
  }

  if (req.method === "DELETE" && pathname === "/api/messages") {
    messages.length = 0;
    clearedSeq += 1;
    broadcastEvent("cleared", { clearedSeq });
    return sendJson(res, 200, { ok: true, clearedSeq });
  }

  // Cross-origin SSE stream
  if (req.method === "GET" && pathname === "/api/events") {
    res.writeHead(200, {
      ...CORS_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    res.write(`event: init\ndata: ${JSON.stringify({ messages, clearedSeq })}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  if (req.method === "POST" && pathname === "/api/gloss") {
    try {
      const body = await readJsonBody(req);
      const text = String(body.text || "").trim();
      if (!text) return sendJson(res, 400, { error: "Missing text" });
      const gloss = await nlp.convertToIsl(text);
      const items = buildPlaybackItems(gloss, alphabetsDict, wordsDict);
      return sendJson(res, 200, { english: text, gloss, items });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === "POST" && pathname === "/api/messages") {
    try {
      const body = await readJsonBody(req);
      const sender = body.sender === "disabled" ? "disabled" : "normal";
      const text = String(body.text || "").trim();
      if (!text) return sendJson(res, 400, { error: "Missing text" });

      let gloss = "";
      if (sender === "normal") {
        gloss = await nlp.convertToIsl(text);
      }

      const timestamp = new Date().toTimeString().slice(0, 8);
      const msg = {
        id: nextMsgId++,
        sender,
        text,
        gloss,
        timestamp,
      };
      messages.push(msg);

      console.log(
        `[ROUTE] ${sender.toUpperCase()} -> "${text}"${gloss ? ` | GLOSS: "${gloss}"` : ""}`
      );

      broadcastEvent("message", { message: msg });
      return sendJson(res, 201, { message: msg });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === "GET") {
    const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
    return serveFile(path.join(PUBLIC_DIR, safePath), res);
  }

  res.writeHead(405, CORS_HEADERS);
  res.end("Method Not Allowed");
});

server.listen(PORT, HOST, () => {
  const lanIps = getLanIps();
  console.log("==========================================================");
  console.log(`ISL Network Demo Server running on port ${PORT}`);
  console.log(`  Local Disabled Window : http://localhost:${PORT}/disabled`);
  console.log(`  Local Normal Window   : http://localhost:${PORT}/normal`);
  if (lanIps.length > 0) {
    for (const ip of lanIps) {
      console.log(`  LAN Share IP          : ${ip}  (or http://${ip}:${PORT})`);
    }
  } else {
    console.log("  (Run ./start_linux.sh or start_windows.bat to auto-detect LAN IP)");
  }
  console.log("==========================================================");
});
