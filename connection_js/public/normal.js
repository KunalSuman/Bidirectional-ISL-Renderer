/**
 * Dedicated Normal User controller (/normal).
 *
 * - Pure chat window (never shows the Disabled User renderer on this screen).
 * - Every message sent here goes to POST /api/messages as sender="normal",
 *   converts to ISL Gloss on the server, and immediately renders in 3D on the
 *   Disabled User's window (/disabled).
 */

"use strict";

const connDot = document.getElementById("connDot");
const connText = document.getElementById("connText");
const chatFeed = document.getElementById("chatFeed");
const sendForm = document.getElementById("sendForm");
const sendInput = document.getElementById("sendInput");
const sendBtn = document.getElementById("sendBtn");
const clearBtn = document.getElementById("clearBtn");

let chatHistory = [];
let seenIds = new Set();
let lastMsgId = 0;
let localClearedSeq = 0;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderChat() {
  if (chatHistory.length === 0) {
    chatFeed.innerHTML = `<div class="chat-empty">Type an English sentence below (or click a Quick Send chip) — it will translate to ISL Gloss and render in 3D on the <strong>Disabled User</strong> window.</div>`;
    return;
  }

  chatFeed.innerHTML = "";
  for (const m of chatHistory) {
    const el = document.createElement("div");
    el.className = `msg from-${m.sender}`;
    el.innerHTML = `
      <div class="msg-meta">
        <span>${m.sender === "normal" ? "🗣️ You (Normal User)" : "🤟 Disabled User"}</span>
        <span>${escapeHtml(m.timestamp)}</span>
      </div>
      <div class="msg-text">${escapeHtml(m.text)}</div>
      ${m.gloss ? `<div class="msg-gloss">Sent to Disabled Renderer → Gloss: ${escapeHtml(m.gloss)}</div>` : ""}
    `;
    chatFeed.appendChild(el);
  }
  chatFeed.scrollTop = chatFeed.scrollHeight;
}

function applyReset(seq) {
  localClearedSeq = seq;
  chatHistory = [];
  seenIds.clear();
  lastMsgId = 0;
  renderChat();
}

function ingestMessages(incoming) {
  let added = false;
  for (const m of incoming) {
    if (!m || seenIds.has(m.id)) continue;
    seenIds.add(m.id);
    chatHistory.push(m);
    if (m.id > lastMsgId) lastMsgId = m.id;
    added = true;
  }
  if (added) renderChat();
}

async function sendToDisabledRenderer(text) {
  const clean = String(text || "").trim();
  if (!clean) return;
  sendBtn.disabled = true;
  try {
    const res = await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "normal", text: clean }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.message) ingestMessages([data.message]);
    }
  } finally {
    sendBtn.disabled = false;
    sendInput.focus();
  }
}

sendForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = sendInput.value.trim();
  if (!text) return;
  sendInput.value = "";
  await sendToDisabledRenderer(text);
});

document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    sendToDisabledRenderer(chip.dataset.text);
  });
});

clearBtn.addEventListener("click", async () => {
  const res = await fetch("/api/messages", { method: "DELETE" });
  if (res.ok) {
    const data = await res.json();
    applyReset(data.clearedSeq || localClearedSeq + 1);
  }
});

// ================= REAL-TIME SSE + FALLBACK SYNC =================
renderChat();

const es = new EventSource("/api/events");
es.onopen = () => {
  connDot.className = "conn-dot ok";
  connText.textContent = "Live";
};
es.onerror = () => {
  connDot.className = "conn-dot err";
  connText.textContent = "Syncing...";
};
es.addEventListener("init", (ev) => {
  const payload = JSON.parse(ev.data);
  if (typeof payload.clearedSeq === "number" && payload.clearedSeq > localClearedSeq) {
    applyReset(payload.clearedSeq);
  }
  ingestMessages(payload.messages || []);
});
es.addEventListener("message", (ev) => {
  const { message } = JSON.parse(ev.data);
  if (message) ingestMessages([message]);
});
es.addEventListener("cleared", (ev) => {
  const payload = JSON.parse(ev.data || "{}");
  applyReset(payload.clearedSeq || localClearedSeq + 1);
});

setInterval(async () => {
  try {
    const r = await fetch(`/api/messages?after=${lastMsgId}`);
    if (!r.ok) return;
    const data = await r.json();
    if (typeof data.clearedSeq === "number" && data.clearedSeq > localClearedSeq) {
      applyReset(data.clearedSeq);
      const full = await fetch("/api/messages");
      if (full.ok) {
        const fd = await full.json();
        ingestMessages(fd.messages || []);
      }
      return;
    }
    if (data.messages && data.messages.length > 0) {
      ingestMessages(data.messages);
    }
  } catch (_) {}
}, 1500);
