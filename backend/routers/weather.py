from datetime import datetime, timedelta
import time
from fastapi import APIRouter, HTTPException
import httpx

router = APIRouter(prefix="/api/weather", tags=["weather"])

# In-memory TTL cache to prevent shared-egress Render IPs from hitting Open-Meteo 429s
_WEATHER_CACHE: dict[tuple[float, float], tuple[float, dict]] = {}
_WEATHER_CACHE_TTL_SECONDS = 900  # 15 minutes for primary Open-Meteo responses
_FALLBACK_CACHE_TTL_SECONDS = 180  # 3 minutes for degraded fallback responses


def _wttr_code_to_wmo(code_wttr: int) -> int:
    if code_wttr == 113:
        return 1
    if code_wttr in (116, 119):
        return 2
    if code_wttr in (176, 263, 266):
        return 61
    if code_wttr in (293, 296, 299, 302, 305, 308):
        return 63
    if code_wttr in (200, 386, 389):
        return 95
    return 3


def _to_iso_sun_time(date_str: str, raw_time: str, fallback_hhmm: str) -> str:
    if not date_str:
        return raw_time
    try:
        parsed = datetime.strptime(raw_time.strip(), "%I:%M %p")
        return f"{date_str}T{parsed.strftime('%H:%M')}"
    except Exception:
        return f"{date_str}T{fallback_hhmm}"

async def _fetch_open_meteo(lat: float, lng: float, client: httpx.AsyncClient) -> dict:
    """Fetch weather from Open-Meteo (primary provider)."""
    url = (
        f"https://api.open-meteo.com/v1/forecast"
        f"?latitude={lat}&longitude={lng}"
        f"&current=temperature_2m,relative_humidity_2m,apparent_temperature,rain,precipitation,weather_code,is_day,wind_speed_10m,wind_direction_10m,surface_pressure,cloud_cover,visibility,uv_index,dew_point_2m,soil_temperature_0cm"
        f"&hourly=temperature_2m,weather_code,precipitation_probability,apparent_temperature,wind_speed_10m,visibility,is_day,relative_humidity_2m"
        f"&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant"
        f"&timezone=auto&forecast_days=10"
    )
    response = await client.get(url)
    if response.status_code == 429:
        raise Exception(f"Open-Meteo rate limit exceeded: {response.text[:100]}")
    if response.status_code != 200:
        raise Exception(f"Open-Meteo returned {response.status_code}: {response.text[:200]}")
    return response.json()

async def _fetch_wttr_fallback(lat: float, lng: float, client: httpx.AsyncClient) -> dict:
    """
    Fallback weather from wttr.in (free, no API key, no rate limits).
    Returns data in Open-Meteo-compatible structure so the frontend works unchanged.
    """
    url = f"https://wttr.in/{lat},{lng}?format=j1"
    response = await client.get(url)
    if response.status_code != 200:
        raise Exception(f"wttr.in returned {response.status_code}")
    data = response.json()

    try:
        cur = data["current_condition"][0]
        temp_c = float(cur.get("temp_C", 25))
        humidity = int(cur.get("humidity", 60))
        wind_kmph = float(cur.get("windspeedKmph", 10))
        wind_dir = float(cur.get("winddirDegree", 0))
        feels_c = float(cur.get("FeelsLikeC", temp_c))
        weather_code_wttr = int(cur.get("weatherCode", 113))
        # Map wttr.in code (close to WMO) to Open-Meteo weather_code
        wmo_code = 1 if weather_code_wttr == 113 else (
            2 if weather_code_wttr in [116, 119] else
            61 if weather_code_wttr in [176, 263, 266] else
            63 if weather_code_wttr in [293, 296, 299, 302, 305, 308] else
            95 if weather_code_wttr in [200, 386, 389] else 3
        )

        today = data.get("weather", [{}])[0]
        sunrise_str = today.get("astronomy", [{}])[0].get("sunrise", "06:00 AM")
        sunset_str = today.get("astronomy", [{}])[0].get("sunset", "06:00 PM")

        # Build daily & expanded hourly arrays from wttr.in 3-hourly forecast slots
        daily_dates, daily_max, daily_min, daily_codes = [], [], [], []
        daily_precip, daily_pop, daily_sunrise, daily_sunset = [], [], [], []
        hourly_times, hourly_temps, hourly_codes, hourly_pops = [], [], [], []
        hourly_feels, hourly_winds, hourly_vis, hourly_is_day, hourly_hum = [], [], [], [], []

        for day in data.get("weather", [])[:7]:
            date_str = day.get("date", "")
            astro = day.get("astronomy", [{}])[0] if day.get("astronomy") else {}
            d_sunrise = _to_iso_sun_time(date_str, astro.get("sunrise", "06:00 AM"), "06:00")
            d_sunset = _to_iso_sun_time(date_str, astro.get("sunset", "06:00 PM"), "18:00")

            daily_dates.append(date_str)
            daily_max.append(float(day.get("maxtempC", temp_c + 3)))
            daily_min.append(float(day.get("mintempC", temp_c - 3)))
            daily_sunrise.append(d_sunrise)
            daily_sunset.append(d_sunset)
            hourly_slots = day.get("hourly", [])
            hourly_rain = sum(float(h.get("precipMM", 0)) for h in hourly_slots)
            daily_precip.append(round(hourly_rain, 1))
            daily_pop.append(
                max((int(h.get("chanceofrain", 0)) for h in hourly_slots), default=0)
            )
            mid_slot = hourly_slots[len(hourly_slots) // 2] if hourly_slots else {}
            daily_codes.append(_wttr_code_to_wmo(int(mid_slot.get("weatherCode", weather_code_wttr))))

            if date_str and hourly_slots:
                for slot in hourly_slots:
                    base_hour = max(0, min(21, int(slot.get("time", 0)) // 100))
                    s_temp = float(slot.get("tempC", temp_c))
                    s_feels = float(slot.get("FeelsLikeC", s_temp))
                    s_code = _wttr_code_to_wmo(int(slot.get("weatherCode", weather_code_wttr)))
                    s_pop = int(slot.get("chanceofrain", 0))
                    s_wind = float(slot.get("windspeedKmph", wind_kmph)) * 0.2778
                    s_vis = float(slot.get("visibility", 10)) * 1000
                    s_hum = int(slot.get("humidity", humidity))
                    for offset in range(3):
                        hr = base_hour + offset
                        if hr >= 24:
                            continue
                        hourly_times.append(f"{date_str}T{hr:02d}:00")
                        hourly_temps.append(s_temp)
                        hourly_codes.append(s_code)
                        hourly_pops.append(s_pop)
                        hourly_feels.append(s_feels)
                        hourly_winds.append(s_wind)
                        hourly_vis.append(s_vis)
                        hourly_is_day.append(1 if 6 <= hr < 18 else 0)
                        hourly_hum.append(s_hum)

        if not hourly_times:
            start_dt = datetime.utcnow().replace(minute=0, second=0, microsecond=0)
            hourly_times = [(start_dt + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(48)]
            hourly_temps = [temp_c] * 48
            hourly_codes = [wmo_code] * 48
            hourly_pops = [daily_pop[0] if daily_pop else 20] * 48
            hourly_feels = [feels_c] * 48
            hourly_winds = [wind_kmph * 0.2778] * 48
            hourly_vis = [float(cur.get("visibility", 10)) * 1000] * 48
            hourly_is_day = [1 if 6 <= (start_dt + timedelta(hours=i)).hour < 18 else 0 for i in range(48)]
            hourly_hum = [humidity] * 48

        return {
            "latitude": lat,
            "longitude": lng,
            "current": {
                "temperature_2m": temp_c,
                "relative_humidity_2m": humidity,
                "apparent_temperature": feels_c,
                "rain": float(cur.get("precipMM", 0)),
                "precipitation": float(cur.get("precipMM", 0)),
                "weather_code": wmo_code,
                "is_day": 1,
                "wind_speed_10m": wind_kmph * 0.2778,  # km/h → m/s
                "wind_direction_10m": wind_dir,
                "surface_pressure": float(cur.get("pressure", 1013)),
                "cloud_cover": float(cur.get("cloudcover", 50)),
                "visibility": float(cur.get("visibility", 10)) * 1000,  # km → m
                "uv_index": float(cur.get("uvIndex", 5)),
                "dew_point_2m": temp_c - ((100 - humidity) / 5),
                "soil_temperature_0cm": temp_c,
            },
            "hourly": {
                "time": hourly_times,
                "temperature_2m": hourly_temps,
                "weather_code": hourly_codes,
                "precipitation_probability": hourly_pops,
                "apparent_temperature": hourly_feels,
                "wind_speed_10m": hourly_winds,
                "visibility": hourly_vis,
                "is_day": hourly_is_day,
                "relative_humidity_2m": hourly_hum,
            },
            "daily": {
                "time": daily_dates,
                "weather_code": daily_codes,
                "temperature_2m_max": daily_max,
                "temperature_2m_min": daily_min,
                "sunrise": daily_sunrise or [sunrise_str] * len(daily_dates),
                "sunset": daily_sunset or [sunset_str] * len(daily_dates),
                "uv_index_max": [float(cur.get("uvIndex", 5))] * len(daily_dates),
                "precipitation_sum": daily_precip,
                "precipitation_probability_max": daily_pop,
                "wind_speed_10m_max": [wind_kmph * 0.2778] * len(daily_dates),
                "wind_gusts_10m_max": [wind_kmph * 0.2778 * 1.5] * len(daily_dates),
                "wind_direction_10m_dominant": [wind_dir] * len(daily_dates),
            },
            "_source": "wttr.in (fallback)"
        }
    except Exception as e:
        raise Exception(f"wttr.in parse error: {e}")

def _clean_floats(obj, decimals=1):
    if isinstance(obj, float):
        return round(obj, decimals)
    elif isinstance(obj, dict):
        return {k: _clean_floats(v, decimals) for k, v in obj.items()}
    elif isinstance(obj, list):
        return [_clean_floats(v, decimals) for v in obj]
    return obj

@router.get("/current")
async def get_weather(lat: float = 21.1458, lng: float = 79.0882):
    cache_key = (round(lat, 2), round(lng, 2))
    cached = _WEATHER_CACHE.get(cache_key)
    now = time.time()
    if cached and cached[0] > now:
        return cached[1]

    print(f"[Weather] Fetching weather for lat={lat}, lng={lng}")
    async with httpx.AsyncClient(timeout=15.0) as client:
        # Primary: Open-Meteo
        try:
            data = await _fetch_open_meteo(lat, lng, client)
            cleaned = _clean_floats(data, 1)
            _WEATHER_CACHE[cache_key] = (now + _WEATHER_CACHE_TTL_SECONDS, cleaned)
            return cleaned
        except Exception as e:
            print(f"[Weather] Open-Meteo failed ({e}), trying wttr.in fallback...")

        # Fallback: wttr.in
        try:
            data = await _fetch_wttr_fallback(lat, lng, client)
            print(f"[Weather] wttr.in fallback succeeded for lat={lat}, lng={lng}")
            cleaned = _clean_floats(data, 1)
            _WEATHER_CACHE[cache_key] = (now + _FALLBACK_CACHE_TTL_SECONDS, cleaned)
            return cleaned
        except Exception as e2:
            print(f"[Weather] All weather providers failed: {e2}")
            if cached:
                return cached[1]
            raise HTTPException(status_code=502, detail=f"All weather providers failed. Last error: {str(e2)}")



@router.get("/airquality")
async def get_air_quality(lat: float = 21.1458, lng: float = 79.0882):
    """Fetch real-time air quality data (PM2.5, PM10, US AQI) from Open-Meteo."""
    try:
        url = (
            f"https://air-quality-api.open-meteo.com/v1/air-quality"
            f"?latitude={lat}&longitude={lng}"
            f"&current=pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone,us_aqi,european_aqi,dust,uv_index"
            f"&hourly=pm2_5,us_aqi"
            f"&timezone=auto"
        )
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(url)
            if response.status_code != 200:
                raise HTTPException(status_code=502, detail=f"AQ API: {response.status_code}")
            data = response.json()

        aqi = data.get("current", {}).get("us_aqi", 0) or 0
        pm25 = data.get("current", {}).get("pm2_5", 0) or 0

        if aqi <= 50:   label, color = "Good", "#4ade80"
        elif aqi <= 100: label, color = "Moderate", "#facc15"
        elif aqi <= 150: label, color = "Unhealthy for Sensitive", "#fb923c"
        elif aqi <= 200: label, color = "Unhealthy", "#f87171"
        elif aqi <= 300: label, color = "Very Unhealthy", "#c084fc"
        else:            label, color = "Hazardous", "#be185d"

        return {
            "aqi": round(aqi),
            "pm2_5": round(pm25, 1),
            "pm10": round(data.get("current", {}).get("pm10", 0) or 0, 1),
            "label": label,
            "color": color,
            "raw": data.get("current", {}),
        }
    except HTTPException:
        raise
    except Exception as e:
        print(f"[AirQuality] ERROR: {e}")
        return {"aqi": 0, "label": "Unknown", "color": "#94a3b8", "pm2_5": 0, "pm10": 0}

@router.get("/search")
async def search_location(query: str):
    """
    Search for a location by name using Open-Meteo Geocoding API.
    """
    print(f"Searching for: {query}")
    try:
        url = f"https://geocoding-api.open-meteo.com/v1/search?name={query}&count=5&language=en&format=json"
        print(f"URL: {url}")
        async with httpx.AsyncClient() as client:
            response = await client.get(url)
            print(f"Response Status: {response.status_code}")
            data = response.json()
            print(f"Data: {data}")
        
        if "results" not in data:
            return []
            
        return _clean_floats(data, 1)["results"]
    except Exception as e:
        print(f"Search ERROR: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to search location: {str(e)}")

@router.get("/reverse")
async def reverse_geocode(lat: float, lng: float):
    """
    Reverse geocodes coordinates with support for rural Indian agricultural tags
    (hamlet, suburb, locality, taluk, tehsil) and automatic failover to BigDataCloud.
    """
    async with httpx.AsyncClient(timeout=8.0) as client:
        # Attempt 1: OpenStreetMap Nominatim with expanded rural address support
        try:
            url = f"https://nominatim.openstreetmap.org/reverse?lat={lat}&lon={lng}&format=json&zoom=14"
            headers = {"User-Agent": "Krishi-Drishti-AgritechApp/1.0 (contact@krishidrishti.org)"}
            response = await client.get(url, headers=headers)

            if response.status_code == 200:
                data = response.json()
                addr = data.get("address", {})

                # Expanded rural/farming location tags — ordered by specificity
                city = (
                    addr.get("village") or
                    addr.get("hamlet") or
                    addr.get("suburb") or
                    addr.get("locality") or
                    addr.get("town") or
                    addr.get("city") or
                    addr.get("taluk") or
                    addr.get("tehsil") or
                    addr.get("county") or
                    None
                )
                district = addr.get("state_district") or addr.get("county") or addr.get("state") or ""

                if city:
                    print(f"[Geocode] Nominatim success: {city}, {district}")
                    return {"city": city, "district": district}
                else:
                    print(f"[Geocode] Nominatim returned no usable city tag. Full address: {addr}")
            else:
                print(f"[Geocode] Nominatim returned HTTP {response.status_code}")

        except Exception as e:
            print(f"[Geocode] Nominatim failed: {e}")

        # Attempt 2: BigDataCloud — free, no API key, high rate limit
        try:
            bdc_url = f"https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={lat}&longitude={lng}&localityLanguage=en"
            res = await client.get(bdc_url)
            if res.status_code == 200:
                data = res.json()
                locality = (
                    data.get("locality") or
                    data.get("city") or
                    data.get("principalSubdivision") or
                    None
                )
                district = data.get("principalSubdivision", "")
                if locality:
                    print(f"[Geocode] BigDataCloud success: {locality}, {district}")
                    return {"city": locality, "district": district}
        except Exception as e:
            print(f"[Geocode] BigDataCloud fallback failed: {e}")

    # Final fallback: return coordinate string
    print(f"[Geocode] All providers failed for {lat}, {lng}")
    return {"city": f"{lat:.2f}, {lng:.2f}", "district": ""}
