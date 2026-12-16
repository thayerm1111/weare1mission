"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import "./personal-call.css";

export function VerifyCallEmail() {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  async function sendLink() {
    setState("sending");
    try {
      const client = createClient();
      if (!client) throw Error();
      const { data: { user }, error } = await client.auth.getUser();
      if (error || !user?.email) throw Error();
      const { error: sendError } = await client.auth.signInWithOtp({
        email: user.email,
        options: { shouldCreateUser: false, emailRedirectTo: window.location.origin + "/auth/callback?redirect=/stream" },
      });
      setState(sendError ? "error" : "sent");
    } catch {
      setState("error");
    }
  }
  return <section className="personal-call" aria-label="Verify personal call access">
    <div className="personal-call-heading">
      <h2>Verify your email to send personal calls</h2>
      <button type="button" className="personal-call-toggle" disabled={state === "sending"} onClick={sendLink}>
        {state === "sending" ? "Sending…" : state === "sent" ? "Resend link" : "Email me a link"}
      </button>
    </div>
    <p className="personal-call-description" role="status">
      {state === "error" ? "The link could not be sent. Wait a minute and try again."
        : state === "sent" ? "Check your inbox. Open the sign-in link in this browser, then return to the stream."
        : "Use a link sent to your account email to unlock posting for this session."}
    </p>
  </section>;
}
