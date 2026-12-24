import { CITY_CENTRES } from "./geo.ts";

export interface Weather {
  city: string;
  temperature_c: number;
  precipitation_mm: number;
  summary: string;
  suggestion: string;
}

/** Pure mapping so tests do not need the network. */
export function suggestionFor(temperatureC: number, precipitationMm: number, hourIst: number): { summary: string; suggestion: string } {
  if (precipitationMm >= 0.5) return { summary: "rain", suggestion: "something hot and comforting, delivered soon" };
  if (temperatureC >= 32) return { summary: "hot", suggestion: "something light and cold, a drink or a dessert" };
  if (temperatureC <= 18) return { summary: "cool", suggestion: "a warm soup, dosa or biryani" };
  if (hourIst < 11) return { summary: "mild", suggestion: "a South Indian breakfast" };
  if (hourIst < 16) return { summary: "mild", suggestion: "something for lunch under ₹300" };
  if (hourIst < 19) return { summary: "mild", suggestion: "a street food snack under ₹200" };
  return { summary: "mild", suggestion: "a spicy dinner that arrives in 30 minutes" };
}

export async function weatherForCity(city: string): Promise<Weather> {
  const centre = CITY_CENTRES[city];
  if (!centre) throw new Error("unknown city");
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${centre.lat}&longitude=${centre.lng}` +
    `&current=temperature_2m,precipitation&timezone=Asia%2FKolkata`;
  const hourIst = new Date(Date.now() + 330 * 60_000).getUTCHours();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`weather ${res.status}`);
    const body = (await res.json()) as { current?: { temperature_2m?: number; precipitation?: number } };
    const temperature = Number(body.current?.temperature_2m ?? 26);
    const precipitation = Number(body.current?.precipitation ?? 0);
    const mapped = suggestionFor(temperature, precipitation, hourIst);
    return { city, temperature_c: temperature, precipitation_mm: precipitation, ...mapped };
  } catch {
    const mapped = suggestionFor(26, 0, hourIst);
    return { city, temperature_c: 26, precipitation_mm: 0, summary: mapped.summary, suggestion: mapped.suggestion };
  }
}
