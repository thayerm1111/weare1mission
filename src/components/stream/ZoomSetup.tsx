"use client";

import { useEffect, useState } from "react";
import { Copy, Eye, EyeOff } from "lucide-react";
import "./zoom-setup.css";

type Settings = { streamUrl: string; revision: string | null; watchPageUrl: string; streamKey?: string };

export function ZoomSetup() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [visible, setVisible] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setSettings(null);
    setConfirm(false);
    setVisible(false);
    fetch("/api/stream/zoom", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Zoom setup is unavailable.");
        if (!controller.signal.aborted) setSettings(data);
      })
      .catch(error => { if (!controller.signal.aborted) setNotice(error.message || "Zoom setup is unavailable."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reload]);

  async function issueKey() {
    if (loading || !settings) return;
    setLoading(true);
    setVisible(false);
    setNotice("");
    setConfirm(false);
    try {
      const response = await fetch("/api/stream/zoom", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: settings.revision }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "The stream key could not be created.");
      setSettings(data);
      setNotice("Copy the private key into Zoom before leaving this panel.");
    } catch (error) {
      setSettings(null);
      setNotice(error instanceof Error ? error.message : "Refresh Zoom setup and try again.");
    } finally { setLoading(false); }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(label + " copied.");
    } catch {
      setNotice("Select the field and copy it manually. Use Show for the private key.");
    }
  }

  function field(label: string, value: string, secret = false) {
    const id = secret ? "zoom-stream-key" : label === "Stream URL" ? "zoom-stream-url" : "zoom-watch-url";
    return <div className="zoom-field">
      <label htmlFor={id}>{label}</label>
      <div className="zoom-field-controls">
        <input id={id} type={secret && !visible ? "password" : "text"} value={value} readOnly autoComplete="off"
          spellCheck={false} onFocus={e => e.currentTarget.select()} />
        {secret && <button type="button" aria-label={visible ? "Hide stream key" : "Show stream key"}
          onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button>}
        <button type="button" aria-label={"Copy " + label.toLowerCase()} onClick={() => void copy(value, label)}><Copy size={16} />Copy</button>
      </div>
    </div>;
  }

  return <section className="stream-studio zoom-setup" aria-labelledby="zoom-studio-heading">
    <div className="studio-head"><h2 id="zoom-studio-heading">Stream from Zoom</h2></div>
    <p>Connect your Zoom meeting to the public One Mission stream.</p>
    {settings && <div className="zoom-config">
      {field("Stream URL", settings.streamUrl)}
      {settings.streamKey ? field("Stream key", settings.streamKey, true) :
        <div className="zoom-field">
          <strong>Stream key</strong>
          <p>{settings.revision ? "A private key is active. Zoom can keep using its saved key for recurring meetings." : "Create a private key for your Zoom meeting."}</p>
        </div>}
      <div className="zoom-key-actions">
        {confirm ? <>
          <p>Replacing the key prevents new connections with the previous key. Update each saved Zoom meeting that uses it.</p>
          <button type="button" disabled={loading} onClick={() => void issueKey()}>Confirm replacement</button>
          <button type="button" onClick={() => setConfirm(false)}>Keep current key</button>
        </> : <button type="button" disabled={loading} onClick={() => settings.revision ? setConfirm(true) : void issueKey()}>
          {loading ? "Saving…" : settings.revision ? "Replace private key" : "Create private key"}
        </button>}
      </div>
      {field("Live streaming page URL", settings.watchPageUrl)}
    </div>}
    {!settings && !loading && <button type="button" onClick={() => { setNotice(""); setReload(x => x + 1); }}>Refresh Zoom setup</button>}
    <p className="zoom-feedback" role="status">{!settings && loading ? "Loading Zoom setup…" : notice}</p>
    <ol className="zoom-steps">
      <li>In Zoom’s web settings, open <strong>Meeting → In Meeting (Advanced)</strong>. Enable meeting livestreaming and select the custom streaming service. Your host account needs a licensed meeting plan that supports livestreaming.</li>
      <li>Open your scheduled meeting on the Zoom website. Under <strong>Live Streaming → Configure custom streaming</strong>, paste the three fields above, then save.</li>
      <li>Start the meeting as host in Zoom for Mac or Windows. Under <strong>More → Livestream</strong>, choose <strong>Live on Custom Live Streaming Service</strong> to broadcast to everyone watching here.</li>
    </ol>
    <a className="zoom-help" href="https://support.zoom.com/hc/en/article?id=zm_kb&amp;sysparm_article=KB0064210" target="_blank" rel="noopener noreferrer">Zoom’s custom streaming guide</a>
  </section>;
}
