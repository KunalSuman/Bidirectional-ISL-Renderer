/**
 * Zero-dependency Node.js server for the ISL Bidirectional Web Interface.
 *
 * Routes:
 *   GET /           -> Role selection screen (Disabled User vs Normal User)
 *   GET /disabled   -> Dedicated Disabled User interface (3D Hand Renderer + Gloss + Chat)
 *   GET /normal     -> Dedicated Normal User interface (Chat Sender -> triggers Disabled renderer)
 *   GET /api/dataset -> Landmark dictionaries (alphabets + words) cached on client load
 *   GET /api/events -> Real-time SSE stream for instant cross-window updates
 *   GET /api/messages?after=<id> -> Message history & polling fallback
 *   POST /api/messages -> Send chat message (Normal messages auto-convert to ISL Gloss)
 */

"use strict";

const http = require("http");
const fs = require("fs");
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

// ================= LOAD LANDMARK DATASETS =================
const dataDir = resolveDataDir();
const alphabetsDict = loadAlphabets(path.join(dataDir, "alphabets.data"));
const wordsDict = loadWords(path.join(dataDir, "words.data"));
const datasetJsonBuffer = Buffer.from(
  JSON.stringify({ alphabets: alphabetsDict, words: wordsDict }),
  "utf8"
);
console.log(
  `[DATA] Loaded ${Object.keys(wordsDict).length} words and ${Object.keys(alphabetsDict).length} alphabets from ${dataDir}`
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
      console.error(`[NLP] Worker exited with code ${code}. Restarting in 2s...`);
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
        return reject(new Error("NLP worker is not available"));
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

// ================= HTTP HELPERS =================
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
    res.writeHead(403);
    return res.end("Forbidden");
  }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404);
      return res.end("Not Found");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(content);
  });
}

// ================= HTTP SERVER =================
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  // Support legacy /?role=normal or /?role=disabled links cleanly
  if (req.method === "GET" && pathname === "/") {
    const roleParam = url.searchParams.get("role");
    if (roleParam === "normal" || roleParam === "disabled") {
      res.writeHead(302, { Location: `/${roleParam}` });
      return res.end();
    }
    return serveFile(path.join(PUBLIC_DIR, "index.html"), res);
  }

  // Dedicated single-role pages (impossible for both UIs to appear together)
  if (req.method === "GET" && pathname === "/disabled") {
    return serveFile(path.join(PUBLIC_DIR, "disabled.html"), res);
  }
  if (req.method === "GET" && pathname === "/normal") {
    return serveFile(path.join(PUBLIC_DIR, "normal.html"), res);
  }

  // Healthcheck
  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, {
      ok: true,
      nlpReady: nlp.ready,
      wordsCount: Object.keys(wordsDict).length,
      alphabetsCount: Object.keys(alphabetsDict).length,
    });
  }

  // Full landmark dataset (loaded once by Disabled User window)
  if (req.method === "GET" && pathname === "/api/dataset") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": datasetJsonBuffer.length,
    });
    return res.end(datasetJsonBuffer);
  }

  // Dictionary summary list
  if (req.method === "GET" && pathname === "/api/dictionary") {
    return sendJson(res, 200, {
      words: Object.keys(wordsDict).sort(),
      alphabets: Object.keys(alphabetsDict).sort(),
    });
  }

  // Chat history (supports ?after=<lastMsgId> for fast sync fallback)
  if (req.method === "GET" && pathname === "/api/messages") {
    const after = parseInt(url.searchParams.get("after") || "0", 10) || 0;
    const subset = after > 0 ? messages.filter((m) => m.id > after) : messages;
    return sendJson(res, 200, { messages: subset, clearedSeq });
  }

  // Clear chat
  if (req.method === "DELETE" && pathname === "/api/messages") {
    messages.length = 0;
    clearedSeq += 1;
    broadcastEvent("cleared", { clearedSeq });
    return sendJson(res, 200, { ok: true, clearedSeq });
  }

  // SSE stream
  if (req.method === "GET" && pathname === "/api/events") {
    res.writeHead(200, {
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

  // Direct gloss helper endpoint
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

  // Send a chat message:
  //   - Normal User message -> translated to ISL Gloss -> routed to Disabled User's renderer & chat
  //   - Disabled User message -> routed as English text reply to Normal User's chat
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

      // Lightweight SSE push (<250 bytes) so every browser tab receives it instantaneously
      broadcastEvent("message", { message: msg });
      return sendJson(res, 201, { message: msg });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // Static files
  if (req.method === "GET") {
    const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
    return serveFile(path.join(PUBLIC_DIR, safePath), res);
  }

  res.writeHead(405);
  res.end("Method Not Allowed");
});

server.listen(PORT, HOST, () => {
  console.log(`[SERVER] ISL JS Interface running at http://localhost:${PORT}`);
  console.log(`  -> Disabled User Window : http://localhost:${PORT}/disabled`);
  console.log(`  -> Normal User Window   : http://localhost:${PORT}/normal`);
});
