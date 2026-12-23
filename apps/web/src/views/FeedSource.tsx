import { useEffect, useMemo, useRef, useState } from "react";
import type { CoreState, MediaStatus } from "@broadcast/shared";
import { useLang } from "../i18n";
import { useWebRtcAudio } from "../hooks/useWebRtcAudio";
import type { MediaMessage } from "../hooks/useIntercomStore";

// A browser as the source of a programme feed: its camera and microphone
// (or whatever the system offers as such — a capture card, a virtual camera).
// Opened as `?client=feed&feed=<id>`.

interface Props {
  feedId: string;
  state: CoreState;
  sendWs: (msg: unknown) => void;
  connection: number;
  mediaStatus: MediaStatus | null;
  setMediaHandler: (fn: ((m: MediaMessage) => void) | null) => void;
}

export function FeedSource({ feedId, state, sendWs, connection, mediaStatus, setMediaHandler }: Props) {
  const { t } = useLang();
  const feed = state.feeds?.[feedId];
  const [registeredOn, setRegisteredOn] = useState(0);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [failure, setFailure] = useState("");
  const previewRef = useRef<HTMLVideoElement | null>(null);

  // A feed that plays an AES67 stream has its source already.
  const known = Boolean(feed && !feed.aes67);
  useEffect(() => {
    if (!known || connection === 0) return;
    sendWs({ type: "register_feed_source", payload: { feedId } });
    setRegisteredOn(connection);
  }, [known, connection, feedId, sendWs]);

  const micTrack = useMemo(() => stream?.getAudioTracks()[0] ?? null, [stream]);
  const videoTrack = useMemo(() => stream?.getVideoTracks()[0] ?? null, [stream]);
  const rtc = useWebRtcAudio({
    session: connection > 0 && registeredOn === connection ? connection : null,
    mediaStatus,
    sendWs,
    setMediaHandler,
    micTrack,
    videoTrack,
    programSound: true,
    talking: true,
    volumeFor: () => 0,
  });

  useEffect(() => {
    if (previewRef.current) previewRef.current.srcObject = stream;
  }, [stream]);
  useEffect(() => () => stream?.getTracks().forEach((track) => track.stop()), [stream]);

  async function start() {
    try {
      setFailure("");
      // Programme sound, not speech: none of the browser's voice processing.
      setStream(
        await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        }),
      );
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="phoneSetupWrap">
      <div className="phoneSetupCard">
        <h1>{t.feedSourceTitle}</h1>
        {!feed && <p>{t.feedSourceUnknown}</p>}
        {feed && mediaStatus && mediaStatus.engine !== "mediasoup" && <p>{t.feedSourceNoEngine}</p>}
        {feed?.aes67 && <p>{t.feedSourceTaken.replace("{name}", feed.aes67.name)}</p>}
        {known && feed && <p>{t.feedSourceIntro.replace("{name}", feed.name)}</p>}
        {known && !stream && (
          <button className="phoneSetupBtn feedSourceStartBtn" onClick={() => { void start(); }}>{t.feedSourceStart}</button>
        )}
        {known && stream && (
          <>
            <button className="phoneSetupBtn" onClick={() => setStream(null)}>{t.feedSourceStop}</button>
            <p className="feedSourceState">{rtc.sending ? t.feedSourceLive : t.feedSourceWaiting}</p>
            <video ref={previewRef} className="feedSourcePreview" autoPlay muted playsInline />
          </>
        )}
        {(failure || rtc.pathError || rtc.error) && <div className="phoneBanner statusWarn">{failure || rtc.pathError || rtc.error}</div>}
      </div>
    </div>
  );
}
