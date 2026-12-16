"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { MessageCircle, Reply, Send, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { restrictedChatInsertion, restrictedChatText } from "@/lib/stream-chat-filter";
import { streamClientId } from "@/lib/stream-viewers";
import "./stream-chat.css";

type Message = { id: string; created_at: string; display_name: string; body: string; is_host: boolean };
type Change = { type: "message"; message: Message } | { type: "remove"; id: string } | { type: "paused"; paused: boolean };
type Room = { messages: Message[]; paused: boolean };
const historySize = 75;

function apply(room: Room, event: Change): Room {
  if (event.type === "paused") return { ...room, paused: event.paused };
  if (event.type === "remove") return { ...room, messages: room.messages.filter(m => m.id !== event.id) };
  const next = room.messages.filter(m => m.id !== event.message.id).concat(event.message);
  next.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return { ...room, messages: next.slice(-historySize) };
}

export function StreamChat({ host }: { host: boolean }) {
  const [room, setRoom] = useState<Room>({ messages: [], paused: false });
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [chatBlocked, setChatBlocked] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const draftId = useRef("");
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const refresh = useRef<() => void>(() => {});
  const writing = useRef(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("om-stream-display-name") ?? "";
      if (saved.length <= 32 && !restrictedChatText(saved)) setName(saved);
    } catch {}
    const client = createClient();
    if (!client) { setUnavailable(true); return; }
    let alive = true;
    let synced = false;
    let pending: Change[] | null = null;
    let last = 0;
    function change(e: Change) {
      if (!alive) return;
      pending?.push(e);
      setRoom(previous => apply(previous, e));
    }
    async function snapshot() {
      if (pending || !alive || document.hidden || !client) return;
      pending = [];
      try {
        const [messages, settings] = await Promise.all([
          client.from("stream_chat_messages").select("id,created_at,display_name,body,is_host")
            .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(historySize),
          client.from("stream_chat_settings").select("paused").eq("singleton", true).single(),
        ]);
        if (messages.error || settings.error) throw new Error();
        if (!alive) return;
        const snapshot: Room = { messages: (messages.data as Message[]).reverse(), paused: settings.data.paused };
        setRoom(pending.reduce(apply, snapshot));
        setLoaded(true);
        setUnavailable(false);
        last = Date.now();
      } catch { if (alive) setUnavailable(true); }
      finally { pending = null; }
    }
    refresh.current = () => { void snapshot(); };
    const channel = client.channel("public-stream-chat")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "stream_chat_messages" },
        e => change({ type: "message", message: e.new as Message }))
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "stream_chat_messages" },
        e => change({ type: "remove", id: e.old.id }))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "stream_chat_settings" },
        e => change({ type: "paused", paused: e.new.paused }))
      .subscribe(status => { synced = status === "SUBSCRIBED"; if (synced) void snapshot(); });
    void snapshot();
    const poll = window.setInterval(() => { if (!synced || Date.now() - last > 60000) void snapshot(); }, 4000);
    document.addEventListener("visibilitychange", snapshot);
    return () => {
      alive = false;
      refresh.current = () => {};
      clearInterval(poll);
      document.removeEventListener("visibilitychange", snapshot);
      void client.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [room.messages]);

  async function request(payload: object) {
    const res = await fetch("/api/stream/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const result = await res.json();
    if (res.status === 403 && result.blocked === true) {
      setChatBlocked(true);
      setBody("");
    }
    if (!res.ok) throw new Error(result.error || "Chat could not be updated.");
  }

  function guardInsertion(event: FormEvent<HTMLInputElement | HTMLTextAreaElement>, text: string) {
    if (text && restrictedChatInsertion(event.currentTarget, text)) {
      event.preventDefault();
      setRejected(true);
    }
  }

  function beforeInput(event: FormEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if ("data" in event && typeof event.data === "string") guardInsertion(event, event.data);
  }

  // Controlled values also catch dictation, autofill, drops and non-cancellable mobile edits.
  function edit(setValue: (next: string) => void, next: string) {
    if (restrictedChatText(next)) { setRejected(true); return; }
    setRejected(false);
    setValue(next);
    draftId.current = "";
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (rejected || chatBlocked || writing.current || !body.trim() || (!host && room.paused)) return;
    if (!host && !name.trim()) {
      event.currentTarget.querySelector("input")?.focus();
      return;
    }
    writing.current = true;
    setBusy(true); setError("");
    try {
      if (!draftId.current) draftId.current = streamClientId();
      await request({ action: "send", id: draftId.current, name, body });
      try { if (!host) localStorage.setItem("om-stream-display-name", name.trim()); } catch {}
      draftId.current = "";
      stick.current = true;
      setBody("");
      refresh.current();
      input.current?.focus();
    } catch (e) { setError(e instanceof Error ? e.message : "Try sending again."); }
    finally { setBusy(false); writing.current = false; }
  }

  async function moderate(action: "remove" | "pause", id?: string) {
    setError("");
    const paused = !room.paused;
    try {
      await request(action === "remove" ? { action, id } : { action, paused });
      setRoom(previous => apply(previous, action === "remove" ? { type: "remove", id: id! } : { type: "paused", paused }));
    } catch (e) { setError(e instanceof Error ? e.message : "Try again."); }
  }
  const blocked = chatBlocked || !loaded || (room.paused && !host);
  return <aside className="live-chat" aria-labelledby="stream-chat-title">
    <header><h2 id="stream-chat-title"><MessageCircle size={19} aria-hidden="true" />Live chat</h2>
      {host && loaded && <button type="button" onClick={() => void moderate("pause")}>{room.paused ? "Resume chat" : "Pause chat"}</button>}
    </header>
    <div className="chat-log" ref={list} role="log" aria-label="Stream conversation" aria-live="polite" tabIndex={0}
      onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
      {!room.messages.length && <p className="chat-empty">{unavailable ? "Reconnecting to chat…" : loaded ? "Start the conversation." : "Loading chat…"}</p>}
      {room.messages.map(m => <article key={m.id} className="chat-line">
        <div className="chat-by"><strong>{m.display_name}</strong>{m.is_host && <span className="chat-host">Host</span>}
          <time dateTime={m.created_at}>{new Date(m.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
          <button type="button" aria-label={"Reply to " + m.display_name} disabled={busy || blocked} onClick={() => {
            edit(setBody, ("@" + m.display_name + " " + body).slice(0, 400)); input.current?.focus();
          }}><Reply size={15} /></button>
          {host && <button type="button" aria-label={"Remove message from " + m.display_name} onClick={() => void moderate("remove", m.id)}><Trash2 size={14} /></button>}
        </div><p>{m.body}</p>
      </article>)}
    </div>
    {chatBlocked ? <p role="status">You’ve been blocked from posting in live chat.</p> : <form onSubmit={send}>
      {!host && body.trim() && <input aria-label="Display name for chat only" placeholder="Name for chat only" maxLength={32} autoComplete="nickname" value={name} disabled={busy}
        onBeforeInput={beforeInput} onPaste={e => guardInsertion(e, e.clipboardData.getData("text/plain"))}
        onChange={e => edit(setName, e.currentTarget.value)} />}
      <div className="chat-compose"><textarea key={blocked ? "paused" : "ready"} ref={input} rows={1} maxLength={400} aria-label="Chat message" placeholder={room.paused && !host ? "Chat is paused" : "Write a message…"}
        value={body} readOnly={busy} disabled={blocked}
        onBeforeInput={beforeInput} onPaste={e => guardInsertion(e, e.clipboardData.getData("text/plain"))}
        onChange={e => edit(setBody, e.currentTarget.value)}
        onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        <button className="chat-send" aria-label="Send message" disabled={rejected || busy || blocked || !body.trim() || (!host && !name.trim())}><Send size={18}/></button>
      </div>
      {rejected ? <p role="status">That term isn’t allowed. Edit your text to continue.</p>
        : (error || room.paused || unavailable) && <p role="status">{error || (room.paused ? "The host has paused viewer messages." : "Reconnecting to chat…")}</p>}
    </form>}
  </aside>;
}
