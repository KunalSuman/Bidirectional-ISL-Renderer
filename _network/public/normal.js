/**
 * Network-aware Normal User controller (/normal).
 * Talks to either local server OR any remote IP/tunnel selected via IslNet.
 */

"use strict";

const connDot = document.getElementById("connDot");
const connText = document.getElementById("connText");
const activeServerLabel = document.getElementById("activeServerLabel");
const peerForm = document.getElementById("peerForm");
const peerInput = document.getElementById("peerInput");
const localBtn = document.getElementById("localBtn");
const switchRoleLink = document.getElementById("switchRoleLink");

const chatFeed = document.getElementById("chatFeed");
const sendForm = document.getElementById("sendForm");
const sendInput = document.getElementById("sendInput");
const sendBtn = document.getElementById("sendBtn");
const clearBtn = document.getElementById("clearBtn");

let chatHistory = [];
let seenIds = new Set();
let lastMsgId = 0;
let localClearedSeq = 0;
let activeEventSource = null;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function updateServerUi() {
  const base = window.IslNet.getActiveServerBase();
  activeServerLabel.textContent = base || `This Machine (${window.location.origin})`;
  peerInput.value = base;
  switchRoleLink.href = window.IslNet.roleHref("/");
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

function applyReset(seq = 0) {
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

function connectToCurrentServer() {
  updateServerUi();
  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }
  applyReset(0);
  connDot.className = "conn-dot";
  connText.textContent = "Connecting...";

  const es = new EventSource(window.IslNet.apiUrl("/api/events"));
  activeEventSource = es;

  es.onopen = () => {
    connDot.className = "conn-dot ok";
    connText.textContent = "Live";
  };
  es.onerror = () => {
    connDot.className = "conn-dot err";
    connText.textContent = "Reconnecting...";
  };
  es.addEventListener("init", (ev) => {
    const payload = JSON.parse(ev.data);
    localClearedSeq = payload.clearedSeq || 0;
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
}

peerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = peerInput.value.trim();
  connText.textContent = "Probing IP...";
  const check = await window.IslNet.probeServer(raw);
  if (!check.ok) {
    connDot.className = "conn-dot err";
    connText.textContent = "IP Unreachable";
    alert(`Could not reach ${check.base || "server"}: ${check.error}`);
    return;
  }
  window.IslNet.setActiveServerBase(raw);
  connectToCurrentServer();
});

localBtn.addEventListener("click", () => {
  window.IslNet.setActiveServerBase("");
  connectToCurrentServer();
});

async function sendToDisabledRenderer(text) {
  const clean = String(text || "").trim();
  if (!clean) return;
  sendBtn.disabled = true;
  try {
    const res = await fetch(window.IslNet.apiUrl("/api/messages"), {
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
  chip.addEventListener("click", () => sendToDisabledRenderer(chip.dataset.text));
});

clearBtn.addEventListener("click", async () => {
  const res = await fetch(window.IslNet.apiUrl("/api/messages"), { method: "DELETE" });
  if (res.ok) {
    const data = await res.json();
    applyReset(data.clearedSeq || localClearedSeq + 1);
  }
});

setInterval(async () => {
  try {
    const r = await fetch(window.IslNet.apiUrl(`/api/messages?after=${lastMsgId}`));
    if (!r.ok) return;
    const data = await r.json();
    connDot.className = "conn-dot ok";
    connText.textContent = "Live";
    if (typeof data.clearedSeq === "number" && data.clearedSeq > localClearedSeq) {
      applyReset(data.clearedSeq);
      const full = await fetch(window.IslNet.apiUrl("/api/messages"));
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

connectToCurrentServer();
