"use client";

import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { streamViewerKey, streamViewersTopic, subscribeStreamViewers, type StreamViewerSubscription } from "@/lib/stream-viewers";

const numbers = new Intl.NumberFormat("en-US");

export function StreamViewerCount({ playbackUrl, watching }: { playbackUrl: string; watching: boolean }) {
  const subscription = useRef<StreamViewerSubscription | null>(null);
  const desired = useRef(watching);
  const [audience, setAudience] = useState<{ url: string; count: number | null }>({ url: playbackUrl, count: null });

  useEffect(() => {
    desired.current = watching;
    subscription.current?.setWatching(watching);
  }, [watching]);

  useEffect(() => {
    const topic = streamViewersTopic(playbackUrl);
    const client = createClient();
    if (!topic || !client) return;
    const listener = subscribeStreamViewers(client, topic, streamViewerKey(topic),
      count => setAudience({ url: playbackUrl, count }));
    subscription.current = listener;
    listener.setWatching(desired.current);
    const leave = () => listener.setWatching(false);
    const resume = () => listener.setWatching(desired.current);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", resume);
    return () => {
      subscription.current = null;
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", resume);
      listener.dispose();
    };
  }, [playbackUrl]);

  const count = audience.url === playbackUrl ? audience.count : null;
  return <span className="stream-viewers" title={count === null ? "Connecting to the live viewer count" : "Watching the live broadcast"}>
    <Users size={16} aria-hidden="true" />
    <strong>{count === null ? "—" : numbers.format(count)}</strong> watching
  </span>;
}
