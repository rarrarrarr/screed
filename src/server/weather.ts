import type { Weather } from "../types";

// To switch providers, change what fetchWeather() calls and keep returning the
// same Weather. Nothing else depends on where the data comes from.

const TIMEOUT_MS = 10_000;

/**
 * The US National Weather Service's blend of many models. Open-Meteo's own pick
 * for the US follows a single model, HRRR, which can be far off on its own: it
 * once held one temperature all night when the others fell by 5 degrees.
 */
const US_MODEL = "ncep_nbm_conus";
/** Open-Meteo's own pick, for places the US blend doesn't cover. */
const DEFAULT_MODEL = "best_match";
const NOT_COVERED = "No data is available for this location";

/** WMO weather codes, as listed at https://open-meteo.com/en/docs */
const SUMMARIES: Record<number, string> = {
  0: "Clear",
  1: "Mostly clear",
  2: "Partly cloudy",
  3: "Cloudy",
  45: "Fog",
  48: "Freezing fog",
  51: "Light drizzle",
  53: "Drizzle",
  55: "Heavy drizzle",
  56: "Freezing drizzle",
  57: "Freezing drizzle",
  61: "Light rain",
  63: "Rain",
  65: "Heavy rain",
  66: "Freezing rain",
  67: "Freezing rain",
  71: "Light snow",
  73: "Snow",
  75: "Heavy snow",
  77: "Snow grains",
  80: "Light showers",
  81: "Showers",
  82: "Heavy showers",
  85: "Snow showers",
  86: "Heavy snow showers",
  95: "Thunderstorm",
  96: "Thunderstorm, hail",
  99: "Thunderstorm, hail",
};

type Forecast = {
  current: {
    temperature_2m: number;
    apparent_temperature: number;
    weather_code: number;
    wind_speed_10m: number;
  };
  hourly: {
    time: number[];
    temperature_2m: number[];
    precipitation_probability: number[];
  };
  daily: {
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    sunrise: number[];
    sunset: number[];
  };
};

async function requestForecast(
  latitude: string,
  longitude: string,
  model: string,
): Promise<Response> {
  const query = new URLSearchParams({
    latitude,
    longitude,
    models: model,
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
    hourly: "temperature_2m,precipitation_probability",
    daily: "temperature_2m_max,temperature_2m_min,sunrise,sunset",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    timeformat: "unixtime",
    timezone: "auto",
    forecast_days: "1",
    forecast_hours: "24",
  });
  return fetch(`https://api.open-meteo.com/v1/forecast?${query}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** Throws if the forecast can't be fetched, so the caller can keep the last one. */
export async function fetchWeather(
  latitude: string,
  longitude: string,
): Promise<Weather> {
  let response = await requestForecast(latitude, longitude, US_MODEL);
  if (!response.ok) {
    const error = await response.text();
    if (!error.includes(NOT_COVERED))
      throw new Error(`Open-Meteo: ${response.status} ${error}`);
    response = await requestForecast(latitude, longitude, DEFAULT_MODEL);
    if (!response.ok)
      throw new Error(
        `Open-Meteo: ${response.status} ${await response.text()}`,
      );
  }

  const { current, hourly, daily } = (await response.json()) as Forecast;
  return {
    source: "Open-Meteo.com",
    fetchedAt: Date.now(),
    summary:
      SUMMARIES[current.weather_code] ?? `Weather code ${current.weather_code}`,
    tempF: current.temperature_2m,
    feelsLikeF: current.apparent_temperature,
    windMph: current.wind_speed_10m,
    highF: daily.temperature_2m_max[0]!,
    lowF: daily.temperature_2m_min[0]!,
    sunrise: daily.sunrise[0]! * 1000,
    sunset: daily.sunset[0]! * 1000,
    hours: hourly.time.map((time, i) => ({
      time: time * 1000,
      tempF: hourly.temperature_2m[i]!,
      precipPercent: hourly.precipitation_probability[i]!,
    })),
  };
}
