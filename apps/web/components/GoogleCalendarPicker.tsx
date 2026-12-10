"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import type { IntegrationPreview, IntegrationStatus } from "@/lib/integrations";

type Calendars = IntegrationPreview["items"];
type State = { calendars: Calendars; hasMore: boolean } | { message: string; connect?: boolean };

export function GoogleCalendarPicker({ value, onChange }: { value: string; onChange: (calendar: string) => void }) {
  const [state, setState] = useState<State | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { integrations } = await apiFetch<{ integrations: IntegrationStatus[] }>("/api/integrations");
        if (!active) return;
        if (!integrations.some((connection) => connection.provider === "google_calendar" && connection.connected)) {
          setState({ connect: true, message: "Connect Google Calendar to see your events alongside posts." });
          return;
        }
        const preview = await apiFetch<IntegrationPreview>("/api/integrations/google_calendar/preview", {
          method: "POST", body: "{}",
        });
        if (active) setState({ calendars: preview.items.filter((item) => item.browse), hasMore: preview.has_more });
      } catch (error) {
        if (active) setState({
          message: error instanceof ApiError ? error.message : "Could not load Google calendars.",
          connect: error instanceof ApiError && error.code === "integration_reconnect",
        });
      }
    }
    void load();
    return () => { active = false; };
  }, [retry]);

  if (!state) return <p role="status" className="text-sm text-ink-muted">Checking Google Calendar…</p>;
  if ("message" in state) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
        <p>{state.message}</p>
        {state.connect ? (
          <Link href="/settings/integrations" className="text-lime underline underline-offset-2">Workspace integrations</Link>
        ) : (
          <button type="button" className="text-ink underline underline-offset-2" onClick={() => { setState(null); setRetry(retry + 1); }}>Retry</button>
        )}
      </div>
    );
  }
  if (state.calendars.length === 0) return <p className="text-sm text-ink-muted">This connection has no readable Google calendars.</p>;

  return (
    <label className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
      <span>Google Calendar</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}
        className="max-w-full rounded-md border border-charcoal-600 bg-charcoal px-2 py-1 text-sm text-ink">
        <option value="">Hide Google events</option>
        {state.calendars.map((calendar) => <option key={calendar.id} value={calendar.id}>{calendar.title}</option>)}
      </select>
      {state.hasMore && <span className="text-xs">This list shows the first 25 calendars.</span>}
    </label>
  );
}
