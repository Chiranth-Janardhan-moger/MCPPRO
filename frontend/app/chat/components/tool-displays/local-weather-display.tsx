"use client";

import React, { useState } from "react";
import {
  MapPin,
  Cloud,
  CloudRain,
  CloudSun,
  Sun,
  CloudSnow,
  CloudLightning,
  Droplets,
  Wind,
  Loader2,
  TrendingUp,
  TrendingDown,
  Minus,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

export interface DailyWeather {
  date: string;
  label: string;
  maxC: number;
  minC: number;
  meanC: number;
  precipMm: number;
  weatherCode: number;
  condition: string;
  isToday: boolean;
}

export interface LocalWeatherResult {
  declined?: boolean;
  error?: string;
  locationName?: string;
  latitude?: number;
  longitude?: number;
  timezone?: string;
  current?: {
    tempC: number;
    feelsLikeC: number;
    humidity: number;
    windKmh: number;
    weatherCode: number;
    condition: string;
  };
  comparison?: {
    avg7DayMaxC: number;
    avg7DayMinC: number;
    avg7DayMeanC: number;
    deltaVsAvgC: number;
    total7DayPrecipMm: number;
    summary: string;
  };
  days?: DailyWeather[];
}

function describeWmoCode(code: number): string {
  if (code === 0) return "Clear sky";
  if (code <= 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Foggy";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Rain showers";
  if (code >= 85 && code <= 86) return "Snow showers";
  if (code >= 95) return "Thunderstorm";
  return "Cloudy";
}

function WeatherIcon({ code, className }: { code: number; className?: string }) {
  if (code === 0) return <Sun className={className} />;
  if (code <= 2) return <CloudSun className={className} />;
  if (code >= 95) return <CloudLightning className={className} />;
  if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) {
    return <CloudSnow className={className} />;
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return <CloudRain className={className} />;
  }
  return <Cloud className={className} />;
}

function formatDayLabel(isoDate: string, isToday: boolean): string {
  if (isToday) return "Today";
  const parsed = new Date(`${isoDate}T12:00:00`);
  return parsed.toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
}

async function fetchReverseCity(lat: number, lon: number): Promise<string> {
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(
        String(lat)
      )}&longitude=${encodeURIComponent(String(lon))}&localityLanguage=en`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
    const data = await res.json();
    const parts = [
      data.city || data.locality || data.principalSubdivision,
      data.countryName,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(", ") : `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  } catch {
    return `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  }
}

async function fetchOpenMeteoComparison(
  lat: number,
  lon: number,
  locationName: string
): Promise<LocalWeatherResult> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(lat))}` +
    `&longitude=${encodeURIComponent(String(lon))}` +
    `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code` +
    `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code` +
    `&past_days=7&forecast_days=1&timezone=auto`;

  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Weather API returned ${res.status}`);
  const data = await res.json();

  const times: string[] = data?.daily?.time || [];
  const maxes: number[] = data?.daily?.temperature_2m_max || [];
  const mins: number[] = data?.daily?.temperature_2m_min || [];
  const precips: number[] = data?.daily?.precipitation_sum || [];
  const codes: number[] = data?.daily?.weather_code || [];

  const days: DailyWeather[] = times.map((date, idx) => {
    const isToday = idx === times.length - 1;
    const maxC = Number(maxes[idx] ?? 0);
    const minC = Number(mins[idx] ?? 0);
    const weatherCode = Number(codes[idx] ?? 0);
    return {
      date,
      label: formatDayLabel(date, isToday),
      maxC: Math.round(maxC * 10) / 10,
      minC: Math.round(minC * 10) / 10,
      meanC: Math.round(((maxC + minC) / 2) * 10) / 10,
      precipMm: Math.round(Number(precips[idx] ?? 0) * 10) / 10,
      weatherCode,
      condition: describeWmoCode(weatherCode),
      isToday,
    };
  });

  const past7 = days.slice(0, Math.max(days.length - 1, 0));
  const avg = (arr: number[]) =>
    arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : 0;

  const avg7DayMaxC = avg(past7.map((d) => d.maxC));
  const avg7DayMinC = avg(past7.map((d) => d.minC));
  const avg7DayMeanC = avg(past7.map((d) => d.meanC));
  const total7DayPrecipMm = Math.round(past7.reduce((s, d) => s + d.precipMm, 0) * 10) / 10;

  const tempC = Math.round(Number(data?.current?.temperature_2m ?? 0) * 10) / 10;
  const feelsLikeC = Math.round(Number(data?.current?.apparent_temperature ?? tempC) * 10) / 10;
  const currentCode = Number(data?.current?.weather_code ?? 0);
  const deltaVsAvgC = Math.round((tempC - avg7DayMeanC) * 10) / 10;

  const summary =
    Math.abs(deltaVsAvgC) < 0.5
      ? `Today (${tempC}°C) is close to the past 7-day average (${avg7DayMeanC}°C).`
      : deltaVsAvgC > 0
      ? `Today (${tempC}°C) is ${deltaVsAvgC}°C warmer than the past 7-day average (${avg7DayMeanC}°C).`
      : `Today (${tempC}°C) is ${Math.abs(deltaVsAvgC)}°C cooler than the past 7-day average (${avg7DayMeanC}°C).`;

  return {
    locationName,
    latitude: lat,
    longitude: lon,
    timezone: data?.timezone,
    current: {
      tempC,
      feelsLikeC,
      humidity: Math.round(Number(data?.current?.relative_humidity_2m ?? 0)),
      windKmh: Math.round(Number(data?.current?.wind_speed_10m ?? 0) * 10) / 10,
      weatherCode: currentCode,
      condition: describeWmoCode(currentCode),
    },
    comparison: {
      avg7DayMaxC,
      avg7DayMinC,
      avg7DayMeanC,
      deltaVsAvgC,
      total7DayPrecipMm,
      summary,
    },
    days,
  };
}

interface LocalWeatherDisplayProps {
  state: "call" | "partial-call" | "result";
  args?: { reason?: string };
  result?: LocalWeatherResult;
  onResolve?: (result: LocalWeatherResult) => void;
}

export function LocalWeatherDisplay({
  state,
  args,
  result,
  onResolve,
}: LocalWeatherDisplayProps) {
  const [busy, setBusy] = useState(false);
  const [cityInput, setCityInput] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const handleAllowLocation = () => {
    if (!onResolve) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocalError("Location access is unavailable in this browser. Enter your city below.");
      return;
    }

    setBusy(true);
    setLocalError(null);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const lat = position.coords.latitude;
          const lon = position.coords.longitude;
          const cityName = await fetchReverseCity(lat, lon);
          const payload = await fetchOpenMeteoComparison(lat, lon, cityName);
          onResolve(payload);
        } catch (err: any) {
          setLocalError(err?.message || "Failed to fetch weather data. Try entering a city.");
        } finally {
          setBusy(false);
        }
      },
      (err) => {
        setBusy(false);
        setLocalError(
          err.code === err.PERMISSION_DENIED
            ? "Location permission was denied. You can enter your city below instead."
            : "Could not detect your location. Enter your city below instead."
        );
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
    );
  };

  const handleCityLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = cityInput.trim();
    if (!q || !onResolve) return;

    setBusy(true);
    setLocalError(null);
    try {
      const geoRes = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
          q
        )}&count=1&language=en&format=json`,
        { signal: AbortSignal.timeout(6000) }
      );
      if (!geoRes.ok) throw new Error("City lookup failed.");
      const geo = await geoRes.json();
      const hit = geo?.results?.[0];
      if (!hit) {
        setLocalError(`Could not find "${q}". Try a nearby city name.`);
        setBusy(false);
        return;
      }
      const label = [hit.name, hit.admin1, hit.country].filter(Boolean).join(", ");
      const payload = await fetchOpenMeteoComparison(hit.latitude, hit.longitude, label);
      onResolve(payload);
    } catch (err: any) {
      setLocalError(err?.message || "Failed to fetch weather for that city.");
    } finally {
      setBusy(false);
    }
  };

  const handleDecline = () => {
    if (!onResolve) return;
    onResolve({ declined: true });
  };

  // Interactive permission prompt
  if (state !== "result") {
    return (
      <div className="my-2 w-full rounded-2xl border border-blue-200 dark:border-blue-800/60 bg-gradient-to-br from-blue-50/90 via-white to-sky-50/80 dark:from-blue-950/30 dark:via-zinc-900 dark:to-sky-950/20 p-4 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <MapPin className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <h4 className="text-sm font-semibold text-foreground">
              Can I access your location?
            </h4>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {args?.reason ||
                "Allow location access so I can fetch today's real-time weather and compare it with the past 7 days."}
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy || !onResolve}
            onClick={handleAllowLocation}
            className="bg-blue-600 hover:bg-blue-700 text-white gap-1.5"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <MapPin className="h-3.5 w-3.5" />
            )}
            <span>{busy ? "Checking weather..." : "Allow Location"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !onResolve}
            onClick={handleDecline}
          >
            No thanks
          </Button>
        </div>

        <form onSubmit={handleCityLookup} className="mt-3 flex items-center gap-2">
          <Input
            value={cityInput}
            onChange={(e) => setCityInput(e.target.value)}
            placeholder="Or enter a city name (e.g., Bengaluru)"
            disabled={busy}
            className="h-8 text-xs bg-background/80"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={busy || !cityInput.trim() || !onResolve}
            className="h-8 px-3 text-xs gap-1 shrink-0"
          >
            <Search className="h-3 w-3" />
            Check
          </Button>
        </form>

        {localError && (
          <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
            {localError}
          </p>
        )}
      </div>
    );
  }

  // Declined state
  if (result?.declined) {
    return (
      <div className="my-1.5 inline-flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <MapPin className="h-3.5 w-3.5" />
        <span>Location access declined. Ask for a specific city anytime.</span>
      </div>
    );
  }

  // Error or missing payload
  if (!result?.current || !result?.days || !result?.comparison) {
    return null;
  }

  const { current, comparison, days } = result;
  const globalMin = Math.min(...days.map((d) => d.minC));
  const globalMax = Math.max(...days.map((d) => d.maxC));
  const range = Math.max(globalMax - globalMin, 1);
  const delta = comparison.deltaVsAvgC;
  const TrendIcon = Math.abs(delta) < 0.5 ? Minus : delta > 0 ? TrendingUp : TrendingDown;

  return (
    <div className="my-2 w-full rounded-2xl border border-blue-200/80 dark:border-zinc-800 bg-gradient-to-br from-sky-50/70 via-white to-blue-50/40 dark:from-zinc-900 dark:via-zinc-900/90 dark:to-blue-950/20 p-4 shadow-sm space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-400">
            <MapPin className="h-3.5 w-3.5" />
            <span>{result.locationName}</span>
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-bold tracking-tight text-foreground">
              {current.tempC}°C
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <WeatherIcon code={current.weatherCode} className="h-4 w-4 text-sky-500" />
              {current.condition}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
            <span>Feels like {current.feelsLikeC}°C</span>
            <span className="inline-flex items-center gap-1">
              <Droplets className="h-3 w-3 text-blue-500" />
              {current.humidity}%
            </span>
            <span className="inline-flex items-center gap-1">
              <Wind className="h-3 w-3 text-cyan-500" />
              {current.windKmh} km/h
            </span>
          </div>
        </div>

        <Badge
          variant="outline"
          className={`gap-1 px-2.5 py-1 text-xs font-medium ${
            Math.abs(delta) < 0.5
              ? "bg-muted text-foreground"
              : delta > 0
              ? "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800"
              : "bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800"
          }`}
        >
          <TrendIcon className="h-3.5 w-3.5" />
          <span>
            {Math.abs(delta) < 0.5
              ? "Near 7-day avg"
              : `${delta > 0 ? "+" : ""}${delta}°C vs 7-day avg (${comparison.avg7DayMeanC}°C)`}
          </span>
        </Badge>
      </div>

      {/* 7-Day vs Today range strip */}
      <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5 pt-2 border-t border-border/60">
        {days.map((day) => {
          const bottomPct = ((day.minC - globalMin) / range) * 100;
          const heightPct = Math.max(((day.maxC - day.minC) / range) * 100, 12);
          return (
            <div
              key={day.date}
              className={`flex flex-col items-center gap-1 rounded-xl p-1.5 text-center ${
                day.isToday
                  ? "bg-blue-600/10 border border-blue-500/40"
                  : "bg-muted/30"
              }`}
            >
              <span
                className={`text-[10px] font-medium truncate w-full ${
                  day.isToday ? "text-blue-700 dark:text-blue-300 font-semibold" : "text-muted-foreground"
                }`}
              >
                {day.label}
              </span>
              <WeatherIcon
                code={day.weatherCode}
                className={`h-3.5 w-3.5 ${day.isToday ? "text-blue-600 dark:text-blue-400" : "text-sky-500/80"}`}
              />
              <span className="text-[10px] font-semibold text-foreground">
                {Math.round(day.maxC)}°
              </span>
              <div className="relative h-12 w-2 rounded-full bg-muted overflow-hidden">
                <div
                  className={`absolute inset-x-0 rounded-full ${
                    day.isToday
                      ? "bg-gradient-to-t from-blue-600 to-cyan-400"
                      : "bg-gradient-to-t from-sky-500/70 to-amber-400/80"
                  }`}
                  style={{
                    bottom: `${bottomPct}%`,
                    height: `${Math.min(heightPct, 100 - bottomPct)}%`,
                  }}
                />
              </div>
              <span className="text-[10px] text-muted-foreground">
                {Math.round(day.minC)}°
              </span>
              {day.precipMm > 0 && (
                <span className="text-[9px] text-blue-600 dark:text-blue-400">
                  {day.precipMm}mm
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
