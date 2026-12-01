"use strict";

const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const CACHE_TTL = 30 * 60 * 1000;
const CACHE_PREFIX = "weather:forecast:";
const RECENT_KEY = "weather:recent";
const UNIT_KEY = "weather:unit";

const elements = {
  form: document.getElementById("search-form"),
  input: document.getElementById("city-input"),
  searchButton: document.getElementById("search-button"),
  unitButton: document.getElementById("unit-button"),
  message: document.getElementById("message"),
  resultsSection: document.getElementById("results-section"),
  results: document.getElementById("city-results"),
  recentSection: document.getElementById("recent-section"),
  recent: document.getElementById("recent-cities"),
  weather: document.getElementById("weather-section"),
  currentCard: document.getElementById("current-card"),
  cityName: document.getElementById("city-name"),
  description: document.getElementById("weather-description"),
  icon: document.getElementById("weather-icon"),
  temperature: document.getElementById("current-temperature"),
  feelsLike: document.getElementById("feels-like"),
  humidity: document.getElementById("humidity"),
  wind: document.getElementById("wind-speed"),
  cacheNote: document.getElementById("cache-note"),
  forecast: document.getElementById("forecast-grid")
};

// One shared WMO mapping for both current and forecast cards.
const WEATHER_GROUPS = [
  { codes: [0], description: "صاف", icon: "☀️" },
  { codes: [1, 2], description: "کمی ابری", icon: "⛅" },
  { codes: [3], description: "ابری", icon: "☁️" },
  { codes: [45, 48], description: "مه", icon: "🌫️" },
  { codes: [51, 53, 55, 56, 57], description: "نم‌نم باران", icon: "🌦️" },
  { codes: [61, 63, 65, 66, 67], description: "باران", icon: "🌧️" },
  { codes: [71, 73, 75, 77], description: "برف", icon: "❄️" },
  { codes: [80, 81, 82], description: "رگبار باران", icon: "🌧️" },
  { codes: [85, 86], description: "رگبار برف", icon: "🌨️" },
  { codes: [95, 96, 99], description: "رعد و برق", icon: "⛈️" }
];

let busy = false;
let activeCity = null;
let activeWeather = null;
let unit = readStorage(UNIT_KEY, "C") === "F" ? "F" : "C";
let recentCities = readStorage(RECENT_KEY, []);
if (!Array.isArray(recentCities)) recentCities = [];
recentCities = recentCities.filter(isCity).slice(0, 5);

// Read JSON from localStorage; tolerate missing, invalid, or blocked storage.
function readStorage(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

// Save JSON without breaking the website if storage is unavailable or full.
function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn("Unable to save weather data", error);
  }
}

// Validate the essential city fields before using a search or stored result.
function isCity(city) {
  return Boolean(city && typeof city.name === "string" &&
    Number.isFinite(city.latitude) && Number.isFinite(city.longitude));
}

// Derive a stable cache key from coordinates, not the user's search text.
function cityKey(city) {
  return `${city.latitude},${city.longitude}`;
}

// Look up a Persian weather description and icon, with an unknown fallback.
function weatherInfo(code) {
  return WEATHER_GROUPS.find(group => group.codes.includes(code)) ||
    { description: "نامشخص", icon: "❔" };
}

// Format a finite numeric value with Persian digits and a maximum of one decimal.
function number(value) {
  return Number.isFinite(value)
    ? new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 }).format(value)
    : "—";
}

// Convert Celsius locally if needed; the cached API response stays in Celsius.
function temperature(value) {
  if (!Number.isFinite(value)) return "—";
  const converted = unit === "F" ? value * 9 / 5 + 32 : value;
  return `${number(converted)} °${unit}`;
}

// Display a value with its unit, or a dash if the API value is missing.
function measurement(value, suffix) {
  return Number.isFinite(value) ? `${number(value)} ${suffix}` : "—";
}

// Use a local calendar date to prevent UTC date parsing from shifting weekdays.
function weekday(date, index) {
  return index === 0 ? "امروز" : new Date(`${date}T12:00:00`)
    .toLocaleDateString("fa-IR", { weekday: "long" });
}

// Show feedback in the page instead of calling alert().
function showMessage(text = "", type = "info") {
  elements.message.textContent = text;
  elements.message.classList.toggle("error", type === "error");
  elements.message.hidden = !text;
}

// Prevent duplicate requests from search, city results, and history buttons.
function setBusy(value) {
  busy = value;
  elements.searchButton.disabled = value;
  elements.searchButton.textContent = value ? "در حال دریافت…" : "جستجو";
  elements.form.setAttribute("aria-busy", String(value));
  for (const button of document.querySelectorAll("#city-results button, #recent-cities button")) {
    button.disabled = value;
  }
}

// Fetch JSON using GET and async/await, including HTTP error handling.
async function fetchJSON(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      referrerPolicy: "no-referrer"
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    console.error("Open-Meteo request failed:", url, error);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

// Use the first Open-Meteo endpoint to search up to five cities in Persian.
async function searchCities(query) {
  const params = new URLSearchParams({ name: query, count: "5", language: "fa" });
  const data = await fetchJSON(`${GEOCODING_URL}?${params}`);
  return Array.isArray(data.results) ? data.results.filter(isCity) : [];
}

// Use the second endpoint to get the required current and daily weather fields.
async function fetchWeather(city) {
  const params = new URLSearchParams({
    latitude: String(city.latitude),
    longitude: String(city.longitude),
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "7"
  });
  const data = await fetchJSON(`${FORECAST_URL}?${params}`);
  if (!validWeather(data)) throw new Error("Invalid forecast response");
  return data;
}

// Check the forecast structure before rendering or using cached data.
function validWeather(data) {
  const keys = ["time", "weather_code", "temperature_2m_max", "temperature_2m_min", "precipitation_probability_max"];
  return Boolean(data && data.current && data.daily &&
    keys.every(key => Array.isArray(data.daily[key]) && data.daily[key].length >= 7) &&
    data.daily.time.slice(0, 7).every(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(new Date(`${date}T12:00:00`).getTime())));
}

// Read a forecast cache entry and check its timestamp and response structure.
function getCachedWeather(city) {
  const cached = readStorage(CACHE_PREFIX + cityKey(city), null);
  return cached && Number.isFinite(cached.savedAt) && cached.savedAt <= Date.now() &&
    validWeather(cached.data) ? cached : null;
}

// Render a readable notice about fresh cache or stale offline fallback data.
function showCacheNote(cached, stale = false) {
  const note = elements.cacheNote;
  note.classList.toggle("stale", stale);
  note.hidden = !cached;
  if (!cached) { note.textContent = ""; return; }
  const minutes = Math.floor(Math.max(0, Date.now() - cached.savedAt) / 60000);
  note.textContent = `${stale ? "داده‌ی قدیمی" : "داده از حافظه‌ی موقت"} — دریافت شده ${number(minutes)} دقیقه پیش`;
}

// Store the last five distinct viewed cities, newest first.
function rememberCity(city) {
  recentCities = [city, ...recentCities.filter(item => cityKey(item) !== cityKey(city))].slice(0, 5);
  writeStorage(RECENT_KEY, recentCities);
  renderRecentCities();
}

// Build a city label with administrative region and country when available.
function cityLabel(city, includeRegion = true) {
  return [city.name, includeRegion ? city.admin1 : null, city.country].filter(Boolean).join("، ");
}

// Render recent city buttons; they bypass the geocoding API.
function renderRecentCities() {
  elements.recent.replaceChildren();
  elements.recentSection.hidden = recentCities.length === 0;
  for (const city of recentCities) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = city.name;
    button.title = cityLabel(city);
    button.disabled = busy;
    button.addEventListener("click", () => selectCity(city));
    elements.recent.append(button);
  }
}

// Show city, province and country for every ambiguous search result.
function renderCityResults(cities) {
  elements.results.replaceChildren();
  for (const city of cities) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = cityLabel(city);
    button.disabled = busy;
    button.addEventListener("click", () => selectCity(city));
    elements.results.append(button);
  }
  elements.resultsSection.hidden = false;
}

// Fill current weather card and switch its CSS class for day/night styling.
function renderCurrentWeather(city, data) {
  const current = data.current;
  const info = weatherInfo(current.weather_code);
  elements.cityName.textContent = cityLabel(city, false);
  elements.description.textContent = info.description;
  elements.icon.textContent = current.is_day === 0 && current.weather_code === 0 ? "🌙" : info.icon;
  elements.currentCard.classList.toggle("night", current.is_day === 0);
  elements.temperature.textContent = temperature(current.temperature_2m);
  elements.feelsLike.textContent = temperature(current.apparent_temperature);
  elements.humidity.textContent = measurement(current.relative_humidity_2m, data.current_units?.relative_humidity_2m || "%");
  elements.wind.textContent = measurement(current.wind_speed_10m, data.current_units?.wind_speed_10m || "km/h");
}

// Create a text-only DOM element to safely display API data.
function createText(tag, text, className = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

// Render seven cards from the daily object of parallel arrays.
function renderForecast(data) {
  const daily = data.daily;
  elements.forecast.replaceChildren();
  for (let i = 0; i < 7; i++) {
    const info = weatherInfo(daily.weather_code[i]);
    const card = document.createElement("article");
    card.className = "forecast-card";
    const icon = createText("span", info.icon, "forecast-icon");
    icon.setAttribute("aria-label", info.description);
    icon.setAttribute("role", "img");
    const high = createText("p", `بیشینه: ${temperature(daily.temperature_2m_max[i])}`, "high");
    const low = createText("p", `کمینه: ${temperature(daily.temperature_2m_min[i])}`, "low");
    card.append(createText("h3", weekday(daily.time[i], i)), icon, high, low,
      createText("p", `بارش: ${measurement(daily.precipitation_probability_max[i], "%")}`, "rain"));
    elements.forecast.append(card);
  }
}

// Render the selected city and remember its data for local unit switching.
function displayWeather(city, data) {
  activeCity = city;
  activeWeather = data;
  renderCurrentWeather(city, data);
  renderForecast(data);
  elements.weather.hidden = false;
}

// Load from cache if younger than 30 minutes; otherwise fetch fresh data.
// If the network fails, fall back to an older cache entry for this city only.
async function loadWeather(city) {
  elements.resultsSection.hidden = true;
  elements.weather.hidden = true;
  activeCity = null;
  activeWeather = null;
  showCacheNote(null);
  showMessage("در حال دریافت وضعیت هوا…");
  const cached = getCachedWeather(city);
  let data;
  if (cached && Date.now() - cached.savedAt < CACHE_TTL) {
    data = cached.data;
    showMessage();
    showCacheNote(cached);
  } else {
    try {
      data = await fetchWeather(city);
      writeStorage(CACHE_PREFIX + cityKey(city), { savedAt: Date.now(), data });
      showMessage();
    } catch (error) {
      console.error(error);
      if (!cached) {
        showMessage("دریافت وضعیت هوا ناموفق بود. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.", "error");
        return;
      }
      data = cached.data;
      showMessage("دریافت داده‌ی جدید ناموفق بود. آخرین داده‌ی ذخیره‌شده نمایش داده می‌شود.", "error");
      showCacheNote(cached, true);
    }
  }
  displayWeather(city, data);
  elements.input.value = city.name;
  rememberCity(city);
}

// Handle selecting a result or recent city while blocking concurrent requests.
async function selectCity(city) {
  if (busy) return;
  setBusy(true);
  try {
    await loadWeather(city);
  } finally {
    setBusy(false);
  }
}

// Handle both the search button and Enter without reloading the page.
async function handleSearch(event) {
  event.preventDefault();
  if (busy) return;
  const query = elements.input.value.trim();
  elements.resultsSection.hidden = true;
  if (!query) {
    showMessage("لطفاً نام شهر را وارد کنید.", "error");
    elements.input.focus();
    return;
  }
  elements.weather.hidden = true;
  activeCity = null;
  activeWeather = null;
  setBusy(true);
  showMessage("در حال جستجوی شهر…");
  try {
    const cities = await searchCities(query);
    if (cities.length === 0) {
      showMessage("شهری با این نام پیدا نشد", "error");
    } else if (cities.length === 1) {
      await loadWeather(cities[0]);
    } else {
      showMessage();
      renderCityResults(cities);
    }
  } catch (error) {
    console.error(error);
    showMessage("جستجوی شهر ناموفق بود. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.", "error");
  } finally {
    setBusy(false);
  }
}

// Update the unit button label to describe the next available conversion.
function updateUnitButton() {
  elements.unitButton.textContent = unit === "C" ? "تغییر به فارنهایت" : "تغییر به سلسیوس";
}

// Toggle units, persist the preference and re-render without any API request.
function toggleUnit() {
  unit = unit === "C" ? "F" : "C";
  writeStorage(UNIT_KEY, unit);
  updateUnitButton();
  if (activeCity && activeWeather) displayWeather(activeCity, activeWeather);
}

// Register the UI events and restore preferences, history and the last city.
async function initialize() {
  elements.form.addEventListener("submit", handleSearch);
  elements.unitButton.addEventListener("click", toggleUnit);
  updateUnitButton();
  renderRecentCities();
  if (recentCities.length > 0) {
    const lastCity = recentCities[0];
    elements.input.value = lastCity.name;
    await selectCity(lastCity);
  }
}

initialize();
