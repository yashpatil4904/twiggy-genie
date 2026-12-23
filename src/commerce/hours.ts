import { config } from "../config.ts";

export const clock = { now: () => new Date() };

function istMinutes(date: Date): number {
  const utc = date.getUTCHours() * 60 + date.getUTCMinutes();
  return (utc + 330) % 1440;
}

/** open_hours looks like "10:00-23:00" or "18:00-02:00" (crosses midnight), in IST. */
export function withinHours(openHours: string, date: Date): boolean {
  const [from, to] = openHours.split("-").map((t) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  });
  const now = istMinutes(date);
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

export function isOpenNow(restaurant: { is_open: boolean; open_hours: string }): boolean {
  if (!restaurant.is_open) return false;
  return !config.enforceOpenHours || withinHours(restaurant.open_hours, clock.now());
}
