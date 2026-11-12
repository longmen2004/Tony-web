"use strict";

// Phase 3 browser-session smoke test against a running gateway and one online
// robot. Credentials come only from the process environment. The only robot
// mutation is one idempotent global Stop with finish_behavior=hold.
const { randomUUID } = require("node:crypto");
const WebSocket = require("ws");

const origin = process.env.PHASE3_ORIGIN;
const loginSecret = process.env.PHASE3_LOGIN_SECRET;
const robotId = process.env.PHASE3_ROBOT_ID;
if (!origin || !loginSecret || !/^[A-Za-z0-9_-]{1,128}$/.test(robotId || "")) {
  throw new Error("Set PHASE3_ORIGIN, PHASE3_LOGIN_SECRET and PHASE3_ROBOT_ID");
}

function cookieFrom(response) {
  const raw = response.headers.getSetCookie?.()[0] || response.headers.get("set-cookie") || "";
  const cookie = raw.split(";", 1)[0];
  if (!cookie.includes("=")) throw new Error("Login did not set the session cookie");
  return cookie;
}

async function jsonRequest(path, { method = "GET", cookie, csrf, idempotencyKey, body } = {}) {
  const headers = { Accept: "application/json, application/problem+json", Origin: origin };
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers["X-CSRF-Token"] = csrf;
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(origin + path, {
    method, headers, redirect: "error", cache: "no-store",
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { throw new Error(`${method} ${path} returned non-JSON ${response.status}`); }
  }
  return { response, data };
}

function openStream(cookie, since) {
  const http = new URL(origin);
  const url = new URL(`/api/v2/robots/${encodeURIComponent(robotId)}/events`, origin);
  url.protocol = http.protocol === "https:" ? "wss:" : "ws:";
  if (Number.isSafeInteger(since)) url.searchParams.set("since", String(since));
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers: { Cookie: cookie, Origin: origin } });
    const timer = setTimeout(() => { socket.terminate(); reject(new Error("WebSocket snapshot timed out")); }, 5000);
    socket.once("error", reject);
    socket.once("message", raw => {
      clearTimeout(timer);
      let message;
      try { message = JSON.parse(String(raw)); } catch { socket.terminate(); return reject(new Error("WebSocket sent invalid JSON")); }
      if (!Number.isSafeInteger(message.sequence)) { socket.terminate(); return reject(new Error("WebSocket message has no sequence")); }
      resolve({ socket, message });
    });
  });
}

function closed(socket) {
  return new Promise(resolve => socket.once("close", (code, reason) => resolve({ code, reason: String(reason) })));
}

async function main() {
  const login = await jsonRequest("/api/v2/auth/login", { method: "POST", body: { password: loginSecret } });
  if (login.response.status !== 200 || login.data?.data?.authenticated !== true) throw new Error(`Login failed: ${login.response.status}`);
  const cookie = cookieFrom(login.response);
  const csrf = login.data.data.csrf_token;

  const recovered = await jsonRequest("/api/v2/auth/session", { cookie });
  if (recovered.response.status !== 200 || recovered.data?.data?.authenticated !== true) throw new Error("Session recovery failed");

  const first = await openStream(cookie);
  first.socket.close(1000, "reconnect-check");
  await closed(first.socket);
  const second = await openStream(cookie, first.message.sequence);

  const idempotencyKey = randomUUID();
  const stop = await jsonRequest(`/api/v2/robots/${encodeURIComponent(robotId)}/stop`, {
    method: "POST", cookie, csrf, idempotencyKey, body: { finish_behavior: "hold" }
  });
  if (stop.response.status !== 202 || !stop.data?.data?.id) throw new Error(`Stop was not accepted: ${stop.response.status}`);
  const commandId = stop.data.data.id;
  let command;
  for (let attempt = 0; attempt < 50; attempt++) {
    const read = await jsonRequest(`/api/v2/robots/${encodeURIComponent(robotId)}/commands/${encodeURIComponent(commandId)}`, { cookie });
    if (read.response.status !== 200) throw new Error(`Command read failed: ${read.response.status}`);
    command = read.data?.data;
    if (!['accepted', 'running'].includes(command?.state)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (command?.state !== "succeeded") throw new Error(`Stop finished as ${command?.state || "unknown"}`);

  const closing = closed(second.socket);
  const logout = await jsonRequest("/api/v2/auth/logout", { method: "POST", cookie, csrf });
  if (logout.response.status !== 204) throw new Error(`Logout failed: ${logout.response.status}`);
  const socketClose = await closing;
  if (socketClose.code !== 1008) throw new Error(`Logout closed WebSocket with ${socketClose.code}, expected 1008`);

  const ended = await jsonRequest("/api/v2/auth/session", { cookie });
  if (ended.response.status !== 401) throw new Error(`Revoked session returned ${ended.response.status}`);
  const health = await fetch(origin + "/api/health", { cache: "no-store" });
  if (health.status !== 200) throw new Error(`V1 health returned ${health.status}`);

  console.log(JSON.stringify({
    login: 200,
    recovery: 200,
    websocket_snapshot: first.message.type,
    websocket_reconnect: second.message.type,
    stop: command.state,
    logout: 204,
    websocket_logout_close: socketClose.code,
    revoked_session: 401,
    v1_health: 200
  }, null, 2));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
