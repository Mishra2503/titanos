import type { GoogleCalendarEvent } from "@/lib/integrations";

function localDateKey(day: Date) {
  const month = String(day.getMonth() + 1).padStart(2, "0");
  const date = String(day.getDate()).padStart(2, "0");
  return `${day.getFullYear()}-${month}-${date}`;
}

export function calendarEventsByDay(days: Date[], events: GoogleCalendarEvent[]) {
  const grouped = new Map<string, GoogleCalendarEvent[]>();
  for (const day of days) {
    const key = localDateKey(day);
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
    const items = events.filter((event) => {
      if (event.all_day) {
        // Date-only events stay on their calendar dates. Google sends an exclusive end.
        return event.starts_at <= key && (event.ends_at > key || event.starts_at === key);
      }
      const eventStart = Date.parse(event.starts_at);
      const eventEnd = Date.parse(event.ends_at);
      return eventStart < end && (eventEnd > start || eventStart >= start);
    });
    if (items.length) grouped.set(day.toDateString(), items);
  }
  return grouped;
}
