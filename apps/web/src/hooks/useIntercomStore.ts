import { useCallback, useEffect, useRef, useState } from "react";
import { kernUrl, kernWsUrl } from "../lib/kern";
import type { CoreState, EventItem, MediaStatus, ServerMessage } from "@broadcast/shared";

export type AudioChunkPayload = Extract<ServerMessage, { type: "audio_chunk" }>["payload"];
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
  const [events, setEvents] = useState<EventItem[]>([]);
  const [connected, setConnected] = useState(false);
  // Counts sockets: whatever was registered on the previous one is gone on
  // the server and has to be sent again.
  const [connection, setConnection] = useState(0);
  const [mediaStatus, setMediaStatus] = useState<MediaStatus | null>(null);
  const mediaHandlerRef = useRef<((m: MediaMessage) => void) | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const audioChunkHandlerRef = useRef<((p: AudioChunkPayload) => void) | null>(null);

  const sendWs = useCallback((message: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }, []);

  const setAudioChunkHandler = useCallback(
    (fn: ((p: AudioChunkPayload) => void) | null) => {
      audioChunkHandlerRef.current = fn;
    },
    [],
  );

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
    // Reconnect mit Backoff (#40): 1 s, 2 s, 4 s … hoechstens 30 s statt
    // Dauerfeuer alle 3 s, solange der Kern fehlt. Beim Abbau der Komponente
    // keinen neuen Versuch mehr planen.
    let attempt = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      if (stopped) return;
      const ws = new WebSocket(kernWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setConnected(true);
        setConnection((n) => n + 1);
      };
      ws.onclose = () => {
        setConnected(false);
        if (stopped) return;
        const delay = Math.min(30000, 1000 * 2 ** attempt);
        attempt += 1;
        timer = setTimeout(connect, delay);
      };
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data) as ServerMessage;
        if (msg.type === "state") {
          setState(msg.payload as CoreState);
        }
        if (msg.type === "event") {
          const event = msg.payload as EventItem;
          setEvents((prev) => [event, ...prev].slice(0, 300));
        }
        if (msg.type === "audio_chunk") {
          audioChunkHandlerRef.current?.(msg.payload);
        }
        if (msg.type === "media_status") {
          setMediaStatus(msg.payload);
        }
        if (msg.type === "media_response" || msg.type === "media_producer" || msg.type === "media_producer_closed") {
          mediaHandlerRef.current?.(msg);
        }
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      wsRef.current?.close();
    };
  }, []);

  return { state, setState, events, connected, connection, mediaStatus, sendWs, api, setAudioChunkHandler, setMediaHandler };
}
