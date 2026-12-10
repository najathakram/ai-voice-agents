"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { renewRecordingLink } from "@/modules/calls/recording-actions";
import { SIGNED_URL_SECONDS } from "@/modules/calls/recording";

const RENEW_AFTER_MS = (SIGNED_URL_SECONDS - 60) * 1000;

/**
 * The recording box when a recording exists. The link is short-lived: when it has expired (the player errors, or
 * play is pressed after most of its life is gone) a fresh one is fetched and playback continues, with no reload.
 * When no link can be made it says so and offers Try again.
 */
export function RecordingPlayer({ callId, initialUrl, unavailableText }: { callId: string; initialUrl: string | null; unavailableText: string }) {
  const [url, setUrl] = useState<string | null>(initialUrl);
  const [failed, setFailed] = useState(initialUrl === null);
  const [busy, setBusy] = useState(false);
  const issuedAt = useRef<number>(0);
  const playNext = useRef(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const renewing = useRef(false);
  // An automatic renewal happens at most once per link: a file that cannot play must not renew for ever.
  const autoRenewed = useRef(false);

  useEffect(() => {
    issuedAt.current = Date.now();
  }, [url]);

  useEffect(() => {
    if (!url || !playNext.current) return;
    playNext.current = false;
    const audio = audioRef.current;
    if (!audio) return;
    audio.load();
    void audio.play().catch(() => undefined);
  }, [url]);

  async function renew(thenPlay: boolean) {
    if (renewing.current) return;
    renewing.current = true;
    setBusy(true);
    let next: string | null = null;
    try {
      const r = await renewRecordingLink({ callId });
      if (r.ok) next = r.url;
    } catch {
      next = null;
    }
    renewing.current = false;
    setBusy(false);
    if (next && next === url) {
      // A link signed in the same second is the same text: the state does not change, so nothing would re-run.
      // Put it on the player here, or a failed play would sit there with no retry and no message.
      setFailed(false);
      const audio = audioRef.current;
      if (audio) {
        audio.src = next;
        audio.load();
        if (thenPlay) void audio.play().catch(() => undefined);
      }
    } else if (next) {
      playNext.current = thenPlay;
      setFailed(false);
      setUrl(next);
    } else {
      setFailed(true);
    }
  }

  if (failed || !url) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 text-sm text-muted-foreground">{unavailableText}</p>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => {
            autoRenewed.current = false;
            void renew(false);
          }}>
          {busy ? "Trying…" : "Try again"}
        </Button>
      </div>
    );
  }
  return (
    <audio
      ref={audioRef}
      controls
      preload="none"
      src={url}
      className="w-full"
      aria-label="Call recording"
      onError={() => {
        if (autoRenewed.current) {
          setFailed(true);
          return;
        }
        autoRenewed.current = true;
        void renew(true);
      }}
      onPlaying={() => {
        autoRenewed.current = false;
      }}
      onPlay={(e) => {
        if (Date.now() - issuedAt.current > RENEW_AFTER_MS) {
          e.currentTarget.pause();
          void renew(true);
        }
      }}
    >
      Your browser cannot play this recording.
    </audio>
  );
}
