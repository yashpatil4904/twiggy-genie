const ROAD_FACTOR = 1.3; // streets are longer than the straight line
const SPEED_KMPH = 25;

export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(bLat - aLat) / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const travelMinutes = (km: number) => Math.ceil(((km * ROAD_FACTOR) / SPEED_KMPH) * 60);

/** ETA = prep time of the slowest dish + distance-based travel. */
export const etaMinutes = (prepMinutes: number, km: number) => prepMinutes + travelMinutes(km);

/** City centres, used when a profile gives only a city. */
export const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export function resolveCity(raw: string): string | null {
  const key = raw.trim().toLowerCase();
  const alias: Record<string, string> = { bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai" };
  return alias[key] ?? Object.keys(CITY_CENTRES).find((c) => c.toLowerCase() === key) ?? null;
}
