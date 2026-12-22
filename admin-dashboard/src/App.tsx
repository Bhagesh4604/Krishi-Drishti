import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { motion, AnimatePresence, useMotionValue, useTransform, useSpring } from 'framer-motion';
import axios from 'axios';
import AgritechDashboard from './AgritechDashboard';
import {
  LayoutDashboard, Users, Leaf, FileText,
  ShieldCheck, LogOut, RefreshCw, Search,
  CheckCircle2, AlertTriangle, Wallet,
  Sprout, MapPin,
  Eye, X, ChevronRight, Globe
} from 'lucide-react';
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar,
  BarChart, Bar,
} from 'recharts';

const API_BASE = import.meta.env.VITE_API_URL || 'https://krishi-drishti-api.onrender.com/api';
const API_ORIGIN = API_BASE.replace(/\/api\/?$/, '');
const resolveEvidenceUrl = (url?: string | null) => {
  if (!url) return '';
  if (url.startsWith('data:') || url.startsWith('http://') || url.startsWith('https://')) return url;
  return url.startsWith('/') ? `${API_ORIGIN}${url}` : `${API_ORIGIN}/${url}`;
};
const getAdminToken = () => localStorage.getItem('kd_admin_token') || '';
const getAdminHeaders = (tokenOverride?: string) => ({
  Authorization: `Bearer ${tokenOverride ?? getAdminToken()}`,
});
const API = (path: string) => `${API_BASE}/admin/${path}`;

// ─── Types ───────────────────────────────────────────────────────────────────
interface Stats {
  total_farmers: number; total_plots: number; total_projects: number;
  pending_queue: number; total_credits_issued: number; total_credits_available?: number;
  total_transactions?: number; total_payout_inr: number;
  total_field_scans: number; districts: {district:string; count:number}[];
  methodologies: {methodology:string; count:number}[];
  project_statuses: {status:string; count:number}[];
  monthly_credits: {month:string; credits:number}[];
}

interface PayoutAccount {
  account_holder_name?: string;
  preferred_method?: string;
  upi_id?: string;
  bank_name?: string;
  bank_account_number?: string;
  ifsc_code?: string;
  updated_at?: string | null;
}

interface PayoutRecord {
  id: string;
  project_id: number;
  farmer_id: number;
  farmer_name: string;
  farmer_phone: string;
  district: string;
  plot_name: string;
  buyer_name: string;
  credits_sold: number;
  gross_proceeds_inr: number;
  farmer_payout_inr: number;
  payment_method: string;
  payment_reference: string;
  sale_reference: string;
  payout_destination: string;
  payment_date: string;
  status: string;
}

interface Farmer {
  id: number; name: string; phone: string; email?: string;
  district: string; state?: string; village?: string;
  land_size?: number; farming_type?: string; trust_score?: number;
  created_at: string; plots_count: number; projects_count: number;
  total_credits: number; available_credits?: number; total_payout_inr?: number;
  payout_account?: PayoutAccount | null; status?: string;
}

interface AiVerificationResult {
  evidence_id?: number | null;
  is_valid?: boolean;
  result?: string;
  confidence?: number;
  detected_practice?: string;
  reason?: string;
  recommendation?: string;
  verification_mode?: string;
  verified_by?: string;
  verified_at?: string;
}

interface EvidenceItem {
  id: number;
  description?: string;
  image_url?: string;
  geo_lat?: number | null;
  geo_lng?: number | null;
  verified?: boolean;
  created_at?: string;
}

interface CarbonProject {
  project_id: number;
  farmer_name: string;
  farmer_phone: string;
  district?: string;
  payout_account?: PayoutAccount | null;
  plot_name?: string;
  plot_area?: number;
  crop_type?: string;
  methodology: string;
  status: string;
  start_date?: string;
  verified_credits: number;
  registry_issued_credits?: number;
  farmer_allocation_credits?: number;
  credits_sold?: number;
  available_credits: number;
  farmer_payout_due_inr?: number;
  farmer_payout_paid_inr?: number;
  sales?: Array<{
    sale_reference?: string;
    buyer_name?: string;
    credits_sold?: number;
    gross_proceeds_inr?: number;
    settlement_date?: string;
  }>;
  payouts?: Array<{
    sale_reference?: string;
    buyer_name?: string;
    payment_method?: string;
    payment_reference?: string;
    payout_destination?: string;
    amount_paid_inr?: number;
    payment_date?: string;
  }>;
  evidence_count?: number;
  evidence?: EvidenceItem[];
  ai_verification?: AiVerificationResult | null;
  registry_issuance_reference?: string | null;
  token_id?: string | null;
}

// ─── Hooks ───────────────────────────────────────────────────────────────────
function describeAdminApiError(e: any): { message: string; status: number | null } {
  const status: number | null = e?.response?.status ?? null;
  const detail = e?.response?.data?.detail;
  if (status === 401) {
    return {
      status,
      message: 'Authentication failed (401): stored admin token was rejected. Click "Update Admin Token" to sign in again.',
    };
  }
  if (status === 503) {
    return {
      status,
      message: typeof detail === 'string'
        ? detail
        : 'Admin console is disabled on the backend (503): configure ADMIN_SECRET_TOKEN in Render environment variables.',
    };
  }
  if (e?.code === 'ECONNABORTED') {
    return {
      status,
      message: `Request timed out reaching ${API_BASE}. Render free-tier instances can take ~50s to wake from sleep — click Retry.`,
    };
  }
  if (!e?.response) {
    return {
      status,
      message: `Network or CORS error reaching ${API_BASE}. Check that Render is online and CORS_ORIGINS includes ${window.location.origin}.`,
    };
  }
  return {
    status,
    message: typeof detail === 'string' ? detail : e?.message || 'Unexpected error contacting backend API.',
  };
}

function useApi<T>(url: string, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [wakingUp, setWakingUp] = useState(false);

  const fetch = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorStatus(null);
    setWakingUp(false);
    const wakeTimer = window.setTimeout(() => setWakingUp(true), 4500);
    try {
      const res = await axios.get(url, { headers: getAdminHeaders(), timeout: 65000 });
      setData(res.data);
    } catch (e: any) {
      const parsed = describeAdminApiError(e);
      setError(parsed.message);
      setErrorStatus(parsed.status);
    } finally {
      window.clearTimeout(wakeTimer);
      setWakingUp(false);
      setLoading(false);
    }
  }, [url]);

  useEffect(() => { fetch(); }, [...deps, fetch]);
  return { data, loading, error, errorStatus, wakingUp, refetch: fetch };
}

// ─── Visual Components (3D & Animations) ─────────────────────────────────────
const glassCard = {
  background: 'rgba(2,15,8,0.7)',
  border: '1px solid rgba(0,255,135,0.1)',
  backdropFilter: 'blur(20px)',
  boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
};

function TiltCard({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotateX = useTransform(y, [-0.5, 0.5], [8, -8]);
  const rotateY = useTransform(x, [-0.5, 0.5], [-8, 8]);
  const sX = useSpring(rotateX, { stiffness: 300, damping: 30 });
  const sY = useSpring(rotateY, { stiffness: 300, damping: 30 });

  const onMove = (e: React.MouseEvent) => {
    if (!ref.current) return;
    const r = ref.current.getBoundingClientRect();
    x.set((e.clientX - r.left) / r.width - 0.5);
    y.set((e.clientY - r.top) / r.height - 0.5);
  };

  return (
    <motion.div
      ref={ref}
      onMouseMove={onMove}
      onMouseLeave={() => { x.set(0); y.set(0); }}
      style={{ rotateX: sX, rotateY: sY, transformStyle: "preserve-3d" }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

function AnimatedCounter({ end, suffix = "" }: { end: number; suffix?: string }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!end || !Number.isFinite(end)) {
      setCount(0);
      return;
    }
    let cur = 0;
    const step = end / 30;
    const t = setInterval(() => {
      cur += step;
      if (cur >= end) { setCount(end); clearInterval(t); }
      else setCount(Math.floor(cur));
    }, 16);
    return () => clearInterval(t);
  }, [end]);
  return <span>{count.toLocaleString(undefined, { maximumFractionDigits: 2 })}{suffix}</span>;
}

function ParticleField() {
  const pts = useMemo(() => Array.from({ length: 40 }, (_, i) => ({
    id: i, x: Math.random() * 100, y: Math.random() * 100,
    s: Math.random() * 2 + 1, d: Math.random() * 18 + 8, delay: Math.random() * -18,
  })), []);

  return (
    <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', overflow: 'hidden', zIndex: 0 }}>
      {pts.map(p => (
        <motion.div
          key={p.id}
          style={{ position: 'absolute', left: `${p.x}%`, top: `${p.y}%`, width: p.s, height: p.s, borderRadius: '50%', background: 'rgba(0,255,135,0.4)' }}
          animate={{ y: [0, -100, 0], opacity: [0, 0.8, 0] }}
          transition={{ duration: p.d, delay: p.delay, repeat: Infinity, ease: "easeInOut" }}
        />
      ))}
    </div>
  );
}

function OrbitGlobe() {
  const dots = useMemo(() => Array.from({ length: 8 }, (_, i) => ({
    angle: (i / 8) * 360,
    color: ["#00ff87", "#00d4ff", "#c77dff", "#ffd93d", "#ff6b6b", "#ff9f43", "#00ff87", "#00d4ff"][i],
  })), []);

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 140, height: 140 }}>
      <motion.div style={{ position: 'absolute', inset: 0, borderRadius: '50%', border: '1px solid rgba(0,255,135,0.2)' }} animate={{ rotate: 360 }} transition={{ duration: 20, repeat: Infinity, ease: "linear" }} />
      <motion.div style={{ position: 'absolute', width: 100, height: 100, borderRadius: '50%', border: '1px solid rgba(0,212,255,0.3)' }} animate={{ rotate: -360 }} transition={{ duration: 14, repeat: Infinity, ease: "linear" }} />
      <div style={{
        position: 'relative', width: 80, height: 80, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: "radial-gradient(ellipse at 35% 35%, rgba(0,255,135,0.5) 0%, rgba(0,40,20,0.9) 70%)",
        boxShadow: "0 0 30px rgba(0,255,135,0.4), inset 0 0 20px rgba(0,0,0,0.5)",
        border: "1px solid rgba(0,255,135,0.3)", overflow: 'hidden'
      }}>
        <Globe size={24} color="rgba(0,255,135,0.8)" />
        <div style={{ position: 'absolute', inset: 0, opacity: 0.2 }}>
          {[30, 50, 70].map(yp => (
            <div key={yp} style={{ position: 'absolute', width: '100%', borderTop: '1px solid #00ff87', top: `${yp}%` }} />
          ))}
        </div>
      </div>
      {dots.map((dot, i) => (
        <motion.div key={i} style={{ position: 'absolute', width: 140, height: 140 }} animate={{ rotate: [dot.angle, dot.angle + 360] }} transition={{ duration: 12 + i * 0.5, repeat: Infinity, ease: "linear" }}>
          <motion.div style={{ position: 'absolute', width: 10, height: 10, borderRadius: '50%', background: dot.color, boxShadow: `0 0 10px ${dot.color}`, top: 0, left: "50%", transform: "translateX(-50%)" }} animate={{ scale: [1, 1.5, 1] }} transition={{ duration: 2, repeat: Infinity, delay: i * 0.25 }} />
        </motion.div>
      ))}
    </div>
  );
}

const GlowTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ padding: '12px 16px', borderRadius: 16, background: "rgba(2,11,6,0.95)", border: "1px solid rgba(0,255,135,0.3)", backdropFilter: "blur(20px)", boxShadow: "0 0 20px rgba(0,255,135,0.2)" }}>
      <p style={{ fontSize: 10, color: '#00ff87', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 8 }}>{label}</p>
      {payload.map((p: any, i: number) => (
        <p key={i} style={{ fontSize: 12, fontWeight: 700, color: p.color }}>{p.name}: {p.value.toLocaleString()}</p>
      ))}
    </div>
  );
};

const Skeleton = ({ w = '100%', h = 20 }: any) => (
  <div style={{ width: w, height: h, background: 'rgba(255,255,255,0.05)', borderRadius: 6, animation: 'pulse 1.5s ease-in-out infinite' }} />
);

const ApiErrorBanner = ({
  error,
  errorStatus,
  loading,
  wakingUp,
  onRetry,
  onReauth,
}: {
  error: string | null;
  errorStatus?: number | null;
  loading?: boolean;
  wakingUp?: boolean;
  onRetry?: () => void;
  onReauth?: () => void;
}) => {
  if (loading && wakingUp && !error) {
    return (
      <div style={{ marginBottom: 20, padding: '14px 18px', borderRadius: 14, background: 'rgba(0,255,135,0.08)', border: '1px solid rgba(0,255,135,0.28)', color: '#9ef7c8', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 10 }}>
        <RefreshCw size={15} style={{ animation: 'spin 1s linear infinite' }} />
        <span>Connecting to backend API ({API_BASE}) — Render free tier may be waking from sleep (up to ~50s)...</span>
      </div>
    );
  }
  if (!error) return null;
  return (
    <div style={{ marginBottom: 20, padding: '16px 20px', borderRadius: 16, background: 'rgba(255,107,107,0.1)', border: '1px solid rgba(255,107,107,0.4)', color: '#fecaca', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flex: 1 }}>
        <AlertTriangle size={18} color="#ff6b6b" style={{ marginTop: 2, flexShrink: 0 }} />
        <div>
          <div style={{ fontSize: 13, fontWeight: 800, color: '#ff8787', marginBottom: 3 }}>
            {errorStatus === 401 ? 'Admin Authentication Required' : 'Failed to Load Dashboard Data'}
          </div>
          <div style={{ fontSize: 12, color: '#fca5a5', lineHeight: 1.5 }}>{error}</div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 10, flexShrink: 0 }}>
        {onReauth && (
          <button onClick={onReauth} style={{ padding: '8px 14px', background: 'rgba(0,255,135,0.16)', border: '1px solid rgba(0,255,135,0.45)', borderRadius: 10, color: '#00ff87', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>
            {errorStatus === 401 ? 'Update Admin Token' : 'Check / Update Token'}
          </button>
        )}
        {onRetry && (
          <button onClick={onRetry} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 14px', background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 10, color: '#fff', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>
            <RefreshCw size={13} /> Retry
          </button>
        )}
      </div>
    </div>
  );
};

// ─── Farmer Detail Modal ──────────────────────────────────────────────────────
const EvidenceLightbox = ({
  item,
  onClose,
}: {
  item: { url: string; caption?: string; gps?: string; date?: string; verified?: boolean } | null;
  onClose: () => void;
}) => {
  if (!item) return null;
  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        onClick={onClose}
        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.88)', zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, backdropFilter: 'blur(8px)' }}
      >
        <motion.div
          initial={{ scale: 0.94, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.94, opacity: 0 }}
          onClick={e => e.stopPropagation()}
          style={{ ...glassCard, borderRadius: 20, padding: 20, width: '100%', maxWidth: 680 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 800, color: '#fff' }}>{item.caption || 'Field Evidence Photo'}</div>
              <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 2, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                {item.gps && <span>GPS: {item.gps}</span>}
                {item.date && <span>Uploaded: {item.date}</span>}
                <span>Status: {item.verified ? 'Verified' : 'Pending Review'}</span>
              </div>
            </div>
            <button onClick={onClose} style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 10, padding: 8, cursor: 'pointer', color: '#fff' }}>
              <X size={18} />
            </button>
          </div>
          <img
            src={item.url}
            alt={item.caption || 'Evidence preview'}
            style={{ width: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: 14, background: '#050b07' }}
          />
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
};

const AiVerificationBadge = ({ verdict }: { verdict?: AiVerificationResult | null }) => {
  if (!verdict) return null;
  const passed = Boolean(verdict.is_valid);
  const accent = passed ? '#00ff87' : '#fbbf24';
  return (
    <div
      style={{
        marginTop: 10,
        padding: '10px 12px',
        borderRadius: 12,
        background: passed ? 'rgba(0,255,135,0.08)' : 'rgba(251,191,36,0.08)',
        border: `1px solid ${passed ? 'rgba(0,255,135,0.28)' : 'rgba(251,191,36,0.32)'}`,
        fontSize: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', color: accent, fontWeight: 800 }}>
        <ShieldCheck size={14} />
        <span>{passed ? 'AI Verified Evidence' : 'AI Flagged Evidence'}</span>
        {verdict.confidence != null && <span>• {verdict.confidence}% confidence</span>}
        {verdict.detected_practice && <span style={{ color: '#e5e7eb', fontWeight: 700 }}>• {verdict.detected_practice}</span>}
        {verdict.verification_mode && (
          <span style={{ fontSize: 10, color: '#9ca3af', fontWeight: 700, marginLeft: 'auto' }}>
            {verdict.verification_mode}
          </span>
        )}
      </div>
      {verdict.reason && (
        <div style={{ marginTop: 4, color: '#d1d5db', fontSize: 12, lineHeight: 1.4 }}>
          {verdict.reason}
        </div>
      )}
    </div>
  );
};

const EvidenceTile = ({
  ev,
  onInspect,
}: {
  ev: EvidenceItem;
  onInspect: (item: { url: string; caption?: string; gps?: string; date?: string; verified?: boolean }) => void;
}) => {
  const [imgBroken, setImgBroken] = useState(false);
  const src = resolveEvidenceUrl(ev.image_url);
  const gps = ev.geo_lat != null && ev.geo_lng != null ? `${Number(ev.geo_lat).toFixed(5)}, ${Number(ev.geo_lng).toFixed(5)}` : undefined;
  const dateStr = ev.created_at ? new Date(ev.created_at).toLocaleString() : undefined;
  return (
    <div
      onClick={() => src && !imgBroken && onInspect({ url: src, caption: ev.description, gps, date: dateStr, verified: ev.verified })}
      style={{
        display: 'flex',
        gap: 10,
        alignItems: 'center',
        padding: '8px 10px',
        borderRadius: 12,
        background: 'rgba(255,255,255,0.04)',
        border: '1px solid rgba(255,255,255,0.1)',
        cursor: src && !imgBroken ? 'pointer' : 'default',
        maxWidth: 320,
      }}
    >
      {src && !imgBroken ? (
        <img
          src={src}
          alt={ev.description || `Evidence #${ev.id}`}
          onError={() => setImgBroken(true)}
          style={{ width: 64, height: 52, borderRadius: 8, objectFit: 'cover', flexShrink: 0, border: '1px solid rgba(0,255,135,0.25)' }}
        />
      ) : (
        <div style={{ width: 64, height: 52, borderRadius: 8, background: 'rgba(255,107,107,0.08)', border: '1px solid rgba(255,107,107,0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: 10, color: '#fca5a5', textAlign: 'center', padding: 4, fontWeight: 700 }}>
          File Expired
        </div>
      )}
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {ev.description || `Evidence #${ev.id}`}
        </div>
        {gps && (
          <div style={{ fontSize: 11, color: '#86efac', display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
            <MapPin size={11} /> {gps}
          </div>
        )}
        <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 2 }}>
          {dateStr ? `${dateStr} • ` : ''}{src && !imgBroken ? 'Tap to enlarge' : 'Re-upload photo'}
        </div>
      </div>
    </div>
  );
};

const EvidenceStrip = ({
  evidence,
  onInspect,
}: {
  evidence?: EvidenceItem[];
  onInspect: (item: { url: string; caption?: string; gps?: string; date?: string; verified?: boolean }) => void;
}) => {
  if (!evidence || evidence.length === 0) return null;
  return (
    <div style={{ marginTop: 10, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      {evidence.map((ev) => (
        <EvidenceTile key={ev.id} ev={ev} onInspect={onInspect} />
      ))}
    </div>
  );
};

const FarmerModal = ({ farmer, onClose }: { farmer: Farmer; onClose: () => void }) => {
  const [detail, setDetail] = useState<{ projects?: Array<{ id: number; methodology: string; evidence?: EvidenceItem[] }> } | null>(null);
  const [lightboxItem, setLightboxItem] = useState<{ url: string; caption?: string; gps?: string; date?: string; verified?: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    axios.get(API(`farmers/${farmer.id}`), { headers: getAdminHeaders(), timeout: 30000 })
      .then((res) => { if (active) setDetail(res.data); })
      .catch(() => {});
    return () => { active = false; };
  }, [farmer.id]);

  const allEvidence = (detail?.projects || []).flatMap((pr) => pr.evidence || []);

  return (
  <AnimatePresence>
    <motion.div
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, backdropFilter: 'blur(8px)' }}
    >
      <motion.div
        initial={{ scale: 0.9, opacity: 0, y: 20 }} animate={{ scale: 1, opacity: 1, y: 0 }} exit={{ scale: 0.9, opacity: 0 }}
        onClick={e => e.stopPropagation()}
        style={{ ...glassCard, borderRadius: 24, padding: 36, width: '100%', maxWidth: 560, maxHeight: '88vh', overflowY: 'auto' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
          <div>
            <h2 style={{ fontSize: 24, fontWeight: 900, color: '#fff' }}>{farmer.name}</h2>
            <p style={{ fontSize: 13, color: '#00ff87', fontWeight: 600 }}>Farmer ID #{farmer.id}</p>
          </div>
          <button onClick={onClose} style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 12, padding: 8, cursor: 'pointer', color: '#aaa' }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          {[
            { label: 'Phone', value: farmer.phone || '—' },
            { label: 'District', value: farmer.district || '—' },
            { label: 'Land Size', value: farmer.land_size != null ? `${farmer.land_size} ha` : '—' },
            { label: 'Farming Type', value: farmer.farming_type || 'Mixed' },
            { label: 'Trust Score', value: farmer.trust_score != null ? farmer.trust_score : '—' },
            { label: 'Joined', value: farmer.created_at ? new Date(farmer.created_at).toLocaleDateString() : '—' },
            { label: 'Total Plots', value: farmer.plots_count },
            { label: 'Carbon Projects', value: farmer.projects_count },
            { label: 'Total Credits', value: (farmer.total_credits || 0).toFixed(2) + ' tCO₂' },
            { label: 'Available Credits', value: (farmer.available_credits ?? farmer.total_credits ?? 0).toFixed(2) + ' tCO₂' },
            { label: 'Payouts Disbursed', value: '₹' + Number(farmer.total_payout_inr || 0).toLocaleString() },
            {
              label: 'Payout Account',
              value: farmer.payout_account
                ? (farmer.payout_account.preferred_method === 'Bank' && farmer.payout_account.bank_account_number
                    ? `${farmer.payout_account.bank_name || 'Bank'} • ${farmer.payout_account.bank_account_number}`
                    : farmer.payout_account.upi_id || 'Saved')
                : 'Not saved yet',
            },
          ].map(({ label, value }) => (
            <div key={label} style={{ padding: '12px 16px', background: 'rgba(0,0,0,0.3)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.05)' }}>
              <div style={{ fontSize: 10, color: '#aaa', fontWeight: 700, letterSpacing: '0.05em', marginBottom: 4 }}>{label.toUpperCase()}</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#fff' }}>{value}</div>
            </div>
          ))}
        </div>

        <div style={{ marginTop: 20 }}>
          <div style={{ fontSize: 11, color: '#aaa', fontWeight: 800, letterSpacing: '0.06em', marginBottom: 6 }}>
            UPLOADED FIELD EVIDENCE ({allEvidence.length})
          </div>
          {allEvidence.length > 0 ? (
            <EvidenceStrip evidence={allEvidence} onInspect={setLightboxItem} />
          ) : (
            <div style={{ fontSize: 12, color: '#777', padding: '10px 12px', borderRadius: 10, background: 'rgba(0,0,0,0.25)' }}>
              No field photos uploaded for this farmer yet.
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
    <EvidenceLightbox item={lightboxItem} onClose={() => setLightboxItem(null)} />
  </AnimatePresence>
  );
};

// ─── Views ───────────────────────────────────────────────────────────────────
const OverviewView = ({ onReauth }: { onReauth: () => void }) => {
  const { data: stats, loading, error, errorStatus, wakingUp, refetch } = useApi<Stats>(API('stats'));

  const areaData = stats?.monthly_credits?.length
    ? stats.monthly_credits.map((m) => ({
        name: m.month,
        credits: m.credits,
      }))
    : [];

  const radarData = [
    { metric: "Crop Yield", value: 88 },
    { metric: "Water Usage", value: 72 },
    { metric: "Pest Control", value: 90 },
    { metric: "Soil Health", value: 65 },
    { metric: "AI Accuracy", value: 95 },
    { metric: "Market Price", value: 78 },
  ];

  const statusColors: Record<string, string> = {
    Verified: '#00ff87',
    Registry_Issued: '#00d4ff',
    Farmer_Allocated: '#00ff87',
    Issued: '#00d4ff',
    Sold: '#ffd93d',
    Settled: '#4ade80',
    Evidence_Pending: '#ffd93d',
    Under_Review: '#ffaa00',
    Rejected: '#ff6b6b',
    Audit_Failed: '#ff6b6b',
    Withdrawn: '#6b7280',
    Draft: '#888',
  };

  return (
    <div style={{ padding: '32px 36px', position: 'relative', zIndex: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 24 }}>
        <div>
          <h1 style={{ fontSize: 32, fontWeight: 900, color: '#fff', letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: 12 }}>
            Platform Overview
            <motion.span animate={{ opacity: [1, 0.4, 1] }} transition={{ duration: 2, repeat: Infinity }} style={{ fontSize: 11, padding: '4px 10px', background: 'rgba(0,255,135,0.1)', border: '1px solid rgba(0,255,135,0.3)', borderRadius: 20, color: '#00ff87', fontWeight: 900, letterSpacing: '0.1em' }}>LIVE</motion.span>
          </h1>
          <p style={{ color: '#888', fontSize: 15, marginTop: 6 }}>Real-time metrics across all registered farmers and fields</p>
        </div>
      </div>

      <ApiErrorBanner error={error} errorStatus={errorStatus} loading={loading} wakingUp={wakingUp} onRetry={refetch} onReauth={onReauth} />

      {/* KPI Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, marginBottom: 16 }}>
        {[
          { label: 'Registered Farmers', value: stats?.total_farmers || 0, icon: Users, color: '#00ff87' },
          { label: 'Total Farm Plots', value: stats?.total_plots || 0, icon: MapPin, color: '#00d4ff' },
          { label: 'Carbon Projects', value: stats?.total_projects || 0, icon: Sprout, color: '#c77dff' },
          { label: 'Credits Issued', value: Number(stats?.total_credits_issued || 0).toFixed(2), icon: Leaf, color: '#ffd93d', suffix: ' tCO₂' },
        ].map((m, i) => (
          <TiltCard key={i}>
            <div style={{ ...glassCard, padding: 24, borderRadius: 20, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div style={{ position: 'absolute', top: -30, right: -30, width: 100, height: 100, borderRadius: '50%', background: m.color, filter: 'blur(40px)', opacity: 0.15 }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <p style={{ fontSize: 11, fontWeight: 900, color: '#888', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>{m.label}</p>
                  <div style={{ fontSize: 28, fontWeight: 900, color: '#fff' }}>
                    {loading ? <Skeleton w={80} h={30} /> : <AnimatedCounter end={Number(m.value) || 0} suffix={m.suffix} />}
                  </div>
                </div>
                <div style={{ width: 44, height: 44, borderRadius: 14, background: `${m.color}20`, border: `1px solid ${m.color}40`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <m.icon size={20} color={m.color} />
                </div>
              </div>
            </div>
          </TiltCard>
        ))}
      </div>

      {/* Carbon Economy Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 24 }}>
        {[
          { label: 'Pending Review Queue', val: stats?.pending_queue ?? 0, color: '#ffaa00' },
          { label: 'Available Credits', val: `${Number(stats?.total_credits_available || 0).toFixed(2)} tCO₂`, color: '#00ff87' },
          { label: 'Buyer Sales Completed', val: stats?.total_transactions ?? 0, color: '#00d4ff' },
          { label: 'Farmer Payouts Disbursed', val: `₹${Number(stats?.total_payout_inr || 0).toLocaleString()}`, color: '#ffd93d' },
        ].map((item) => (
          <div key={item.label} style={{ ...glassCard, padding: '12px 18px', borderRadius: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: '#9ca3af', fontWeight: 700, textTransform: 'uppercase' }}>{item.label}</span>
            <span style={{ fontSize: 15, color: item.color, fontWeight: 900 }}>{loading ? '…' : item.val}</span>
          </div>
        ))}
      </div>

      {/* Main Charts Row */}
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 16, marginBottom: 16 }}>
        {/* Area Chart */}
        <div style={{ ...glassCard, padding: 24, borderRadius: 20 }}>
          <h3 style={{ fontSize: 16, fontWeight: 900, color: '#fff', marginBottom: 20 }}>Platform Analytics - Credits Issued</h3>
          {areaData.length === 0 && !loading ? (
            <div style={{ height: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#888', fontSize: 14 }}>
              No registry credit issuances recorded yet.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <AreaChart data={areaData}>
                <defs>
                  <linearGradient id="gC" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#00ff87" stopOpacity={0.4}/><stop offset="95%" stopColor="#00ff87" stopOpacity={0}/></linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="name" tick={{ fill: "#888", fontSize: 11, fontWeight: 700 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: "#888", fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(val) => Intl.NumberFormat('en', { notation: "compact" }).format(val)} width={50} />
                <Tooltip content={<GlowTooltip />} />
                <Area type="monotone" dataKey="credits" stroke="#00ff87" strokeWidth={3} fill="url(#gC)" name="Credits Issued (tCO₂)" />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Orbit Globe */}
        <TiltCard>
          <div style={{ ...glassCard, padding: 24, borderRadius: 20, height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', position: 'relative', overflow: 'hidden' }}>
            <div style={{ position: 'absolute', top: 16, left: 24 }}>
              <h3 style={{ fontSize: 14, fontWeight: 900, color: '#fff' }}>Coverage Map</h3>
              <p style={{ fontSize: 11, color: '#888', marginTop: 4 }}>Live node connections</p>
            </div>
            <div style={{ marginTop: 20 }}><OrbitGlobe /></div>
          </div>
        </TiltCard>
      </div>

      {/* Bottom Row */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16 }}>
        {/* Radar */}
        <div style={{ ...glassCard, padding: 24, borderRadius: 20 }}>
          <h3 style={{ fontSize: 14, fontWeight: 900, color: '#fff', marginBottom: 16 }}>AI Performance Model</h3>
          <ResponsiveContainer width="100%" height={200}>
            <RadarChart data={radarData}>
              <PolarGrid stroke="rgba(199,125,255,0.2)" />
              <PolarAngleAxis dataKey="metric" tick={{ fill: "#888", fontSize: 10, fontWeight: 700 }} />
              <PolarRadiusAxis tick={false} domain={[0, 100]} axisLine={false} />
              <Radar dataKey="value" stroke="#c77dff" fill="#c77dff" fillOpacity={0.2} strokeWidth={2} />
            </RadarChart>
          </ResponsiveContainer>
        </div>

        {/* Districts Bar Chart */}
        <div style={{ ...glassCard, padding: 24, borderRadius: 20 }}>
          <h3 style={{ fontSize: 14, fontWeight: 900, color: '#fff', marginBottom: 16 }}>Farmers by District</h3>
          {!loading && (!stats?.districts || stats.districts.length === 0) ? (
            <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#888', fontSize: 13 }}>No district data yet.</div>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={stats?.districts || []} barSize={16}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" vertical={false} />
                <XAxis dataKey="district" tick={{ fill: "#888", fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: "#888", fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(val) => Intl.NumberFormat('en', { notation: "compact" }).format(val)} width={40} />
                <Tooltip content={<GlowTooltip />} cursor={{ fill: 'rgba(255,255,255,0.05)' }} />
                <Bar dataKey="count" radius={[4, 4, 0, 0]} name="Farmers" fill="#00ff87" />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Project Status */}
        <div style={{ ...glassCard, padding: 24, borderRadius: 20 }}>
          <h3 style={{ fontSize: 14, fontWeight: 900, color: '#fff', marginBottom: 20 }}>Project Status Overview</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {loading ? Array(4).fill(0).map((_, i) => <Skeleton key={i} h={40} />) : (stats?.project_statuses?.length ? stats.project_statuses.map(ps => {
              const c = statusColors[ps.status] || '#888';
              return (
                <div key={ps.status} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', background: 'rgba(0,0,0,0.3)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.05)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: c, boxShadow: `0 0 10px ${c}` }} />
                    <span style={{ fontSize: 12, color: '#ddd', fontWeight: 600 }}>{ps.status.replace(/_/g, ' ')}</span>
                  </div>
                  <span style={{ fontSize: 14, fontWeight: 900, color: '#fff' }}>{ps.count}</span>
                </div>
              );
            }) : (
              <div style={{ color: '#888', fontSize: 13, padding: '24px 0', textAlign: 'center' }}>No carbon projects enrolled yet.</div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

const FarmersView = ({ onReauth }: { onReauth: () => void }) => {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [selectedFarmer, setSelectedFarmer] = useState<Farmer | null>(null);
  const limit = 20;

  const { data, loading, error, errorStatus, wakingUp, refetch } = useApi<{ farmers: Farmer[]; total: number }>(
    `${API('farmers')}?search=${encodeURIComponent(search)}&page=${page + 1}&limit=${limit}`,
    [search, page]
  );

  const farmers = data?.farmers || [];
  const totalPages = Math.max(1, Math.ceil((data?.total || 0) / limit));

  return (
    <div style={{ padding: '32px 36px', position: 'relative', zIndex: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
        <div>
          <h1 style={{ fontSize: 32, fontWeight: 900, color: '#fff', letterSpacing: '-0.02em' }}>Farmer Registry</h1>
          <p style={{ color: '#888', fontSize: 15, marginTop: 4 }}>
            {loading ? 'Loading registered farmers...' : error ? 'Unable to load farmers' : `${data?.total ?? 0} registered farmers`}
          </p>
        </div>
      </div>

      <ApiErrorBanner error={error} errorStatus={errorStatus} loading={loading} wakingUp={wakingUp} onRetry={refetch} onReauth={onReauth} />

      <div style={{ position: 'relative', marginBottom: 24 }}>
        <Search size={18} style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', color: '#888' }} />
        <input
          value={search} onChange={e => { setSearch(e.target.value); setPage(0); }}
          placeholder="Search by name, phone, district..."
          style={{ width: '100%', padding: '16px 16px 16px 48px', ...glassCard, borderRadius: 16, color: '#fff', fontSize: 15, outline: 'none' }}
        />
      </div>

      <div style={{ ...glassCard, borderRadius: 20, overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', background: 'rgba(0,0,0,0.4)' }}>
              {['Farmer', 'Location', 'Plots', 'Carbon Projects', 'Credits', 'Joined', 'Action'].map(h => (
                <th key={h} style={{ padding: '16px 24px', textAlign: 'left', fontSize: 11, fontWeight: 900, color: '#888', letterSpacing: '0.05em', textTransform: 'uppercase' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? Array(6).fill(0).map((_, i) => (
              <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                {Array(7).fill(0).map((_, j) => <td key={j} style={{ padding: '16px 24px' }}><Skeleton h={16} w="80%" /></td>)}
              </tr>
            )) : farmers.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: '40px 24px', textAlign: 'center', color: '#888', fontSize: 14 }}>
                  {error ? 'No data available due to backend connection error above.' : search ? `No farmers matching "${search}".` : 'No registered farmers yet.'}
                </td>
              </tr>
            ) : farmers.map((f, i) => (
              <motion.tr
                key={f.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: i * 0.03 }}
                style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer', transition: 'background 0.2s' }}
                onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.05)')}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
              >
                <td style={{ padding: '16px 24px' }}>
                  <div style={{ fontWeight: 800, fontSize: 14, color: '#fff' }}>{f.name}</div>
                  <div style={{ fontSize: 12, color: '#00ff87', marginTop: 4 }}>{f.phone ? `${f.phone} • ` : ''}ID #{f.id}</div>
                </td>
                <td style={{ padding: '16px 24px' }}>
                  <div style={{ fontSize: 13, color: '#ddd' }}>{f.district || '—'}</div>
                  <div style={{ fontSize: 12, color: '#888' }}>{f.land_size ? `${f.land_size} ha • ${f.farming_type || 'Mixed'}` : f.farming_type || ''}</div>
                </td>
                <td style={{ padding: '16px 24px', fontWeight: 800, fontSize: 16, color: '#fff' }}>{f.plots_count}</td>
                <td style={{ padding: '16px 24px', fontWeight: 800, fontSize: 16, color: '#00d4ff' }}>{f.projects_count}</td>
                <td style={{ padding: '16px 24px', fontWeight: 800, fontSize: 16, color: '#00ff87' }}>{(f.total_credits || 0).toFixed(2)}</td>
                <td style={{ padding: '16px 24px', fontSize: 13, color: '#888' }}>{f.created_at ? new Date(f.created_at).toLocaleDateString() : '—'}</td>
                <td style={{ padding: '16px 24px' }}>
                  <button onClick={() => setSelectedFarmer(f)} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px', background: 'rgba(0,212,255,0.1)', border: '1px solid rgba(0,212,255,0.3)', borderRadius: 10, color: '#00d4ff', cursor: 'pointer', fontWeight: 700, fontSize: 12 }}>
                    <Eye size={14} /> View
                  </button>
                </td>
              </motion.tr>
            ))}
          </tbody>
        </table>
      </div>

      {(data?.total || 0) > limit && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 }}>
          <span style={{ fontSize: 13, color: '#888' }}>Page {page + 1} of {totalPages}</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))} style={{ padding: '8px 14px', borderRadius: 10, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.15)', color: page === 0 ? '#555' : '#fff', cursor: page === 0 ? 'not-allowed' : 'pointer', fontWeight: 700, fontSize: 12 }}>Previous</button>
            <button disabled={page + 1 >= totalPages} onClick={() => setPage(p => p + 1)} style={{ padding: '8px 14px', borderRadius: 10, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.15)', color: page + 1 >= totalPages ? '#555' : '#fff', cursor: page + 1 >= totalPages ? 'not-allowed' : 'pointer', fontWeight: 700, fontSize: 12 }}>Next</button>
          </div>
        </div>
      )}

      {selectedFarmer && <FarmerModal farmer={selectedFarmer} onClose={() => setSelectedFarmer(null)} />}
    </div>
  );
};

const isProjectIssued = (p: CarbonProject) =>
  p.status === 'Farmer_Allocated' ||
  ((p.status === 'Issued' || p.status === 'Verified') &&
    (Number(p.farmer_allocation_credits || 0) > 0 ||
      Number(p.verified_credits || 0) > 0 ||
      Number(p.available_credits || 0) > 0)) ||
  Number(p.farmer_payout_paid_inr || 0) > 0 ||
  Number(p.credits_sold || 0) > 0;

const formatPayoutDestination = (acct?: PayoutAccount | null): string => {
  if (!acct) return '';
  if (acct.preferred_method === 'Bank' && acct.bank_account_number) {
    return `${acct.bank_name || 'Bank'} • ${acct.bank_account_number}${acct.ifsc_code ? ` (${acct.ifsc_code})` : ''}`;
  }
  return acct.upi_id || acct.bank_account_number || '';
};

const CarbonView = ({ onReauth }: { onReauth: () => void }) => {
  const { data, loading, error, errorStatus, wakingUp, refetch } = useApi<{ projects: CarbonProject[]; count?: number; total?: number }>(API('carbon/queue?limit=50'));
  const [creditInputs, setCreditInputs] = useState<Record<number, string>>({});
  const [priceInputs, setPriceInputs] = useState<Record<number, string>>({});
  const [buyerInputs, setBuyerInputs] = useState<Record<number, string>>({});
  const [methodInputs, setMethodInputs] = useState<Record<number, string>>({});
  const [refInputs, setRefInputs] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'with_evidence' | 'pending' | 'issued' | 'settled'>('all');
  const [actionBanner, setActionBanner] = useState<{ text: string; tone: 'pass' | 'warn' } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lightboxItem, setLightboxItem] = useState<{ url: string; caption?: string; gps?: string; date?: string; verified?: boolean } | null>(null);

  const settle = async (p: CarbonProject) => {
    const remaining = Number(p.available_credits || 0);
    if (remaining <= 0) return;
    const price = Number(priceInputs[p.project_id] ?? '1200');
    const buyer = (buyerInputs[p.project_id] ?? 'GreenCarbon Buyer').trim() || 'GreenCarbon Buyer';
    const paymentMethod = (methodInputs[p.project_id] ?? p.payout_account?.preferred_method ?? 'UPI').trim() || 'UPI';
    const customRef = (refInputs[p.project_id] ?? '').trim() || undefined;
    const payoutDest = formatPayoutDestination(p.payout_account) || undefined;
    if (!Number.isFinite(price) || price <= 0) {
      setActionError('Enter a valid positive INR price per tCO₂e.');
      return;
    }
    setBusyId(p.project_id);
    setActionBanner(null);
    setActionError(null);
    try {
      const res = await axios.post(
        `${API_BASE}/admin/carbon/${p.project_id}/quick-settle`,
        {
          credits_sold: remaining,
          price_per_tco2e_inr: price,
          buyer_name: buyer,
          payment_method: paymentMethod,
          payment_reference: customRef,
          payout_destination: payoutDest,
          admin_note: 'Settled and paid to farmer from Admin Dashboard',
        },
        { headers: getAdminHeaders(), timeout: 65000 }
      );
      setActionBanner({ text: `Paid ₹${Number(res.data.farmer_payout_inr).toFixed(0)} via ${res.data.payment_method} to ${p.farmer_name} (${res.data.payment_reference})`, tone: 'pass' });
      refetch();
    } catch (e: any) {
      setActionError(describeAdminApiError(e).message);
    } finally {
      setBusyId(null);
    }
  };

  const verifyWithAi = async (p: CarbonProject, evidenceId?: number) => {
    setVerifyingId(p.project_id);
    setActionBanner(null);
    setActionError(null);
    try {
      const url = evidenceId
        ? `${API_BASE}/admin/carbon/${p.project_id}/ai-verify?evidence_id=${evidenceId}`
        : `${API_BASE}/admin/carbon/${p.project_id}/ai-verify`;
      const res = await axios.post(url, {}, { headers: getAdminHeaders(), timeout: 65000 });
      setActionBanner({
        text: res.data.message || 'AI evidence verification completed.',
        tone: res.data.is_valid === false ? 'warn' : 'pass',
      });
      refetch();
    } catch (e: any) {
      setActionError(describeAdminApiError(e).message);
    } finally {
      setVerifyingId(null);
    }
  };

  const approve = async (p: CarbonProject) => {
    if (p.ai_verification && p.ai_verification.is_valid === false) {
      const ok = window.confirm(
        `AI flagged ${p.farmer_name}'s evidence photo (${p.ai_verification.detected_practice || 'Invalid scene'}): "${p.ai_verification.reason}".\n\nIssue carbon credits anyway?`
      );
      if (!ok) return;
    }
    const suggested = p.plot_area && p.plot_area > 0 ? Math.max(1, Math.round(p.plot_area * 2.5 * 10) / 10) : 5;
    const rawVal = creditInputs[p.project_id] ?? String(suggested);
    const credits = Number(rawVal);
    if (!Number.isFinite(credits) || credits <= 0) {
      setActionError('Enter a valid positive carbon credit amount (tCO₂e).');
      return;
    }
    setBusyId(p.project_id);
    setActionBanner(null);
    setActionError(null);
    try {
      const res = await axios.post(
        `${API_BASE}/admin/carbon/${p.project_id}/quick-issue`,
        { credits_to_issue: credits, admin_note: 'Approved and issued from Admin Dashboard' },
        { headers: getAdminHeaders(), timeout: 65000 }
      );
      setActionBanner({ text: `Issued ${res.data.available_credits} tCO₂e to ${p.farmer_name} (Token ${res.data.token_id})`, tone: 'pass' });
      refetch();
    } catch (e: any) {
      setActionError(describeAdminApiError(e).message);
    } finally {
      setBusyId(null);
    }
  };

  const reject = async (p: CarbonProject) => {
    const reason = window.prompt(`Reason for rejecting ${p.farmer_name}'s submission:`, 'Please upload clearer field evidence');
    if (!reason || !reason.trim()) return;
    setBusyId(p.project_id);
    setActionBanner(null);
    setActionError(null);
    try {
      await axios.post(
        `${API_BASE}/admin/carbon/${p.project_id}/reject`,
        { rejection_reason: reason.trim(), admin_note: 'Rejected from Admin Dashboard' },
        { headers: getAdminHeaders(), timeout: 65000 }
      );
      setActionBanner({ text: `Marked project #${p.project_id} for correction.`, tone: 'warn' });
      refetch();
    } catch (e: any) {
      setActionError(describeAdminApiError(e).message);
    } finally {
      setBusyId(null);
    }
  };

  const filteredProjects = (data?.projects || []).filter((p) => {
    const issued = isProjectIssued(p);
    const evCount = p.evidence_count ?? p.evidence?.length ?? 0;
    if (statusFilter === 'with_evidence') return evCount > 0;
    if (statusFilter === 'pending') return !issued;
    if (statusFilter === 'issued') return issued && Number(p.available_credits || 0) > 0;
    if (statusFilter === 'settled') return Number(p.farmer_payout_paid_inr || 0) > 0 || Number(p.credits_sold || 0) > 0;
    return true;
  });
  const withEvidenceCount = (data?.projects || []).filter((p) => (p.evidence_count ?? p.evidence?.length ?? 0) > 0).length;
  return (
    <div style={{ padding: '32px 36px', position: 'relative', zIndex: 10 }}>
      <div style={{ marginBottom: 24 }}>
        <h1 style={{ fontSize: 32, fontWeight: 900, color: '#fff', letterSpacing: '-0.02em' }}>Carbon Credit Queue</h1>
        <p style={{ color: '#888', fontSize: 15, marginTop: 4 }}>Review submissions, inspect uploaded field photos, issue credits, and settle farmer payouts</p>
      </div>
      <ApiErrorBanner error={error || actionError} errorStatus={errorStatus} loading={loading} wakingUp={wakingUp} onRetry={refetch} onReauth={onReauth} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', gap: 10, marginBottom: 4, flexWrap: 'wrap', alignItems: 'center' }}>
          {(['all', 'with_evidence', 'pending', 'issued', 'settled'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setStatusFilter(tab)}
              style={{
                padding: '8px 16px',
                borderRadius: 12,
                border: statusFilter === tab ? '1px solid rgba(0,255,135,0.5)' : '1px solid rgba(255,255,255,0.1)',
                background: statusFilter === tab ? 'rgba(0,255,135,0.14)' : 'rgba(255,255,255,0.04)',
                color: statusFilter === tab ? '#00ff87' : '#aaa',
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: 12,
              }}
            >
              {tab === 'all' ? 'All Projects' : tab === 'with_evidence' ? `With Photos (${withEvidenceCount})` : tab === 'pending' ? 'Needs Approval' : tab === 'issued' ? 'Issued' : 'Paid / Settled'}
            </button>
          ))}
          {actionBanner && (
            <span
              style={{
                marginLeft: 'auto',
                fontSize: 12,
                fontWeight: 700,
                color: actionBanner.tone === 'warn' ? '#fca5a5' : '#00ff87',
                background: actionBanner.tone === 'warn' ? 'rgba(239,68,68,0.14)' : 'rgba(0,255,135,0.1)',
                border: actionBanner.tone === 'warn' ? '1px solid rgba(239,68,68,0.4)' : '1px solid rgba(0,255,135,0.3)',
                padding: '6px 12px',
                borderRadius: 10,
              }}
            >
              {actionBanner.text}
            </span>
          )}
        </div>
        {loading ? Array(5).fill(0).map((_, i) => <Skeleton key={i} h={100} />) :
          filteredProjects.length === 0 ? (
            <div style={{ ...glassCard, borderRadius: 16, padding: 32, textAlign: 'center', color: '#888', fontSize: 14 }}>
              {error ? 'No projects loaded due to backend connection error above.' : 'No carbon credit submissions match this filter.'}
            </div>
          ) : (
          filteredProjects.map((p, i) => {
            const isIssued = isProjectIssued(p);
            const remainingCredits = Number(p.available_credits || 0);
            const paidInr = Number(p.farmer_payout_paid_inr || 0);
            const suggested = p.plot_area && p.plot_area > 0 ? (Math.round(p.plot_area * 2.5 * 10) / 10).toFixed(1) : '5.0';
            const creditVal = creditInputs[p.project_id] ?? suggested;
            const priceVal = priceInputs[p.project_id] ?? '1200';
            const buyerVal = buyerInputs[p.project_id] ?? 'GreenCarbon Buyer';
            const methodVal = methodInputs[p.project_id] ?? (p.payout_account?.preferred_method || 'UPI');
            const refVal = refInputs[p.project_id] ?? '';
            const payoutDest = formatPayoutDestination(p.payout_account);
            const latestPayout = p.payouts && p.payouts.length > 0 ? p.payouts[p.payouts.length - 1] : null;
            return (
            <motion.div key={p.project_id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}
              style={{ ...glassCard, borderRadius: 16, padding: '24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 260 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 900, fontSize: 18, color: '#fff' }}>{p.farmer_name}</span>
                  <span style={{
                    fontSize: 11,
                    padding: '4px 12px',
                    borderRadius: 20,
                    background: isIssued ? 'rgba(0,255,135,0.12)' : (p.status === 'Audit_Failed' || p.ai_verification?.is_valid === false) ? 'rgba(239,68,68,0.14)' : 'rgba(255,217,61,0.1)',
                    color: isIssued ? '#00ff87' : (p.status === 'Audit_Failed' || p.ai_verification?.is_valid === false) ? '#fca5a5' : '#ffd93d',
                    border: isIssued ? '1px solid rgba(0,255,135,0.35)' : (p.status === 'Audit_Failed' || p.ai_verification?.is_valid === false) ? '1px solid rgba(239,68,68,0.4)' : '1px solid rgba(255,217,61,0.3)',
                    fontWeight: 800,
                  }}>
                    {isIssued
                      ? (remainingCredits > 0 ? 'Issued to Wallet' : (paidInr > 0 ? 'Settled & Paid' : 'Issued'))
                      : (p.ai_verification?.is_valid === false || p.status === 'Audit_Failed')
                        ? 'AI Flagged • Needs Valid Photo'
                        : p.status.replace(/_/g, ' ')}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 20, fontSize: 13, color: '#aaa', fontWeight: 600, flexWrap: 'wrap' }}>
                  <span>Plot: {p.plot_name || `#${p.project_id}`} ({Number(p.plot_area || 0).toFixed(2)} ac)</span>
                  <span>Practice: {p.methodology}</span>
                  <span style={{ color: (p.evidence_count ?? 0) > 0 ? '#00ff87' : '#aaa' }}>Evidence: {p.evidence_count ?? 0} photo(s)</span>
                  {payoutDest && <span style={{ color: '#93c5fd' }}>Payout A/C: {payoutDest}</span>}
                  {isIssued && (
                    <span style={{ color: '#00ff87', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <CheckCircle2 size={14} /> {remainingCredits.toFixed(2)} available / {Number(p.verified_credits || p.farmer_allocation_credits || 0).toFixed(2)} tCO₂e {p.token_id ? `• ${p.token_id}` : ''}
                    </span>
                  )}
                  {paidInr > 0 && (
                    <span style={{ color: '#ffd93d', fontWeight: 800 }}>
                      ₹{paidInr.toLocaleString()} paid ({Number(p.credits_sold || 0).toFixed(2)} tCO₂e sold)
                    </span>
                  )}
                </div>
                <AiVerificationBadge verdict={p.ai_verification} />
                <EvidenceStrip evidence={p.evidence} onInspect={setLightboxItem} />
                {latestPayout && (
                  <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 10, background: 'rgba(255,217,61,0.07)', border: '1px solid rgba(255,217,61,0.2)', fontSize: 12, color: '#fde68a', display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                    <span>Method: <strong>{latestPayout.payment_method || 'UPI'}</strong></span>
                    <span>Ref: <strong>{latestPayout.payment_reference || '—'}</strong></span>
                    {latestPayout.payout_destination && <span>To: <strong>{latestPayout.payout_destination}</strong></span>}
                    {latestPayout.buyer_name && <span>Buyer: <strong>{latestPayout.buyer_name}</strong></span>}
                    {latestPayout.payment_date && <span>Date: <strong>{latestPayout.payment_date}</strong></span>}
                  </div>
                )}
              </div>
              {!isIssued ? (
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, padding: '6px 10px' }}>
                    <input
                      type="number"
                      min="0.1"
                      step="0.5"
                      value={creditVal}
                      onChange={(e) => setCreditInputs((prev) => ({ ...prev, [p.project_id]: e.target.value }))}
                      style={{ width: 64, background: 'transparent', border: 'none', color: '#fff', fontWeight: 800, fontSize: 13, outline: 'none' }}
                    />
                    <span style={{ fontSize: 11, color: '#9ca3af', fontWeight: 700 }}>tCO₂e</span>
                  </div>
                  {(p.evidence?.length || p.evidence_count || 0) > 0 && (
                    <button
                      disabled={verifyingId === p.project_id || busyId === p.project_id}
                      onClick={() => verifyWithAi(p, p.evidence?.[0]?.id)}
                      style={{
                        padding: '10px 16px',
                        background: 'rgba(168,85,247,0.16)',
                        border: '1px solid rgba(168,85,247,0.45)',
                        borderRadius: 12,
                        color: '#d8b4fe',
                        cursor: 'pointer',
                        fontWeight: 800,
                        fontSize: 13,
                        opacity: verifyingId === p.project_id ? 0.6 : 1,
                      }}
                    >
                      {verifyingId === p.project_id ? 'AI Verifying…' : p.ai_verification ? 'Re-verify with AI' : 'Verify with AI'}
                    </button>
                  )}
                  <button
                    disabled={busyId === p.project_id}
                    onClick={() => approve(p)}
                    style={{ padding: '10px 18px', background: 'rgba(0,255,135,0.14)', border: '1px solid rgba(0,255,135,0.45)', borderRadius: 12, color: '#00ff87', cursor: 'pointer', fontWeight: 800, fontSize: 13, opacity: busyId === p.project_id ? 0.6 : 1 }}
                  >
                    {busyId === p.project_id ? 'Issuing…' : '✓ Approve & Issue'}
                  </button>
                  <button
                    disabled={busyId === p.project_id}
                    onClick={() => reject(p)}
                    style={{ padding: '10px 16px', background: 'rgba(255,107,107,0.1)', border: '1px solid rgba(255,107,107,0.4)', borderRadius: 12, color: '#ff6b6b', cursor: 'pointer', fontWeight: 800, fontSize: 13, opacity: busyId === p.project_id ? 0.6 : 1 }}
                  >
                    ✕ Reject
                  </button>
                </div>
              ) : remainingCredits > 0 ? (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={buyerVal}
                    onChange={(e) => setBuyerInputs((prev) => ({ ...prev, [p.project_id]: e.target.value }))}
                    placeholder="Buyer name"
                    style={{ width: 130, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, padding: '8px 10px', color: '#fff', fontWeight: 600, fontSize: 12, outline: 'none' }}
                  />
                  <select
                    value={methodVal}
                    onChange={(e) => setMethodInputs((prev) => ({ ...prev, [p.project_id]: e.target.value }))}
                    style={{ background: '#071c12', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 10, padding: '8px 10px', color: '#fff', fontWeight: 700, fontSize: 12, outline: 'none' }}
                  >
                    <option value="UPI">UPI</option>
                    <option value="Bank">Bank / NEFT</option>
                    <option value="IMPS">IMPS</option>
                  </select>
                  <input
                    type="text"
                    value={refVal}
                    onChange={(e) => setRefInputs((prev) => ({ ...prev, [p.project_id]: e.target.value }))}
                    placeholder="Txn / UTR Ref (opt)"
                    style={{ width: 125, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, padding: '8px 10px', color: '#fff', fontWeight: 600, fontSize: 12, outline: 'none' }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, padding: '6px 10px' }}>
                    <span style={{ fontSize: 12, color: '#9ca3af', fontWeight: 700 }}>₹</span>
                    <input
                      type="number"
                      min="1"
                      step="50"
                      value={priceVal}
                      onChange={(e) => setPriceInputs((prev) => ({ ...prev, [p.project_id]: e.target.value }))}
                      style={{ width: 58, background: 'transparent', border: 'none', color: '#fff', fontWeight: 800, fontSize: 13, outline: 'none' }}
                    />
                    <span style={{ fontSize: 11, color: '#9ca3af', fontWeight: 700 }}>/t</span>
                  </div>
                  <button
                    disabled={busyId === p.project_id}
                    onClick={() => settle(p)}
                    style={{ padding: '10px 18px', background: 'rgba(255,217,61,0.14)', border: '1px solid rgba(255,217,61,0.45)', borderRadius: 12, color: '#ffd93d', cursor: 'pointer', fontWeight: 800, fontSize: 13, opacity: busyId === p.project_id ? 0.6 : 1 }}
                  >
                    {busyId === p.project_id ? 'Paying…' : `₹ Sell & Pay ₹${(remainingCredits * (Number(priceVal) || 0)).toFixed(0)}`}
                  </button>
                </div>
              ) : (p.evidence?.length || p.evidence_count || 0) > 0 ? (
                <button
                  disabled={verifyingId === p.project_id || busyId === p.project_id}
                  onClick={() => verifyWithAi(p, p.evidence?.[0]?.id)}
                  style={{
                    padding: '10px 16px',
                    background: 'rgba(168,85,247,0.16)',
                    border: '1px solid rgba(168,85,247,0.45)',
                    borderRadius: 12,
                    color: '#d8b4fe',
                    cursor: 'pointer',
                    fontWeight: 800,
                    fontSize: 13,
                    opacity: verifyingId === p.project_id ? 0.6 : 1,
                  }}
                >
                  {verifyingId === p.project_id ? 'AI Verifying…' : p.ai_verification ? 'Re-verify with AI' : 'Verify with AI'}
                </button>
              ) : null}
            </motion.div>
            );
          })
          )
        }
      </div>
      <EvidenceLightbox item={lightboxItem} onClose={() => setLightboxItem(null)} />
    </div>
  );
};

const AuditView = ({ onReauth }: { onReauth: () => void }) => {
  const { data, loading, error, errorStatus, wakingUp, refetch } = useApi<{logs: any[]; total: number}>(API('operations?limit=50'));
  const logs = data?.logs || [];
  return (
    <div style={{ padding: '32px 36px', position: 'relative', zIndex: 10 }}>
      <div style={{ marginBottom: 24 }}>
        <h1 style={{ fontSize: 32, fontWeight: 900, color: '#fff', letterSpacing: '-0.02em' }}>Operations Audit Log</h1>
        <p style={{ color: '#888', fontSize: 15, marginTop: 4 }}>All farmer and field operations across the platform</p>
      </div>
      <ApiErrorBanner error={error} errorStatus={errorStatus} loading={loading} wakingUp={wakingUp} onRetry={refetch} onReauth={onReauth} />
      <div style={{ ...glassCard, borderRadius: 20, overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', background: 'rgba(0,0,0,0.4)' }}>
              {['Time', 'Farmer', 'Operation', 'Plot', 'Detail'].map(h => (
                <th key={h} style={{ padding: '16px 24px', textAlign: 'left', fontSize: 11, fontWeight: 900, color: '#888', letterSpacing: '0.05em', textTransform: 'uppercase' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? Array(6).fill(0).map((_, i) => (
              <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                {Array(5).fill(0).map((_, j) => <td key={j} style={{ padding: '16px 24px' }}><Skeleton h={14} w="80%" /></td>)}
              </tr>
            )) : logs.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ padding: '40px 24px', textAlign: 'center', color: '#888', fontSize: 14 }}>
                  {error ? 'No logs available due to backend connection error above.' : 'No operations recorded yet.'}
                </td>
              </tr>
            ) : logs.map((log) => (
              <tr key={log.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
                <td style={{ padding: '16px 24px', color: '#aaa', fontFamily: 'JetBrains Mono, monospace', fontSize: 12 }}>{log.created_at ? new Date(log.created_at).toLocaleString() : '—'}</td>
                <td style={{ padding: '16px 24px', color: '#fff', fontWeight: 600 }}>
                  {log.farmer_name && log.farmer_name !== '—' ? `${log.farmer_name} (ID #${log.farmer_id})` : `ID #${log.farmer_id}`}
                </td>
                <td style={{ padding: '16px 24px' }}><span style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: 11, color: '#ffd93d', background: 'rgba(255,217,61,0.1)', padding: '4px 10px', borderRadius: 8, border: '1px solid rgba(255,217,61,0.2)', fontWeight: 800 }}>{log.operation}</span></td>
                <td style={{ padding: '16px 24px', color: '#888' }}>{log.plot_id ? `#${log.plot_id}` : '—'}</td>
                <td style={{ padding: '16px 24px', color: '#aaa', fontSize: 13, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{log.detail || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const PayoutsView = ({ onReauth }: { onReauth: () => void }) => {
  const { data, loading, error, errorStatus, wakingUp, refetch } = useApi<{
    payouts: PayoutRecord[];
    total_payout_inr: number;
    total_credits_sold: number;
    count: number;
  }>(API('payouts?limit=100'));
  const payouts = data?.payouts || [];

  return (
    <div style={{ padding: '32px 36px', position: 'relative', zIndex: 10 }}>
      <div style={{ marginBottom: 24 }}>
        <h1 style={{ fontSize: 32, fontWeight: 900, color: '#fff', letterSpacing: '-0.02em' }}>Payouts & Settlement Ledger</h1>
        <p style={{ color: '#888', fontSize: 15, marginTop: 4 }}>All recorded farmer UPI/Bank payout accounts, buyer settlements, and payment references</p>
      </div>
      <ApiErrorBanner error={error} errorStatus={errorStatus} loading={loading} wakingUp={wakingUp} onRetry={refetch} onReauth={onReauth} />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16, marginBottom: 24 }}>
        {[
          { label: 'Total Payouts Disbursed', value: `₹${Number(data?.total_payout_inr || 0).toLocaleString()}`, color: '#ffd93d' },
          { label: 'Credits Settled', value: `${Number(data?.total_credits_sold || 0).toFixed(2)} tCO₂e`, color: '#00ff87' },
          { label: 'Payout Transactions', value: String(data?.count ?? payouts.length), color: '#00d4ff' },
        ].map((card) => (
          <div key={card.label} style={{ ...glassCard, padding: 20, borderRadius: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: '#888', textTransform: 'uppercase', marginBottom: 6 }}>{card.label}</div>
            <div style={{ fontSize: 24, fontWeight: 900, color: card.color }}>{loading ? <Skeleton w={90} h={26} /> : card.value}</div>
          </div>
        ))}
      </div>

      <div style={{ ...glassCard, borderRadius: 20, overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', background: 'rgba(0,0,0,0.4)' }}>
              {['Date', 'Farmer', 'Plot', 'Payout Destination', 'Buyer', 'Credits', 'Payout (₹)', 'Method & Ref', 'Status'].map(h => (
                <th key={h} style={{ padding: '14px 18px', textAlign: 'left', fontSize: 11, fontWeight: 900, color: '#888', letterSpacing: '0.05em', textTransform: 'uppercase' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? Array(5).fill(0).map((_, i) => (
              <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                {Array(9).fill(0).map((_, j) => <td key={j} style={{ padding: '16px 18px' }}><Skeleton h={14} w="80%" /></td>)}
              </tr>
            )) : payouts.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ padding: '40px 24px', textAlign: 'center', color: '#888', fontSize: 14 }}>
                  {error ? 'No payouts loaded due to backend connection error above.' : 'No farmer payouts recorded yet. Settle an issued project in Carbon Queue to create a payout record.'}
                </td>
              </tr>
            ) : payouts.map((row) => (
              <tr key={row.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
                <td style={{ padding: '14px 18px', color: '#aaa', fontFamily: 'JetBrains Mono, monospace', fontSize: 12 }}>{row.payment_date || '—'}</td>
                <td style={{ padding: '14px 18px' }}>
                  <div style={{ color: '#fff', fontWeight: 700 }}>{row.farmer_name}</div>
                  <div style={{ color: '#888', fontSize: 11 }}>{row.farmer_phone}</div>
                </td>
                <td style={{ padding: '14px 18px', color: '#ddd' }}>{row.plot_name} (#{row.project_id})</td>
                <td style={{ padding: '14px 18px', color: '#93c5fd', fontSize: 12 }}>{row.payout_destination}</td>
                <td style={{ padding: '14px 18px', color: '#ccc' }}>{row.buyer_name}</td>
                <td style={{ padding: '14px 18px', color: '#00ff87', fontWeight: 700 }}>{Number(row.credits_sold || 0).toFixed(2)}</td>
                <td style={{ padding: '14px 18px', color: '#ffd93d', fontWeight: 900 }}>₹{Number(row.farmer_payout_inr || 0).toLocaleString()}</td>
                <td style={{ padding: '14px 18px' }}>
                  <div style={{ color: '#fff', fontWeight: 700, fontSize: 12 }}>{row.payment_method}</div>
                  <div style={{ color: '#888', fontFamily: 'JetBrains Mono, monospace', fontSize: 11 }}>{row.payment_reference}</div>
                </td>
                <td style={{ padding: '14px 18px' }}>
                  <span style={{ fontSize: 11, padding: '4px 10px', borderRadius: 12, fontWeight: 800, background: row.status === 'Paid' ? 'rgba(0,255,135,0.14)' : 'rgba(255,217,61,0.14)', color: row.status === 'Paid' ? '#00ff87' : '#ffd93d' }}>
                    {row.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// ─── Sidebar & Layout ────────────────────────────────────────────────────────
const NAV = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'farmers', label: 'Farmer Registry', icon: Users },
  { id: 'carbon', label: 'Carbon Queue', icon: Leaf },
  { id: 'payouts', label: 'Payouts & Ledger', icon: Wallet },
  { id: 'audit', label: 'Audit Log', icon: FileText },
];

const Sidebar = ({ active, setActive }: { active: string; setActive: (v: string) => void }) => (
  <div style={{ width: 260, background: 'rgba(2,11,6,0.85)', backdropFilter: 'blur(20px)', borderRight: '1px solid rgba(0,255,135,0.15)', display: 'flex', flexDirection: 'column', height: '100vh', position: 'relative', zIndex: 50 }}>
    <div style={{ padding: '32px 24px 24px', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ width: 40, height: 40, background: 'linear-gradient(135deg, #00ff87, #00d4ff)', borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 20px rgba(0,255,135,0.4)' }}>
          <Sprout size={22} color="#000" />
        </div>
        <div>
          <div style={{ fontWeight: 900, fontSize: 16, color: '#fff', letterSpacing: '-0.02em' }}>Krishi-Drishti</div>
          <div style={{ fontSize: 11, color: '#00ff87', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.1em' }}>Admin Console</div>
        </div>
      </div>
    </div>

    <nav style={{ padding: '24px 16px', flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {NAV.map(({ id, label, icon: Icon }) => {
        const isActive = active === id;
        return (
          <motion.button key={id} onClick={() => setActive(id)} whileHover={{ x: 4 }} whileTap={{ scale: 0.98 }}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 14, padding: '12px 16px', borderRadius: 14, border: '1px solid', borderColor: isActive ? 'rgba(0,255,135,0.3)' : 'transparent', cursor: 'pointer', textAlign: 'left', fontSize: 14, fontWeight: isActive ? 800 : 600, background: isActive ? 'rgba(0,255,135,0.1)' : 'transparent', color: isActive ? '#00ff87' : '#888', transition: 'all 0.2s' }}>
            <Icon size={18} /> {label}
            {isActive && <motion.div layoutId="navIndicator" style={{ marginLeft: 'auto', width: 6, height: 6, borderRadius: '50%', background: '#00ff87', boxShadow: '0 0 10px #00ff87' }} />}
          </motion.button>
        );
      })}
    </nav>
  </div>
);

const Header = ({ view, onRefresh, onLogout }: { view: string; onRefresh: () => void; onLogout: () => void }) => {
  const [time, setTime] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setTime(new Date()), 1000); return () => clearInterval(t); }, []);

  return (
    <div style={{ padding: '16px 36px', borderBottom: '1px solid rgba(0,255,135,0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(2,11,6,0.6)', backdropFilter: 'blur(20px)', position: 'sticky', top: 0, zIndex: 100 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <ShieldCheck size={18} color="#00ff87" />
        <span style={{ fontSize: 14, color: '#888', fontWeight: 600 }}>Admin Dashboard</span>
        <ChevronRight size={14} color="#555" />
        <span style={{ fontSize: 14, color: '#fff', fontWeight: 800, textTransform: 'capitalize' }}>{view}</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', background: 'rgba(0,255,135,0.05)', border: '1px solid rgba(0,255,135,0.2)', borderRadius: 12 }}>
          <div style={{ width: 6, height: 6, background: '#00ff87', borderRadius: '50%', animation: 'pulse 2s infinite' }} />
          <span style={{ fontSize: 12, color: '#00ff87', fontWeight: 800, fontFamily: 'JetBrains Mono, monospace' }}>{time.toLocaleTimeString()}</span>
        </div>
        <button onClick={onRefresh} style={{ padding: '10px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12, cursor: 'pointer', color: '#fff' }}><RefreshCw size={16} /></button>
        <button onClick={onLogout} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px', background: 'rgba(255,107,107,0.1)', border: '1px solid rgba(255,107,107,0.3)', borderRadius: 12, cursor: 'pointer', color: '#ff6b6b', fontWeight: 800, fontSize: 13 }}><LogOut size={14} /> Logout</button>
      </div>
    </div>
  );
};

const LoginModal = ({ onLogin, onClose }: { onLogin: () => void; onClose: () => void }) => {
  const [token, setToken] = useState(() => localStorage.getItem('kd_admin_token') || '');
  const [checking, setChecking] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const handleLogin = async () => {
    const cleaned = token.trim();
    if (!cleaned) return;
    setChecking(true);
    setLoginError(null);
    try {
      await axios.get(`${API_BASE}/admin/stats`, {
        headers: getAdminHeaders(cleaned),
        timeout: 65000,
      });
      localStorage.setItem('kd_admin_token', cleaned);
      onLogin();
    } catch (e: any) {
      setLoginError(describeAdminApiError(e).message);
    } finally {
      setChecking(false);
    }
  };
  return (
    <AnimatePresence>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(10px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <motion.div initial={{ scale: 0.9, opacity: 0, y: 20 }} animate={{ scale: 1, opacity: 1, y: 0 }} exit={{ scale: 0.9, opacity: 0 }} onClick={e => e.stopPropagation()} style={{ ...glassCard, borderRadius: 32, padding: '48px 40px', width: '100%', maxWidth: 440 }}>
          <div style={{ textAlign: 'center', marginBottom: 28 }}>
            <div style={{ width: 64, height: 64, background: 'linear-gradient(135deg, #00ff87, #00d4ff)', borderRadius: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px', boxShadow: '0 0 30px rgba(0,255,135,0.3)' }}><ShieldCheck size={32} color="#000" /></div>
            <h2 style={{ fontSize: 24, fontWeight: 900, color: '#fff' }}>Secure Auth</h2>
            <p style={{ fontSize: 13, color: '#888', marginTop: 8 }}>Enter ADMIN_SECRET_TOKEN configured on the backend</p>
          </div>
          {loginError && (
            <div style={{ marginBottom: 16, padding: '10px 14px', borderRadius: 12, background: 'rgba(255,107,107,0.12)', border: '1px solid rgba(255,107,107,0.4)', color: '#fca5a5', fontSize: 12, lineHeight: 1.5 }}>
              {loginError}
            </div>
          )}
          <input type="password" value={token} onChange={e => setToken(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleLogin()} placeholder="kd_admin_••••••••••••••" style={{ width: '100%', padding: '16px', background: 'rgba(0,0,0,0.5)', border: '1px solid rgba(0,255,135,0.3)', borderRadius: 16, color: '#00ff87', fontSize: 14, outline: 'none', fontFamily: 'JetBrains Mono, monospace', textAlign: 'center', marginBottom: 20 }} />
          <motion.button whileTap={{ scale: 0.97 }} onClick={handleLogin} disabled={checking || !token.trim()} style={{ width: '100%', padding: '16px', background: checking || !token.trim() ? 'rgba(255,255,255,0.05)' : 'linear-gradient(135deg, #00ff87, #00d4ff)', border: 'none', borderRadius: 16, color: checking || !token.trim() ? '#555' : '#000', fontWeight: 900, fontSize: 15, cursor: checking || !token.trim() ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>{checking ? 'Verifying (waking server if asleep)...' : 'Authenticate'}</motion.button>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
};

export default function App() {
  const [authed, setAuthed] = useState(() => !!localStorage.getItem('kd_admin_token'));
  const [showLogin, setShowLogin] = useState(false);
  const [view, setView] = useState('overview');
  const [refreshKey, setRefreshKey] = useState(0);

  if (authed) {
    const openReauth = () => setShowLogin(true);
    const renderView = () => {
      switch (view) {
        case 'overview': return <OverviewView key={refreshKey} onReauth={openReauth} />;
        case 'farmers': return <FarmersView key={refreshKey} onReauth={openReauth} />;
        case 'carbon': return <CarbonView key={refreshKey} onReauth={openReauth} />;
        case 'payouts': return <PayoutsView key={refreshKey} onReauth={openReauth} />;
        case 'audit': return <AuditView key={refreshKey} onReauth={openReauth} />;
        default: return <OverviewView key={refreshKey} onReauth={openReauth} />;
      }
    };
    return (
      <div style={{ display: 'flex', height: '100vh', width: '100%', background: 'linear-gradient(135deg, #010d06 0%, #020f08 40%, #041208 100%)', fontFamily: 'Inter, sans-serif' }}>
        <ParticleField />
        <Sidebar active={view} setActive={setView} />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
          <Header view={view} onRefresh={() => setRefreshKey(k => k + 1)} onLogout={() => { localStorage.removeItem('kd_admin_token'); setAuthed(false); }} />
          <main style={{ flex: 1, overflowY: 'auto' }}>
            <AnimatePresence mode="wait">
              <motion.div key={view} initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.2 }}>
                {renderView()}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
        {showLogin && (
          <LoginModal
            onLogin={() => { setAuthed(true); setShowLogin(false); setRefreshKey(k => k + 1); }}
            onClose={() => setShowLogin(false)}
          />
        )}
        <style>{`@keyframes spin { to { transform: rotate(360deg); } } @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } } * { box-sizing: border-box; margin: 0; padding: 0; }`}</style>
      </div>
    );
  }

  return (
    <div style={{ position: 'relative' }}>
      <motion.button initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.5 }} whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.97 }} onClick={() => setShowLogin(true)} style={{ position: 'fixed', top: 16, right: 20, zIndex: 1000, display: 'flex', alignItems: 'center', gap: 8, padding: '10px 20px', background: 'rgba(10,10,10,0.85)', backdropFilter: 'blur(12px)', border: '1px solid rgba(74,222,128,0.4)', borderRadius: 50, color: '#4ade80', fontWeight: 700, fontSize: 13, cursor: 'pointer', boxShadow: '0 0 20px rgba(74,222,128,0.12)' }}><ShieldCheck size={15} /> Admin Login</motion.button>
      <AgritechDashboard />
      {showLogin && <LoginModal onLogin={() => { setAuthed(true); setShowLogin(false); setRefreshKey(k => k + 1); }} onClose={() => setShowLogin(false)} />}
      <style>{`@keyframes spin { to { transform: rotate(360deg); } } @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } } * { box-sizing: border-box; }`}</style>
    </div>
  );
}
