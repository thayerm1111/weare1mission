import type Hls from "hls.js";

type PlaybackEvents = {
  playing: (playing: boolean) => void;
  error: (error: boolean) => void;
  needsTap: (needsTap: boolean) => void;
};
type Recovery = "network" | "media" | "stalled";
type HlsLoader = () => Promise<{ default: typeof Hls }>;

const RECOVERY_DELAYS = [1500, 5000, 10000];
const STALL_TIMEOUT = 12000;
const STARTUP_TIMEOUT = 30000;
const HEALTHY_PLAYBACK = 30000;

/** Owns one media source. Automatic recovery never changes a viewer's pause intent. */
export function attachLivePlayback(
  el: HTMLVideoElement,
  url: string,
  events: PlaybackEvents,
  loadHls: HlsLoader = () => import("hls.js"),
) {
  let cancelled = false;
  let failed = false;
  let started = false;
  let playRequested = false;
  let wantsPlayback = true;
  let autoplayBlocked = false;
  let internalReset = false;
  let resumeAfterReset = false;
  let manifestParsed = false;
  let hls: Hls | null = null;
  let retryTimer = 0;
  let attempts = 0;
  let lastRecovery = -Infinity;
  let pending: Recovery | null = null;
  let lastPosition = el.currentTime;
  let lastProgress = Date.now();
  let healthySince = 0;
  const native = Boolean(el.canPlayType("application/vnd.apple.mpegurl"));

  const clearRetry = () => { window.clearTimeout(retryTimer); retryTimer = 0; };
  const fail = () => {
    if (cancelled || failed) return;
    failed = true;
    clearRetry();
    pending = null;
    el.autoplay = false;
    hls?.stopLoad();
    events.playing(false);
    events.error(true);
  };
  const mayResume = () => !cancelled && !failed && wantsPlayback && !autoplayBlocked;

  function requestPlay() {
    if (!mayResume()) return;
    void el.play().catch(reason => {
      if (cancelled || failed) return;
      if (reason?.name === "NotAllowedError") {
        autoplayBlocked = true;
        wantsPlayback = false;
        playRequested = false;
        el.autoplay = false;
        clearRetry();
        events.playing(false);
        events.needsTap(true);
      } else if (reason?.name !== "AbortError") fail();
    });
  }

  function livePosition() {
    const position = hls?.liveSyncPosition;
    if (typeof position === "number" && Number.isFinite(position)) return position;
    if (!el.seekable.length) return -1;
    const last = el.seekable.length - 1;
    const start = el.seekable.start(last);
    const end = el.seekable.end(last);
    return end > start ? Math.min(end - 0.1, Math.max(start + 0.1, end - 8)) : -1;
  }

  function recover(kind: Recovery) {
    if (cancelled || failed) return;
    if (!pending || kind === "media" || (kind === "network" && pending === "stalled")) pending = kind;
    healthySince = 0;
    if (!mayResume() || retryTimer) return;
    if (attempts >= RECOVERY_DELAYS.length) { fail(); return; }
    // hls.js already retries ordinary errors. Space and cap our fatal/stall recovery.
    const delay = Math.max(RECOVERY_DELAYS[attempts], lastRecovery + 6000 - Date.now());
    retryTimer = window.setTimeout(() => {
      retryTimer = 0;
      if (!mayResume() || !pending) return;
      const reason = pending;
      pending = null;
      attempts++;
      lastRecovery = Date.now();
      lastProgress = lastRecovery;
      events.playing(false);
      try {
        if (hls) {
          if (reason === "media" && el.error) {
            // Only reset MediaSource for an actual media-element error, never a normal buffer stall.
            internalReset = true;
            resumeAfterReset = true;
            el.autoplay = false;
            hls.recoverMediaError();
          } else if (!manifestParsed) {
            hls.loadSource(url);
          } else {
            hls.startLoad(livePosition());
          }
        } else if (native) {
          const position = livePosition();
          if (reason === "stalled" && !resumeAfterReset && el.readyState > 0 && position > el.currentTime + 0.5) {
            el.currentTime = position;
          } else {
            internalReset = true;
            resumeAfterReset = true;
            el.autoplay = false;
            el.src = url;
            el.load();
          }
        } else fail();
      } catch { fail(); }
    }, delay);
  }

  function progressed() {
    if (cancelled || failed || el.paused || el.ended || el.seeking || el.currentTime === lastPosition) return;
    started = true;
    lastPosition = el.currentTime;
    lastProgress = Date.now();
    if (!healthySince) healthySince = lastProgress;
    // A short burst between repeated stalls must not create an endless retry budget.
    if (lastProgress - healthySince >= HEALTHY_PLAYBACK) attempts = 0;
    if (pending === "stalled") { pending = null; clearRetry(); }
    events.playing(true);
  }

  function playing() {
    if (cancelled || failed) return;
    if (!started) {
      started = true;
      lastPosition = el.currentTime;
      lastProgress = Date.now();
      healthySince = lastProgress;
    }
    internalReset = false;
    resumeAfterReset = false;
    events.needsTap(false);
    progressed();
    events.playing(true);
  }

  function play() {
    if (cancelled || failed) return;
    wantsPlayback = true;
    playRequested = true;
    autoplayBlocked = false;
    lastProgress = Date.now();
    events.needsTap(false);
    if (pending) recover(pending);
  }

  function paused() {
    events.playing(false);
    healthySince = 0;
    // load()/MediaSource recovery can generate a pause while clearing the old source.
    if (el.error || (internalReset && el.readyState === 0)) return;
    wantsPlayback = false;
    playRequested = false;
    el.autoplay = false;
    resumeAfterReset = false;
    clearRetry();
  }

  function ended() {
    wantsPlayback = false;
    playRequested = false;
    resumeAfterReset = false;
    clearRetry();
    events.playing(false);
  }

  function buffering() { healthySince = 0; }
  function canPlay() {
    internalReset = false;
    if (!mayResume()) return;
    if (!started || resumeAfterReset) requestPlay();
  }
  function nativeError() {
    // Native HLS may report an unavailable manifest as SRC_NOT_SUPPORTED despite HLS support.
    if (el.error?.code === 2 || el.error?.code === 4) recover("network");
    else if (el.error?.code === 3) recover("media");
    else fail();
  }

  events.playing(false);
  events.error(false);
  events.needsTap(false);
  el.addEventListener("play", play);
  el.addEventListener("playing", playing);
  el.addEventListener("timeupdate", progressed);
  el.addEventListener("pause", paused);
  el.addEventListener("ended", ended);
  el.addEventListener("waiting", buffering);
  el.addEventListener("stalled", buffering);
  el.addEventListener("canplay", canPlay);

  const watchdog = window.setInterval(() => {
    if ((!started && !playRequested) || !mayResume() || el.ended || (el.paused && !resumeAfterReset)) return;
    if (document.hidden || el.seeking) {
      lastProgress = Date.now();
      healthySince = 0;
      return;
    }
    progressed();
    if (Date.now() - lastProgress >= (started ? STALL_TIMEOUT : STARTUP_TIMEOUT)) recover("stalled");
  }, 2000);

  if (native) {
    el.addEventListener("error", nativeError);
    el.src = url;
  } else {
    loadHls().then(({ default: Hls }) => {
      if (cancelled) return;
      if (!Hls.isSupported()) { fail(); return; }
      hls = new Hls({
        backBufferLength: 30,
        lowLatencyMode: false,
        liveSyncDuration: 8,
        liveMaxLatencyDuration: 16,
        liveSyncOnStallIncrease: 0,
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => { manifestParsed = true; });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) recover("network");
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) recover("media");
        else fail();
      });
      hls.loadSource(url);
      hls.attachMedia(el);
    }).catch(fail);
  }

  return () => {
    if (cancelled) return;
    cancelled = true;
    clearRetry();
    window.clearInterval(watchdog);
    el.removeEventListener("play", play);
    el.removeEventListener("playing", playing);
    el.removeEventListener("timeupdate", progressed);
    el.removeEventListener("pause", paused);
    el.removeEventListener("ended", ended);
    el.removeEventListener("waiting", buffering);
    el.removeEventListener("stalled", buffering);
    el.removeEventListener("canplay", canPlay);
    el.removeEventListener("error", nativeError);
    hls?.destroy();
    el.removeAttribute("src");
    el.load();
    events.playing(false);
  };
}
