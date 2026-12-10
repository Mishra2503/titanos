export const INTEGRATIONS = {
  google_calendar: { name: "Google Calendar", description: "Browse calendars and upcoming events." },
  slack: { name: "Slack", description: "Read recent messages in public channels the app has joined." },
  notion: { name: "Notion", description: "Browse pages you share and preview their top-level text." },
} as const;

export type IntegrationProvider = keyof typeof INTEGRATIONS;

export function integrationProvider(value: string): IntegrationProvider | null {
  return Object.hasOwn(INTEGRATIONS, value) ? value as IntegrationProvider : null;
}

export type IntegrationStatus = {
  provider: IntegrationProvider;
  configured: boolean;
  connected: boolean;
  account: string | null;
  allow_mcp: boolean;
};

export type IntegrationItem = {
  id: string;
  title: string;
  text: string | null;
  starts_at: string | null;
  url: string | null;
  browse: boolean;
};

export type IntegrationPreview = {
  provider: IntegrationProvider;
  items: IntegrationItem[];
  has_more: boolean;
};

export type GoogleCalendarEvent = {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  url: string | null;
};

export type GoogleCalendarEvents = {
  events: GoogleCalendarEvent[];
  has_more: boolean;
};
