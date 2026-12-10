"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, ArrowSquareOut, CalendarBlank, ChatCircleText, FileText } from "@phosphor-icons/react";
import { ApiError, apiFetch, createCard, getBoard } from "@/lib/api";
import { INTEGRATIONS, integrationProvider, type IntegrationItem, type IntegrationPreview, type IntegrationProvider, type IntegrationStatus } from "@/lib/integrations";

const icons = { google_calendar: CalendarBlank, slack: ChatCircleText, notion: FileText };
const control = "press inline-flex items-center justify-center gap-1.5 rounded-lg border border-charcoal-600 px-3 py-2 text-sm font-medium text-ink hover:bg-charcoal-700 disabled:opacity-50";

function message(error: unknown) {
  return error instanceof ApiError ? error.message : "The integration request failed. Try again.";
}

function displayDate(value: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function IntegrationsPage() {
  const [integrations, setIntegrations] = useState<IntegrationStatus[] | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState<IntegrationProvider | null>(null);
  const [view, setView] = useState<{ preview: IntegrationPreview; resource: IntegrationItem | null } | null>(null);
  const [confirm, setConfirm] = useState<IntegrationProvider | null>(null);

  async function load() {
    try {
      const result = await apiFetch<{ integrations: IntegrationStatus[] }>("/api/integrations");
      setIntegrations(result.integrations);
    } catch (error) {
      setNotice({ text: message(error), error: true });
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get("status");
    const provider = integrationProvider(params.get("provider") ?? "");
    if (status && provider) {
      const name = INTEGRATIONS[provider].name;
      const errors: Record<string, string> = {
        denied: "Authorization was canceled.",
        integration_scope: "Grant the requested read access to finish connecting.",
        integration_reconnect: "Reconnect and approve offline access when requested.",
        integration_slack_team: "Install the Slack app in a specific workspace.",
      };
      setNotice({
        text: status === "connected" ? `${name} connected.` : `${name}: ${errors[status] ?? "Connection could not be completed. Try connecting again."}`,
        error: status !== "connected",
      });
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
    void load();
  }, []);

  async function run(provider: IntegrationProvider, operation: () => Promise<void>) {
    setBusy(provider);
    setNotice(null);
    try {
      await operation();
    } catch (error) {
      setNotice({ text: message(error), error: true });
    } finally {
      setBusy(null);
    }
  }

  function connect(provider: IntegrationProvider) {
    return run(provider, async () => {
      const { authorization_url } = await apiFetch<{ authorization_url: string }>(`/api/integrations/${provider}/connect`, { method: "POST" });
      window.location.assign(authorization_url);
    });
  }

  function preview(provider: IntegrationProvider, resource: IntegrationItem | null = null) {
    return run(provider, async () => {
      const data = await apiFetch<IntegrationPreview>(`/api/integrations/${provider}/preview`, {
        method: "POST", body: JSON.stringify({ resource_id: resource?.id ?? null }),
      });
      setView({ preview: data, resource });
    });
  }

  function toggleMcp(connection: IntegrationStatus) {
    return run(connection.provider, async () => {
      const { allow_mcp } = await apiFetch<{ allow_mcp: boolean }>(`/api/integrations/${connection.provider}`, {
        method: "PATCH", body: JSON.stringify({ allow_mcp: !connection.allow_mcp }),
      });
      setIntegrations((current) => current?.map((item) =>
        item.provider === connection.provider ? { ...item, allow_mcp } : item,
      ) ?? null);
    });
  }

  function disconnect(provider: IntegrationProvider) {
    return run(provider, async () => {
      await apiFetch(`/api/integrations/${provider}`, { method: "DELETE" });
      if (view?.preview.provider === provider) setView(null);
      setConfirm(null);
      await load();
    });
  }

  function addToBoard(provider: IntegrationProvider, item: IntegrationItem) {
    return run(provider, async () => {
      const { columns } = await getBoard();
      const column = columns.find(({ name }) => name === "Ideas") ?? columns[0];
      if (!column || !item.url) throw new ApiError(400, "integration_board", "This source could not be added to the Content Board.");
      const { name } = INTEGRATIONS[provider];
      // Use a generic title for shared cards. The private preview stays in the integration.
      await createCard(column.id, `${name} reference`, undefined, item.url);
      setNotice({ text: `Link added to ${column.name} on the Content Board.`, error: false });
    });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Workspace integrations</h1>
          <p className="mt-1 text-sm text-ink-muted">Bring your calendars, Slack channels, and Notion pages into TitanOS.</p>
        </div>
        <Link href="/settings/connectors" className={control}>AI connector settings</Link>
      </header>
      {notice && (
        <p role={notice.error ? "alert" : "status"} className={`rounded-lg border p-3 text-sm ${notice.error ? "border-red-500/40 text-red-300" : "border-charcoal-600 text-ink"}`}>
          {notice.text}
        </p>
      )}
      <section aria-label="Connections" className="divide-y divide-charcoal-700 rounded-xl border border-charcoal-700 bg-charcoal-800">
        {integrations?.map((connection) => {
          const item = INTEGRATIONS[connection.provider];
          const Icon = icons[connection.provider];
          return (
            <div key={connection.provider} className="space-y-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="rounded-lg bg-charcoal p-2 text-ink"><Icon size={20} /></span>
                  <div className="min-w-0">
                    <h2 className="font-semibold text-ink">{item.name}</h2>
                    <p className="text-sm text-ink-muted">{connection.account ?? item.description}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {connection.connected && connection.provider === "google_calendar" && (
                    <Link className={control} href="/scheduler?tab=calendar">Open publishing calendar</Link>
                  )}
                  {connection.connected && <>
                    <button className={control} disabled={!!busy} onClick={() => void preview(connection.provider)}>Browse</button>
                    <button className={control} disabled={!!busy} onClick={() => setConfirm(connection.provider)}>Disconnect</button>
                  </>}
                  <button className={control} disabled={!!busy || !connection.configured} onClick={() => void connect(connection.provider)}>
                    {connection.connected ? "Reconnect" : "Connect"}
                  </button>
                </div>
              </div>
              {!connection.configured && <p className="text-sm text-ink-muted">An administrator needs to configure this provider’s OAuth client.</p>}
              {connection.connected && (
                <label className="inline-flex items-start gap-2 text-sm text-ink-muted">
                  <input className="mt-0.5 accent-lime" type="checkbox" checked={connection.allow_mcp} disabled={!!busy}
                    onChange={() => void toggleMcp(connection)} />
                  Allow your TitanOS MCP clients to read this connection
                </label>
              )}
              {confirm === connection.provider && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-charcoal-600 p-3">
                  <span className="text-sm text-ink-muted">Remove this connection from TitanOS?</span>
                  <button className={control} disabled={!!busy} onClick={() => void disconnect(connection.provider)}>Remove connection</button>
                  <button className={control} disabled={!!busy} onClick={() => setConfirm(null)}>Cancel</button>
                </div>
              )}
            </div>
          );
        })}
        {!integrations && <div className="p-4 text-sm text-ink-muted">{notice?.error ? <button className={control} onClick={() => void load()}>Retry</button> : "Loading connections…"}</div>}
      </section>
      {busy && <p role="status" className="text-sm text-ink-muted">Working with {INTEGRATIONS[busy].name}…</p>}
      {view && (
        <section className="rounded-xl border border-charcoal-700 bg-charcoal-800 p-4 sm:p-5">
          <header className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="break-words font-semibold text-ink">{view.resource?.title ?? INTEGRATIONS[view.preview.provider].name}</h2>
            {view.resource && <button className={control} disabled={!!busy} onClick={() => void preview(view.preview.provider)}>
              <ArrowLeft size={16} /> Back to list
            </button>}
          </header>
          {view.preview.items.length > 0 ? (
            <ul className="divide-y divide-charcoal-700">
              {view.preview.items.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    {item.browse ? (
                      <button className="break-words text-left font-medium text-ink underline-offset-2 hover:underline"
                        disabled={!!busy} onClick={() => void preview(view.preview.provider, item)}>{item.title}</button>
                    ) : <p className="break-words text-sm font-medium text-ink">{item.title}</p>}
                    {item.starts_at && <time dateTime={item.starts_at} className="text-xs text-ink-muted">{displayDate(item.starts_at)}</time>}
                    {item.text && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink-muted">{item.text}</p>}
                  </div>
                  {item.url && (
                    <div className="flex shrink-0 flex-wrap justify-end gap-2">
                      <button className={control} disabled={!!busy} onClick={() => void addToBoard(view.preview.provider, item)}>
                        Add link to board
                      </button>
                      <a className={control} href={item.url} target="_blank" rel="noreferrer"
                        aria-label={`Open ${item.title} at the provider`}><ArrowSquareOut size={17} /></a>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-ink-muted">{view.preview.provider === "slack" && !view.resource
            ? "Invite the TitanOS Slack app to a public channel to see it here." : "There are no items in this preview."}</p>}
          {view.preview.has_more && <p className="mt-2 text-xs text-ink-muted">More items are available in the source app.</p>}
        </section>
      )}
    </div>
  );
}
