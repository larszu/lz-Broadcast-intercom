import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DIRECT_TALK_PREFIX, isTranscribed, type CoreState, type MediaStatus } from "@broadcast/shared";
import { Mic, Settings } from "lucide-react";
import { useLang, type Strings } from "../i18n";
import { DarstellungSegment } from "./DarstellungSegment";
import { PttSlider } from "./PttSlider";
import { useAudioPlayback } from "../hooks/useAudioPlayback";
import { useWebRtcAudio } from "../hooks/useWebRtcAudio";
import type { AudioChunkPayload, MediaMessage } from "../hooks/useIntercomStore";
import { downsampleToInt16, int16ToBase64, mikrofonPegel } from "../lib/audio";
import { istNativeHuelle, kernUrl, setzeKernBasis } from "../lib/kern";

const TRANSCRIPTION_SAMPLE_RATE = 16000;

function describeMicError(error: unknown, t: Strings): string {
  if (error && typeof error === "object" && "name" in error) {
    const name = String(error.name);
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return t.micBlocked;
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return t.micNotFound;
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return t.micBusy;
    }
    if (name === "SecurityError") {
      return t.micInsecure;
    }
  }

  return t.micFailed;
}

interface Props {
  state: CoreState;
  sendWs: (msg: unknown) => void;
  connected: boolean;
  connection: number;
  mediaStatus: MediaStatus | null;
  setMediaHandler: (fn: ((m: MediaMessage) => void) | null) => void;
  setAudioChunkHandler: (fn: ((p: AudioChunkPayload) => void) | null) => void;
}

export function PhoneClient({ state, sendWs, connected, setAudioChunkHandler, connection, mediaStatus, setMediaHandler }: Props) {
  const { t } = useLang();
  const searchParams = new URLSearchParams(window.location.search);
  const forcedClientId = searchParams.get("deviceId")?.trim() || "";
  const forcedLabel = searchParams.get("label")?.trim() || "";
  const forcedUserId = searchParams.get("userId")?.trim() || "";
  const clientId = useRef(forcedClientId || localStorage.getItem("webClientId") || `web-${Math.random().toString(36).slice(2, 8)}`);
  // Der Name, den das Geraet ohne Eingabe bekommt — ein Datum, keine Oberflaeche.
  const standardName = `Web Client ${clientId.current.slice(-4)}`;

  // Setup screen state
  const [setupDone, setSetupDone] = useState(
    Boolean(forcedLabel || forcedClientId || localStorage.getItem("webClientLabel"))
  );
  const [setupName, setSetupName] = useState("");
  const [setupUserId, setSetupUserId] = useState(forcedUserId || localStorage.getItem("webClientUserId") || "");
  const [resolvedLabel, setResolvedLabel] = useState(
    forcedLabel || localStorage.getItem("webClientLabel") || ""
  );
  const [resolvedUserId, setResolvedUserId] = useState(
    forcedUserId || localStorage.getItem("webClientUserId") || ""
  );
  const clientLabel = useMemo(
    () => resolvedLabel || `Web Client ${clientId.current.slice(-4)}`,
    [resolvedLabel]
  );
  const channels = useMemo(() => Object.values(state.channels), [state.channels]);
  const myDevice = state.devices[clientId.current];
  const availableChannelIds = myDevice?.channelIds || channels.map((ch) => ch.id);
  const availableChannels = channels.filter((ch) => availableChannelIds.includes(ch.id));
  const myUser = myDevice?.userId ? state.users[myDevice.userId] : undefined;
  const [activeChannel, setActiveChannel] = useState("");
  const [talking, setTalking] = useState(false);
  const [registeredOn, setRegisteredOn] = useState(0);
  const [listenChannels, setListenChannels] = useState<Set<string>>(new Set());
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [inputDevice, setInputDevice] = useState("");
  const [outputDevice, setOutputDevice] = useState("");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState("");
  const [permissionState, setPermissionState] = useState("prompt");
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const muteRef = useRef<GainNode | null>(null);
  const animRef = useRef<number>(0);
  const activeChannelRef = useRef(activeChannel);
  const lastRegisteredKeyRef = useRef("");
  const isSecureContext = typeof window !== "undefined" && Boolean(window.isSecureContext);

  /**
   * Der HTTPS-Port des Kerns (#23).
   *
   * Der Hinweis „braucht HTTPS" nannte die Bedingung und liess offen, wie man
   * sie erfuellt — an einer Anlage, die genau diese Adresse anbietet. Mit dem
   * Port daneben wird aus der Feststellung ein Weg. Wird nur geholt, wenn die
   * Seite unsicher ist; auf HTTPS oder localhost ist die Frage erledigt.
   */
  const [tlsPort, setTlsPort] = useState<number | null>(null);
  useEffect(() => {
    if (isSecureContext) return;
    let abgebrochen = false;
    fetch(kernUrl("/api/network/hosts"))
      .then((r) => r.json())
      .then((d: { tlsPort?: number | null }) => {
        if (!abgebrochen && typeof d?.tlsPort === "number") setTlsPort(d.tlsPort);
      })
      .catch(() => {
        // Kein Port, kein Hinweis auf den Port — der Rest der Meldung steht
        // trotzdem und ist wahr.
      });
    return () => { abgebrochen = true; };
  }, [isSecureContext]);

  /** Der fertige Satz, mit Port wenn bekannt und ohne Klammerrest wenn nicht. */
  const httpsHinweis = tlsPort
    ? t.micErrorNoHTTPS.replace("{tlsPort}", String(tlsPort))
    : t.micErrorNoHTTPS.replace(/\s*\(Port \{tlsPort\}\)|\s*\(port \{tlsPort\}\)/, "");

  const outputSelectionSupported = typeof HTMLMediaElement !== "undefined"
    && "setSinkId" in HTMLMediaElement.prototype;

  useAudioPlayback(setAudioChunkHandler, listenChannels);
  // Revoked by the admin: do not register; once restored, the key changes
  // and the beltpack registers again by itself.
  const revoked = Boolean(state.revokedDeviceIds?.includes(clientId.current));
  const micTrack = useMemo(() => stream?.getAudioTracks()[0] ?? null, [stream]);
  const [showVideo, setShowVideo] = useState(false);
  const directTalk = myDevice?.userId ? DIRECT_TALK_PREFIX + myDevice.userId : null;
  const directSpeaker = directTalk ? Object.values(state.devices).find((device) => device.talkChannelId === directTalk) : undefined;
  const someoneTalksToMe = Boolean(directSpeaker) || Object.values(state.devices).some(
    (device) =>
      device.id !== clientId.current &&
      Boolean(device.talkChannelId) &&
      (device.talkChannelId === "all" || listenChannels.has(device.talkChannelId!)),
  );
  const programDimDb = state.users[resolvedUserId]?.callBehavior?.priorityDimDb ?? -6;
  const rtc = useWebRtcAudio({
    session: connection > 0 && registeredOn === connection && !revoked ? connection : null,
    mediaStatus,
    sendWs,
    setMediaHandler,
    micTrack,
    // Also when the core says so: a Companion key can open this station's talk.
    talking: talking || Boolean(myDevice?.talkChannelId),
    // Programme sound steps back while someone talks to this station (IFB).
    volumeFor: (channelId) =>
      state.channels[channelId]?.type === "program" && someoneTalksToMe ? 10 ** (programDimDb / 20) : 1,
    outputDeviceId: outputDevice || undefined,
    wantVideo: showVideo,
  });
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = rtc.videoStream;
  }, [rtc.videoStream]);
  // Over WebRTC the core hears the talk itself; no PCM goes up the WebSocket.
  const rtcSendingRef = useRef(false);
  rtcSendingRef.current = rtc.sending;

  useEffect(() => {
    if (!forcedClientId) {
      localStorage.setItem("webClientId", clientId.current);
    }
  }, [forcedClientId]);

  // A beltpack whose screen goes dark mid-show drops its PTT bar out of reach.
  // The browser releases the lock whenever the page is hidden, so it is taken
  // again on every return. Unsupported or refused (low battery): no lock, the
  // page works as before.
  useEffect(() => {
    if (!setupDone || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let active = true;
    const take = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock.request("screen").then((l) => {
        if (active) lock = l; else void l.release();
      }).catch(() => undefined);
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", take);
      void lock?.release();
    };
  }, [setupDone]);

  useEffect(() => {
    if (!activeChannel && availableChannels.length > 0) {
      setActiveChannel(availableChannels[0].id);
      return;
    }

    if (activeChannel && !availableChannelIds.includes(activeChannel)) {
      setActiveChannel(availableChannels[0]?.id || "");
    }
  }, [activeChannel, availableChannels, availableChannelIds]);

  useEffect(() => {
    activeChannelRef.current = activeChannel;
    console.log(`[PhoneClient] Active channel changed to: ${activeChannel || "(none)"}. Device ID: ${clientId.current}`);
  }, [activeChannel]);

  useEffect(() => {
    let mounted = true;
    let permissionStatus: PermissionStatus | null = null;

    async function syncPermissionState() {
      if (!navigator.permissions?.query) {
        return;
      }

      try {
        permissionStatus = await navigator.permissions.query({ name: "microphone" as PermissionName });
        if (!mounted) {
          return;
        }
        setPermissionState(permissionStatus.state);
        permissionStatus.onchange = () => {
          if (mounted) {
            setPermissionState(permissionStatus?.state || "prompt");
          }
        };
      } catch {
        // Permissions API is not available consistently on mobile browsers.
      }
    }

    syncPermissionState();
    return () => {
      mounted = false;
      if (permissionStatus) {
        permissionStatus.onchange = null;
      }
    };
  }, []);

  useEffect(() => {
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.enumerateDevices) {
      return;
    }

    async function refreshAudioDevices() {
      try {
        const devices = await mediaDevices.enumerateDevices();
        if (!devices.length) {
          return;
        }
        setAudioDevices(devices.filter((device) => device.kind === "audioinput" || device.kind === "audiooutput"));
      } catch {
        // Ignore browser-specific enumerateDevices failures.
      }
    }

    void refreshAudioDevices();
    mediaDevices.addEventListener?.("devicechange", refreshAudioDevices);
    return () => {
      mediaDevices.removeEventListener?.("devicechange", refreshAudioDevices);
    };
  }, []);


  useEffect(() => {
    if (channels.length === 0 || connection === 0) return;
    const channelIds = channels.map((ch) => ch.id).sort();
    // Deduplicate: only re-register when params actually change. The socket
    // is one of them: after a reconnect the core no longer knows which
    // socket this beltpack is on, and it would hear nothing.
    const key = `${channelIds.join(",")}|${clientLabel}|${resolvedUserId}|${revoked}|${connection}`;
    if (lastRegisteredKeyRef.current === key) return;
    lastRegisteredKeyRef.current = key;
    if (revoked) return;
    setRegisteredOn(connection);
    console.log(`[PhoneClient.register] Registering device: id=${clientId.current}, label=${clientLabel}, channels=${channelIds.join(",")}`);
    sendWs({
      type: "register_device",
      payload: {
        id: clientId.current,
        label: clientLabel,
        role: "beltpack",
        transport: "wifi",
        userId: resolvedUserId || undefined,
        channelIds,
      },
    });

    if (resolvedUserId) {
      sendWs({ type: "set_user", payload: { id: clientId.current, userId: resolvedUserId } });
    }
  }, [channels, clientLabel, resolvedUserId, sendWs, revoked, connection]);

  useEffect(() => {
    const listen = myDevice?.listenChannelIds || [];
    setListenChannels(new Set(listen));
  }, [myDevice?.listenChannelIds]);

  // Only stop the stream tracks when the stream reference changes.
  // Node cleanup (analyser, processor, mute, audioCtx) is handled exclusively by
  // releaseAudio() which runs synchronously before any new nodes are created.
  // Doing node cleanup here causes a race: the cleanup fires AFTER requestAudio()
  // has already written new nodes into the refs, disconnecting the new graph.
  useEffect(() => {
    const capturedStream = stream;
    return () => {
      capturedStream?.getTracks().forEach((track) => track.stop());
    };
  }, [stream]);

  async function requestAudio(deviceId = inputDevice) {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicError(t.micUnavailable);
      return false;
    }

    try {
      console.log(`[PhoneClient.requestAudio] Requesting microphone access (deviceId=${deviceId || "default"})...`);
      setMicError("");
      if (stream) {
        releaseAudio();
      }
      const nextStream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      });
      console.log("[PhoneClient.requestAudio] Microphone granted! Setting up AudioContext...");
      setStream(nextStream);
      setPermissionState("granted");
      const selectedTrack = nextStream.getAudioTracks()[0];
      const settings = selectedTrack?.getSettings();
      if (settings?.deviceId) {
        setInputDevice(settings.deviceId);
      }

      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      // iOS Safari suspends AudioContext until user gesture; resume it explicitly
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      const source = ctx.createMediaStreamSource(nextStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;
      const mute = ctx.createGain();
      mute.gain.value = 0;
      const processor = ctx.createScriptProcessor(4096, 1, 1);

      // Analyser gets its own pull path to destination so it works independently of the processor.
      source.connect(analyser);
      analyser.connect(mute);
      mute.connect(ctx.destination);

      // Processor connects directly to source for transcription audio.
      source.connect(processor);
      processor.connect(ctx.destination);

      analyserRef.current = analyser;
      muteRef.current = mute;
      processorRef.current = processor;

      processor.onaudioprocess = (event) => {
        if (rtcSendingRef.current) return;
        const channelId = activeChannelRef.current;
        if (!channelId) {
          console.warn("[PhoneClient.processor] No active channel set – audio dropped. Did you click a channel?");
          return;
        }

        const raw = event.inputBuffer.getChannelData(0);
        const pcm = downsampleToInt16(raw, ctx.sampleRate, TRANSCRIPTION_SAMPLE_RATE);
        if (pcm.length === 0) {
          console.warn("[PhoneClient.processor] Empty PCM buffer – audio dropped");
          return;
        }

        const payload = {
          id: clientId.current,
          channelId,
          sampleRate: TRANSCRIPTION_SAMPLE_RATE,
          audio: int16ToBase64(pcm),
        };

        try {
          sendWs({
            type: "transcribe_audio",
            payload,
          });
          console.debug(`[PhoneClient.processor] Sent audio: ${pcm.length} samples (~${Math.round((payload.audio.length / 1024))} KB base64) to channel ${channelId}`);
        } catch (err) {
          console.error(`[PhoneClient.processor] Failed to send transcribe_audio:`, err);
          setMicError(t.micSendFailed.replace("{reason}", err instanceof Error ? err.message : t.micUnknown));
        }
      };

      const tick = () => {
        // Zeitbereichs-RMS, jetzt aus `lib/audio.ts` — dieselbe Rechnung wie
        // im Softclient, damit derselbe Balken auch dasselbe bedeutet.
        const data = new Uint8Array(analyser.fftSize);
        analyser.getByteTimeDomainData(data);
        setMicLevel(mikrofonPegel(data));
        animRef.current = requestAnimationFrame(tick);
      };
      tick();
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        setAudioDevices(devices.filter((device) => device.kind === "audioinput" || device.kind === "audiooutput"));
      } catch {
        // Ignore enumerateDevices failures after permission grant.
      }
      return true;
    } catch (error) {
      setPermissionState("denied");
      setMicError(describeMicError(error, t));
      return false;
    }
  }

  function releaseAudio() {
    cancelAnimationFrame(animRef.current);
    animRef.current = 0;
    processorRef.current?.disconnect();
    muteRef.current?.disconnect();
    analyserRef.current?.disconnect();
    processorRef.current = null;
    muteRef.current = null;
    analyserRef.current = null;
    audioCtxRef.current?.close();
    audioCtxRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
    setStream(null);
    setMicLevel(0);
  }

  async function handleInputDeviceChange(deviceId: string) {
    setInputDevice(deviceId);
    if (stream) {
      await requestAudio(deviceId);
    }
  }

  function handleOutputDeviceChange(deviceId: string) {
    setOutputDevice(deviceId);
  }

  function setTalk(active: boolean) {
    if (!activeChannel) return;
    sendWs({ type: "set_talk", payload: { id: clientId.current, channelId: activeChannel, active } });
    setTalking(active);
  }

  async function beginTalk() {
    if (!stream) {
      const started = await requestAudio();
      if (!started) {
        return;
      }
    }
    setTalk(true);
  }

  function endTalk() {
    setTalk(false);
  }

  function toggleListen(channelId: string) {
    setListenChannels((prev) => {
      const next = new Set(prev);
      if (next.has(channelId)) next.delete(channelId);
      else next.add(channelId);
      sendWs({ type: "set_listen", payload: { id: clientId.current, channelIds: Array.from(next) } });
      return next;
    });
  }

  // Transcription: off until the admin allows it, then each person's own
  // choice per channel. Whoever is written down reads it here.
  const myTranscribed = myDevice?.transcriptionChannelIds ?? [];
  const iAmTranscribed = (channelId: string) => Boolean(myDevice && isTranscribed(state, myDevice, channelId));
  const mayTranscribe = (channelId: string) =>
    Boolean(state.transcription?.enabled) && (!myUser || myUser.permissions.transcriptionChannelIds.includes(channelId));
  const transcribedOthers = (channelId: string) =>
    Object.values(state.devices).filter(
      (device) => device.id !== clientId.current && state.presence?.[device.id]?.online && isTranscribed(state, device, channelId),
    );

  function toggleTranscription(channelId: string) {
    const channelIds = myTranscribed.includes(channelId)
      ? myTranscribed.filter((id) => id !== channelId)
      : [...myTranscribed, channelId];
    sendWs({ type: "set_transcription_channels", payload: { id: clientId.current, channelIds } });
  }

  const activeSpeakersByChannel = new Map<string, string[]>();
  Object.values(state.devices).forEach((device) => {
    if (!device.talkChannelId) return;
    const list = activeSpeakersByChannel.get(device.talkChannelId) || [];
    list.push(device.label);
    activeSpeakersByChannel.set(device.talkChannelId, list);
  });

  // Setup screen – shown when no name has been configured yet
  if (revoked) {
    return (
      <div className="phoneSetupWrap">
        <div className="phoneSetupCard">
          <h1>{t.revokedTitle}</h1>
          <p>{t.revokedText}</p>
        </div>
      </div>
    );
  }

  if (!setupDone) {
    const users = Object.values(state.users);
    const handleSetupConfirm = () => {
      const name = setupName.trim() || `Web Client ${clientId.current.slice(-4)}`;
      localStorage.setItem("webClientLabel", name);
      if (setupUserId) {
        localStorage.setItem("webClientUserId", setupUserId);
      } else {
        localStorage.removeItem("webClientUserId");
      }
      setResolvedLabel(name);
      setResolvedUserId(setupUserId);
      // Reset registration key so it re-registers with new name
      lastRegisteredKeyRef.current = "";
      setSetupDone(true);
    };
    return (
      <div className="phoneSetupWrap">
        <div className="phoneSetupCard">
          <h1>{t.setupTitle}</h1>
          <p>{t.setupSubtitle}</p>
          <label className="phoneSetupLabel">
            {t.setupDeviceName}
            <input
              className="phoneSetupInput"
              type="text"
              placeholder={standardName}
              value={setupName}
              onChange={(e) => setSetupName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSetupConfirm()}
              autoFocus
            />
          </label>
          {users.length > 0 && (
            <label className="phoneSetupLabel">
              {t.setupUser}
              <select
                className="phoneSetupInput"
                value={setupUserId}
                onChange={(e) => setSetupUserId(e.target.value)}
              >
                <option value="">{t.setupNoUser}</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name} ({u.role})</option>
                ))}
              </select>
            </label>
          )}
          {users.length === 0 && connected && (
            <p className="phoneSetupHint">{t.setupNoUsersHint}</p>
          )}
          {!connected && (
            <p className="phoneSetupHint">{t.setupConnecting}</p>
          )}
          <button className="phoneSetupBtn" onClick={handleSetupConfirm}>{t.setupContinue}</button>
          {/* Nur in der App: dort ist die Anlage eine Wahl, im Browser die
              Herkunft der Seite. Wer das Haus wechselt, wechselt hier. */}
          {istNativeHuelle() && (
            <button
              className="phoneSetupWechsel"
              onClick={() => {
                setzeKernBasis("");
                window.location.reload();
              }}
            >
              {t.connectChange}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="phoneClientWrap">
      <header className="phoneHeader">
        <h1>{clientLabel}</h1>
        <div className="phoneHeaderRight">
          <DarstellungSegment klein />
          <button className="phoneSettingsBtn" onClick={() => {
            setSetupName(resolvedLabel);
            setSetupUserId(resolvedUserId);
            setSetupDone(false);
          }} title={t.settings} aria-label={t.settings}><Settings size={18} strokeWidth={1.75} aria-hidden="true" /></button>
          {rtc.videoAvailable && (
            <button className="phoneSettingsBtn phoneVideoBtn" onClick={() => setShowVideo((on) => !on)}>
              {showVideo ? t.feedVideoHide : t.feedVideoShow}
            </button>
          )}
          <span
            className={`phoneConn ${connected ? "on" : "off"}`}
            title={mediaStatus ? (rtc.receiving ? t.audioPathWebrtc : t.audioPathPcm) : undefined}
          >{connected ? t.online : t.offline}</span>
        </div>
      </header>

      {showVideo && rtc.videoAvailable && (
        <video ref={videoRef} className="phoneFeedVideo" autoPlay muted playsInline />
      )}

      {directSpeaker && (
        <div className="phoneBanner phoneDirectTalk" role="status">
          <span className="tallyDot tallyLive" />
          {t.talksToYou.replace("{name}", directSpeaker.label)}
        </div>
      )}

      <section className="phoneChannels">
        {availableChannels.map((ch) => {
          const selected = activeChannel === ch.id;
          const speakers = activeSpeakersByChannel.get(ch.id) || [];
          const listening = listenChannels.has(ch.id);
          const writtenDown = transcribedOthers(ch.id);
          return (
            <div
              key={ch.id}
              tabIndex={0}
              className={`phoneChannelCard ${selected ? "selected" : ""}`}
              onClick={() => setActiveChannel(ch.id)}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setActiveChannel(ch.id)}
              style={{ "--kanal": ch.color } as CSSProperties}
            >
              <div className="phoneChannelTop">
                <strong>{ch.name}</strong>
                <span className={`tallyDot ${speakers.length > 0 ? "tallyLive" : ""}`} />
              </div>
              <small>{speakers.length > 0 ? `${t.liveLabel}: ${speakers.slice(0, 2).join(", ")}` : t.idle}</small>
              <label className="phoneListenToggle" onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={listening} onChange={() => toggleListen(ch.id)} />
                {t.listen}
              </label>
              {mayTranscribe(ch.id) && (
                <label className="phoneListenToggle" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" checked={iAmTranscribed(ch.id)} onChange={() => toggleTranscription(ch.id)} />
                  {t.transcribeMe}
                </label>
              )}
              {writtenDown.length > 0 && (
                <small>{t.transcribedOthers.replace("{names}", writtenDown.map((device) => device.label).join(", "))}</small>
              )}
            </div>
          );
        })}
      </section>

      <section className="phonePttSection">
        {!isSecureContext && (
          <div className="phoneBanner statusWarn">
            {httpsHinweis}
            {tlsPort && (
              <>
                {" "}
                <a
                  href={`https://${window.location.hostname}:${tlsPort}${window.location.pathname}${window.location.search}`}
                  className="phoneBannerLink"
                >
                  {t.micSwitchNow}
                </a>
              </>
            )}
          </div>
        )}
        {micError && <div className="phoneBanner statusWarn">{micError}</div>}

        {activeChannel && iAmTranscribed(activeChannel) && (
          <div className="phoneBanner statusWarn" role="status">
            {t.transcribedNotice
              .replace("{channel}", state.channels[activeChannel]?.name ?? activeChannel)
              .replace("{hours}", String(state.transcription?.retentionHours))}
          </div>
        )}

        <div className="phoneMicRow">
          {!stream ? (
            <button className="phoneMicEnableBtn" onClick={() => { void requestAudio(); }}>
              {permissionState === "denied" ? t.retryMic : t.enableMic}
            </button>
          ) : (
            <>
              <div className="micMeter">
                <Mic size={16} strokeWidth={1.75} aria-hidden="true" />
                <div className="meterTrack">
                  <div className="meterFill" style={{ width: `${micLevel}%` }} />
                </div>
                <span>{micLevel}%</span>
              </div>
              <button className="phoneMicReleaseBtn" onClick={releaseAudio}>{t.releaseMic}</button>
            </>
          )}
        </div>

        <div className="phoneActive">
          {t.activeLabel}: {channels.find((c) => c.id === activeChannel)?.name || "-"}
          {myUser ? ` · ${t.userLabel}: ${myUser.name}` : ` · ${t.userLabel}: ${t.userUnassigned}`}
        </div>

        <PttSlider talking={talking} onTalkStart={() => { void beginTalk(); }} onTalkEnd={endTalk} />

        {audioDevices.length > 0 && (
          <details className="phoneAudioDetails">
            <summary>{t.softMicSection}</summary>
            <div className="deviceSelects">
              <label>{t.audioInput}
                <select value={inputDevice} onChange={(event) => { void handleInputDeviceChange(event.target.value); }}>
                  <option value="">{t.audioDefault}</option>
                  {audioDevices.filter((device) => device.kind === "audioinput").map((device) => (
                    <option key={device.deviceId || device.label} value={device.deviceId}>{device.label || t.unnamedMic}</option>
                  ))}
                </select>
              </label>
              <label>{t.audioOutput}
                <select
                  value={outputDevice}
                  onChange={(event) => { handleOutputDeviceChange(event.target.value); }}
                  disabled={!outputSelectionSupported}
                >
                  <option value="">{t.systemDefault}</option>
                  {audioDevices.filter((device) => device.kind === "audiooutput").map((device) => (
                    <option key={device.deviceId || device.label} value={device.deviceId}>{device.label || t.unnamedOutput}</option>
                  ))}
                </select>
              </label>
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
