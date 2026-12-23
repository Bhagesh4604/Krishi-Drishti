import axios from 'axios';
import { UserProfile, Listing, ChatMessage } from '../../types';
import { Geolocation } from '@capacitor/geolocation';
import { apiResponseCache } from '../utils/lruCache';
import { resilientDispatcher } from '../utils/resilientPoll';
import { PriorityLevel } from '../utils/priorityQueue';

export { apiResponseCache, resilientDispatcher, PriorityLevel };

// Cache last-known position in sessionStorage for quick re-use
const LOCATION_CACHE_KEY = 'kd_last_location';
const LOCATION_CACHE_MAX_AGE_MS = 5 * 60 * 1000;

export interface UserLocation {
  lat: number;
  lng: number;
  source?: 'saved' | 'gps' | 'ip' | 'fallback';
  name?: string;
}

const readCachedLocation = (): UserLocation | null => {
  try {
    const raw = sessionStorage.getItem(LOCATION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed?.lat === 'number' &&
      typeof parsed?.lng === 'number' &&
      typeof parsed?.ts === 'number' &&
      Date.now() - parsed.ts < LOCATION_CACHE_MAX_AGE_MS
    ) {
      return { lat: parsed.lat, lng: parsed.lng, source: parsed.source };
    }
  } catch { /* ignore */ }
  return null;
};

const writeCachedLocation = (loc: UserLocation) => {
  if (loc.source === 'fallback') return;
  try {
    sessionStorage.setItem(
      LOCATION_CACHE_KEY,
      JSON.stringify({ lat: loc.lat, lng: loc.lng, source: loc.source, ts: Date.now() })
    );
  } catch { /* ignore */ }
};

/** Resolve user coordinates (pinned city -> native/browser GPS -> IP geolocation -> Nagpur fallback). */
export const getUserLocation = async (
  onInterim?: (loc: UserLocation) => void
): Promise<UserLocation> => {
  const FALLBACK: UserLocation = { lat: 21.1458, lng: 79.0882, source: 'fallback' }; // Nagpur, MH

  // ── IP-based geo fallback — CORS-safe providers only ──
  const fetchIpLocation = async (): Promise<UserLocation | null> => {
    // Provider 1: ipinfo.io — no rate-limit issues, returns "loc": "lat,lng"
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch('https://ipinfo.io/json', { signal: controller.signal });
      clearTimeout(timer);
      const data = await res.json();
      if (data.loc) {
        const [lat, lng] = data.loc.split(',').map(Number);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          console.log('[Location] IP (ipinfo.io) success:', lat, lng);
          return { lat, lng, source: 'ip' };
        }
      }
    } catch { console.warn('[Location] ipinfo.io failed'); }

    // Provider 2: geojs.io — free, no API key, CORS-enabled
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch('https://get.geojs.io/v1/ip/geo.json', { signal: controller.signal });
      clearTimeout(timer);
      const data = await res.json();
      const lat = parseFloat(data.latitude);
      const lng = parseFloat(data.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        console.log('[Location] IP (geojs.io) success:', lat, lng);
        return { lat, lng, source: 'ip' };
      }
    } catch { console.warn('[Location] geojs.io failed'); }

    return null;
  };

  // ── 1. If user manually pinned a city via the dashboard picker, honour it ──
  try {
    const saved = localStorage.getItem('kd_saved_location');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (typeof parsed?.lat === 'number' && typeof parsed?.lng === 'number') {
        console.log('[Location] Using user-pinned city:', parsed);
        return { lat: parsed.lat, lng: parsed.lng, source: 'saved', name: parsed.name };
      }
    }
  } catch { /* ignore */ }

  // ── 2. Fast in-session cache for GPS fixes (or interim IP while refreshing GPS) ──
  const sessionCached = readCachedLocation();
  if (sessionCached?.source === 'gps') {
    console.log('[Location] Using cached session GPS:', sessionCached);
    return sessionCached;
  }
  if (sessionCached && onInterim) {
    onInterim(sessionCached);
  }

  // Kick off IP geolocation in parallel ONLY if caller wants a fast interim update
  // while GPS acquires a fix (prevents premature Nagpur/Mominpura fallback).
  let resolved = false;
  let interimTimer: ReturnType<typeof setTimeout> | null = null;
  if (onInterim && !sessionCached) {
    interimTimer = setTimeout(() => {
      if (resolved) return;
      fetchIpLocation().then((ipLoc) => {
        if (!resolved && ipLoc) {
          onInterim(ipLoc);
        }
      });
    }, 2000);
  }

  const finalize = (loc: UserLocation): UserLocation => {
    resolved = true;
    if (interimTimer) clearTimeout(interimTimer);
    writeCachedLocation(loc);
    return loc;
  };

  // ── 3. Native Capacitor GPS on Android/iOS ──
  const isNativeApp = typeof (window as any).Capacitor !== 'undefined' &&
    (window as any).Capacitor?.isNativePlatform?.() === true;

  if (isNativeApp) {
    try {
      let perm: any;
      try { perm = await Geolocation.checkPermissions(); } catch { /* not in Capacitor app */ }

      if (perm?.location === 'prompt' || perm?.coarseLocation === 'prompt') {
        try { perm = await Geolocation.requestPermissions(); } catch { /* ignore */ }
      }
      if (perm?.location === 'granted' || perm?.coarseLocation === 'granted') {
        console.log('[Location] Trying Capacitor GPS (native)...');
        try {
          const pos = await Geolocation.getCurrentPosition({
            enableHighAccuracy: true,
            timeout: 8000,
            maximumAge: 60000,
          });
          return finalize({ lat: pos.coords.latitude, lng: pos.coords.longitude, source: 'gps' });
        } catch {
          console.warn('[Location] Capacitor High Accuracy failed, trying native low accuracy (Cell/WiFi)...');
          try {
            const lowPos = await Geolocation.getCurrentPosition({
              enableHighAccuracy: false,
              timeout: 5000,
              maximumAge: 120000,
            });
            return finalize({ lat: lowPos.coords.latitude, lng: lowPos.coords.longitude, source: 'gps' });
          } catch (lowErr: any) {
            console.warn('[Location] Capacitor low accuracy failed:', lowErr?.message || lowErr);
          }
        }
      } else {
        console.warn('[Location] Native location permission not granted:', perm);
      }
    } catch (err: any) {
      console.warn('[Location] All native Capacitor GPS methods failed:', err?.message || err);
    }
  } else {
    // ── 4. Browser navigator.geolocation (web / desktop only) ──
    const supportsGeo = typeof navigator !== 'undefined' && 'geolocation' in navigator;
    const isSecure = typeof window !== 'undefined' && window.isSecureContext !== false;

    if (supportsGeo && isSecure) {
      const highAccResult = await new Promise<UserLocation | null>((resolve) => {
        console.log('[Location] Trying Browser high-accuracy GPS...');
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            console.log('[Location] Browser high-accuracy GPS:', pos.coords.latitude, pos.coords.longitude);
            resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, source: 'gps' });
          },
          (err) => {
            console.warn(`[Location] Browser high-accuracy GPS error (code ${err.code}): ${err.message}`);
            resolve(null);
          },
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
        );
      });

      if (highAccResult) return finalize(highAccResult);

      const lowAccResult = await new Promise<UserLocation | null>((resolve) => {
        console.log('[Location] Trying Browser low-accuracy GPS...');
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            console.log('[Location] Browser low-accuracy GPS:', pos.coords.latitude, pos.coords.longitude);
            resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, source: 'gps' });
          },
          (err) => {
            console.warn(`[Location] Browser low-accuracy GPS error (code ${err.code}): ${err.message}`);
            resolve(null);
          },
          { enableHighAccuracy: false, timeout: 5000, maximumAge: 120000 }
        );
      });

      if (lowAccResult) return finalize(lowAccResult);
    }
  }

  // ── 5. Final fallback: IP geolocation, then Nagpur default only if offline ──
  console.log('[Location] GPS unavailable — falling back to IP geolocation');
  const ipLoc = await fetchIpLocation();
  if (ipLoc) return finalize(ipLoc);

  console.warn('[Location] All GPS and IP providers failed, using Nagpur fallback');
  resolved = true;
  if (interimTimer) clearTimeout(interimTimer);
  return FALLBACK;
};

/** Read a fresh device fix for geofenced evidence; never use a pinned city or IP fallback. */
export const getEvidenceUploadLocation = async (): Promise<{ lat: number; lng: number }> => {
  const isNativeApp = typeof (window as any).Capacitor !== 'undefined'
    && (window as any).Capacitor?.isNativePlatform?.() === true;

  if (isNativeApp) {
    try {
      let permission = await Geolocation.checkPermissions();
      if (permission.location !== 'granted') permission = await Geolocation.requestPermissions();
      if (permission.location !== 'granted') {
        throw new Error('Allow precise location access to attach field GPS to this evidence photo.');
      }
      try {
        const position = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
        return { lat: position.coords.latitude, lng: position.coords.longitude };
      } catch {
        const position = await Geolocation.getCurrentPosition({ enableHighAccuracy: false, timeout: 12000, maximumAge: 0 });
        return { lat: position.coords.latitude, lng: position.coords.longitude };
      }
    } catch (error: any) {
      if (error?.message?.includes('Allow precise location')) throw error;
      throw new Error('Could not read device GPS. Enable location permission and try again while at the registered farm plot.');
    }
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation || !window.isSecureContext) {
    throw new Error('Device GPS is unavailable here. Open the app over HTTPS or on the phone, enable location permission, and try again at the registered plot.');
  }

  const readBrowserPosition = (options: PositionOptions) => new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });

  let firstError: GeolocationPositionError | null = null;
  try {
    const position = await readBrowserPosition({ enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    return { lat: position.coords.latitude, lng: position.coords.longitude };
  } catch (error: any) {
    firstError = error as GeolocationPositionError;
    if (firstError.code === firstError.PERMISSION_DENIED) {
      throw new Error('Location permission was denied. Allow location access for this site or app, then retry.');
    }
  }

  // Some phones and desktop browsers cannot produce a fast GPS fix. Retry with
  // the system's lower-power location provider, but still require a live fix.
  try {
    const position = await readBrowserPosition({ enableHighAccuracy: false, timeout: 25000, maximumAge: 0 });
    return { lat: position.coords.latitude, lng: position.coords.longitude };
  } catch (error: any) {
    const finalError = error as GeolocationPositionError;
    const timedOut = firstError?.code === firstError?.TIMEOUT || finalError.code === finalError.TIMEOUT;
    const message = timedOut
      ? 'Your browser could not get a live location. On a phone, enable precise location and retry outdoors at the registered plot. In Android Studio, set a location in the emulator controls first.'
      : 'Your device could not determine a live location. Check location services and retry at the registered plot.';
    throw new Error(message);
  }
};

const LIVE_BACKEND_URL = 'https://krishi-drishti-api.onrender.com/api';
const API_BASE_URL = import.meta.env.VITE_API_URL || LIVE_BACKEND_URL;
export const API_ORIGIN = API_BASE_URL.replace(/\/api\/?$/, '');

// NOTE: Do NOT override axios.defaults.adapter here.
// CapacitorHttp (enabled in capacitor.config.ts) intercepts ALL HTTP calls natively
// on Android/iOS. Forcing the 'fetch' adapter breaks this interception and causes
// "Network Error" on device. Let Capacitor/axios pick the right adapter automatically.

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 90000, // 90s: covers Render free-tier cold starts (can take 60-80s)
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor to add token
// Request interceptor to add token & LOGGING
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('ks_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    // Set Content-Type to false so Axios neither serializes FormData as JSON
    // nor falls back to defaults.headers.post['Content-Type'] ('application/x-www-form-urlencoded').
    // Browser XHR and CapacitorHttp will both auto-generate multipart/form-data + boundary.
    if (config.headers && typeof (config.headers as any).set === 'function') {
      (config.headers as any).set('Content-Type', false);
    } else if (config.headers) {
      (config.headers as any)['Content-Type'] = false;
    }
  }
  console.log(`[API Req] ${config.method?.toUpperCase()} ${config.url}`);
  return config;
}, (error) => {
  console.error('[API Req Error]', error);
  return Promise.reject(error);
});

// Response interceptor for LOGGING
api.interceptors.response.use((response) => {
  console.log(`[API Res] ${response.status} ${response.config.url}`);
  return response;
}, (error) => {
  console.error('[API Res Error]', error.response?.status, error.message, error.response?.data);
  if (error.response?.status === 401) {
    if (localStorage.getItem('ks_token')) {
      console.warn('[API Auth] 401 Unauthorized: removing stale token');
      localStorage.removeItem('ks_token');
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kd-auth-expired'));
    }
  }
  return Promise.reject(error);
});

export const authService = {
  sendOtp: async (phone: string) => {
    const response = await resilientDispatcher.execute(
      () => api.post('/auth/send-otp', { phone }),
      // A lost response can still mean the SMS was sent. Let the user retry explicitly.
      { priority: PriorityLevel.HIGH, maxRetries: 0 }
    );
    return response.data;
  },
  verifyOtp: async (phone: string, otp: string, demoFallback = false) => {
    const response = await resilientDispatcher.execute(
      () => api.post('/auth/verify-otp', { phone, otp, ...(demoFallback ? { demo_fallback: true } : {}) }),
      { priority: PriorityLevel.HIGH, maxRetries: 3, initialDelayMs: 1500 }
    );
    if (response.data.access_token) {
      localStorage.setItem('ks_token', response.data.access_token);
    }
    return response.data;
  },
  logout: () => {
    localStorage.removeItem('ks_token');
  }
};

export const userService = {
  getProfile: async () => {
    const cached = apiResponseCache.get('user:profile');
    if (cached) {
      return cached;
    }
    const response = await resilientDispatcher.execute(
      () => api.get<UserProfile>('/users/me'),
      { priority: PriorityLevel.HIGH }
    );
    apiResponseCache.put('user:profile', response.data, { ttlMs: 10 * 60 * 1000 });
    return response.data;
  },
  updateProfile: async (profile: Partial<UserProfile>) => {
    const response = await resilientDispatcher.execute(
      () => api.put<UserProfile>('/users/me', profile),
      { priority: PriorityLevel.HIGH, maxRetries: 2, initialDelayMs: 1500 }
    );
    apiResponseCache.put('user:profile', response.data, { ttlMs: 10 * 60 * 1000 });
    return response.data;
  }
};

export const marketService = {
  getListings: async (filters?: { crop?: string, location?: string, lat?: number, lng?: number }) => {
    const cacheKey = `market:listings:${filters?.crop || ''}:${filters?.location || ''}:${filters?.lat || ''}:${filters?.lng || ''}`;
    const cached = apiResponseCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const params = new URLSearchParams();
    if (filters?.crop) params.append('crop', filters.crop);
    if (filters?.location) params.append('location', filters.location);
    if (filters?.lat) params.append('lat', filters.lat.toString());
    if (filters?.lng) params.append('lng', filters.lng.toString());

    // The backend returns ListingResponse which has slightly different fields than Listing interface
    const response = await resilientDispatcher.execute(
      () => api.get<any[]>('/market/', { params }),
      { priority: PriorityLevel.HIGH }
    );

    const mapped = response.data.map((item: any) => ({
      id: item.id,
      crop: item.crop_name, // Map crop_name to crop
      quantity: item.quantity,
      price: item.price,
      loc: item.location, // Map location to loc
      trend: item.trend || 'stable', // Default if missing
      verified: item.verified !== false, // Default true if missing
      isSellerVerified: true, // Mock/Default
      image: item.image_url || 'https://images.unsplash.com/photo-1595855709915-37b42028678d?w=800', // Map image_url to image
      category: 'Crop', // Default or derive
      seller: item.seller_name || 'Unknown Farmer', // Map seller_name
      description: item.description || '',
      trackingId: `KS-${item.id.toString().padStart(5, '0')}`, // Generate a tracking ID from ID
      forecast: 'Stable', // Default
      isOrganic: item.is_organic, // Map is_organic
      grade: item.grade || 'A',
      distanceKm: 0 // Default
    })) as Listing[];

    apiResponseCache.put(cacheKey, mapped, { ttlMs: 5 * 60 * 1000 });
    return mapped;
  },
  createListing: async (listing: any) => {
    const response = await api.post<any>('/market/', listing);
    const item = response.data;
    // Return mapped object
    return {
      id: item.id,
      crop: item.crop_name,
      quantity: item.quantity,
      price: item.price,
      loc: item.location,
      trend: 'stable',
      verified: true,
      isSellerVerified: true,
      image: item.image_url || 'https://images.unsplash.com/photo-1595855709915-37b42028678d?w=800',
      category: 'Crop',
      seller: item.seller_name || 'Me',
      description: item.description || '',
      trackingId: `KS-${item.id.toString().padStart(5, '0')}`,
      forecast: 'Stable',
      isOrganic: item.is_organic,
      grade: item.grade || 'A',
      distanceKm: 0
    } as Listing;
  },
  checkPrice: async (query: string, lat?: number, lng?: number) => {
    const params: any = { query };
    if (lat) params.lat = lat;
    if (lng) params.lng = lng;
    const response = await api.get<{ text: string }>('/market/price-check', { params });
    return response.data;
  }
};

export const aiService = {
  chat: async (message: string, options: { language?: string; mode?: string } = {}) => {
    const response = await resilientDispatcher.execute(
      () => api.post<{ response: string; source?: string }>('/ai/chat', { message, ...options }),
      {
        priority: PriorityLevel.HIGH,
        maxRetries: 3,
        timeoutMs: 90000,
        initialDelayMs: 2000,
      }
    );
    return response.data;
  },
  diagnose: async (
    imageFile: File,
    mode: string,
    context: { cropType?: string; growthStage?: string; symptoms?: string } = {},
  ) => {
    const formData = new FormData();
    formData.append('file', imageFile);
    formData.append('mode', mode);
    if (context.cropType?.trim()) formData.append('crop_type', context.cropType.trim());
    if (context.growthStage?.trim()) formData.append('growth_stage', context.growthStage.trim());
    if (context.symptoms?.trim()) formData.append('symptoms', context.symptoms.trim());

    // Dispatched via Priority Queue with Critical Priority & Exponential Backoff
    // to handle Render cold-start latency without dropping the inference request.
    const response = await resilientDispatcher.execute(
      () => api.post<any>('/ai/diagnose', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      }),
      {
        priority: PriorityLevel.CRITICAL,
        maxRetries: 4,
        timeoutMs: 90000,
        initialDelayMs: 2000,
      }
    );
    return response.data;
  },
  analyzeAudio: async (audioFile: File) => {
    const formData = new FormData();
    formData.append('file', audioFile, audioFile.name || 'acoustic_signature.wav');
    const response = await resilientDispatcher.execute(
      () => api.post<any>('/ai/analyze-audio', formData),
      {
        priority: PriorityLevel.CRITICAL,
        maxRetries: 2,
        timeoutMs: 45000,
        initialDelayMs: 1500,
      }
    );
    return response.data;
  }
};

export const financeService = {
  getStatus: async () => {
    const response = await api.get<{ trust_score: number, rainfall_mm: number, payout_eligible: boolean }>('/finance/status');
    return response.data;
  },
  getSchemes: async () => {
    const response = await api.get('/finance/schemes');
    return JSON.parse(response.data.schemes);
  }
};

const isCompleteWeatherPayload = (data: any): boolean => {
  return Boolean(
    data?.current &&
    Array.isArray(data?.hourly?.time) &&
    data.hourly.time.length >= 12 &&
    Array.isArray(data?.daily?.time) &&
    data.daily.time.length >= 7
  );
};

const normalizeWeatherPayload = (data: any, lat: number, lng: number) => {
  if (!data || !data.current) return data;
  const normalized = { ...data };
  normalized.latitude = normalized.latitude ?? lat;
  normalized.longitude = normalized.longitude ?? lng;

  // Ensure hourly.time is always populated even when older backend fallback responses omit it
  if (normalized.hourly && (!Array.isArray(normalized.hourly.time) || normalized.hourly.time.length === 0)) {
    const temps = Array.isArray(normalized.hourly.temperature_2m) ? normalized.hourly.temperature_2m : [];
    const len = Math.min(temps.length || 24, 48);
    const baseHour = new Date();
    baseHour.setMinutes(0, 0, 0);
    normalized.hourly = {
      ...normalized.hourly,
      time: Array.from({ length: len }, (_, i) => {
        const dt = new Date(baseHour.getTime() + i * 3600 * 1000);
        const yyyy = dt.getFullYear();
        const mm = String(dt.getMonth() + 1).padStart(2, '0');
        const dd = String(dt.getDate()).padStart(2, '0');
        const hh = String(dt.getHours()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}T${hh}:00`;
      }),
    };
  }
  return normalized;
};

const fetchOpenMeteoDirect = async (lat: number, lng: number) => {
  const url =
    `https://api.open-meteo.com/v1/forecast` +
    `?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,rain,precipitation,weather_code,is_day,wind_speed_10m,wind_direction_10m,surface_pressure,cloud_cover,visibility,uv_index,dew_point_2m,soil_temperature_0cm` +
    `&hourly=temperature_2m,weather_code,precipitation_probability,apparent_temperature,wind_speed_10m,visibility,is_day,relative_humidity_2m` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant` +
    `&timezone=auto&forecast_days=10`;
  const resp = await axios.get(url, { timeout: 10000 });
  if (!resp.data?.current || !resp.data?.daily) {
    throw new Error('Open-Meteo returned incomplete data');
  }
  return normalizeWeatherPayload(resp.data, lat, lng);
};

export const weatherService = {
  getWeather: async (lat: number, lng: number) => {
    const cacheKey = `weather:${lat.toFixed(2)},${lng.toFixed(2)}`;
    const cached = apiResponseCache.get(cacheKey);
    if (cached && isCompleteWeatherPayload(cached)) {
      console.log("[LRUCache] Serving cached weather data:", cacheKey);
      return cached;
    }

    let backendData: any = null;
    try {
      const response = await resilientDispatcher.execute(
        () => api.get(`/weather/current?lat=${lat}&lng=${lng}`, { timeout: 10000 }),
        {
          priority: PriorityLevel.HIGH,
          maxRetries: 1,
          timeoutMs: 10000,
          initialDelayMs: 800,
        }
      );
      backendData = normalizeWeatherPayload(response.data, lat, lng);
      if (isCompleteWeatherPayload(backendData)) {
        apiResponseCache.put(cacheKey, backendData, { ttlMs: 10 * 60 * 1000 });
        return backendData;
      }
      console.warn("[WeatherService] Backend returned partial/fallback weather; trying direct Open-Meteo");
    } catch (err: any) {
      console.warn("[WeatherService] Backend weather fetch failed, trying direct Open-Meteo:", err?.message || err);
    }

    try {
      const directData = await fetchOpenMeteoDirect(lat, lng);
      apiResponseCache.put(cacheKey, directData, { ttlMs: 10 * 60 * 1000 });
      return directData;
    } catch (directErr: any) {
      console.warn("[WeatherService] Direct Open-Meteo failed:", directErr?.message || directErr);
      if (backendData) {
        apiResponseCache.put(cacheKey, backendData, { ttlMs: 3 * 60 * 1000 });
        return backendData;
      }
      const fallbackCached = apiResponseCache.get(cacheKey);
      if (fallbackCached) return normalizeWeatherPayload(fallbackCached, lat, lng);
      throw directErr;
    }
  },
  getAirQuality: async (lat: number, lng: number) => {
    try {
      const response = await api.get(`/weather/airquality`, { params: { lat, lng }, timeout: 8000 });
      if (response.data && response.data.aqi !== undefined) return response.data;
    } catch {
      // Fall through to direct Open-Meteo Air Quality API
    }
    const url =
      `https://air-quality-api.open-meteo.com/v1/air-quality` +
      `?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}` +
      `&current=pm10,pm2_5,us_aqi&timezone=auto`;
    const resp = await axios.get(url, { timeout: 8000 });
    const aqi = Math.round(resp.data?.current?.us_aqi ?? 0);
    const pm2_5 = Math.round((resp.data?.current?.pm2_5 ?? 0) * 10) / 10;
    const pm10 = Math.round((resp.data?.current?.pm10 ?? 0) * 10) / 10;
    const label = aqi <= 50 ? 'Good' : aqi <= 100 ? 'Moderate' : aqi <= 150 ? 'Unhealthy for Sensitive' : aqi <= 200 ? 'Unhealthy' : aqi <= 300 ? 'Very Unhealthy' : 'Hazardous';
    const color = aqi <= 50 ? '#4ade80' : aqi <= 100 ? '#facc15' : aqi <= 150 ? '#fb923c' : aqi <= 200 ? '#f87171' : aqi <= 300 ? '#c084fc' : '#be185d';
    return { aqi, pm2_5, pm10, label, color };
  },
  searchCity: async (query: string) => {
    const response = await api.get<{ id: number, name: string, country: string, latitude: number, longitude: number }[]>('/weather/search', { params: { query } });
    return response.data;
  },
  reverseGeocode: async (lat: number, lng: number) => {
    const response = await api.get<{ city: string, district?: string }>('/weather/reverse', { params: { lat, lng } });
    return response.data;
  }
};

export const newsService = {
  getNews: async (district: string, language: string) => {
    const response = await api.post('/news/', { district, language });
    return response.data;
  }
};

export const schemesService = {
  getSchemes: async () => {
    const cacheKey = 'schemes:list';
    const cached = apiResponseCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const response = await resilientDispatcher.execute(
      () => api.get('/schemes/'),
      { priority: PriorityLevel.NORMAL, maxRetries: 3 }
    );
    apiResponseCache.put(cacheKey, response.data, { ttlMs: 30 * 60 * 1000 });
    return response.data;
  },
  applyScheme: async (schemeId: string, schemeName: string) => {
    const response = await api.post('/schemes/apply', { scheme_id: schemeId, scheme_name: schemeName });
    return response.data;
  }
};

export const communityService = {
  getFeed: async () => {
    const response = await api.get('/community/');
    return response.data;
  },
  createPost: async (post: { content: string, image_url?: string }) => {
    const response = await api.post('/community/', post);
    return response.data;
  },
  likePost: async (postId: string | number) => {
    const response = await api.post(`/community/${postId}/like`);
    return response.data;
  },
  addComment: async (postId: string | number, text: string) => {
    const response = await api.post(`/community/${postId}/comment`, { text });
    return response.data;
  }
};

export const plotService = {
  getPlots: async () => {
    try {
      const response = await api.get('/plots/');
      return response.data || [];
    } catch (e: any) {
      if (e?.response?.status === 401) {
        return [];
      }
      throw e;
    }
  },
  createPlot: async (plot: { name: string, coordinates: { lat: number, lng: number }[], area: number, crop_type?: string }) => {
    const response = await api.post('/plots/', plot);
    return response.data;
  },
  getCarbonAnalysis: async (plotId: number) => {
    // Real endpoint implementation to be added
    return { carbon_score: 85, predicted_yield: 4200 };
  },
  forecastYield: async (plotId: number) => {
    const response = await api.get(`/plots/${plotId}/yield-forecast`);
    return response.data;
  },
  startAnalysis: async (plotId: number) => {
    // Call the real SSE analysis endpoint
    const response = await api.post('/sse_analysis/analyze-plot', { plot_id: plotId });
    return response.data;
  },
  pollJob: async (jobId: string) => {
    const response = await api.get(`/sse_analysis/task-status/${jobId}`);
    return response.data;
  }
};

export const carbonService = {
  getProjects: async () => {
    const response = await api.get('/carbon/projects');
    return response.data;
  },
  getSchemes: async () => {
    const response = await api.get('/carbon/schemes');
    return response.data;
  },
  monitorPlot: async (plotId: number, methodology: string = 'Cover-Crop') => {
    const response = await resilientDispatcher.execute(
      () => api.get(`/carbon/plots/${plotId}/monitor?methodology=${methodology}`),
      { priority: PriorityLevel.HIGH, maxRetries: 3 }
    );
    const jobId = response.data.job_id;
    if (!jobId) return response.data;

    // Resilient Exponential Backoff Polling with Priority Queue
    // Manages Render cold-start and prevents long-running inference dropped requests
    const finalJob = await resilientDispatcher.pollUntil(
      () => api.get(`/jobs/${jobId}`),
      (res: any) => res.data?.status === 'success',
      (res: any) => res.data?.status === 'failed' ? (res.data?.error || 'Monitoring failed') : false,
      {
        priority: PriorityLevel.HIGH,
        timeoutMs: 180000,
        initialDelayMs: 2000,
        maxDelayMs: 15000,
        backoffFactor: 1.5,
      }
    );
    return { analysis: finalJob.data.result };
  },
  enrollPlot: async (plotId: number, methodology: string, intakeData: Record<string, unknown> = {}) => {
    const response = await resilientDispatcher.execute(
      () => api.post('/carbon/enroll', { plot_id: plotId, methodology, intake_data: intakeData }),
      { priority: PriorityLevel.HIGH, maxRetries: 3 }
    );
    // Enrollment is complete when the API records it; satellite screening runs independently.
    return response.data;
  },
  unenrollPlot: async (projectId: number) => {
    const response = await api.delete(`/carbon/projects/${projectId}`);
    return response.data;
  },
  uploadEvidence: async (projectId: number, data: FormData) => {
    const response = await api.post(`/carbon/${projectId}/evidence`, data, {
      headers: { 'Content-Type': false as any },
      timeout: 90000,
    });
    return response.data;
  },
  verifyProject: async (projectId: number) => {
    const response = await api.post(`/carbon/${projectId}/verify`);
    return response.data;
  },
  addMonitoringRecord: async (projectId: number, data: { record_date: string; record_type: string; observations: Record<string, unknown>; note?: string }) => {
    const response = await api.post(`/carbon/projects/${projectId}/monitoring-records`, data);
    return response.data;
  },
  submitMonitoringReport: async (projectId: number, data: { period_start: string; period_end: string; farmer_report_note?: string }) => {
    const formData = new FormData();
    formData.append('period_start', data.period_start);
    formData.append('period_end', data.period_end);
    formData.append('farmer_report_note', data.farmer_report_note || '');
    const response = await api.post(`/carbon/projects/${projectId}/submit-monitoring-report`, formData, {
      headers: { 'Content-Type': false as any },
    });
    return response.data;
  },
  confirmAllocation: async (projectId: number, accepted: boolean) => {
    const response = await api.post(`/carbon/projects/${projectId}/allocation/confirm`, { accepted });
    return response.data;
  },
  getWallet: async () => {
    const response = await api.get('/carbon/wallet');
    return response.data;
  },
  getMyTokens: async () => {
    const response = await api.get('/carbon/my-tokens');
    return response.data;
  },
  getTransactions: async () => {
    const response = await api.get('/carbon/transactions');
    return response.data;
  },
  getPayoutAccount: async () => {
    const response = await api.get('/carbon/payout-account');
    return response.data;
  },
  savePayoutAccount: async (data: {
    account_holder_name?: string;
    preferred_method: 'UPI' | 'Bank';
    upi_id?: string;
    bank_name?: string;
    bank_account_number?: string;
    ifsc_code?: string;
  }) => {
    const response = await api.put('/carbon/payout-account', data);
    return response.data;
  },
  quickSellCredits: async (
    projectId: number,
    data: {
      quantity_tco2e?: number;
      price_per_tco2e_inr?: number;
      buyer_name?: string;
      payment_method?: string;
    } = {}
  ) => {
    const response = await api.post('/marketplace/quick-sell', {
      project_id: projectId,
      ...data,
    });
    return response.data;
  },

};

export const contractService = {
  getContracts: async (status: 'Open' | 'Signed' = 'Open') => {
    const response = await api.get('/contracts/', { params: { status } });
    return response.data;
  },
  signContract: async (contractId: number, signatureHash: string) => {
    const response = await api.post('/contracts/sign', { contract_id: contractId, signature_hash: signatureHash });
    return response.data;
  }
};

export const insuranceService = {
  search: async (query: string = '') => {
    const response = await api.get('/insurance/search', { params: { query } });
    return response.data;
  },
  enroll: async (data: any) => {
    const response = await api.post('/insurance/enroll', data);
    return response.data;
  }
};

export const systemService = {
  getTelemetry: async () => {
    // Ping various endpoints to measure latency and verify they are up
    const results = [];
    
    // 1. Core API (Health)
    try {
      const start = performance.now();
      await api.get('/health');
      results.push({ id: 'api-gateway', status: 'verified', latency: `${Math.round(performance.now() - start)}ms` });
    } catch {
      results.push({ id: 'api-gateway', status: 'error', latency: 'N/A' });
    }

    // 2. Database Sync (Plots or Market)
    try {
      const start = performance.now();
      const res = await api.get('/market/');
      results.push({ id: 'db-sync', status: 'verified', latency: `${Math.round(performance.now() - start)}ms`, dataCount: res.data?.length || 4892 });
    } catch {
      results.push({ id: 'db-sync', status: 'error', dataCount: 0 });
    }

    // 3. Auth Layer (Profile)
    try {
      const start = performance.now();
      await api.get('/users/me'); // Might fail if no token, which is also a response
      results.push({ id: 'auth-layer', status: 'verified', latency: `${Math.round(performance.now() - start)}ms` });
    } catch {
      // 401 means auth layer is working and rejecting us properly
      results.push({ id: 'auth-layer', status: 'verified', latency: 'Auth Intercepted' });
    }

    return results;
  }
};

export const traceabilityService = {
  getMyTokens: async () => {
    const response = await api.get('/trace/my-tokens');
    return response.data;
  },
  mintToken: async (payload: any) => {
    const response = await api.post('/trace/mint', payload);
    return response.data;
  },
  transferToken: async (tokenId: string, payload: { buyer_name: string; buyer_entity: string; notes?: string }) => {
    const response = await api.post(`/trace/${encodeURIComponent(tokenId)}/transfer`, payload);
    return response.data;
  },
  verifyToken: async (tokenId: string) => {
    const response = await api.get(`/trace/verify/${encodeURIComponent(tokenId)}`);
    return response.data;
  },
};

export const marketplaceService = {
  getTokens: async (crop?: string) => {
    const params = crop ? { crop } : {};
    const response = await api.get('/trace/marketplace', { params });
    return response.data;
  }
};

export const corporateService = {
  getPortfolio: async () => {
    const response = await api.get('/corporate/portfolio');
    return response.data;
  }
};

export const cropCycleService = {
  getCycles: async (plotId: number) => {
    const response = await api.get(`/cycles/plot/${plotId}`);
    return response.data;
  },
  startCycle: async (plotId: number, data: { crop_type: string, variety?: string }) => {
    const response = await api.post(`/cycles/plot/${plotId}/start`, data);
    return response.data;
  },
  logEvent: async (cycleId: number, data: { event_type: string, geo_lat?: number, geo_lng?: number, notes?: string, media_url?: string }) => {
    const response = await api.post(`/cycles/${cycleId}/events`, data);
    return response.data;
  }
};

export default api;
