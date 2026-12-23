/**
 * Shared Remote Server / IP Helper for _network.
 *
 * Allows any browser window (including a local Docker container running on the
 * Professor's machine at http://localhost:3000) to connect to a remote machine's
 * IP address (e.g. "192.168.1.42") or Internet tunnel URL ("https://xxx.trycloudflare.com").
 */

"use strict";

(function () {
  const STORAGE_KEY = "isl_remote_server_base";

  function normalizeServerInput(raw, defaultPort = 3000) {
    let val = String(raw || "").trim();
    if (!val || val.toLowerCase() === "local" || val.toLowerCase() === "same") {
      return "";
    }
    // Strip trailing slashes and accidental /normal or /disabled path suffixes
    if (!/^https?:\/\//i.test(val)) {
      // Bare IPv4 / hostname without port -> append :3000 (except HTTPS tunnel domains)
      const hostPart = val.split("/")[0];
      const isHttpsTunnel = /\.(trycloudflare\.com|lhr\.life|localhost\.run|loca\.lt)$/i.test(hostPart);
      if (!hostPart.includes(":") && !isHttpsTunnel) {
        val = `http://${hostPart}:${defaultPort}`;
      } else {
        const proto = isHttpsTunnel ? "https" : "http";
        val = `${proto}://${hostPart}`;
      }
    }
    try {
      const parsed = new URL(val);
      return parsed.origin;
    } catch (_) {
      return "";
    }
  }

  function getActiveServerBase() {
    const params = new URLSearchParams(window.location.search);
    if (params.has("server")) {
      const norm = normalizeServerInput(params.get("server"));
      if (norm) sessionStorage.setItem(STORAGE_KEY, norm);
      else sessionStorage.removeItem(STORAGE_KEY);
      return norm;
    }
    return sessionStorage.getItem(STORAGE_KEY) || "";
  }

  function setActiveServerBase(rawInput) {
    const norm = normalizeServerInput(rawInput);
    if (norm) sessionStorage.setItem(STORAGE_KEY, norm);
    else sessionStorage.removeItem(STORAGE_KEY);

    const url = new URL(window.location.href);
    if (norm) url.searchParams.set("server", norm);
    else url.searchParams.delete("server");
    window.history.replaceState({}, "", url);
    return norm;
  }

  function apiUrl(pathname) {
    const base = getActiveServerBase();
    return base ? `${base}${pathname}` : pathname;
  }

  function roleHref(rolePath) {
    const base = getActiveServerBase();
    return base ? `${rolePath}?server=${encodeURIComponent(base)}` : rolePath;
  }

  async function probeServer(rawInput) {
    const norm = normalizeServerInput(rawInput);
    const target = norm ? `${norm}/api/health` : "/api/health";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(target, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.ok) throw new Error("Invalid health response");
      return { ok: true, base: norm, info: data };
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, base: norm, error: err.message || "Unreachable" };
    }
  }

  window.IslNet = {
    normalizeServerInput,
    getActiveServerBase,
    setActiveServerBase,
    apiUrl,
    roleHref,
    probeServer,
  };
})();
