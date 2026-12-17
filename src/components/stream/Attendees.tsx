"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Search, Users, X } from "lucide-react";

const tabs = { active: "In room", meeting: "This call", history: "History", blocked: "Blocked" };
type Tab = keyof typeof tabs;
type Guest = {
  id: string; full_name: string; email: string; ip: string; session_id: string | null;
  joined_at: string; seen_at: string; removed: string | null; blocked_at?: string;
};
type List = { rows: Guest[]; count: number; live: string | null };
const choices = {
  remove: ["Remove now", "They can join again right away."],
  meeting: ["Block for this call", "They can join the next broadcast."],
  permanent: ["Block until unblocked", "They cannot join any future call until you unblock them."],
  unblock: ["Unblock", "They can request access again with Join Call."],
};
type Action = keyof typeof choices;
const stamp = (date: string) => new Date(date).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

async function request(body: object, signal?: AbortSignal) {
  const response = await fetch("/api/stream/attendees", {
    method: "POST", cache: "no-store", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Please try again.");
  return result;
}

function Roster({ close }: { close: () => void }) {
  const [tab, setTab] = useState<Tab>("active");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [list, setList] = useState<List>();
  const [target, setTarget] = useState<Guest>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (target) return;
    const abort = new AbortController();
    let timer = window.setTimeout(load, search ? 250 : 0);
    async function load() {
      try {
        const data: List = await request({ action: "list", tab, search, page }, abort.signal);
        if (abort.signal.aborted) return;
        if (!data.rows.length && page > 0) { setPage(page - 1); return; }
        setError("");
        setList(data);
      } catch (e) {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "Couldn’t load attendees.");
      } finally {
        if (!abort.signal.aborted) timer = window.setTimeout(load, tab === "active" ? 6000 : 15000);
      }
    }
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [tab, search, page, target, version]);

  function reset(next: Tab, term = "", index = 0) {
    setNote(""); setError(""); setList(undefined); setTab(next); setPage(index); setSearch(term); setVersion(v => v + 1);
  }
  async function act(action: Action) {
    if (!target || busy) return;
    setBusy(true); setError("");
    try {
      await request({ action, id: target.id });
      setList(undefined);
      setNote(target.full_name + (action === "unblock" ? " was unblocked." : action === "remove" ? " was removed." :
        action === "meeting" ? " was blocked for this call." : " was blocked until you unblock them."));
      setTarget(undefined);
    } catch (e) { setError(e instanceof Error ? e.message : "Please try again."); }
    finally { setBusy(false); }
  }

  const canRemove = target && tab !== "history" && !target.removed;
  const actions: Action[] = tab === "blocked" ? ["unblock"] : [
    ...(canRemove ? ["remove" as const] : []),
    ...(tab !== "history" && target?.session_id && target.session_id === list?.live ? ["meeting" as const] : []),
    "permanent",
  ];
  return <>
    <button className="om-close" aria-label="Close attendees" type="button" onClick={close}><X size={20}/></button>
    <div className="om-call-brand"><Users size={17}/> Host only</div>
    <h2 id="om-roster-title">Attendees</h2>
    {target ? <div className="om-manage">
      <button type="button" disabled={busy} onClick={() => { setTarget(undefined); setError(""); }}><ArrowLeft size={16}/> Back to list</button>
      <strong>{target.full_name}</strong><span>{target.email}</span><span>{target.ip}</span>
      {tab !== "blocked" && <p>Blocks apply to this email and IP address. Others on the same network may also lose access.</p>}
      {actions.map(action => <button type="button" key={action} disabled={busy} onClick={() => void act(action)} data-action={action}>
        <b>{choices[action][0]}</b><span>{choices[action][1]}</span>
      </button>)}
    </div> : <>
      <div className="om-roster-tabs">{(Object.keys(tabs) as Tab[]).map(key =>
        <button type="button" key={key} aria-pressed={tab === key} onClick={() => reset(key)}>{tabs[key]}</button>)}</div>
      <div className="om-roster-search"><Search size={18} aria-hidden="true"/>
        <input type="search" aria-label="Search by name or email" placeholder="Search name or email" value={search}
          onChange={event => reset(tab, event.target.value)}/></div>
      <div className="om-roster-info">
        <span>{list ? list.count.toLocaleString() : "…"} · {tab === "history" ? "Last 30 days" : tab === "blocked" ? "Active blocks"
          : list && !list.live ? "Waiting room" : tab === "active" ? "In room now" : "All joins"}</span>
        {list && (page > 0 || list.count > 50) && <div>
          <button type="button" disabled={!page} onClick={() => reset(tab,search,page-1)}>Previous</button>
          <span>{page+1} / {Math.ceil(list.count/50)}</span>
          <button type="button" disabled={page*50+50 >= list.count} onClick={() => reset(tab,search,page+1)}>Next</button>
        </div>}
      </div>
      {note && <p role="status">{note}</p>}
      <div className="om-roster-list">
        {!error && (!list ? <p>Loading…</p> : !list.rows.length && <p>{search ? "No matches." : tab === "blocked" ? "Nobody is blocked." : "No attendees here yet."}</p>)}
        {list?.rows.map(row => <div className="om-roster-guest" key={row.id}>
          <div><strong>{row.full_name}</strong><span>{row.email}</span>
          <small>{row.blocked_at ? (row.session_id ? "This call" : "Until unblocked") + " · " + stamp(row.blocked_at) :
            stamp(row.joined_at) + (row.removed ? row.removed === "left" ? " · Left" : " · Removed" :
              Date.now() - Date.parse(row.seen_at) > 45000 ? " · Last seen " + stamp(row.seen_at) : "")} · {row.ip}</small></div>
          <button type="button" onClick={() => { setTarget(row); setError(""); setNote(""); }}>
            {tab === "blocked" ? "Unblock" : tab === "history" || row.removed ? "Manage" : "Remove"}
          </button>
        </div>)}
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
  </>;
}

export function Attendees() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="stream-share" onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
      <Users size={16}/> Attendees
    </button>
    <dialog ref={dialog} className="om-attend-dialog om-roster" aria-labelledby="om-roster-title" onClose={() => setOpen(false)}>
      {open && <Roster close={() => dialog.current?.close()} />}
    </dialog>
  </>;
}
