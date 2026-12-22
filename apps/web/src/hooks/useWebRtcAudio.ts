import { useEffect, useRef, useState } from "react";
import type { MediaStatus } from "@broadcast/shared";
import type { types as msc } from "mediasoup-client";
import type { MediaMessage } from "./useIntercomStore";

// Audio over WebRTC (Opus) through the core's media engine.
//
// The core decides who hears whom: it announces a talker's producer only to
// stations that may hear it and refuses everyone else. This hook does the
// browser side — one receive transport, one send transport for the microphone.
//
// The microphone track only leaves the browser while `talking` is true: the
// producer is paused locally, not just on the server.

interface Options {
  /** Changes whenever this device was registered on a new socket; null while it is not. */
  session: number | null;
  mediaStatus: MediaStatus | null;
  sendWs: (message: unknown) => void;
  setMediaHandler: (fn: ((m: MediaMessage) => void) | null) => void;
  /** The processed microphone track, or null while the microphone is off. */
  micTrack: MediaStreamTrack | null;
  talking: boolean;
  /** 0..1 for audio heard on this channel. */
  volumeFor: (channelId: string) => number;
  outputDeviceId?: string;
  /** Show the picture of a feed this station may see. Off: no video is fetched. */
  wantVideo?: boolean;
  /** A feed source also sends a picture and programme sound instead of speech. */
  videoTrack?: MediaStreamTrack | null;
  programSound?: boolean;
}

interface Heard {
  consumer: msc.Consumer;
  element: HTMLAudioElement;
  channelId: string;
}

const NO_PATH = "WebRTC";
/** How long until a failed audio connection is set up again. */
const RETRY_MS = 5000;

type Announcement = Extract<MediaMessage, { type: "media_producer" }>["payload"];

export function useWebRtcAudio(o: Options) {
  const [receiving, setReceiving] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // Why this station has no audio connection at all; it is tried again.
  const [pathError, setPathError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [videoAvailable, setVideoAvailable] = useState(false);
  const [videoStream, setVideoStream] = useState<MediaStream | null>(null);
  const syncVideoRef = useRef<(() => void) | null>(null);
  const [device, setDevice] = useState<msc.Device | null>(null);
  const requestRef = useRef<((method: string, data?: unknown) => Promise<any>) | null>(null);
  const producerRef = useRef<msc.Producer | null>(null);
  const heardRef = useRef(new Map<string, Heard>());
  const optionsRef = useRef(o);
  optionsRef.current = o;

  // A blocked port shows only here: the signalling runs over the WebSocket.
  const watchPath = (transport: msc.Transport) =>
    transport.on("connectionstatechange", (state) => {
      if (state === "failed") setPathError(NO_PATH);
      else if (state === "connected") setPathError("");
    });
  useEffect(() => {
    if (!pathError) return;
    const timer = setInterval(() => setAttempt((n) => n + 1), RETRY_MS);
    return () => clearInterval(timer);
  }, [pathError]);

  const engineOn = o.mediaStatus?.engine === "mediasoup";
  const { session, sendWs, setMediaHandler } = o;

  // Signalling and the receive side: up as soon as the device is registered.
  useEffect(() => {
    if (session === null || !engineOn) return;
    let stopped = false;
    let counter = 0;
    const pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    const heard = heardRef.current;
    const waiting = new Map<string, Announcement>();
    let recv: msc.Transport | null = null;
    let loaded: msc.Device | null = null;

    const request = (method: string, data?: unknown) =>
      new Promise<any>((resolve, reject) => {
        const requestId = `${session}-${attempt}-${(counter += 1)}`;
        pending.set(requestId, { resolve, reject });
        sendWs({ type: "media_request", payload: { requestId, method, data } });
      });
    requestRef.current = request;

    // Pictures are only fetched while someone wants to see them.
    const offers = new Map<string, Announcement>();
    let watched: { producerId: string; consumer: msc.Consumer } | null = null;
    const syncVideo = async () => {
      setVideoAvailable(offers.size > 0);
      const want = optionsRef.current.wantVideo ? [...offers.values()][0] : undefined;
      if (watched && watched.producerId !== want?.producerId) {
        const old = watched;
        watched = null;
        old.consumer.close();
        setVideoStream(null);
        if (offers.has(old.producerId)) await request("close_consumer", { producerId: old.producerId });
      }
      if (!want || watched || !recv || !loaded) return;
      const params = await request("consume", { producerId: want.producerId, rtpCapabilities: loaded.rtpCapabilities });
      if (stopped || watched) return;
      const consumer = await recv.consume(params);
      watched = { producerId: want.producerId, consumer };
      setVideoStream(new MediaStream([consumer.track]));
      await request("resume_consumer", { consumerId: consumer.id });
    };
    syncVideoRef.current = () => void syncVideo().catch((e) => setError(String(e?.message || e)));

    const stopHearing = (producerId: string) => {
      waiting.delete(producerId);
      if (offers.delete(producerId)) syncVideoRef.current?.();
      const item = heard.get(producerId);
      if (!item) return;
      heard.delete(producerId);
      item.consumer.close();
      item.element.srcObject = null;
    };

    const hear = async (a: Announcement) => {
      const known = heard.get(a.producerId);
      if (known) {
        // Same talker, other channel: only the volume follows.
        known.channelId = a.channelId;
        known.element.volume = optionsRef.current.volumeFor(a.channelId);
        return;
      }
      if (a.kind === "video") {
        offers.set(a.producerId, a);
        syncVideoRef.current?.();
        return;
      }
      if (!recv || !loaded) {
        waiting.set(a.producerId, a);
        return;
      }
      const params = await request("consume", { producerId: a.producerId, rtpCapabilities: loaded.rtpCapabilities });
      if (stopped) return;
      const consumer = await recv.consume(params);
      const element = new Audio();
      element.autoplay = true;
      element.srcObject = new MediaStream([consumer.track]);
      element.volume = optionsRef.current.volumeFor(a.channelId);
      const sink = optionsRef.current.outputDeviceId;
      if (sink && "setSinkId" in element) void (element as any).setSinkId(sink).catch(() => {});
      heard.set(a.producerId, { consumer, element, channelId: a.channelId });
      await request("resume_consumer", { consumerId: consumer.id });
      void element.play().catch(() => {});
    };

    setMediaHandler((message) => {
      if (message.type === "media_response") {
        const waiter = pending.get(message.payload.requestId);
        pending.delete(message.payload.requestId);
        if (message.payload.ok) waiter?.resolve(message.payload.data);
        else waiter?.reject(new Error(message.payload.error || "media request failed"));
      } else if (message.type === "media_producer") {
        hear(message.payload).catch((e) => setError(String(e?.message || e)));
      } else {
        stopHearing(message.payload.producerId);
      }
    });

    // Browsers hold back audio until the page was touched once.
    const unlock = () => heard.forEach((item) => void item.element.play().catch(() => {}));
    window.addEventListener("pointerdown", unlock);

    (async () => {
      const { Device } = await import("mediasoup-client");
      const next = new Device();
      await next.load({ routerRtpCapabilities: await request("capabilities") });
      const params = await request("create_transport", { direction: "recv" });
      if (stopped) return;
      const transport = next.createRecvTransport(params);
      transport.on("connect", ({ dtlsParameters }, done, fail) => {
        request("connect_transport", { transportId: transport.id, dtlsParameters }).then(() => done(), fail);
      });
      watchPath(transport);
      recv = transport;
      loaded = next;
      setDevice(next);
      setReceiving(true);
      setError("");
      setPathError((reason) => (reason === NO_PATH ? reason : ""));
      for (const a of [...waiting.values()]) {
        waiting.delete(a.producerId);
        await hear(a);
      }
      await syncVideo();
    })().catch((e) => {
      if (stopped) return;
      if (loaded) setError(String(e?.message || e));
      else setPathError(String(e?.message || e));
    });

    return () => {
      stopped = true;
      window.removeEventListener("pointerdown", unlock);
      setMediaHandler(null);
      requestRef.current = null;
      pending.forEach((waiter) => waiter.reject(new Error("connection closed")));
      [...heard.keys()].forEach(stopHearing);
      syncVideoRef.current = null;
      watched?.consumer.close();
      setVideoStream(null);
      setVideoAvailable(false);
      recv?.close();
      setDevice(null);
      setReceiving(false);
    };
  }, [session, engineOn, sendWs, setMediaHandler, attempt]);

  // The send side: only with a microphone.
  const { micTrack, videoTrack = null, programSound = false } = o;
  useEffect(() => {
    const request = requestRef.current;
    if (!device || !micTrack || !request) return;
    let stopped = false;
    let transport: msc.Transport | null = null;
    (async () => {
      const params = await request("create_transport", { direction: "send" });
      if (stopped) return;
      transport = device.createSendTransport(params);
      const t = transport;
      watchPath(t);
      t.on("connect", ({ dtlsParameters }, done, fail) => {
        request("connect_transport", { transportId: t.id, dtlsParameters }).then(() => done(), fail);
      });
      t.on("produce", ({ kind, rtpParameters }, done, fail) => {
        request("produce", { kind, rtpParameters }).then(done, fail);
      });
      const producer = await t.produce({
        track: micTrack,
        stopTracks: false,
        // Paused means no RTP at all, not silence frames — and the track stays
        // enabled, because the level meter reads it too.
        disableTrackOnPause: false,
        zeroRtpOnPause: true,
        codecOptions: programSound
          ? { opusStereo: true, opusFec: true, opusDtx: false, opusMaxAverageBitrate: 128000 }
          : { opusFec: true, opusDtx: true },
      });
      if (stopped) {
        producer.close();
        return;
      }
      if (videoTrack) await t.produce({ track: videoTrack, stopTracks: false });
      if (stopped) return;
      if (!optionsRef.current.talking) producer.pause();
      producerRef.current = producer;
      setSending(true);
    })().catch((e) => {
      if (!stopped) setPathError(String(e?.message || e));
    });
    return () => {
      stopped = true;
      producerRef.current = null;
      transport?.close();
      setSending(false);
    };
  }, [device, micTrack, videoTrack, programSound]);

  useEffect(() => {
    syncVideoRef.current?.();
  }, [o.wantVideo]);

  // Not talking: nothing leaves the browser.
  useEffect(() => {
    const producer = producerRef.current;
    if (!producer || producer.closed) return;
    if (o.talking) producer.resume();
    else producer.pause();
  }, [o.talking, sending]);

  // Volumes follow the sliders.
  useEffect(() => {
    heardRef.current.forEach((item) => {
      item.element.volume = o.volumeFor(item.channelId);
    });
  });

  return { receiving, sending, error, pathError, videoAvailable, videoStream };
}
