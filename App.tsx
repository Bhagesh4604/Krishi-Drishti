import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Screen, UserProfile, Language, VisionMode } from './types';
import {
  MessageCircle,
  Sparkles,
  Mic,
  AlertTriangle,
  Loader2,
  Leaf,
  Wifi,
  WifiOff,
  RefreshCw
} from 'lucide-react';
// ── CRITICAL screens: bundled eagerly so the first paint is instant ──
import AuthScreen from './screens/AuthScreen';
import DashboardScreen from './screens/DashboardScreen';
import ProfileScreen from './screens/ProfileScreen';
import SplashScreen from './screens/SplashScreen';
import BottomNav from './components/BottomNav';
import LandingScreen from './screens/LandingScreen';
import { userService, weatherService, getUserLocation, UserLocation } from './src/services/api';
import { translations } from './translations';
import { LanguageProvider } from './src/context/LanguageContext';

// ── All other screens: code-split via React.lazy so the initial JS bundle
//    stays small. Each screen (and its heavy deps — leaflet maps, three.js
//    globes, @google/genai live audio, QR codes) is only downloaded when the
//    user actually navigates to it. Vite emits them as async chunks. ──
const lazy = <T extends React.ComponentType<any>>(factory: () => Promise<{ default: T }>) =>
  React.lazy(factory as unknown as () => Promise<{ default: T }>);

const ChatScreen = lazy(() => import('./screens/ChatScreen'));
const VisionScreen = lazy(() => import('./screens/VisionScreen'));
const VisionResultScreen = lazy(() => import('./screens/VisionResultScreen'));
const FarmMapScreen = lazy(() => import('./screens/FarmMapScreen'));
const MarketScreen = lazy(() => import('./screens/MarketScreen'));
const MarketDetailScreen = lazy(() => import('./screens/MarketDetailScreen'));
const InsuranceScreen = lazy(() => import('./screens/InsuranceScreen'));
const ForecastScreen = lazy(() => import('./screens/ForecastScreen'));
const LiveAudioScreen = lazy(() => import('./screens/LiveAudioScreen'));
const CarbonVaultScreen = lazy(() => import('./screens/CarbonVaultScreen'));
const SchemeSetuScreen = lazy(() => import('./screens/SchemeSetuScreen'));
const CropStressScreen = lazy(() => import('./screens/CropStressScreen'));
const LandMarkingScreen = lazy(() => import('./screens/LandMarkingScreen'));
const VoiceAssistantModal = lazy(() => import('./components/VoiceAssistantModal'));
const AcousticScannerScreen = lazy(() => import('./screens/AcousticScannerScreen'));
const SoilCarbonModelScreen = lazy(() => import('./screens/SoilCarbonModelScreen'));
const TraceabilityScreen = lazy(() => import('./screens/TraceabilityScreen'));
const TraceabilityVerifyScreen = lazy(() => import('./screens/TraceabilityVerifyScreen'));
const AgritechDashboardNew = lazy(() => import('./screens/AgritechDashboardNew'));
const FieldMonitorScreen = lazy(() => import('./screens/FieldMonitorScreen'));
const CorporateDashboardScreen = lazy(() => import('./screens/CorporateDashboardScreen'));
const CropCycleScreen = lazy(() => import('./screens/CropCycleScreen'));
const FarmerMarketplaceScreen = lazy(() => import('./screens/FarmerMarketplaceScreen'));
const SmartIrrigationScreen = lazy(() => import('./screens/SmartIrrigationScreen'));
const DigitalTwinScreen = lazy(() => import('./screens/DigitalTwinScreen'));

/** Lightweight spinner shown while a lazily-loaded screen chunk downloads */
const ScreenFallback: React.FC = () => (
  <div className="h-full w-full flex items-center justify-center bg-gradient-to-br from-emerald-50 via-green-50 to-teal-50">
    <div className="flex flex-col items-center gap-3">
      <div className="w-10 h-10 rounded-full border-4 border-green-200 border-t-green-600 animate-spin" />
      <span className="text-xs font-bold text-green-800/60 uppercase tracking-widest">Loading…</span>
    </div>
  </div>
);

const App: React.FC = () => {
  return (
    <LanguageProvider>
      <ErrorBoundary>
        <AppContent />
      </ErrorBoundary>
    </LanguageProvider>
  );
};

interface ErrorBoundaryState { hasError: boolean; error: Error | null; }
class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };
  declare props: { children: React.ReactNode };

  constructor(props: { children: React.ReactNode }) {
    super(props);
  }

  static getDerivedStateFromError(error: any) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-gradient-to-br from-red-50 via-orange-50 to-red-100 p-6 flex items-center justify-center">
          <motion.div
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="max-w-md w-full bg-white rounded-3xl shadow-2xl p-8 border border-red-100"
          >
            <div className="w-20 h-20 bg-gradient-to-br from-red-500 to-orange-500 rounded-2xl flex items-center justify-center mb-6 mx-auto shadow-lg shadow-red-200">
              <AlertTriangle className="w-10 h-10 text-white" />
            </div>
            <h1 className="text-2xl font-black text-gray-900 mb-2 text-center">Oops! Something Broke</h1>
            <p className="text-sm text-gray-500 text-center mb-4">Don't worry, we can fix this</p>
            <pre className="text-xs font-mono bg-gray-50 p-4 rounded-2xl border border-gray-200 whitespace-pre-wrap max-h-40 overflow-auto text-red-700">
              {this.state.error?.toString()}
            </pre>
            <button
              onClick={() => window.location.reload()}
              className="mt-6 w-full px-4 py-4 bg-gradient-to-r from-red-600 to-orange-600 text-white rounded-2xl font-bold shadow-lg shadow-red-200 active:scale-95 transition-transform flex items-center justify-center gap-2"
            >
              <RefreshCw className="w-5 h-5" />
              Reload App
            </button>
          </motion.div>
        </div>
      );
    }
    return this.props.children;
  }
}

const AppContent: React.FC = () => {
  const [showSplash, setShowSplash] = useState(true);
  const [isVoiceActive, setIsVoiceActive] = useState(false);
  const [currentScreen, setCurrentScreen] = useState<Screen>('landing');
  const [user, setUser] = useState<UserProfile | null>(null);
  const [capturedImage, setCapturedImage] = useState<string | null>(null);
  const [visionMode, setVisionMode] = useState<VisionMode>('diagnosis');
  const [visionContext, setVisionContext] = useState({ cropType: '', growthStage: '', symptoms: '' });

  // Location permission is requested cleanly inside getUserLocation() when
  // needed, avoiding competing startup permission prompts.
  const [selectedListing, setSelectedListing] = useState<any>(null);
  const [language, setLanguage] = useState<Language>('en');
  const [loading, setLoading] = useState(true);
  const [isGuestMode, setIsGuestMode] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  const [weather, setWeather] = useState<any>(null);
  const [weatherError, setWeatherError] = useState<string | null>(null);
  const [locationName, setLocationName] = useState<string>("Locating...");
  const [userCoords, setUserCoords] = useState<{ lat: number; lng: number } | null>(null);
  const locationRunRef = useRef(0);
  const locationInFlightRef = useRef(false);
  const reverseSeqRef = useRef(0);
  const resolvedLocationRef = useRef<UserLocation | null>(null);
  const [fabMenuOpen, setFabMenuOpen] = useState(false);
  const [traceVerifyId, setTraceVerifyId] = useState<string | undefined>(undefined);
  const [screenData, setScreenData] = useState<any>(null);
  const [navVisible, setNavVisible] = useState(true);
  const lastScrollTop = useRef(0);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const homeScrollTop = useRef(0);

  const handleScrollPosition = (currentTop: number) => {
    const diff = currentTop - lastScrollTop.current;
    if (currentScreen === 'home') homeScrollTop.current = currentTop;

    // Scrolling down -> smoothly tuck away floating navigation & FAB so background content is fully visible
    if (diff > 12 && currentTop > 60) {
      if (navVisible) setNavVisible(false);
      if (fabMenuOpen) setFabMenuOpen(false);
    } 
    // Scrolling up -> bring back navigation & FAB
    else if (diff < -8) {
      if (!navVisible) setNavVisible(true);
    }

    lastScrollTop.current = currentTop;

    // Always show when near very top
    if (currentTop <= 20 && !navVisible) {
      setNavVisible(true);
    }
  };

  const handleMainScroll = (e: React.UIEvent<HTMLElement>) => {
    handleScrollPosition(e.currentTarget.scrollTop);
  };

  // Field and a few feature screens scroll inside their own content pane.
  // Listen in capture phase so those gestures hide/reveal the shared dock too.
  useEffect(() => {
    const main = mainScrollRef.current;
    if (!main) return;

    const handleNestedScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target === main || !main.contains(target)) return;
      if (target.scrollHeight <= target.clientHeight + 1) return;
      handleScrollPosition(target.scrollTop);
    };

    main.addEventListener('scroll', handleNestedScroll, true);
    return () => main.removeEventListener('scroll', handleNestedScroll, true);
  }, [currentScreen, navVisible, fabMenuOpen]);

  // Each screen shares the same native scroll container. Reset other screens
  // to the top on navigation, and restore the dashboard's last position when
  // returning so a previous page's offset cannot cut through its cards.
  useLayoutEffect(() => {
    const main = mainScrollRef.current;
    if (!main) return;

    const nextScrollTop = currentScreen === 'home' ? homeScrollTop.current : 0;
    main.scrollTop = nextScrollTop;
    lastScrollTop.current = nextScrollTop;
    setNavVisible(true);
  }, [currentScreen]);

  // Admin fast-path handled above at state init time

  // ── Weather re-fetch whenever accurate GPS coords arrive ──────────────────
  useEffect(() => {
    if (!userCoords) return;
    console.log('[App] Re-fetching weather for coords:', userCoords.lat, userCoords.lng);
    setWeatherError(null);
    weatherService.getWeather(userCoords.lat, userCoords.lng)
      .then(wd => {
        setWeather(wd);
        setWeatherError(null);
      })
      .catch(e => {
        console.error('[App] Weather refresh failed:', e?.message);
        setWeatherError(e?.message || 'Unable to load weather forecast');
      });
    // Also auto-refresh every 5 minutes
    const iv = setInterval(() => {
      weatherService.getWeather(userCoords.lat, userCoords.lng)
        .then(wd => {
          setWeather(wd);
          setWeatherError(null);
        })
        .catch(() => {});
    }, 5 * 60 * 1000);
    return () => clearInterval(iv);
  }, [userCoords]);

  // ── QR deep-link: ?verify=KD-HTK-YYYY-NNNNN ──
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verifyId = params.get('verify');
    if (verifyId) {
      setTraceVerifyId(verifyId);
      setCurrentScreen('trace-verify');
    }
  }, []);

  const log = (msg: string) => {
    console.log(msg);
    const list = document.getElementById('debug-log-list');
    if (list) {
      const li = document.createElement('li');
      li.innerText = `${new Date().toLocaleTimeString()} - ${msg}`;
      list.appendChild(li);
    }
  };

  /** Apply resolved coordinates to weather, user profile, and reverse-geocoded display name. */
  const applyResolvedLocation = async (loc: UserLocation) => {
    const prev = resolvedLocationRef.current;
    const isSameCoords =
      prev &&
      Math.abs(prev.lat - loc.lat) < 0.0001 &&
      Math.abs(prev.lng - loc.lng) < 0.0001 &&
      prev.name === loc.name;
    resolvedLocationRef.current = loc;
    if (isSameCoords) return;

    setUserCoords({ lat: loc.lat, lng: loc.lng });
    setUser((currentUser) => {
      if (!currentUser) return currentUser;
      const updated = { ...currentUser, location: { lat: loc.lat, lng: loc.lng } };
      try { localStorage.setItem('ks_profile_cache', JSON.stringify(updated)); } catch { /* ignore */ }
      return updated;
    });

    const seq = ++reverseSeqRef.current;
    if (loc.name) {
      setLocationName(loc.name);
      return;
    }

    try {
      const locData = await weatherService.reverseGeocode(loc.lat, loc.lng);
      if (seq !== reverseSeqRef.current) return;
      if (locData && (locData.city || locData.district)) {
        setLocationName(`${locData.city || ''}${locData.city && locData.district ? ', ' : ''}${locData.district || ''}`);
        return;
      }
    } catch (e) {
      console.warn('[App] Reverse geocode via backend failed:', e);
    }
    if (seq === reverseSeqRef.current) {
      setLocationName(`${loc.lat.toFixed(2)}°N, ${loc.lng.toFixed(2)}°E`);
    }
  };

  /** Start non-blocking location resolution with quick interim fallback and GPS upgrade. */
  const refreshLocation = () => {
    const runId = ++locationRunRef.current;
    locationInFlightRef.current = true;
    return getUserLocation((interimLoc) => {
      if (runId !== locationRunRef.current) return;
      applyResolvedLocation(interimLoc);
    })
      .then((finalLoc) => {
        if (runId !== locationRunRef.current) return;
        applyResolvedLocation(finalLoc);
      })
      .catch((e) => console.warn('[App] Location refresh failed:', e))
      .finally(() => {
        if (runId === locationRunRef.current) {
          locationInFlightRef.current = false;
        }
      });
  };

  useEffect(() => {
    console.log("[App] useEffect fired. showSplash:", showSplash);
    if (showSplash) return;
    // If we came via the admin redirect, skip all auth/init logic
    if (currentScreen === 'admin') return;

    const init = async () => {
      console.log("[App] init called");
      log("[App] Init started (No Delay)");

      if (!userService) {
        log("[App] CRITICAL: userService is undefined!");
      } else {
        log("[App] userService is present");
      }

      const savedLang = localStorage.getItem('ks_lang') as Language;
      if (savedLang) setLanguage(savedLang);

      const token = localStorage.getItem('ks_token');
      log(`[App] Token found: ${!!token}`);

      // Resolve location asynchronously without hardcoding Nagpur while waiting on GPS/permissions.
      refreshLocation();

      const hasVerifyDeepLink = Boolean(new URLSearchParams(window.location.search).get('verify'));

      // ── INSTANT STARTUP: restore cached profile synchronously so the UI
      // renders immediately without waiting on GPS/network. Fresh data is
      // re-synced in the background afterwards. ──
      let restoredFromCache = false;
      if (token) {
        const cachedRaw = localStorage.getItem('ks_profile_cache');
        if (cachedRaw) {
          try {
            const cached = JSON.parse(cachedRaw);
            if (cached.crops && typeof cached.crops === 'string') {
              cached.crops = cached.crops.split(',').filter(Boolean);
            }
            setUser(cached);
            if (!hasVerifyDeepLink) {
              setCurrentScreen(cached.name ? 'home' : 'profile');
            }
            if (cached.language) setLanguage(cached.language);
            setLoading(false); // show app NOW — no spinner while network wakes up
            restoredFromCache = true;
            log("[App] Instant render from local cache (background sync will refresh)");
          } catch {
            // Corrupt cache — fall through to normal flow
          }
        }
      } else {
        // No token at all: go straight to auth without a spinner (unless verifying a QR link)
        log("[App] No token, go to Auth");
        if (!hasVerifyDeepLink) {
          setCurrentScreen('auth');
        }
        setLoading(false);
        restoredFromCache = true;
      }

      try {
        if (token && !restoredFromCache) {
          log("[App] Fetching profile...");
          try {
            const profile = await Promise.race([
              userService.getProfile(),
              new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Timeout")), 10000))
            ]) as UserProfile;

            log(`[App] Profile fetched: ${profile?.name}`);

            // Normalize crops field — backend returns comma-string, we need array
            if (profile.crops && typeof profile.crops === 'string') {
              (profile as any).crops = (profile.crops as string).split(',').filter(Boolean);
            }

            if (resolvedLocationRef.current) {
              profile.location = { lat: resolvedLocationRef.current.lat, lng: resolvedLocationRef.current.lng };
            }

            // Cache the profile locally so app works even if backend is slow
            localStorage.setItem('ks_profile_cache', JSON.stringify(profile));

            setUser(profile);
            if (!hasVerifyDeepLink) {
              setCurrentScreen(profile.name ? 'home' : 'profile');
            }
            if (profile.language) setLanguage(profile.language);
            log("[App] Profile loaded, going to: " + (profile.name ? 'home' : 'profile'));
          } catch (profileErr: any) {
            log(`[App] Profile fetch failed: ${profileErr.message}`);

            // Try restoring from local cache before giving up
            const cachedRaw = localStorage.getItem('ks_profile_cache');
            if (cachedRaw) {
              try {
                const cached = JSON.parse(cachedRaw);
                if (resolvedLocationRef.current) {
                  cached.location = { lat: resolvedLocationRef.current.lat, lng: resolvedLocationRef.current.lng };
                }
                setUser(cached);
                setCurrentScreen(cached.name ? 'home' : 'profile');
                log("[App] Restored from local cache");
              } catch {
                // Cache corrupt — force re-login only on auth errors, not network errors
                if (profileErr.response?.status === 401) {
                  localStorage.removeItem('ks_token');
                  localStorage.removeItem('ks_profile_cache');
                  setCurrentScreen('auth');
                } else {
                  setCurrentScreen('profile'); // let them retry saving
                }
              }
            } else {
              // Only clear token on explicit 401 Unauthorized
              if (profileErr.response?.status === 401) {
                localStorage.removeItem('ks_token');
                setCurrentScreen('auth');
              } else if (profileErr.response?.status === 404) {
                // User token valid but DB was reset on Render: auto-create default profile
                const defaultProfile: UserProfile = {
                  name: 'Farmer',
                  district: 'Nagpur',
                  crops: ['Wheat', 'Cotton'],
                  farming_type: 'Conventional',
                  category: 'General',
                  land_size: 2.5,
                  language: language,
                  trust_score: 500
                };
                if (resolvedLocationRef.current) {
                  defaultProfile.location = { lat: resolvedLocationRef.current.lat, lng: resolvedLocationRef.current.lng };
                }
                localStorage.setItem('ks_profile_cache', JSON.stringify(defaultProfile));
                setUser(defaultProfile);
                setCurrentScreen('home');
              } else {
                setCurrentScreen('profile');
              }
            }
          }
        } else if (token && restoredFromCache) {
          // Already showing cached UI — silently refresh profile in background
          userService.getProfile()
            .then((profile: UserProfile) => {
              if (profile.crops && typeof profile.crops === 'string') {
                (profile as any).crops = (profile.crops as string).split(',').filter(Boolean);
              }
              if (resolvedLocationRef.current) {
                profile.location = { lat: resolvedLocationRef.current.lat, lng: resolvedLocationRef.current.lng };
              }
              localStorage.setItem('ks_profile_cache', JSON.stringify(profile));
              setUser(profile);
              log("[App] Background profile sync complete");
            })
            .catch((e: any) => {
              log(`[App] Background profile sync failed: ${e?.message || e}`);
              // Only force logout on explicit 401 — never on network errors
              if (e?.response?.status === 401) {
                localStorage.removeItem('ks_token');
                localStorage.removeItem('ks_profile_cache');
                setUser(null);
                setCurrentScreen('auth');
              }
            });
        }
      } catch (e: any) {
        log(`[App] Outer init error: ${e.message}`);
        console.error("[App] Init error:", e);
        // Only show connection error UI for true network failures, never wipe token
        if (e.message === "Timeout" || e.message === "Network Error") {
          setConnectionError(true);
          setLoading(false);
          return;
        }
        // For any other unexpected error, go to landing but keep the token
        setCurrentScreen('landing');
      }
      setLoading(false);
    };
    init();
  }, [showSplash]);

  useEffect(() => {
    const handleError = (event: ErrorEvent) => {
      console.error("Global Error (Logged):", event.error);
    };

    const handleRejection = (event: PromiseRejectionEvent) => {
      console.error("Unhandled Rejection (Logged):", event.reason);
    };

    window.addEventListener('error', handleError);
    window.addEventListener('unhandledrejection', handleRejection);

    return () => {
      window.removeEventListener('error', handleError);
      window.removeEventListener('unhandledrejection', handleRejection);
    };
  }, []);

  const changeLanguage = async (lang: Language) => {
    console.log("[App] Changing language to:", lang);
    setLanguage(lang);
    localStorage.setItem('ks_lang', lang);
    if (user || localStorage.getItem('ks_token')) {
      try {
        await userService.updateProfile({ language: lang });
        console.log("[App] Synced language to backend profile.");
      } catch (e) {
        console.error("[App] Failed to sync language to backend.", e);
      }
    }
  };

  const navigateTo = (screen: Screen, data?: any) => {
    const protectedScreens: Screen[] = ['carbon-vault', 'crop-stress', 'soil-carbon', 'traceability', 'field-monitor'];
    
    // Check BOTH localStorage token AND in-memory user state.
    // On Android/Capacitor WebView, localStorage can sometimes appear empty
    // on app resume even when the user is authenticated. Checking user state
    // as a fallback prevents false "please log in" blocks.
    // Note: 'landmark' and 'map' remain accessible so farmers can inspect/draw fields immediately;
    // LandMarkingScreen prompts for sign-in only when saving to their account.
    const hasToken = !!localStorage.getItem('ks_token') || !!user;

    if (protectedScreens.includes(screen) && !hasToken) {
      setIsGuestMode(false);
      alert('Please log in to use farm tools and save your land.');
      setCurrentScreen('auth');
      return;
    }

    if (screen === 'vision-result' && data?.image) {
      setCapturedImage(data.image);
      if (data.mode) setVisionMode(data.mode);
      setVisionContext({
        cropType: typeof data.cropType === 'string' ? data.cropType : '',
        growthStage: typeof data.growthStage === 'string' ? data.growthStage : '',
        symptoms: typeof data.symptoms === 'string' ? data.symptoms : '',
      });
    }
    if (screen === 'market-detail' && data?.listing) {
      setSelectedListing(data.listing);
    }
    if (screen === 'trace-verify' && data?.tokenId) {
      setTraceVerifyId(data.tokenId);
    }
    if (screen === 'field-monitor' && data?.plotId) {
      setScreenData({ plotId: data.plotId });
    }
    if (screen === 'chat' && data?.initialMessage) {
      setScreenData({ initialMessage: data.initialMessage });
    }
    setCurrentScreen(screen);
    setFabMenuOpen(false);
    setNavVisible(true);
  };

  const handleLogin = async () => {
    if (!locationInFlightRef.current && (!resolvedLocationRef.current || resolvedLocationRef.current.source === 'fallback')) {
      refreshLocation();
    }
    try {
      setLoading(true);
      const profile = await userService.getProfile();
      setUser(profile);
      setCurrentScreen(profile.name ? 'home' : 'profile');
    } catch (e) {
      setCurrentScreen('profile');
    } finally {
      setLoading(false);
    }
  };

  const handleProfileComplete = (profile: UserProfile) => {
    const completeProfile = { ...profile, language };
    // Normalize crops so the cache always stores an array
    if (completeProfile.crops && typeof completeProfile.crops === 'string') {
      (completeProfile as any).crops = (completeProfile.crops as string).split(',').filter(Boolean);
    }
    // Write to local cache so next reload skips re-fetch
    localStorage.setItem('ks_profile_cache', JSON.stringify(completeProfile));
    setUser(completeProfile);
    navigateTo('home');
  };

  const handleLogout = () => {
    localStorage.removeItem('ks_token');
    localStorage.removeItem('ks_lang');
    localStorage.removeItem('ks_profile_cache');
    setUser(null);
    setIsGuestMode(false);
    setCurrentScreen('auth');
  };

  const t = translations[language];

  // ============ SPLASH SCREEN ============
  if (showSplash) {
    return (
      <div className="h-full w-full max-w-md mx-auto bg-white shadow-2xl overflow-hidden relative font-sans">
        <SplashScreen onFinish={() => setShowSplash(false)} />
      </div>
    );
  }

  // ============ ENHANCED LOADING SCREEN ============
  if (loading) {
    return (
      <div className="h-screen flex flex-col items-center justify-center bg-gradient-to-br from-emerald-50 via-green-50 to-teal-50 p-10 relative overflow-hidden">
        {/* Animated background blobs */}
        <motion.div
          animate={{
            scale: [1, 1.2, 1],
            rotate: [0, 90, 0],
          }}
          transition={{ duration: 8, repeat: Infinity, ease: "easeInOut" }}
          className="absolute top-10 left-10 w-72 h-72 bg-green-300/30 rounded-full blur-3xl"
        />
        <motion.div
          animate={{
            scale: [1.2, 1, 1.2],
            rotate: [90, 0, 90],
          }}
          transition={{ duration: 10, repeat: Infinity, ease: "easeInOut" }}
          className="absolute bottom-10 right-10 w-80 h-80 bg-emerald-400/30 rounded-full blur-3xl"
        />

        {/* Main loader content */}
        <motion.div
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", stiffness: 200 }}
          className="relative z-10 flex flex-col items-center"
        >
          {/* Rotating outer ring with leaf */}
          <div className="relative w-32 h-32 mb-8">
            <motion.div
              animate={{ rotate: 360 }}
              transition={{ duration: 3, repeat: Infinity, ease: "linear" }}
              className="absolute inset-0 rounded-full border-4 border-transparent border-t-green-600 border-r-emerald-500"
            />
            <motion.div
              animate={{ rotate: -360 }}
              transition={{ duration: 2, repeat: Infinity, ease: "linear" }}
              className="absolute inset-2 rounded-full border-4 border-transparent border-b-teal-500 border-l-green-400"
            />
            <motion.div
              animate={{
                scale: [1, 1.1, 1],
              }}
              transition={{ duration: 2, repeat: Infinity }}
              className="absolute inset-0 flex items-center justify-center"
            >
              <div className="w-16 h-16 bg-gradient-to-br from-green-500 to-emerald-600 rounded-2xl flex items-center justify-center shadow-xl shadow-green-300">
                <Leaf className="w-8 h-8 text-white" />
              </div>
            </motion.div>
          </div>

          <motion.h2
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.3 }}
            className="text-3xl font-black bg-gradient-to-r from-green-700 to-emerald-600 bg-clip-text text-transparent mb-2"
          >
            Krishi Drishti
          </motion.h2>

          <motion.div
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.5 }}
            className="flex items-center gap-2 text-green-700"
          >
            <Sparkles className="w-4 h-4" />
            <p className="text-sm font-semibold">Initializing Smart Farm AI...</p>
          </motion.div>

          {/* Animated dots */}
          <div className="flex gap-2 mt-6">
            {[0, 1, 2].map((i) => (
              <motion.div
                key={i}
                animate={{
                  y: [0, -10, 0],
                  backgroundColor: ['#10b981', '#059669', '#10b981'],
                }}
                transition={{
                  duration: 1,
                  repeat: Infinity,
                  delay: i * 0.2,
                }}
                className="w-2 h-2 bg-green-500 rounded-full"
              />
            ))}
          </div>
        </motion.div>
      </div>
    );
  }

  // ============ ENHANCED CONNECTION ERROR ============
  if (connectionError) {
    return (
      <div className="h-screen flex flex-col items-center justify-center bg-gradient-to-br from-red-50 via-orange-50 to-amber-50 p-6 text-center relative overflow-hidden">
        {/* Background effects */}
        <motion.div
          animate={{ scale: [1, 1.3, 1], opacity: [0.3, 0.5, 0.3] }}
          transition={{ duration: 4, repeat: Infinity }}
          className="absolute top-20 left-10 w-64 h-64 bg-red-200 rounded-full blur-3xl"
        />
        <motion.div
          animate={{ scale: [1.3, 1, 1.3], opacity: [0.3, 0.5, 0.3] }}
          transition={{ duration: 5, repeat: Infinity }}
          className="absolute bottom-20 right-10 w-64 h-64 bg-orange-200 rounded-full blur-3xl"
        />

        <motion.div
          initial={{ scale: 0, rotate: -180 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={{ type: "spring", stiffness: 150 }}
          className="relative z-10"
        >
          <motion.div
            animate={{
              rotate: [0, -10, 10, -10, 0],
            }}
            transition={{ duration: 0.5, delay: 0.5 }}
            className="w-24 h-24 bg-gradient-to-br from-red-500 to-orange-500 rounded-3xl flex items-center justify-center mb-6 mx-auto shadow-2xl shadow-red-200 relative"
          >
            <WifiOff className="w-12 h-12 text-white" />
            <motion.div
              animate={{ scale: [1, 1.5, 1], opacity: [0.5, 0, 0.5] }}
              transition={{ duration: 2, repeat: Infinity }}
              className="absolute inset-0 rounded-3xl border-4 border-red-400"
            />
          </motion.div>

          <motion.h2
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.3 }}
            className="text-2xl font-black bg-gradient-to-r from-red-600 to-orange-600 bg-clip-text text-transparent mb-2"
          >
            Connection Timeout
          </motion.h2>

          <motion.p
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.4 }}
            className="text-sm text-gray-600 mb-8 font-medium max-w-xs"
          >
            Server is taking too long to respond. Please check your internet connection and try again.
          </motion.p>

          <motion.button
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.5 }}
            whileTap={{ scale: 0.95 }}
            whileHover={{ scale: 1.05 }}
            onClick={() => window.location.reload()}
            className="bg-gradient-to-r from-green-600 to-emerald-600 text-white px-8 py-4 rounded-2xl font-black uppercase tracking-wider shadow-xl shadow-green-300 flex items-center gap-3 mx-auto"
          >
            <RefreshCw className="w-5 h-5" />
            Retry Connection
          </motion.button>
        </motion.div>
      </div>
    );
  }

  const renderScreen = () => {
    switch (currentScreen) {
      case 'landing':
        return (
          <LandingScreen
            onLogin={() => {
              if (user) {
                setCurrentScreen(user.name ? 'home' : 'profile');
              } else {
                setCurrentScreen('auth');
              }
            }}
            onBrowse={() => {
              setIsGuestMode(true);
              setCurrentScreen('home');
            }}
            onAdminLogin={() => setCurrentScreen('admin')}
            currentLang={language}
            onLangChange={changeLanguage}
          />
        );
      case 'auth':
        return (
          <AuthScreen
            onLogin={handleLogin}
            onSkip={() => {
              setIsGuestMode(true);
              setCurrentScreen('home');
            }}
            currentLang={language}
            onLangChange={changeLanguage}
          />
        );
      case 'profile':
        return <ProfileScreen onComplete={handleProfileComplete} t={t} navigateTo={navigateTo} onLogout={handleLogout} />;
      case 'home':
        return <DashboardScreen
          navigateTo={navigateTo}
          user={user}
          t={t}
          onLangChange={changeLanguage}
          currentLang={language}
          weather={weather}
          locationName={locationName}
        />;
      case 'admin':
        return <AgritechDashboardNew t={t} />;
      case 'chat':
        return <ChatScreen navigateTo={navigateTo} language={language} t={t} onOpenVoiceAssistant={() => setIsVoiceActive(true)} initialMessage={screenData?.initialMessage} />;
      case 'vision':
        return <VisionScreen navigateTo={navigateTo} t={t} />;
      case 'vision-result':
        return <VisionResultScreen navigateTo={navigateTo} image={capturedImage} mode={visionMode} language={language} t={t} {...visionContext} />;
      case 'map':
        return <FarmMapScreen navigateTo={navigateTo} />;
      case 'market':
        return <MarketScreen navigateTo={navigateTo} t={t} />;
      case 'market-detail':
        return <MarketDetailScreen navigateTo={navigateTo} listing={selectedListing} t={t} />;
      case 'insurance':
        return <InsuranceScreen navigateTo={navigateTo} t={t} />;
      case 'forecast':
        return (
          <ForecastScreen
            navigateTo={navigateTo}
            t={t}
            weather={weather}
            user={user}
            locationName={locationName}
            userCoords={userCoords}
            weatherError={weatherError}
            onWeatherLoaded={(wd) => {
              setWeather(wd);
              setWeatherError(null);
            }}
          />
        );
      case 'live-audio':
        return <LiveAudioScreen navigateTo={navigateTo} language={language} t={t} />;
      case 'carbon-vault':
        return <CarbonVaultScreen navigateTo={navigateTo} t={t} />;
      case 'scheme-setu':
        return <SchemeSetuScreen navigateTo={navigateTo} user={user} t={t} />;
      case 'crop-stress':
        return <CropStressScreen navigateTo={navigateTo} />;
      case 'landmark':
        return <LandMarkingScreen navigation={{ goBack: () => navigateTo('home'), goToAuth: () => navigateTo('auth') }} />;
      case 'acoustic-scanner':
        return <AcousticScannerScreen navigation={{ goBack: () => navigateTo('home') }} />;
      case 'soil-carbon':
        return <SoilCarbonModelScreen navigateTo={navigateTo} />;
      case 'traceability':
        return <TraceabilityScreen navigateTo={navigateTo} />;
      case 'trace-verify':
        return <TraceabilityVerifyScreen navigateTo={navigateTo} tokenId={traceVerifyId} />;
      case 'field-monitor':
        return <FieldMonitorScreen navigateTo={navigateTo} screenData={screenData} t={t} />;
      case 'corporate-dashboard':
        return <CorporateDashboardScreen navigateTo={navigateTo} t={t} />;
      case 'crop-cycle':
        return <CropCycleScreen navigateTo={navigateTo} screenData={screenData} t={t} />;
      case 'marketplace':
        return <FarmerMarketplaceScreen navigateTo={navigateTo} t={t} />;
      case 'smart-irrigation':
        return <SmartIrrigationScreen navigateTo={navigateTo} />;
      case 'digital-twin':
        return <DigitalTwinScreen navigateTo={navigateTo} />;
      default:
        return (
          <AuthScreen
            onLogin={handleLogin}
            onSkip={() => {
              setIsGuestMode(true);
              setCurrentScreen('home');
            }}
            currentLang={language}
            onLangChange={changeLanguage}
          />
        );
    }
  };

  const showNav = !['landing', 'auth', 'profile', 'market-detail', 'forecast', 'live-audio', 'carbon-vault', 'scheme-setu', 'landmark', 'chat', 'vision', 'vision-result', 'acoustic-scanner', 'traceability', 'trace-verify', 'field-monitor', 'corporate-dashboard', 'crop-cycle', 'smart-irrigation', 'digital-twin'].includes(currentScreen);

  const isFullHeightScreen = ['map', 'chat', 'live-audio', 'forecast', 'landmark', 'soil-carbon', 'traceability', 'trace-verify', 'field-monitor', 'corporate-dashboard', 'crop-cycle', 'marketplace', 'smart-irrigation'].includes(currentScreen);

  return (
    <div className="h-[100dvh] w-full flex items-center justify-center relative overflow-hidden"
      style={{ background: 'linear-gradient(160deg, #020B06 0%, #031208 40%, #041A0E 100%)' }}>

      {/* Ambient glow */}
      <div
        aria-hidden
        className="fixed inset-0 pointer-events-none"
        style={{ background: 'radial-gradient(ellipse 60% 45% at 50% 42%, rgba(0,187,120,0.12), transparent 70%)' }}
      />

      {/* App Frame */}
      <div
        className="flex flex-col w-full max-w-md h-full sm:h-[94vh] sm:max-h-[920px] relative overflow-hidden rounded-none sm:rounded-[2.5rem]"
        style={{
          background: currentScreen === 'map' ? '#F7F9F8' : showNav ? '#FFFFFF' : '#020B06',
          boxShadow: '0 2px 6px rgba(0,40,20,0.5), 0 16px 40px rgba(0,40,20,0.6), 0 60px 120px -20px rgba(0,0,0,0.8), 0 0 80px rgba(0,255,135,0.08)',
          border: '1px solid rgba(255,255,255,0.06)',
        }}
      >
      <main
        ref={mainScrollRef}
        onScroll={handleMainScroll}
        className="flex-1 min-h-0 overflow-y-auto mobile-container relative flex flex-col"
        style={{
          paddingBottom: showNav
            ? 'calc(4.75rem + max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px)))'
            : '0px',
          WebkitOverflowScrolling: 'touch',
        }}
      >
        <React.Suspense fallback={<ScreenFallback />}>
          <div
            key={currentScreen}
            className={isFullHeightScreen ? "w-full h-full flex-1 min-h-0 flex flex-col" : "w-full min-h-full flex-1 flex flex-col"}
          >
            {renderScreen()}
          </div>
        </React.Suspense>
      </main>

      {/* ============ FLOATING ACTION BUTTON WITH EXPANDABLE MENU ============ */}
      {showNav && !isVoiceActive && (
        <>
          {/* Subtle click-away backdrop when FAB menu is open (NO heavy blur so app stays clearly visible) */}
          <AnimatePresence>
            {fabMenuOpen && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setFabMenuOpen(false)}
                className="absolute inset-0 bg-black/15 z-[32] rounded-b-[2.5rem]"
              />
            )}
          </AnimatePresence>

          {/* Voice Assistant Sub-button */}
          <AnimatePresence>
            {fabMenuOpen && (
              <motion.button
                initial={{ scale: 0, y: 0, opacity: 0 }}
                animate={{ scale: 1, y: -65, opacity: 1 }}
                exit={{ scale: 0, y: 0, opacity: 0 }}
                transition={{ type: "spring", stiffness: 300, damping: 20 }}
                onClick={() => {
                  setIsVoiceActive(true);
                  setFabMenuOpen(false);
                }}
                className="absolute bottom-20 right-5 w-12 h-12 bg-gradient-to-br from-purple-500 to-pink-500 text-white rounded-full shadow-lg shadow-purple-500/40 flex items-center justify-center z-[36] border-2 border-white/40 active:scale-95 transition-transform"
              >
                <Mic size={19} />
                <motion.span
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.1 }}
                  className="absolute right-14 bg-gray-900/90 backdrop-blur-md text-white text-xs font-bold px-3 py-1.5 rounded-xl whitespace-nowrap shadow-md"
                >
                  Voice Assistant
                </motion.span>
              </motion.button>
            )}
          </AnimatePresence>

          {/* Chat Sub-button */}
          <AnimatePresence>
            {fabMenuOpen && (
              <motion.button
                initial={{ scale: 0, y: 0, opacity: 0 }}
                animate={{ scale: 1, y: -125, opacity: 1 }}
                exit={{ scale: 0, y: 0, opacity: 0 }}
                transition={{ type: "spring", stiffness: 300, damping: 20, delay: 0.05 }}
                onClick={() => {
                  setCurrentScreen('chat');
                  setFabMenuOpen(false);
                }}
                className="absolute bottom-20 right-5 w-12 h-12 bg-gradient-to-br from-blue-500 to-cyan-500 text-white rounded-full shadow-lg shadow-blue-500/40 flex items-center justify-center z-[36] border-2 border-white/40 active:scale-95 transition-transform"
              >
                <MessageCircle size={19} />
                <motion.span
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.15 }}
                  className="absolute right-14 bg-gray-900/90 backdrop-blur-md text-white text-xs font-bold px-3 py-1.5 rounded-xl whitespace-nowrap shadow-md"
                >
                  AI Chat
                </motion.span>
              </motion.button>
            )}
          </AnimatePresence>

          {/* Main FAB Button with compact modern design */}
          <motion.button
            onClick={() => setFabMenuOpen(!fabMenuOpen)}
            whileTap={{ scale: 0.92 }}
            animate={{
              y: navVisible ? 0 : 90,
              opacity: navVisible ? 1 : 0,
            }}
            transition={{ type: "spring", stiffness: 280, damping: 26 }}
            className={`absolute bottom-20 right-5 w-12 h-12 rounded-full shadow-xl flex items-center justify-center z-[35] overflow-hidden border border-white/30 ${
              navVisible ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
            style={{
              background: 'linear-gradient(135deg, #10b981 0%, #059669 50%, #047857 100%)',
              boxShadow: '0 8px 24px rgba(16, 185, 129, 0.4)',
            }}
          >
            {/* Icon with rotation animation */}
            <motion.div
              animate={{ rotate: fabMenuOpen ? 135 : 0 }}
              transition={{ type: "spring", stiffness: 220 }}
              className="relative z-10"
            >
              <Sparkles size={22} className="text-white drop-shadow-sm" />
            </motion.div>
          </motion.button>
        </>
      )}

      {/* Global Voice Assistant Modal (lazy: pulls in @google/genai only when opened) */}
      {isVoiceActive && (
        <React.Suspense fallback={null}>
          <VoiceAssistantModal
            isOpen={isVoiceActive}
            onClose={() => setIsVoiceActive(false)}
            language={language}
            onSwitchToText={() => {
              setIsVoiceActive(false);
              setCurrentScreen('chat');
            }}
          />
        </React.Suspense>
      )}

      {showNav && !isVoiceActive && (
        <BottomNav
          currentScreen={currentScreen}
          onNavigate={navigateTo}
          visible={navVisible && !fabMenuOpen}
        />
      )}

      </div>
    </div>
  );
};

export default App;
