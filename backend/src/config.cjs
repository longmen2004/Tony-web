const net = require("node:net");
const path = require('node:path');
const os = require('node:os');
const { AppError } = require("./domain/errors.cjs");

function loadConfig(env = process.env) {
  function boolean(name, fallback = false) {
    if (env[name] === undefined || env[name] === "") return fallback;
    if (env[name] === "true" || env[name] === "1") return true;
    if (env[name] === "false" || env[name] === "0") return false;
    throw new Error(name + " must be true, false, 1 or 0");
  }
  function integer(name, fallback, min, max) {
    if (env[name] === undefined || env[name] === "") return fallback;
    const value = Number(env[name]);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(name + " must be an integer from " + min + " to " + max);
    }
    return value;
  }
  const broadcastAddresses = (env.DISCOVERY_BROADCAST_ADDRESSES || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  const interfaceAddress = env.DISCOVERY_INTERFACE_ADDRESS || "";
  for (const ip of [...broadcastAddresses, ...(interfaceAddress ? [interfaceAddress] : [])]) {
    if (net.isIPv4(ip) === false) throw new AppError("INVALID_CONFIG", "Discovery addresses must be IPv4 addresses");
  }
  const frontendOrigin = env.FRONTEND_ORIGIN || "";
  if (frontendOrigin) {
    const url = new URL(frontendOrigin);
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== frontendOrigin) {
      throw new Error("FRONTEND_ORIGIN must be an exact http or https origin");
    }
  }
  const v2Enabled = boolean("V2_ENABLED", false);
  const v2ApiToken = env.V2_API_TOKEN || "";
  if (v2Enabled && v2ApiToken.length < 32) {
    throw new Error("V2_API_TOKEN must contain at least 32 characters when V2_ENABLED=true");
  }
  // Phase 3 browser sessions (V2 HTTP only). Dark unless explicitly enabled;
  // when disabled the secret, origins and dev flag are not read at all.
  const v2BrowserSessionsEnabled = boolean('V2_BROWSER_SESSIONS_ENABLED', false);
  const v2BrowserLoginSecret = v2BrowserSessionsEnabled ? (env.V2_BROWSER_LOGIN_SECRET || '') : '';
  const v2BrowserOrigins = v2BrowserSessionsEnabled
    ? (env.V2_BROWSER_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)
    : [];
  const v2SessionInsecureLocalhostDev = v2BrowserSessionsEnabled && boolean('V2_SESSION_INSECURE_LOCALHOST_DEV', false);
  const v2SessionTtlMs = integer('V2_SESSION_TTL_MS', 28800000, 300000, 86400000);
  const v2SessionIdleMs = integer('V2_SESSION_IDLE_MS', 1800000, 60000, 86400000);
  if (v2BrowserSessionsEnabled) {
    if (!v2Enabled) throw new Error('V2_BROWSER_SESSIONS_ENABLED=true requires V2_ENABLED=true');
    if (v2BrowserLoginSecret.length < 24 || v2BrowserLoginSecret.length > 1024) {
      throw new Error('V2_BROWSER_LOGIN_SECRET must contain 24 to 1024 characters when browser sessions are enabled');
    }
    if (v2BrowserLoginSecret === v2ApiToken) throw new Error('V2_BROWSER_LOGIN_SECRET must differ from V2_API_TOKEN');
    if (!v2BrowserOrigins.length) throw new Error('V2_BROWSER_ORIGINS must list at least one exact browser origin');
    if (v2SessionIdleMs > v2SessionTtlMs) throw new Error('V2_SESSION_IDLE_MS must not exceed V2_SESSION_TTL_MS');
    const loopbackHosts = ['localhost', '127.0.0.1', '[::1]'];
    for (const origin of v2BrowserOrigins) {
      let url;
      try { url = new URL(origin); } catch { throw new Error('V2_BROWSER_ORIGINS entries must be exact http or https origins'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
        throw new Error('V2_BROWSER_ORIGINS entries must be exact http or https origins');
      }
      if (v2SessionInsecureLocalhostDev) {
        if (!loopbackHosts.includes(url.hostname)) throw new Error('V2_SESSION_INSECURE_LOCALHOST_DEV allows only localhost origins');
      } else if (url.protocol !== 'https:') {
        throw new Error('V2_BROWSER_ORIGINS must use https (Secure cookies); use V2_SESSION_INSECURE_LOCALHOST_DEV only for local development');
      }
    }
    if (v2SessionInsecureLocalhostDev) {
      if (env.NODE_ENV === 'production') throw new Error('V2_SESSION_INSECURE_LOCALHOST_DEV is not allowed when NODE_ENV=production');
      if (!['127.0.0.1', '::1', 'localhost'].includes(env.HOST || '127.0.0.1')) {
        throw new Error('V2_SESSION_INSECURE_LOCALHOST_DEV requires HOST to be a loopback address');
      }
    }
  }
  // Localhost-only automatic browser session (POST /api/v2/auth/auto-session).
  // Off by default. Each rule below is checked on its own so the startup error
  // says exactly which one is missing. It never changes what the session is:
  // the same HttpOnly SameSite=Strict cookie that a manual login would issue.
  const v2BrowserAutoLocalhost = boolean('V2_BROWSER_AUTO_LOCALHOST', false);
  if (v2BrowserAutoLocalhost) {
    const why = 'V2_BROWSER_AUTO_LOCALHOST=true requires ';
    if (!v2Enabled) throw new Error(why + 'V2_ENABLED=true');
    if (!v2BrowserSessionsEnabled) throw new Error(why + 'V2_BROWSER_SESSIONS_ENABLED=true');
    if (!['127.0.0.1', '::1', 'localhost'].includes(env.HOST || '127.0.0.1')) throw new Error(why + 'HOST to be a loopback address');
    if (!v2SessionInsecureLocalhostDev) throw new Error(why + 'V2_SESSION_INSECURE_LOCALHOST_DEV=true');
    if (env.NODE_ENV === 'production') throw new Error('V2_BROWSER_AUTO_LOCALHOST is not allowed when NODE_ENV=production');
    // Already enforced by the insecure localhost option above; repeated here
    // so this rule does not silently depend on that one.
    if (v2BrowserOrigins.some(origin => !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))) {
      throw new Error(why + 'every V2_BROWSER_ORIGINS entry to be localhost, 127.0.0.1 or [::1]');
    }
  }
  // Durable V2 command/idempotency store. ":memory:" is for tests only: it loses
  // command state and idempotency on restart.
  const v2DatabasePath = env.V2_DB_PATH === ':memory:'
    ? ':memory:'
    : path.resolve(env.V2_DB_PATH || path.join(__dirname, '..', 'data', 'v2-commands.sqlite'));
  return {
    sshKeyPath: env.ROBOT_SSH_KEY || path.join(os.homedir(), '.ssh', 'codex_hiwonder_ed25519'),
    sshUser: 'pi',
    sshRobotAddress: env.ROBOT_SSH_ADDRESS || '192.168.0.205',
    host: env.HOST || "127.0.0.1",
    port: integer("PORT", 3000, 0, 65535),
    robotApiPort: integer("ROBOT_API_PORT", 9030, 1, 65535),
    // Robot camera server (MJPEG /?action=stream). Mode 2 Find ball reads one /?action=snapshot.
    cameraStreamPort: integer("CAMERA_STREAM_PORT", 8080, 1, 65535),
    snapshotTimeoutMs: integer("SNAPSHOT_TIMEOUT_MS", 4000, 500, 30000),
    // Optional file: one JSON line per held-key start/renew/stop (live walking investigation).
    movementTracePath: env.MOVEMENT_TRACE || "",
    rpcTimeoutMs: integer("RPC_TIMEOUT_MS", 5000, 100, 120000),
    discoveryPort: integer("DISCOVERY_PORT", 9027, 1, 65535),
    discoveryTimeoutMs: integer("DISCOVERY_TIMEOUT_MS", 3000, 100, 30000),
    // Find by address: time limit for the GetRobotIdentity call made when UDP gets no reply.
    identityProbeTimeoutMs: integer("IDENTITY_PROBE_TIMEOUT_MS", 2000, 100, 30000),
    broadcastAddresses,
    interfaceAddress,
    scanIntervalMs: integer("SCAN_INTERVAL_MS", 10000, 0, 3600000),
    robotTtlMs: integer("ROBOT_TTL_MS", 30000, 1000, 3600000),
    frontendOrigin,
    v2Enabled,
    v2ApiToken,
    v2DatabasePath,
    v2DbBusyTimeoutMs: integer('V2_DB_BUSY_TIMEOUT_MS', 5000, 0, 60000),
    // V2 WebSocket event stream (/api/v2/robots/{robotId}/events). All bounded.
    v2EventReplayLimit: integer('V2_EVENT_REPLAY_LIMIT', 500, 0, 10000),
    v2EventMaxClients: integer('V2_EVENT_MAX_CLIENTS', 16, 1, 256),
    v2EventClientQueueBytes: integer('V2_EVENT_CLIENT_QUEUE_BYTES', 262144, 4096, 16777216),
    v2EventClientQueueMessages: integer('V2_EVENT_CLIENT_QUEUE_MESSAGES', 256, 8, 10000),
    // How long a client may stay over its queue bound, or go without completing
    // any pending send, before it is closed 1013 slow_consumer.
    v2EventClientDrainMs: integer('V2_EVENT_CLIENT_DRAIN_MS', 2000, 50, 60000),
    v2EventPingIntervalMs: integer('V2_EVENT_PING_INTERVAL_MS', 15000, 50, 120000),
    v2EventPresencePollMs: integer('V2_EVENT_PRESENCE_POLL_MS', 1000, 50, 60000),
    v2BrowserSessionsEnabled,
    v2BrowserLoginSecret,
    v2BrowserOrigins,
    v2SessionInsecureLocalhostDev,
    v2BrowserAutoLocalhost,
    v2SessionTtlMs,
    v2SessionIdleMs,
    v2SessionMax: integer('V2_SESSION_MAX', 16, 1, 256),
    v2LoginMaxAttempts: integer('V2_LOGIN_MAX_ATTEMPTS', 5, 1, 100),
    v2LoginGlobalMaxAttempts: integer('V2_LOGIN_GLOBAL_MAX_ATTEMPTS', 50, 1, 10000),
    v2LoginWindowMs: integer('V2_LOGIN_WINDOW_MS', 900000, 1000, 86400000),
    v2LoginTrackedClients: integer('V2_LOGIN_TRACKED_CLIENTS', 1024, 1, 65536),
    maxBodyBytes: 16384
  };
}

module.exports = { loadConfig };
