import { CORE_LIVENESS_MS, CORE_LIVENESS_TIMEOUT_MS, type ServerMessage } from "@broadcast/shared";

/** A retired half-open socket must not block a new socket's handshake or events. */
type CoreSocket = Pick<WebSocket, "readyState" | "send" | "close" | "onopen" | "onclose" | "onmessage" | "onerror">;
type Timer = ReturnType<typeof setTimeout>;
const OPEN = 1;
const CONNECTING = 0;

interface Clock {
  now(): number;
  after(fn: () => void, ms: number): Timer;
  every(fn: () => void, ms: number): Timer;
  clear(timer: Timer | undefined): void;
}
const defaultClock: Clock = {
  now: () => Date.now(), after: (fn, ms) => setTimeout(fn, ms),
  every: (fn, ms) => setInterval(fn, ms), clear: (timer) => clearTimeout(timer),
};

export function startCoreSocket(options: {
  create(): CoreSocket;
  opened(): void;
  disconnected(): void;
  message(message: ServerMessage): void;
}, clock: Clock = defaultClock) {
  let socket: CoreSocket | undefined;
  let retry: Timer | undefined;
  let attempt = 0;
  let stopped = false;
  let advertisedLiveness = false;
  let lastMessage = 0;
  let connectingSince = 0;

  function scheduleReconnect() {
    if (stopped || retry !== undefined) return;
    const delay = Math.min(30_000, 1000 * 2 ** attempt++);
    retry = clock.after(() => { retry = undefined; connect(); }, delay);
  }
  function retire(current: CoreSocket) {
    if (socket !== current) return;
    socket = undefined;
    // Never wait for the TCP close handshake: a black-holed WebSocket may
    // report OPEN for much longer than the application heartbeat deadline.
    current.onopen = current.onclose = current.onmessage = current.onerror = null;
    try { current.close(); } catch { /* Already closed or closing. */ }
    if (!stopped) {
      options.disconnected();
      scheduleReconnect();
    }
  }
  function connect() {
    if (stopped) return;
    let next: CoreSocket;
    try { next = options.create(); } catch { scheduleReconnect(); return; }
    socket = next;
    connectingSince = clock.now();
    advertisedLiveness = false;
    lastMessage = connectingSince;
    next.onopen = () => {
      if (socket !== next || stopped) return;
      attempt = 0;
      lastMessage = clock.now();
      options.opened();
    };
    next.onclose = () => retire(next);
    next.onerror = () => retire(next);
    next.onmessage = (event) => {
      if (socket !== next || stopped) return;
      let message: ServerMessage;
      try { message = JSON.parse(event.data) as ServerMessage; } catch { return; }
      if (!message || typeof message !== "object" || typeof message.type !== "string") return;
      if (message.type === "liveness") advertisedLiveness = true;
      lastMessage = clock.now();
      if (message.type !== "liveness") options.message(message);
    };
  }
  function checkNow() {
    if (stopped || !socket) return;
    if (socket.readyState === CONNECTING && clock.now() - connectingSince >= CORE_LIVENESS_TIMEOUT_MS) retire(socket);
    else if (socket.readyState !== CONNECTING && socket.readyState !== OPEN) retire(socket);
    // Old cores did not advertise liveness. Keep their previous reconnect
    // semantics instead of repeatedly disconnecting a healthy idle station.
    else if (advertisedLiveness && clock.now() - lastMessage >= CORE_LIVENESS_TIMEOUT_MS) retire(socket);
  }
  const watch = clock.every(checkNow, CORE_LIVENESS_MS);
  connect();
  return {
    checkNow,
    send(message: unknown) {
      const current = socket;
      if (current?.readyState !== OPEN) return;
      try { current.send(JSON.stringify(message)); } catch { retire(current); }
    },
    stop() {
      stopped = true;
      clock.clear(watch);
      clock.clear(retry);
      if (socket) retire(socket);
    },
  };
}
