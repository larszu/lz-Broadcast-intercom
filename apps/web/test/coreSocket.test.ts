import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { WebSocketServer } from "ws";
import { CORE_LIVENESS_TIMEOUT_MS } from "@broadcast/shared";
import { startCoreSocket } from "../src/lib/coreSocket";

type Timer = ReturnType<typeof setTimeout>;
function fakeClock() {
  let now = 0;
  let id = 0;
  const tasks = new Map<number, { fn: () => void; at: number; repeat: number }>();
  const add = (fn: () => void, ms: number, repeat: number) => {
    tasks.set(++id, { fn, at: now + ms, repeat });
    return id as unknown as Timer;
  };
  return {
    now: () => now,
    after: (fn: () => void, ms: number) => add(fn, ms, 0),
    every: (fn: () => void, ms: number) => add(fn, ms, ms),
    clear: (timer: Timer | undefined) => tasks.delete(timer as unknown as number),
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...tasks.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [key, task] = due;
        now = task.at;
        if (task.repeat) task.at += task.repeat;
        else tasks.delete(key);
        task.fn();
      }
      now = end;
    },
    pending: () => tasks.size,
  };
}
class SilentSocket {
  readyState = 0;
  onopen: WebSocket["onopen"] = null;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  closeCalls = 0;
  sent: string[] = [];
  open() { this.readyState = 1; this.onopen?.call(this as unknown as WebSocket, new Event("open")); }
  receive(type: string) { this.onmessage?.call(this as unknown as WebSocket, new MessageEvent("message", { data: JSON.stringify({ type, payload: null }) })); }
  send(data: string) { this.sent.push(data); }
  // Deliberately keep OPEN: a dead Wi-Fi link may never finish the handshake.
  close() { this.closeCalls++; }
}

test("idle listening station retires the silent socket without waiting for close and reconnects once", () => {
  const clock = fakeClock();
  const sockets: SilentSocket[] = [];
  let opened = 0, disconnected = 0, data = 0;
  const link = startCoreSocket({
    create: () => { const ws = new SilentSocket(); sockets.push(ws); return ws; },
    opened: () => { opened++; }, disconnected: () => { disconnected++; }, message: () => { data++; },
  }, clock);
  try {
    const first = sockets[0]; first.open(); first.receive("liveness");
    const lateClose = first.onclose!;
    clock.advance(CORE_LIVENESS_TIMEOUT_MS - 1);
    assert.equal(disconnected, 0);
    clock.advance(1);
    assert.equal(disconnected, 1);
    assert.equal(first.closeCalls, 1);
    link.send({ type: "register_device" });
    assert.equal(first.sent.length, 0);
    clock.advance(1000);
    assert.equal(sockets.length, 2);
    sockets[1].open(); sockets[1].receive("liveness");
    link.send({ type: "register_device" });
    assert.equal(sockets[1].sent.length, 1);
    lateClose.call(first as unknown as WebSocket, new Event("close") as CloseEvent);
    assert.equal(disconnected, 1, "old socket's delayed close must not retire the replacement");
    assert.equal(opened, 2);
    for (let i = 0; i < 6; i++) { clock.advance(10_000); sockets[1].receive("state"); }
    assert.equal(disconnected, 1, "other real traffic is also a sign of life");
    assert.equal(data, 6, "heartbeat does not reach application message handlers");
  } finally { link.stop(); }
  assert.equal(clock.pending(), 0);
});

test("an older core without the advertised heartbeat retains existing idle behavior", () => {
  const clock = fakeClock(); const socket = new SilentSocket(); let disconnected = 0;
  const link = startCoreSocket({ create: () => socket, opened: () => {}, disconnected: () => { disconnected++; }, message: () => {} }, clock);
  try {
    socket.open(); socket.receive("state"); clock.advance(120_000);
    assert.equal(disconnected, 0);
    socket.onclose?.call(socket as unknown as WebSocket, new Event("close") as CloseEvent);
    assert.equal(disconnected, 1);
  } finally { link.stop(); }
});

test("a handshake that does not open is retried and stopping cancels the retry", () => {
  const clock = fakeClock(); const sockets: SilentSocket[] = []; let disconnected = 0;
  const link = startCoreSocket({ create: () => { const socket = new SilentSocket(); sockets.push(socket); return socket; }, opened: () => {}, disconnected: () => { disconnected++; }, message: () => {} }, clock);
  clock.advance(CORE_LIVENESS_TIMEOUT_MS);
  assert.equal(disconnected, 1); assert.equal(sockets.length, 1);
  link.stop(); clock.advance(100_000);
  assert.equal(sockets.length, 1); assert.equal(clock.pending(), 0);
});

test("real local WebSocket connection can become silent while remaining open and recover on a new socket", async () => {
  const clock = fakeClock();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  let connections = 0;
  server.on("connection", (ws) => { connections++; ws.send(JSON.stringify({ type: "liveness", payload: null })); });
  const address = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let opened = 0, disconnected = 0;
  const endpoints: WebSocket[] = [];
  const link = startCoreSocket({
    create: () => { const socket = new WebSocket(address); endpoints.push(socket); return socket; },
    opened: () => { opened++; }, disconnected: () => { disconnected++; }, message: () => {},
  }, clock);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("first real heartbeat not received")), 4000);
      endpoints[0].addEventListener("message", () => { clearTimeout(timeout); resolve(); }, { once: true });
    });
    assert.equal(endpoints[0].readyState, WebSocket.OPEN);
    clock.advance(CORE_LIVENESS_TIMEOUT_MS);
    assert.equal(disconnected, 1);
    clock.advance(1000);
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("replacement real heartbeat not received")), 4000);
      endpoints[1].addEventListener("message", () => { clearTimeout(timeout); resolve(); }, { once: true });
    });
    assert.equal(opened, 2); assert.equal(connections, 2);
  } finally { link.stop(); for (const ws of server.clients) ws.terminate(); server.close(); }
});
