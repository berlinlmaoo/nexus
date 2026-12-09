import { io, type Socket } from "socket.io-client";

// Singleton Socket.IO connection to the NEXUS backend (proxied to :3020 in dev).
// Mirrors the backend contract: hit /api/realtime-init to boot the server, then
// connect on path "/api/socket". Rooms are joined via the "join-room" event.

let socket: Socket | null = null;
let initPromise: Promise<void> | null = null;

/**
 * Ask the backend to start its Socket.IO server (it does so lazily, on this route).
 *
 * The route is /api/realtime-init, NOT /api/socket-init: Engine.IO is mounted at "/api/socket" and
 * matches by prefix, so it swallowed "/api/socket-init" and answered 400 "Transport unknown" from the
 * second call on (pages/api/realtime-init.ts). Best-effort: the io() client retries on its own.
 */
function bootServer(): Promise<void> {
  return fetch("/api/realtime-init", { credentials: "include" })
    .then(() => undefined)
    .catch(() => undefined);
}

function ensureServer() {
  if (!initPromise) initPromise = bootServer();
  return initPromise;
}

export async function getSocket(): Promise<Socket> {
  await ensureServer();
  if (!socket) {
    socket = io({
      path: "/api/socket",
      transports: ["polling", "websocket"],
      upgrade: true,
    });
    // A tab left open across a deploy reconnects to a fresh server process whose Socket.IO server has
    // not been started yet: boot it again before every attempt, as the iOS app does.
    socket.io.on("reconnect_attempt", () => {
      void bootServer();
    });
    retryTransientRefusals(socket);
  }
  return socket;
}

/**
 * The server's handshake refuses for good only a session it will not accept ("Invalid session",
 * "Authentication required"); "Authentication failed" means it could not check right now (pages/api/socket.ts).
 * socket.io-client never retries a refusal on its own, so that one is retried here with backoff, the way
 * the iOS app does (SIOConnectRefusal).
 */
const SESSION_REFUSALS = new Set(["Invalid session", "Authentication required"]);
function retryTransientRefusals(s: Socket) {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  s.on("connect", () => {
    attempt = 0;
  });
  s.on("connect_error", (error: Error) => {
    if (s.active || SESSION_REFUSALS.has(error?.message) || timer) return;
    const delay = Math.min(30_000, 1_000 * 2 ** attempt) * (0.5 + Math.random() / 2);
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      if (socket === s && !s.connected && !s.active) {
        void bootServer();
        s.connect();
      }
    }, delay);
  });
}

/**
 * Connect again now, with the cookie the browser holds now. After a password change the server issues a
 * new session and closes this tab's socket (it carried the old one); its own reconnect can race the new
 * cookie and be refused. Does nothing while connected or while the client is already reconnecting itself.
 */
export function reconnectSocket() {
  if (socket && !socket.connected && !socket.active) socket.connect();
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
  initPromise = null;
}
