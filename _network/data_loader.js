/**
 * Parsers for alphabets.data and words.data matching connection/renderer.cpp.
 */

"use strict";

const fs = require("fs");
const path = require("path");

function resolveDataDir() {
  const candidates = [
    path.join(__dirname, "data"),
    path.join(__dirname, "..", "connection"),
    __dirname,
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "alphabets.data")) &&
      fs.existsSync(path.join(dir, "words.data"))
    ) {
      return dir;
    }
  }
  throw new Error("Could not locate alphabets.data and words.data");
}

function loadAlphabets(filepath) {
  const raw = fs.readFileSync(filepath, "utf8");
  const alphabets = {};
  let currentLetter = "";

  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.split("//")[0];
    line = line.replace(/[{},]/g, " ");
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (/^[A-Za-z]$/.test(tok)) {
        currentLetter = tok.toUpperCase();
        if (!alphabets[currentLetter]) alphabets[currentLetter] = [];
        i += 1;
      } else if (i + 1 < tokens.length) {
        const x = Number(tok);
        const y = Number(tokens[i + 1]);
        if (!Number.isNaN(x) && !Number.isNaN(y) && currentLetter) {
          alphabets[currentLetter].push([x, y]);
          i += 2;
          continue;
        }
        i += 1;
      } else {
        i += 1;
      }
    }
  }

  const cleaned = {};
  for (const [letter, pts] of Object.entries(alphabets)) {
    if (pts.length >= 21) cleaned[letter] = pts.slice(0, 42);
  }
  return cleaned;
}

function loadWords(filepath) {
  const raw = fs.readFileSync(filepath, "utf8");
  const words = {};
  let currentWord = "";
  let currentFrame = -1;

  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine;
    const commentIdx = line.indexOf("//");
    if (commentIdx !== -1) {
      const comment = line.slice(commentIdx + 2);
      const frameMatch = comment.match(/Frame\s+(\d+)/);
      if (frameMatch) currentFrame = parseInt(frameMatch[1], 10);
      line = line.slice(0, commentIdx);
    }

    line = line.replace(/[{},]/g, " ");
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (/^[A-Za-z]/.test(tok)) {
        if (tok !== "std" && tok !== "vector" && !tok.includes("SEQ")) {
          currentWord = tok.toUpperCase();
          currentFrame = -1;
          if (!words[currentWord]) words[currentWord] = [];
        }
        i += 1;
      } else if (i + 1 < tokens.length) {
        const x = Number(tok);
        const y = Number(tokens[i + 1]);
        if (!Number.isNaN(x) && !Number.isNaN(y) && currentWord && currentFrame >= 0) {
          const seq = words[currentWord];
          while (seq.length <= currentFrame) seq.push([]);
          seq[currentFrame].push([x, y]);
          i += 2;
          continue;
        }
        i += 1;
      } else {
        i += 1;
      }
    }
  }

  const cleaned = {};
  for (const [word, frames] of Object.entries(words)) {
    const valid = frames.filter((f) => f && f.length >= 21);
    if (valid.length > 0) cleaned[word] = valid;
  }
  return cleaned;
}

function buildPlaybackItems(glossText, alphabets, words) {
  const items = [];
  const tokens = String(glossText || "").trim().split(/\s+/).filter(Boolean);

  for (const rawWord of tokens) {
    if (rawWord.length >= 2 && rawWord.startsWith("[") && rawWord.endsWith("]")) {
      const inner = rawWord.slice(1, -1);
      for (const ch of inner) {
        if (/[A-Za-z]/.test(ch)) {
          const letter = ch.toUpperCase();
          const pts = alphabets[letter] || null;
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
        const pts = alphabets[token] || null;
        items.push({
          token,
          label: token,
          group: null,
          kind: "alphabet",
          found: pts !== null,
          frames: pts ? [pts] : [],
        });
      } else {
        const seq = words[token] || null;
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

module.exports = {
  resolveDataDir,
  loadAlphabets,
  loadWords,
  buildPlaybackItems,
};
