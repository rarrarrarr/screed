import { afterEach, expect, spyOn, test } from "bun:test";
import { fetchWeather } from "./weather";

// The shape Open-Meteo returns, cut down to two hours. The numbers are made up,
// and nothing here goes over the network.
const SAMPLE = {
  current: {
    temperature_2m: 41.3,
    apparent_temperature: 35.8,
    weather_code: 61,
    wind_speed_10m: 9.4,
  },
  hourly: {
    time: [1_800_000_000, 1_800_003_600],
    temperature_2m: [41.2, 40.1],
    precipitation_probability: [80, 35],
  },
  daily: {
    temperature_2m_max: [45.6],
    temperature_2m_min: [33.2],
    sunrise: [1_799_990_000],
    sunset: [1_800_025_000],
  },
};

const fetchSpy = spyOn(globalThis, "fetch");
const reply = (body: unknown, status = 200) =>
  fetchSpy.mockResolvedValueOnce(Response.json(body, { status }));

afterEach(() => {
  fetchSpy.mockReset();
});

test("a forecast becomes what the page shows", async () => {
  reply(SAMPLE);
  expect(await fetchWeather("40.71", "-74.01")).toEqual({
    source: "Open-Meteo.com",
    fetchedAt: expect.any(Number),
    summary: "Light rain",
    tempF: 41.3,
    feelsLikeF: 35.8,
    windMph: 9.4,
    highF: 45.6,
    lowF: 33.2,
    sunrise: 1_799_990_000_000,
    sunset: 1_800_025_000_000,
    hours: [
      { time: 1_800_000_000_000, tempF: 41.2, precipPercent: 80 },
      { time: 1_800_003_600_000, tempF: 40.1, precipPercent: 35 },
    ],
  });
});

test("the request has the location and the units the page is labelled with", async () => {
  reply(SAMPLE);
  await fetchWeather("40.71", "-74.01");
  const query = new URL(String(fetchSpy.mock.calls[0]?.[0])).searchParams;
  expect(Object.fromEntries(query)).toMatchObject({
    latitude: "40.71",
    longitude: "-74.01",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    timeformat: "unixtime",
  });
});

const modelsAsked = () =>
  fetchSpy.mock.calls.map(([url]) =>
    new URL(String(url)).searchParams.get("models"),
  );

test("the forecast is the US blend, not Open-Meteo's own pick", async () => {
  reply(SAMPLE);
  await fetchWeather("40.71", "-74.01");
  expect(modelsAsked()).toEqual(["ncep_nbm_conus"]);
});

test("a place the US blend doesn't cover gets Open-Meteo's own pick", async () => {
  reply({ error: true, reason: "No data is available for this location" }, 400);
  reply(SAMPLE);
  expect((await fetchWeather("48.85", "2.35")).tempF).toBe(41.3);
  expect(modelsAsked()).toEqual(["ncep_nbm_conus", "best_match"]);
});

test("an unknown weather code is shown as a number, not hidden", async () => {
  reply({ ...SAMPLE, current: { ...SAMPLE.current, weather_code: 42 } });
  expect((await fetchWeather("40.71", "-74.01")).summary).toBe(
    "Weather code 42",
  );
});

test("an error from the service is thrown, so the last forecast is kept", async () => {
  reply({ error: true, reason: "Latitude must be in range" }, 400);
  await expect(fetchWeather("999", "0")).rejects.toThrow("Open-Meteo: 400");
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});
