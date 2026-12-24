import { useCallback, useEffect, useRef, useState } from "react";
import { kernUrl, kernWsUrl } from "../lib/kern";
import { startCoreSocket } from "../lib/coreSocket";
import type { CoreState, MediaStatus, ServerMessage } from "@broadcast/shared";

export type MediaMessage = Extract<ServerMessage, { type: "media_response" | "media_producer" | "media_producer_closed" }>;

const emptyState: CoreState = {
  activeConfig: { name: "—", updatedAt: 0 },
  users: {},
  devices: {},
  antennas: {},
  channels: {},
  groups: {},
  temporaryChannels: [],
  profiles: {},
  sessions: {},
  matrixRoutes: [],
  pluginBridge: {
    enabled: false,
    protocol: "ws",
    host: "ws://127.0.0.1:39000",
    pluginPaths: [],
    bypass: true,
  },
  events: [],
};

export function useIntercomStore() {
  const [state, setState] = useState<CoreState>(emptyState);
  const [connected, setConnected] = useState(false);
  // Counts sockets: whatever was registered on the previous one is gone on
  // the server and has to be sent again.
  const [connection, setConnection] = useState(0);
  const [mediaStatus, setMediaStatus] = useState<MediaStatus | null>(null);
  const mediaHandlerRef = useRef<((m: MediaMessage) => void) | null>(null);
  const socketRef = useRef<ReturnType<typeof startCoreSocket> | null>(null);

  const sendWs = useCallback((message: unknown) => {
    socketRef.current?.send(message);
  }, []);

  const setMediaHandler = useCallback((fn: ((m: MediaMessage) => void) | null) => {
    mediaHandlerRef.current = fn;
  }, []);

  async function api<T = unknown>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    endpoint: string,
    body?: unknown
  ): Promise<T> {
    const res = await fetch(kernUrl(endpoint), {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    // The admin session is over (or was never there): back to the door.
    if (res.status === 401) window.dispatchEvent(new Event("lzi-admin-session-ended"));
    return (await res.json()) as T;
  }

  useEffect(() => {
    const socket = startCoreSocket({
      create: () => new WebSocket(kernWsUrl()),
      opened: () => {
        setConnected(true);
        setConnection((n) => n + 1);
      },
      disconnected: () => {
        setConnected(false);
        // Stop stale WebRTC signalling/receive transports immediately rather
        // than waiting for the replacement socket to complete the handshake.
        setMediaStatus(null);
      },
      message: (msg) => {
        if (msg.type === "state") setState(msg.payload as CoreState);
        if (msg.type === "media_status") setMediaStatus(msg.payload);
        if (msg.type === "media_response" || msg.type === "media_producer" || msg.type === "media_producer_closed") {
          mediaHandlerRef.current?.(msg);
        }
      },
    });
    socketRef.current = socket;
    // A mobile background timer can sleep until the page becomes visible.
    // Check the actual elapsed time at resume instead of resetting it.
    const resume = () => { if (!document.hidden) socket.checkNow(); };
    window.addEventListener("online", socket.checkNow);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("online", socket.checkNow);
      document.removeEventListener("visibilitychange", resume);
      socketRef.current = null;
      socket.stop();
    };
  }, []);

  return { state, setState, connected, connection, mediaStatus, sendWs, api, setMediaHandler };
}
