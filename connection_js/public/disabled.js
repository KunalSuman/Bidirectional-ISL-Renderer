/**
 * Dedicated Disabled User controller (/disabled).
 *
 * - Loads landmark datasets once (/api/dataset) so playback builds locally in <1ms.
 * - Listens for Normal User messages via SSE (/api/events) + 1.5s sync fallback.
 * - Automatically displays English + ISL Gloss and plays the 3D Hand Renderer whenever
 *   a new message arrives from the Normal User window.
 */

"use strict";

const renderer = new window.IslHandRenderer();

const connDot = document.getElementById("connDot");
const connText = document.getElementById("connText");
const glossBanner = document.getElementById("glossBanner");
const englishText = document.getElementById("englishText");
const glossText = document.getElementById("glossText");
const chatFeed = document.getElementById("chatFeed");
const replyForm = document.getElementById("replyForm");
const replyInput = document.getElementById("replyInput");
const clearBtn = document.getElementById("clearBtn");

const dictBtn = document.getElementById("dictBtn");
const dictModal = document.getElementById("dictModal");
const dictCloseBtn = document.getElementById("dictCloseBtn");
const dictStats = document.getElementById("dictStats");
const dictWords = document.getElementById("dictWords");
const dictAlphabets = document.getElementById("dictAlphabets");

let dataset = { alphabets: {}, words: {} };
let datasetLoaded = false;
let chatHistory = [];
let seenIds = new Set();
let lastMsgId = 0;
let lastRenderedNormalId = 0;
let localClearedSeq = 0;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildItemsFromGloss(gloss) {
  const items = [];
  const tokens = String(gloss || "").trim().split(/\s+/).filter(Boolean);
  for (const rawWord of tokens) {
    if (rawWord.length >= 2 && rawWord.startsWith("[") && rawWord.endsWith("]")) {
      const inner = rawWord.slice(1, -1);
      for (const ch of inner) {
        if (/[A-Za-z]/.test(ch)) {
          const letter = ch.toUpperCase();
          const pts = dataset.alphabets[letter] || null;
          items.push({
            token: letter,
            label: letter,
            group: rawWord.toUpperCase(),
            kind: "alphabet",
            found: pts !== null,
            frames: pts ? [pts] : [],
          });
        }
      }
    } else {
      const token = rawWord.toUpperCase();
      if (token.length === 1) {
        const pts = dataset.alphabets[token] || null;
        items.push({
          token,
          label: token,
          group: null,
          kind: "alphabet",
          found: pts !== null,
          frames: pts ? [pts] : [],
        });
      } else {
        const seq = dataset.words[token] || null;
        items.push({
          token,
          label: token,
          group: null,
          kind: "word",
          found: seq !== null,
          frames: seq || [],
        });
      }
    }
  }
  return items;
}

function playGlossMessage(english, gloss) {
  if (!gloss) return;
  glossBanner.hidden = false;
  englishText.textContent = english;
  glossText.textContent = gloss;
  const items = buildItemsFromGloss(gloss);
  renderer.loadSequence(items);
}

function renderChat() {
  if (chatHistory.length === 0) {
    chatFeed.innerHTML = `<div class="chat-empty">No messages yet.<br/>Open <strong>/normal</strong> in another window and send a message!</div>`;
    return;
  }

  chatFeed.innerHTML = "";
  for (const m of chatHistory) {
    const el = document.createElement("div");
    el.className = `msg from-${m.sender}`;
    el.innerHTML = `
      <div class="msg-meta">
        <span>${m.sender === "normal" ? "🗣️ Normal User" : "🤟 You (Disabled User)"}</span>
        <span>${escapeHtml(m.timestamp)}</span>
      </div>
      <div class="msg-text">${escapeHtml(m.text)}</div>
      ${m.gloss ? `<div class="msg-gloss">ISL Gloss: ${escapeHtml(m.gloss)}</div>` : ""}
    `;
    if (m.sender === "normal" && m.gloss) {
      const actions = document.createElement("div");
      actions.className = "msg-actions";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn small";
      btn.textContent = "▶ Replay Sign";
      btn.addEventListener("click", () => playGlossMessage(m.text, m.gloss));
      actions.appendChild(btn);
      el.appendChild(actions);
    }
    chatFeed.appendChild(el);
  }
  chatFeed.scrollTop = chatFeed.scrollHeight;
}

function applyReset(seq) {
  localClearedSeq = seq;
  chatHistory = [];
  seenIds.clear();
  lastMsgId = 0;
  lastRenderedNormalId = 0;
  glossBanner.hidden = true;
  renderer.loadSequence([]);
  renderChat();
}

function ingestMessages(incoming, isInitialBatch = false) {
  let added = false;
  let newestNormal = null;

  for (const m of incoming) {
    if (!m || seenIds.has(m.id)) continue;
    seenIds.add(m.id);
    chatHistory.push(m);
    if (m.id > lastMsgId) lastMsgId = m.id;
    added = true;
    if (m.sender === "normal" && m.gloss && m.id > lastRenderedNormalId) {
      newestNormal = m;
    }
  }

  if (added) renderChat();

  // Play newest unseen Normal User message once dataset is ready
  if (newestNormal && datasetLoaded) {
    lastRenderedNormalId = newestNormal.id;
    playGlossMessage(newestNormal.text, newestNormal.gloss);
  } else if (isInitialBatch && datasetLoaded && lastRenderedNormalId === 0) {
    for (let i = chatHistory.length - 1; i >= 0; i--) {
      const m = chatHistory[i];
      if (m.sender === "normal" && m.gloss) {
        lastRenderedNormalId = m.id;
        playGlossMessage(m.text, m.gloss);
        break;
      }
    }
  }
}

// ================= SEND REPLY TO NORMAL USER =================
replyForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = replyInput.value.trim();
  if (!text) return;
  replyInput.value = "";
  const res = await fetch("/api/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sender: "disabled", text }),
  });
  if (res.ok) {
    const data = await res.json();
    if (data.message) ingestMessages([data.message]);
  }
});

clearBtn.addEventListener("click", async () => {
  const res = await fetch("/api/messages", { method: "DELETE" });
  if (res.ok) {
    const data = await res.json();
    applyReset(data.clearedSeq || localClearedSeq + 1);
  }
});

// ================= DICTIONARY MODAL =================
dictBtn.addEventListener("click", () => {
  dictModal.hidden = false;
  const words = Object.keys(dataset.words).sort();
  const alphas = Object.keys(dataset.alphabets).sort();
  dictStats.textContent = `${words.length} animated words · ${alphas.length} static alphabets`;

  dictWords.innerHTML = "";
  for (const w of words) {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = w;
    pill.addEventListener("click", () => {
      dictModal.hidden = true;
      playGlossMessage(`Dictionary preview: ${w}`, w);
    });
    dictWords.appendChild(pill);
  }

  dictAlphabets.innerHTML = "";
  for (const a of alphas) {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = a;
    pill.addEventListener("click", () => {
      dictModal.hidden = true;
      playGlossMessage(`Alphabet preview: ${a}`, `[${a}]`);
    });
    dictAlphabets.appendChild(pill);
  }
});
dictCloseBtn.addEventListener("click", () => { dictModal.hidden = true; });
dictModal.addEventListener("click", (e) => {
  if (e.target === dictModal) dictModal.hidden = true;
});

// ================= STARTUP: LOAD DATASET + SSE + FALLBACK POLL =================
async function boot() {
  renderChat();

  try {
    const dsRes = await fetch("/api/dataset");
    if (dsRes.ok) {
      dataset = await dsRes.json();
      datasetLoaded = true;
    }
  } catch (err) {
    console.error("Failed to load dataset:", err);
  }

  // If messages arrived before dataset finished loading, play latest normal message now
  for (let i = chatHistory.length - 1; i >= 0; i--) {
    const m = chatHistory[i];
    if (m.sender === "normal" && m.gloss && m.id > lastRenderedNormalId) {
      lastRenderedNormalId = m.id;
      playGlossMessage(m.text, m.gloss);
      break;
    }
  }

  // Real-time SSE stream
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
    ingestMessages(payload.messages || [], true);
  });
  es.addEventListener("message", (ev) => {
    const { message } = JSON.parse(ev.data);
    if (message) ingestMessages([message]);
  });
  es.addEventListener("cleared", (ev) => {
    const payload = JSON.parse(ev.data || "{}");
    applyReset(payload.clearedSeq || localClearedSeq + 1);
  });

  // 1.5s backup sync check so no message can ever be missed across windows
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
          ingestMessages(fd.messages || [], true);
        }
        return;
      }
      if (data.messages && data.messages.length > 0) {
        ingestMessages(data.messages);
      }
    } catch (_) {}
  }, 1500);
}

boot();
