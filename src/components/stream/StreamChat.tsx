"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { MessageCircle, Reply, Send, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { restrictedChatInsertion, restrictedChatText } from "@/lib/stream-chat-filter";
import { streamClientId } from "@/lib/stream-viewers";
import "./stream-chat.css";

type Message = { id: string; created_at: string; display_name: string; body: string; is_host: boolean };
type Change = { type: "message"; message: Message } | { type: "remove"; id: string } | { type: "paused"; paused: boolean };
type Room = { messages: Message[]; paused: boolean };
const historySize = 75;

// Apply to both history and realtime, including messages from older clients.
// Only change the name shown in chat. Keep the attendance record intact.
function visibleMessage(message: Message): Message | null {
  if (restrictedChatText(message.body)) return null;
  return restrictedChatText(message.display_name) ? { ...message, display_name: "Guest" } : message;
}

function apply(room: Room, event: Change): Room {
  if (event.type === "paused") return { ...room, paused: event.paused };
  if (event.type === "remove") return { ...room, messages: room.messages.filter(m => m.id !== event.id) };
  const message = visibleMessage(event.message);
  if (!message) return room;
  const next = room.messages.filter(m => m.id !== message.id).concat(message);
  next.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return { ...room, messages: next.slice(-historySize) };
}

const reactions = [["🔥", "Fire"], ["💰", "Money bag"], ["🚀", "Rocket"], ["👏", "Applause"], ["🙌", "Celebrate"]];

export function StreamChat({ host, pass }: { host: boolean; pass?: string }) {
  const [room, setRoom] = useState<Room>({ messages: [], paused: false });
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [chatBlocked, setChatBlocked] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const draftId = useRef("");
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const previousMessages = useRef<Message[]>([]);
  const refresh = useRef<() => void>(() => {});
  const writing = useRef(false);

  useEffect(() => {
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
        const history = (messages.data as Message[]).reverse().map(visibleMessage).filter((m): m is Message => m !== null);
        const snapshot: Room = { messages: history, paused: settings.data.paused };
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

  useLayoutEffect(() => {
    // Follow new posts even at the history limit, but ignore refreshes and deletions.
    const latest = room.messages.at(-1);
    const previous = previousMessages.current;
    previousMessages.current = room.messages;
    if (latest && list.current && !previous.some(m => m.id === latest.id)) {
      list.current.scrollTop = list.current.scrollHeight;
    }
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

  // Keep a draft editable while send is disabled. "Sec" may become
  // "seconds" and "fake" may become "fakeout" on the next keystroke.
  function edit(setValue: (next: string) => void, next: string) {
    setRejected(restrictedChatText(next));
    setValue(next);
    draftId.current = "";
  }

  async function send(emoji?: string) {
    if (blocked || writing.current || (!emoji && (rejected || !body.trim()))) return;
    writing.current = true;
    setBusy(true); setError("");
    try {
      if (!emoji && !draftId.current) draftId.current = streamClientId();
      await request({ action: "send", id: emoji ? streamClientId() : draftId.current, pass, body: emoji || body });
      if (!emoji) {
        draftId.current = "";
        setBody("");
        input.current?.focus();
      }
      refresh.current();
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
  const blocked = chatBlocked || !loaded || room.paused;
  return <aside className="live-chat" aria-labelledby="stream-chat-title">
    <header><h2 id="stream-chat-title"><MessageCircle size={19} aria-hidden="true" />Live chat</h2>
      {host && loaded && <button type="button" onClick={() => void moderate("pause")}>{room.paused ? "Resume chat" : "Pause chat"}</button>}
    </header>
    <details className="chat-rules">
      <summary>Moderated chat · Topic rules</summary>
      <p>Keep chat on the session. Filters cover government, legal and regulatory topics, documents, account authenticity and fraud allegations. Send concerns to <a href="/portal/support" target="_blank" rel="noopener noreferrer">member support</a>.</p>
    </details>
    <div className="chat-log" ref={list} role="log" aria-label="Stream conversation" aria-live="polite" tabIndex={0}>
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
    {chatBlocked ? <p role="status">You’ve been blocked from posting in live chat.</p> : <form onSubmit={e => { e.preventDefault(); void send(); }}>
      <div className="om-reactions" role="group" aria-label="Quick reactions">
        {reactions.map(([emoji, label]) => <button type="button" key={emoji} aria-label={"Send " + label}
          disabled={busy || blocked} onClick={() => void send(emoji)}>{emoji}</button>)}
      </div>
      <div className="chat-compose"><textarea key={blocked ? "paused" : "ready"} ref={input} rows={1} maxLength={400} aria-label="Chat message" placeholder={room.paused ? "Chat is paused" : "Write a message…"}
        value={body} readOnly={busy} disabled={blocked}
        aria-invalid={rejected} onPaste={e => guardInsertion(e, e.clipboardData.getData("text/plain"))}
        onChange={e => edit(setBody, e.currentTarget.value)}
        onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        <button className="chat-send" aria-label="Send message" disabled={rejected || busy || blocked || !body.trim()}><Send size={18}/></button>
      </div>
      {rejected ? <p role="status">This topic is filtered. Edit your message or contact <a href="/portal/support" target="_blank" rel="noopener noreferrer">member support</a>.</p>
        : (error || room.paused || unavailable) && <p role="status">{error || (room.paused ? "The host has paused chat and reactions." : "Reconnecting to chat…")}</p>}
    </form>}
  </aside>;
}
