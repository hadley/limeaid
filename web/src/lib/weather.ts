// NOAA 1991–2020 Houston Intercontinental (USW00012960): rolling seven-day
// means of DLY-TMAX-NORMAL range from 63.2°F to 95.6°F.
export function weatherScore(mean: number | null): number {
  if (mean === null) return 0;
  return Math.max(-1, Math.min(1, (mean - 79.4) / 16.2));
}

export async function forecastHigh(week: string): Promise<number | null> {
  try {
    const response = await fetch(
      "https://api.open-meteo.com/v1/forecast?latitude=29.98&longitude=-95.36&daily=temperature_2m_max&temperature_unit=fahrenheit&timezone=America%2FChicago&forecast_days=16&past_days=7",
      { cache: "no-store", signal: AbortSignal.timeout(1500) },
    );
    if (!response.ok) return null;
    const { daily } = await response.json();
    const start = daily.time.indexOf(week);
    if (start === -1) return null;
    const highs: number[] = daily.temperature_2m_max.slice(start, start + 7);
    if (highs.length !== 7 || !highs.every(Number.isFinite)) return null;
    return highs.reduce((sum, high) => sum + high, 0) / 7;
  } catch {
    return null;
  }
}
