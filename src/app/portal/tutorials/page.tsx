import type { Metadata } from "next";
import { TutorialGallery } from "./TutorialGallery";
import { PortalNotConfigured } from "@/components/portal/PortalNotConfigured";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import "./tutorials.css";

export const metadata: Metadata = { title: "Tutorials | One Mission" };

export default function TutorialsPage() {
  if (!isSupabaseConfigured) return <PortalNotConfigured />;
  return (
    <section className="om-tutorials" aria-labelledby="om-tutorials-title">
      <header>
        <h1 id="om-tutorials-title">Tutorials</h1>
        <p>Choose a walkthrough or jump to a specific step during playback.</p>
      </header>
      <TutorialGallery />
    </section>
  );
}
