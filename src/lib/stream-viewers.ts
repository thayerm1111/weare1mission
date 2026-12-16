import type { SupabaseClient } from "@supabase/supabase-js";

const viewerStorageKey = "om-stream-viewer:v1";
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/** Browser and message IDs, including Safari and webviews before randomUUID. */
export function streamClientId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

/** A new broadcast gets its own audience, independent of previous sessions. */
export function streamSessionId(playbackUrl: string): string | null {
  try {
    const match = new URL(playbackUrl).pathname.match(/^\/live\/([^/]+)\/index\.m3u8$/);
    return match && uuid.test(match[1]) ? match[1].toLowerCase() : null;
  } catch { return null; }
}

export function streamViewersTopic(playbackUrl: string): string | null {
  const session = streamSessionId(playbackUrl);
  return session ? `stream-viewers:${session}` : null;
}

/** Anonymous and shared across tabs, but rotated for each broadcast. */
export function streamViewerKey(topic: string): string {
  const key = streamClientId();
  try {
    const stored = JSON.parse(localStorage.getItem(viewerStorageKey) ?? "null");
    if (stored?.topic === topic && typeof stored.key === "string" && uuid.test(stored.key)) return stored.key;
    localStorage.setItem(viewerStorageKey, JSON.stringify({ topic, key }));
  } catch { /* Viewing still works when browser storage is unavailable. */ }
  return key;
}

type ViewerPresence = { watching?: unknown; viewer_id?: unknown; presence_ref?: unknown };

export function countStreamViewers(state: Record<string, ViewerPresence[]>): number {
  // Each connection has its own Presence key; browsers are deduplicated by
  // their anonymous payload ID. A connection without a live ref is stale.
  const viewers = new Set<string>();
  for (const entries of Object.values(state)) for (const entry of entries) {
    if (entry.watching === true && typeof entry.viewer_id === "string" && uuid.test(entry.viewer_id)
      && typeof entry.presence_ref === "string" && entry.presence_ref.length > 0) viewers.add(entry.viewer_id);
  }
  return viewers.size;
}

export type StreamViewerSubscription = {
  setWatching: (watching: boolean) => void;
  dispose: () => void;
};

/** Event-driven presence; no database writes or audience-wide heartbeat traffic. */
export function subscribeStreamViewers(
  client: Pick<SupabaseClient, "channel" | "removeChannel">,
  topic: string,
  key: string,
  onCount: (count: number | null) => void,
): StreamViewerSubscription {
  let disposed = false;
  let connected = false;
  let synced = false;
  let watching = false;
  let sent: boolean | null = null;
  let revision = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const channel = client.channel(topic, { config: { presence: { key: streamClientId() } } });

  function updateCount() {
    if (!disposed && connected && synced) onCount(countStreamViewers(channel.presenceState<ViewerPresence>()));
  }

  function publish() {
    if (disposed || !connected || sent === watching) return;
    clearTimeout(retry);
    const version = ++revision;
    sent = watching;
    const failed = () => {
      if (disposed || !connected || version !== revision) return;
      sent = null;
      onCount(null);
      retry = setTimeout(publish, 4000);
    };
    // Pushes are sent in order on the same channel. The revision prevents an
    // earlier request's response from overriding a later pause or reconnect.
    void (watching ? channel.track({ viewer_id: key, watching: true }) : channel.untrack())
      .then(result => {
        if (disposed || version !== revision) return;
        if (result !== "ok") failed();
        else updateCount();
      }).catch(failed);
  }

  channel.on("presence", { event: "sync" }, () => {
    synced = true;
    updateCount();
  }).subscribe(status => {
    if (disposed) return;
    connected = status === "SUBSCRIBED";
    sent = null;
    revision += 1;
    clearTimeout(retry);
    if (connected) publish();
    else {
      synced = false;
      onCount(null);
    }
  });

  return {
    setWatching(value) {
      watching = value;
      publish();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      revision += 1;
      clearTimeout(retry);
      // Chat shares this client. Remove only this audience channel.
      void client.removeChannel(channel).catch(() => {});
    },
  };
}
