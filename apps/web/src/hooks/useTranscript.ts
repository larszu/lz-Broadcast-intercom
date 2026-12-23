import { useEffect, useState } from "react";
import { applyTranscriptUpdate, type TranscriptEntry, type TranscriptUpdate } from "@broadcast/shared";
import { kernUrl } from "../lib/kern";
import { ADMIN_SESSION_ENDED } from "../views/AdminGate";

/** The transcript as the core holds it, line by line while this view is open. Admin only. */
export function useTranscript(): TranscriptEntry[] {
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);

  useEffect(() => {
    let source: EventSource;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      source = new EventSource(kernUrl("/api/transcript/live"));
      source.onmessage = (event) => {
        const update = JSON.parse(event.data) as TranscriptUpdate;
        setEntries((current) => applyTranscriptUpdate(current, update));
      };
      source.onerror = () => {
        // The browser reconnects by itself unless the core refused: then the
        // session is over, or a proxy answered while the core was away.
        if (source.readyState !== EventSource.CLOSED) return;
        window.dispatchEvent(new Event(ADMIN_SESSION_ENDED));
        timer = setTimeout(open, 5000);
      };
    };
    open();
    return () => {
      clearTimeout(timer);
      source.close();
    };
  }, []);

  return entries;
}
