import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowLeft, Plus, X, Loader2,
  Copy, Share2, CheckCircle2,
  Trash2, ArrowRightLeft, Shield,
  Camera, AlertCircle, Link2, QrCode, ScanLine
} from 'lucide-react';
import { Screen, HarvestToken, ChemicalInput } from '../types';
import { traceabilityService, plotService, getUserLocation, API_ORIGIN } from '../src/services/api';

interface Props {
  navigateTo: (screen: Screen, data?: any) => void;
  preSelectedProjectId?: number;
}

const INTRO_KEY = 'kd_trace_intro_seen_v2';

const CYCLE_STEPS = [
  { num: '01', title: 'Harvest', sub: 'After harvest, open Krishi Ledger and tap Mint.', icon: '🌾' },
  { num: '02', title: 'Mint Token', sub: 'The system records a hash-linked entry in the app ledger.', icon: '🔗' },
  { num: '03', title: 'QR Code', sub: 'Your token gets a scannable provenance certificate.', icon: '▣' },
  { num: '04', title: 'Buyer Verifies', sub: 'Buyers scan the QR and instantly see your full record.', icon: '✓' },
];

const CycleIntro: React.FC<{ onDone: () => void }> = ({ onDone }) => {
  const [step, setStep] = useState(0);
  const current = CYCLE_STEPS[step];
  const isLast = step === CYCLE_STEPS.length - 1;

  const next = () => { if (isLast) { localStorage.setItem(INTRO_KEY, '1'); onDone(); } else setStep(s => s + 1); };
  const skip = () => { localStorage.setItem(INTRO_KEY, '1'); onDone(); };

  return (
    <div className="absolute inset-0 z-[200] flex items-end justify-center bg-black/50 backdrop-blur-sm">
      <motion.div initial={{ y: 200 }} animate={{ y: 0 }} exit={{ y: 200 }} className="bg-white w-full max-w-md rounded-t-3xl p-6 shadow-2xl">
        <div className="w-10 h-1 rounded-full mx-auto mb-5" style={{ background: '#E0E0E0' }} />
        <div className="flex justify-between items-center mb-5">
           <h3 className="text-lg font-black" style={{ color: '#001A11' }}>How it Works</h3>
           <button onClick={skip} className="text-xs font-bold" style={{ color: '#616B68' }}>Skip</button>
        </div>
        
        <div className="mb-8">
           <div className="flex justify-center mb-6">
              <div className="w-20 h-20 rounded-full flex items-center justify-center text-3xl" style={{ background: '#E8FBF3', border: '1px solid #A5FFA7' }}>
                 {current.icon}
              </div>
           </div>
           <h4 className="text-center text-xl font-black mb-2" style={{ color: '#001A11' }}>{current.num}. {current.title}</h4>
           <p className="text-center text-sm font-medium" style={{ color: '#616B68' }}>{current.sub}</p>
        </div>

        <div className="flex gap-2 mb-6 justify-center">
           {CYCLE_STEPS.map((_, i) => (
             <div key={i} className="h-1.5 rounded-full transition-all" style={{ width: i === step ? 24 : 8, background: i <= step ? '#00BB78' : '#EBEBEB' }} />
           ))}
        </div>

        <button onClick={next} className="w-full py-3.5 text-white text-sm font-bold rounded-2xl" style={{ background: '#001A11' }}>
           {isLast ? 'Get Started' : 'Next'}
        </button>
      </motion.div>
    </div>
  );
};

const extractTokenFromScan = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('verify=')) {
      const u = new URL(trimmed.startsWith('http') ? trimmed : `https://x/${trimmed.replace(/^\/+/, '')}`);
      const v = u.searchParams.get('verify');
      if (v) return v.trim();
    }
    if (trimmed.includes('/')) {
      const parts = trimmed.split('?')[0].split('/').filter(Boolean);
      return parts[parts.length - 1] || trimmed;
    }
  } catch { /* fallback to trimmed input */ }
  return trimmed;
};

const QRScannerPanel: React.FC<{ onClose: () => void; onResolved: (tokenId: string) => void }> = ({ onClose, onResolved }) => {
  const [manualId, setManualId] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    let cancelled = false;
    let rafTimer: number | null = null;

    const stopCam = () => {
      if (rafTimer !== null) window.clearTimeout(rafTimer);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
    };

    (async () => {
      const BarcodeDetectorCtor = (window as any).BarcodeDetector;
      if (!navigator.mediaDevices?.getUserMedia) {
        setScanError('Camera unavailable here. Enter a Token ID (KD-HTK-...) or paste the scanned URL below.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        streamRef.current = stream;
        setCameraActive(true);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        if (!BarcodeDetectorCtor) {
          setScanError('Auto QR detection is unsupported in this WebView — enter or paste Token ID below.');
          return;
        }
        const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
        const tick = async () => {
          if (cancelled || !videoRef.current) return;
          try {
            if (videoRef.current.readyState >= 2) {
              const codes = await detector.detect(videoRef.current);
              if (codes && codes.length > 0 && codes[0].rawValue) {
                const parsed = extractTokenFromScan(codes[0].rawValue);
                if (parsed) {
                  stopCam();
                  onResolved(parsed);
                  return;
                }
              }
            }
          } catch { /* ignore transient detection frame errors */ }
          rafTimer = window.setTimeout(tick, 300);
        };
        rafTimer = window.setTimeout(tick, 300);
      } catch {
        setScanError('Allow camera permission or enter a Token ID manually below.');
      }
    })();

    return () => {
      cancelled = true;
      stopCam();
    };
  }, [onResolved]);

  const submitManual = () => {
    const parsed = extractTokenFromScan(manualId);
    if (!parsed) return;
    onResolved(parsed);
  };

  return (
    <div className="absolute inset-0 z-[200] flex flex-col bg-[#0A0D0B] text-white">
      <div
        className="px-5 pb-4 flex items-center justify-between border-b border-white/10"
        style={{ paddingTop: 'calc(max(var(--kd-safe-top), 24px) + 0.5rem)' }}
      >
        <div className="flex items-center gap-3">
          <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-full bg-white/10 text-white">
            <ArrowLeft size={16} />
          </button>
          <div>
            <h3 className="text-base font-bold">Scan Traceability QR</h3>
            <p className="text-[11px] text-emerald-400 font-semibold">Inspect complete provenance record</p>
          </div>
        </div>
        <button onClick={onClose} className="p-2 text-white/60"><X size={18} /></button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 flex flex-col justify-between gap-5">
        <div className="relative w-full aspect-[4/3] rounded-3xl overflow-hidden bg-black border border-emerald-500/30 flex items-center justify-center">
          <video ref={videoRef} playsInline muted className={`w-full h-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-20'}`} />
          <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
            <div className="w-48 h-48 rounded-2xl border-2 border-emerald-400/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
          </div>
          {!cameraActive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
              <QrCode size={40} className="text-emerald-400 mb-2" />
              <p className="text-xs text-white/70">Point camera at a Krishi-Drishti Harvest QR</p>
            </div>
          )}
        </div>

        {scanError && (
          <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-2.5">
            {scanError}
          </p>
        )}

        <div className="bg-white/5 border border-white/10 rounded-2xl p-4 space-y-3">
          <label className="text-[10px] font-bold uppercase tracking-widest text-white/60 block">
            Or enter Token ID / scanned QR link
          </label>
          <input
            value={manualId}
            onChange={e => setManualId(e.target.value)}
            placeholder="KD-HTK-2026-00001"
            className="w-full rounded-xl p-3 text-sm font-mono bg-black/50 border border-white/15 text-white outline-none focus:border-emerald-400"
            onKeyDown={e => e.key === 'Enter' && submitManual()}
          />
          <button
            onClick={submitManual}
            disabled={!manualId.trim()}
            className="w-full py-3.5 rounded-xl font-bold text-sm text-[#001A11] disabled:opacity-40 transition-all"
            style={{ background: '#00BB78' }}
          >
            View Complete Traceability
          </button>
        </div>
      </div>
    </div>
  );
};

const QRPanel: React.FC<{ token: HarvestToken; onClose: () => void; onViewFull: () => void }> = ({ token, onClose, onViewFull }) => {
  const url = `${API_ORIGIN}/api/trace/certificate/${encodeURIComponent(token.token_id)}`;
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });

  return (
    <div className="absolute inset-0 z-[200] flex items-center justify-center p-6 bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} onClick={e => e.stopPropagation()} className="w-full max-w-xs bg-white rounded-3xl overflow-hidden shadow-2xl">
        <div className="p-6 pb-4">
           <div className="flex justify-between items-start mb-4">
              <div>
                 <h4 className="font-black text-base" style={{ color: '#001A11' }}>Provenance QR</h4>
                 <p className="text-[10px] font-bold mt-0.5" style={{ color: '#00BB78' }}>{token.token_id}</p>
              </div>
              <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-full bg-gray-50"><X size={14} /></button>
           </div>
           
           <div className="bg-white p-4 rounded-2xl flex justify-center mb-4" style={{ border: '1px solid #F0F0F0' }}>
              <QRCodeSVG value={url} size={160} level="H" fgColor="#001A11" />
           </div>
           
           <div className="grid grid-cols-2 gap-2 mb-3">
              <div className="p-3 rounded-xl" style={{ background: '#F7F9F8' }}>
                 <p className="text-[10px] uppercase font-black" style={{ color: '#616B68' }}>Crop</p>
                 <p className="text-xs font-bold mt-0.5" style={{ color: '#001A11' }}>{token.crop_type}</p>
              </div>
              <div className="p-3 rounded-xl" style={{ background: '#E8FBF3' }}>
                 <p className="text-[10px] uppercase font-black" style={{ color: '#616B68' }}>Est. CO₂e</p>
                 <p className="text-xs font-bold mt-0.5" style={{ color: '#00BB78' }}>{(token.carbon_footprint_kg_co2e || 0).toFixed(1)}kg</p>
              </div>
           </div>

           <button
             onClick={onViewFull}
             className="w-full py-3 rounded-xl text-xs font-bold text-white flex justify-center items-center gap-1.5 shadow-sm active:scale-95 transition-transform"
             style={{ background: '#001A11' }}
           >
             <Shield size={14} style={{ color: '#00BB78' }} /> Open Complete Traceability
           </button>
        </div>
        <div className="grid grid-cols-2 border-t border-gray-100">
           <button onClick={copy} className="py-3.5 text-xs font-bold flex justify-center items-center gap-2 border-r border-gray-100 transition-colors hover:bg-gray-50" style={{ color: '#001A11' }}>
             {copied ? <CheckCircle2 size={14} style={{ color: '#00BB78' }}/> : <Copy size={14}/>} {copied ? 'Copied' : 'Copy Link'}
           </button>
           <button onClick={() => navigator.share?.({ title: token.token_id, url }).catch(copy)} className="py-3.5 text-xs font-bold flex justify-center items-center gap-2 transition-colors hover:bg-green-50" style={{ color: '#00BB78' }}>
             <Share2 size={14}/> Share
           </button>
        </div>
      </motion.div>
    </div>
  );
};

const TransferPanel: React.FC<{ token: HarvestToken; onClose: () => void; onSuccess: () => void }> = ({ token, onClose, onSuccess }) => {
  const [buyerName, setBuyerName] = useState('');
  const [buyerEntity, setBuyerEntity] = useState('');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    if (!buyerName.trim() || !buyerEntity.trim()) return;
    setLoading(true);
    try {
      await traceabilityService.transferToken(token.token_id, { buyer_name: buyerName, buyer_entity: buyerEntity, notes: notes || undefined });
      onSuccess(); onClose();
    } catch (e: any) { alert(e?.response?.data?.detail || 'Transfer failed'); }
    finally { setLoading(false); }
  };

  const inputClass = "w-full rounded-xl p-3.5 text-sm font-medium outline-none transition-all border border-gray-200 focus:border-green-500 focus:ring-4 focus:ring-green-50 bg-gray-50";

  return (
    <div className="absolute inset-0 z-[200] flex items-end justify-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <motion.div initial={{ y: 200 }} animate={{ y: 0 }} exit={{ y: 200 }} onClick={e => e.stopPropagation()} className="w-full max-w-md bg-white rounded-t-3xl p-6 shadow-2xl">
        <div className="w-10 h-1 rounded-full mx-auto mb-5" style={{ background: '#E0E0E0' }} />
        <h3 className="text-lg font-black mb-1" style={{ color: '#001A11' }}>Transfer Custody</h3>
        <p className="text-[11px] font-bold mb-5" style={{ color: '#00BB78' }}>{token.token_id}</p>

        <div className="p-3 mb-5 rounded-xl flex gap-3 items-start" style={{ background: '#FFF8EB' }}>
           <AlertCircle size={15} style={{ color: '#D97706', marginTop: 2 }} />
           <p className="text-xs leading-relaxed" style={{ color: '#92400E' }}>This records a custody change in the app ledger. It does not transfer carbon credits.</p>
        </div>

        <div className="space-y-4 mb-6">
           <div>
              <label className="text-xs font-bold uppercase tracking-wider block mb-2" style={{ color: '#616B68' }}>Buyer Name</label>
              <input value={buyerName} onChange={e => setBuyerName(e.target.value)} placeholder="e.g. Rajesh Kumar" className={inputClass} />
           </div>
           <div>
              <label className="text-xs font-bold uppercase tracking-wider block mb-2" style={{ color: '#616B68' }}>Company / Entity</label>
              <input value={buyerEntity} onChange={e => setBuyerEntity(e.target.value)} placeholder="e.g. ITC Agribusiness" className={inputClass} />
           </div>
           <div>
              <label className="text-xs font-bold uppercase tracking-wider block mb-2" style={{ color: '#616B68' }}>Notes (Optional)</label>
              <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} placeholder="Delivery terms..." className={inputClass} />
           </div>
        </div>

        <div className="flex gap-3">
           <button onClick={onClose} className="flex-1 py-3.5 text-sm font-bold rounded-2xl bg-gray-100 text-gray-600">Cancel</button>
           <button onClick={submit} disabled={loading || !buyerName || !buyerEntity} className="flex-1 py-3.5 text-sm font-bold rounded-2xl text-white disabled:opacity-50 flex justify-center items-center gap-2" style={{ background: '#001A11' }}>
              {loading ? <Loader2 size={16} className="animate-spin" /> : <ArrowRightLeft size={16} />} Transfer
           </button>
        </div>
      </motion.div>
    </div>
  );
};

const EMISSION_FACTORS: Record<string, number> = {
  'No-Till': 0.18,
  'Cover-Crop': 0.21,
  Agroforestry: 0.14,
  Conventional: 0.35,
  Mixed: 0.28,
};

const MintWizard: React.FC<{ plots: any[]; onClose: () => void; onSuccess: () => void }> = ({ plots, onClose, onSuccess }) => {
  const [step, setStep] = useState(0);
  const [plotId, setPlotId] = useState<number | null>(null);
  const [cropType, setCropType] = useState('');
  const [variety, setVariety] = useState('');
  const [harvestDate, setHarvestDate] = useState(new Date().toISOString().split('T')[0]);
  const [yieldKg, setYieldKg] = useState('');
  const [areaAcres, setAreaAcres] = useState('');
  const [inputs, setInputs] = useState<ChemicalInput[]>([]);
  const [loading, setLoading] = useState(false);

  const selectedPlot = plots.find(p => p.id === plotId);
  const methodology = (cropType.trim() || selectedPlot?.crop_type || 'Mixed').trim();
  const emissionFactor = EMISSION_FACTORS[methodology] ?? EMISSION_FACTORS.Mixed;
  const parsedYieldKg = parseFloat(yieldKg);
  const co2 = Number.isFinite(parsedYieldKg) && parsedYieldKg > 0 ? parsedYieldKg * emissionFactor : 0;

  const steps = ['Field', 'Harvest', 'Inputs', 'Review'];
  const canNext = [
    plotId && cropType.trim() && harvestDate,
    yieldKg && parseFloat(yieldKg) > 0 && areaAcres && parseFloat(areaAcres) > 0,
    true,
    true,
  ];

  const mint = async () => {
    if (!plotId) return;
    setLoading(true);
    try {
      const loc = await getUserLocation().catch(() => ({ lat: undefined, lng: undefined }));
      await traceabilityService.mintToken({
        plot_id: plotId, crop_type: cropType, variety: variety || undefined,
        harvest_date: harvestDate, yield_kg: parseFloat(yieldKg),
        area_harvested_acres: parseFloat(areaAcres),
        chemical_inputs: inputs.filter(i => i.name.trim()),
        geo_lat: (loc as any).lat, geo_lng: (loc as any).lng,

      });
      onSuccess(); onClose();
    } catch (e: any) { alert(e?.response?.data?.detail || 'Minting failed'); }
    finally { setLoading(false); }
  };

  const inputCls = "w-full rounded-xl p-3.5 text-sm font-medium outline-none border border-gray-200 focus:border-green-500 bg-white shadow-sm";

  return (
    <div className="absolute inset-0 z-[200] flex flex-col bg-white">
      <div className="px-5 pt-12 pb-4 flex items-center justify-between sticky top-0 bg-white z-10" style={{ borderBottom: '1px solid #F0F0F0' }}>
         <div className="flex items-center gap-3">
            <button onClick={() => step > 0 ? setStep(s => s - 1) : onClose()} className="w-8 h-8 flex items-center justify-center rounded-full bg-gray-50 border border-gray-200">
               <ArrowLeft size={16} style={{ color: '#001A11' }} />
            </button>
            <div>
               <h3 className="text-lg font-bold" style={{ color: '#001A11' }}>Mint Token</h3>
               <p className="text-[11px] font-semibold" style={{ color: '#00BB78' }}>Step {step + 1} of 4 · {steps[step]}</p>
            </div>
         </div>
         <button onClick={onClose} className="p-2 text-gray-400 hover:text-gray-800"><X size={18} /></button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-6 space-y-6" style={{ background: '#F7F9F8' }}>
        <AnimatePresence mode="wait">
          {step === 0 && (
            <motion.div key="s0" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-6">
              <div>
                 <label className="text-xs font-bold uppercase tracking-wider block mb-3" style={{ color: '#616B68' }}>Select Farm Plot</label>
                 <div className="space-y-2">
                    {plots.length === 0 ? (
                       <div className="p-6 rounded-2xl border-2 border-dashed border-gray-200 text-center bg-white">
                          <p className="text-sm font-bold" style={{ color: '#001A11' }}>No Farm Plots Found</p>
                          <p className="text-xs mt-1" style={{ color: '#616B68' }}>You must register a farm plot before you can mint a token.</p>
                       </div>
                    ) : (
                       plots.map(p => (
                          <button key={p.id} onClick={() => { setPlotId(p.id); setCropType(p.crop_type || ''); setAreaAcres(String(p.area || '')); }}
                             className="w-full text-left p-4 rounded-2xl bg-white border transition-all flex justify-between items-center"
                             style={{ borderColor: plotId === p.id ? '#00BB78' : '#F0F0F0', boxShadow: plotId === p.id ? '0 0 0 4px rgba(0,187,120,0.1)' : 'none' }}>
                             <div>
                                <p className="text-sm font-bold" style={{ color: '#001A11' }}>{p.name}</p>
                                <p className="text-[11px] font-medium mt-0.5" style={{ color: '#616B68' }}>{p.area} acres · {p.crop_type || 'Mixed'}</p>
                             </div>
                             {plotId === p.id && <CheckCircle2 size={18} style={{ color: '#00BB78' }} />}
                          </button>
                       ))
                    )}
                 </div>
              </div>

              <div className="rounded-2xl p-4 text-xs leading-relaxed" style={{ background: '#FFF8EB', color: '#815400' }}>
                 The CO₂e figure is a rough yield-factor estimate, not a measured emissions inventory or offset. Carbon-credit balances are not attached to harvest records.
              </div>

              <div className="grid grid-cols-2 gap-3">
                 <div>
                    <label className="text-xs font-bold uppercase tracking-wider block mb-2" style={{ color: '#616B68' }}>Crop Type</label>
                    <input value={cropType} onChange={e => setCropType(e.target.value)} placeholder="e.g. Wheat" className={inputCls} />
                 </div>
                 <div>
                    <label className="text-xs font-bold uppercase tracking-wider block mb-2" style={{ color: '#616B68' }}>Variety</label>
                    <input value={variety} onChange={e => setVariety(e.target.value)} placeholder="Optional" className={inputCls} />
                 </div>
              </div>
            </motion.div>
          )}

          {step === 1 && (
            <motion.div key="s1" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-6">
              <div>
                 <label className="text-xs font-bold uppercase tracking-wider block mb-2" style={{ color: '#616B68' }}>Harvest Date</label>
                 <input type="date" value={harvestDate} onChange={e => setHarvestDate(e.target.value)} className={inputCls} />
              </div>
              <div>
                 <label className="text-xs font-bold uppercase tracking-wider block mb-2" style={{ color: '#616B68' }}>Total Yield (kg)</label>
                 <input type="number" value={yieldKg} onChange={e => setYieldKg(e.target.value)} placeholder="0" className={inputCls} />
              </div>
              <div>
                 <label className="text-xs font-bold uppercase tracking-wider block mb-2" style={{ color: '#616B68' }}>Area Harvested (acres)</label>
                 <input type="number" value={areaAcres} onChange={e => setAreaAcres(e.target.value)} placeholder="0.0" className={inputCls} />
              </div>

              {parseFloat(yieldKg) > 0 && (
                 <div className="p-4 rounded-2xl bg-white border border-green-100 flex items-center justify-between shadow-sm">
                    <div>
                       <p className="text-[10px] uppercase font-black" style={{ color: '#616B68' }}>Estimated footprint · kg CO₂e</p>
                       <p className="text-2xl font-black mt-1" style={{ color: '#00BB78' }}>{(co2 || 0).toFixed(1)} <span className="text-sm font-medium">kg</span></p>
                    </div>
                    <div className="text-right">
                       <p className="text-[10px] uppercase font-black" style={{ color: '#616B68' }}>Methodology</p>
                       <p className="text-xs font-bold mt-1" style={{ color: '#001A11' }}>{methodology}</p>
                    </div>
                 </div>
              )}
            </motion.div>
          )}

          {step === 2 && (
            <motion.div key="s2" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-4">
              <div className="flex justify-between items-center mb-2">
                 <label className="text-xs font-bold uppercase tracking-wider block" style={{ color: '#616B68' }}>Chemical Inputs</label>
                 <button onClick={() => setInputs(p => [...p, { name: '', quantity: '', unit: 'kg/ha', applied_date: harvestDate }])} className="text-xs font-bold text-green-600 flex items-center gap-1">
                    <Plus size={14} /> Add Input
                 </button>
              </div>

              {inputs.length === 0 ? (
                 <div className="p-8 rounded-3xl border-2 border-dashed border-gray-200 text-center bg-white">
                    <p className="text-sm font-bold" style={{ color: '#001A11' }}>No inputs declared</p>
                    <p className="text-xs mt-1" style={{ color: '#616B68' }}>Leave empty for organic certification</p>
                 </div>
              ) : (
                 <div className="space-y-3">
                    {inputs.map((inp, i) => (
                       <div key={i} className="p-4 rounded-2xl bg-white border border-gray-100 shadow-sm space-y-3">
                          <div className="flex justify-between">
                             <input value={inp.name} onChange={e => setInputs(p => p.map((x, idx) => idx === i ? { ...x, name: e.target.value } : x))} placeholder="Chemical Name" className="text-sm font-bold outline-none flex-1 bg-transparent" />
                             <button onClick={() => setInputs(p => p.filter((_, idx) => idx !== i))} className="text-red-400 p-1"><Trash2 size={16} /></button>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                             <input value={inp.quantity} onChange={e => setInputs(p => p.map((x, idx) => idx === i ? { ...x, quantity: e.target.value } : x))} placeholder="Quantity" className="text-sm font-medium outline-none bg-gray-50 p-2.5 rounded-xl border border-gray-100" />
                             <select value={inp.unit} onChange={e => setInputs(p => p.map((x, idx) => idx === i ? { ...x, unit: e.target.value } : x))} className="text-sm font-medium outline-none bg-gray-50 p-2.5 rounded-xl border border-gray-100">
                                <option>kg/ha</option><option>L/ha</option>
                             </select>
                          </div>
                       </div>
                    ))}
                 </div>
              )}
            </motion.div>
          )}

          {step === 3 && (
            <motion.div key="s3" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-6">
              <div className="p-5 rounded-3xl bg-white border border-gray-100 shadow-sm space-y-4">
                 <h4 className="text-sm font-black uppercase tracking-widest border-b border-gray-100 pb-3" style={{ color: '#001A11' }}>Summary</h4>
                 {[
                    ['Plot', selectedPlot?.name],
                    ['Crop', `${cropType} ${variety}`],
                    ['Yield', `${yieldKg} kg`],
                    ['Estimated footprint', `${(co2 || 0).toFixed(2)} kg CO₂e`],
                    ['Chemical Inputs', inputs.length > 0 ? `${inputs.length} items` : 'None (Organic)'],
                 ].map(([k, v], i) => (
                    <div key={i} className="flex justify-between text-sm">
                       <span className="font-semibold" style={{ color: '#616B68' }}>{k}</span>
                       <span className="font-bold" style={{ color: '#001A11' }}>{v}</span>
                    </div>
                 ))}
              </div>

              <div className="p-4 rounded-2xl flex gap-3 items-start" style={{ background: '#FFF8EB' }}>
                 <AlertCircle size={16} style={{ color: '#D97706', marginTop: 2 }} />
                 <p className="text-xs leading-relaxed" style={{ color: '#92400E' }}>By minting, you declare all information accurate. A hash-linked record will be saved in the app ledger. This is harvest provenance, not carbon-credit issuance.</p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="p-5 bg-white border-t border-gray-100 flex gap-3">
         {step < 3 ? (
            <button onClick={() => setStep(s => s + 1)} disabled={!canNext[step]} className="flex-1 py-3.5 rounded-2xl text-white text-sm font-bold disabled:opacity-50 transition-all" style={{ background: '#001A11' }}>
               Continue
            </button>
         ) : (
            <button onClick={mint} disabled={loading} className="flex-1 py-3.5 rounded-2xl text-white text-sm font-bold disabled:opacity-50 transition-all flex justify-center items-center gap-2" style={{ background: '#00BB78' }}>
               {loading ? <Loader2 size={16} className="animate-spin" /> : <Shield size={16} />} Mint Token
            </button>
         )}
      </div>
    </div>
  );
};

const TraceabilityScreen: React.FC<Props> = ({ navigateTo, preSelectedProjectId }) => {
  const [activeTab, setActiveTab] = useState<'ledger' | 'chain'>('ledger');
  const [tokens, setTokens] = useState<HarvestToken[]>([]);
  const [plots, setPlots] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showMint, setShowMint] = useState(false);
  const [showScan, setShowScan] = useState(false);
  const [showQR, setShowQR] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [selectedToken, setSelectedToken] = useState<HarvestToken | null>(null);
  const [showIntro, setShowIntro] = useState(() => !localStorage.getItem(INTRO_KEY));

  const load = async () => {
    setLoading(true);
    try {
      const [t, p] = await Promise.all([traceabilityService.getMyTokens(), plotService.getPlots()]);
      setTokens(t); setPlots(p);
    } catch (e) {} finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);
  useEffect(() => { if (preSelectedProjectId) setShowMint(true); }, [preSelectedProjectId]);

  const totalYield = tokens.reduce((s, t) => s + t.yield_kg, 0);
  const totalCO2 = tokens.reduce((s, t) => s + t.carbon_footprint_kg_co2e, 0);
  const activeCount = tokens.filter(t => t.status === 'Minted').length;

  return (
    <div className="h-full flex flex-col overflow-hidden relative" style={{ background: '#F7F9F8', fontFamily: 'Inter, sans-serif' }}>
      
      {/* ── HEADER ── */}
      <div className="px-5 pt-12 pb-4 flex items-center justify-between bg-white sticky top-0 z-10" style={{ borderBottom: '1px solid #F0F0F0' }}>
         <div className="flex items-center gap-3">
            <button onClick={() => navigateTo('home')} className="w-8 h-8 flex items-center justify-center rounded-full active:scale-95 transition-transform flex-shrink-0 bg-gray-50 border border-gray-200">
               <ArrowLeft size={16} style={{ color: '#001A11' }} />
            </button>
            <div>
               <h2 className="text-lg font-bold" style={{ color: '#001A11' }}>Supply Chain</h2>
               <p className="text-[11px] font-semibold" style={{ color: '#00BB78' }}>Traceability Ledger</p>
            </div>
         </div>
         <div className="flex items-center gap-2">
            <button onClick={() => setShowScan(true)} className="h-8 px-2.5 flex items-center gap-1 rounded-full bg-gray-100 text-gray-800 text-[11px] font-bold active:scale-95 transition-transform">
               <ScanLine size={14} style={{ color: '#00BB78' }} /> Scan QR
            </button>
            <button onClick={() => setShowMint(true)} className="w-8 h-8 flex items-center justify-center rounded-full text-white shadow-md active:scale-95 transition-transform" style={{ background: '#00BB78' }}>
               <Plus size={16} />
            </button>
         </div>
      </div>

      {/* ── HERO STATS CARD ── */}
      <div className="mx-5 mt-4 rounded-3xl p-5 relative overflow-hidden" style={{ background: '#001A11' }}>
         <div className="flex justify-between items-start">
            <div>
               <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: '#616B68' }}>Total Yield Tracked</p>
               <h3 className="text-4xl font-black text-white mt-0.5">{((totalYield || 0) / 1000).toFixed(1)}<span className="text-lg ml-1 text-gray-400">t</span></h3>
            </div>
            <div className="text-right">
               <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: '#616B68' }}>Active</p>
               <p className="text-xl font-black mt-0.5" style={{ color: '#00BB78' }}>{activeCount}</p>
            </div>
         </div>
         <div className="mt-4 pt-4 flex gap-6" style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
            <div>
               <p className="text-[10px]" style={{ color: '#616B68' }}>Tokens Minted</p>
               <p className="text-sm font-bold text-white">{tokens.length}</p>
            </div>
            <div>
               <p className="text-[10px]" style={{ color: '#616B68' }}>Estimated footprint</p>
               <p className="text-sm font-bold text-white">{(totalCO2 || 0).toFixed(0)} kg</p>
            </div>
         </div>
         <div className="absolute -right-6 -top-6 w-32 h-32 rounded-full" style={{ background: 'rgba(0,187,120,0.08)' }} />
      </div>

      {/* ── TABS ── */}
      <div className="mx-5 mt-4 p-1 rounded-2xl flex gap-1" style={{ background: '#EFEFEF' }}>
         <button onClick={() => setActiveTab('ledger')} className="flex-1 py-2.5 text-sm font-bold rounded-xl transition-all" style={{ background: activeTab === 'ledger' ? '#fff' : 'transparent', color: activeTab === 'ledger' ? '#001A11' : '#616B68', boxShadow: activeTab === 'ledger' ? '0 1px 4px rgba(0,0,0,0.08)' : 'none' }}>
            Ledger
         </button>
         <button onClick={() => setActiveTab('chain')} className="flex-1 py-2.5 text-sm font-bold rounded-xl transition-all" style={{ background: activeTab === 'chain' ? '#fff' : 'transparent', color: activeTab === 'chain' ? '#001A11' : '#616B68', boxShadow: activeTab === 'chain' ? '0 1px 4px rgba(0,0,0,0.08)' : 'none' }}>
            Block Explorer
         </button>
      </div>

      {/* ── CONTENT ── */}
      <div className="flex-1 overflow-y-auto px-5 py-4 pb-24 space-y-4">
        {loading ? (
           <div className="flex flex-col items-center justify-center py-20 gap-3">
              <div className="w-8 h-8 rounded-full animate-spin" style={{ border: '3px solid #E8FBF3', borderTopColor: '#00BB78' }} />
              <p className="text-sm font-medium" style={{ color: '#616B68' }}>Syncing ledger…</p>
           </div>
        ) : tokens.length === 0 ? (
           <div className="py-12 flex flex-col items-center text-center">
              <div className="w-16 h-16 rounded-full bg-gray-100 flex items-center justify-center mb-4 text-2xl">🌱</div>
              <h3 className="text-base font-bold" style={{ color: '#001A11' }}>Ledger Empty</h3>
              <p className="text-sm font-medium mt-1 mb-6 px-4" style={{ color: '#616B68' }}>Create a harvest provenance record. It is not a carbon-credit or regulatory-compliance certificate.</p>
              <button onClick={() => setShowMint(true)} className="py-3 px-6 rounded-xl text-white text-sm font-bold shadow-md" style={{ background: '#00BB78' }}>
                 Mint First Token
              </button>
           </div>
        ) : activeTab === 'ledger' ? (
           <div className="space-y-4">
              {tokens.map(token => (
                 <div key={token.token_id} className="bg-white rounded-2xl overflow-hidden shadow-sm" style={{ border: '1px solid #F0F0F0' }}>
                    <div className="p-4 border-b border-gray-50">
                       <div className="flex justify-between items-start mb-3">
                          <div>
                             <h4 className="font-bold text-sm" style={{ color: '#001A11' }}>{token.crop_type} {token.variety ? `· ${token.variety}` : ''}</h4>
                             <p className="text-[11px] mt-0.5" style={{ color: '#616B68' }}>{token.plot_name} · {new Date(token.harvest_date).toLocaleDateString()}</p>
                          </div>
                          <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase flex-shrink-0" style={{ background: token.status === 'Minted' ? '#E8FBF3' : '#F5F5F5', color: token.status === 'Minted' ? '#00BB78' : '#616B68' }}>
                             {token.status}
                          </span>
                       </div>
                       <div className="grid grid-cols-3 gap-2">
                          <div className="p-2.5 rounded-xl bg-gray-50">
                             <p className="text-[9px] uppercase font-black" style={{ color: '#616B68' }}>Yield</p>
                             <p className="text-xs font-black mt-0.5" style={{ color: '#001A11' }}>{token.yield_kg.toLocaleString()} kg</p>
                          </div>
                          <div className="p-2.5 rounded-xl bg-gray-50">
                             <p className="text-[9px] uppercase font-black" style={{ color: '#616B68' }}>Est. CO₂e</p>
                             <p className="text-xs font-black mt-0.5" style={{ color: '#001A11' }}>{(token.carbon_footprint_kg_co2e || 0).toFixed(1)} kg</p>
                          </div>
                          <div className="p-2.5 rounded-xl bg-gray-50">
                             <p className="text-[9px] uppercase font-black" style={{ color: '#616B68' }}>Credits</p>
                             <p className="text-xs font-black mt-0.5" style={{ color: '#00BB78' }}>0.00 credits linked</p>
                          </div>
                       </div>
                    </div>
                    <div className={`grid ${token.status === 'Minted' ? 'grid-cols-3' : 'grid-cols-2'} divide-x divide-gray-100 bg-gray-50`}>
                       <button onClick={() => { setSelectedToken(token); setShowQR(true); }} className="py-3 text-[11px] font-bold flex justify-center items-center gap-1.5 transition-colors hover:bg-gray-100" style={{ color: '#001A11' }}>
                          <QrCode size={12} /> View QR
                       </button>
                       <button onClick={() => navigateTo('trace-verify', { tokenId: token.token_id })} className="py-3 text-[11px] font-bold flex justify-center items-center gap-1.5 transition-colors hover:bg-gray-100" style={{ color: '#001A11' }}>
                          <Shield size={12} style={{ color: '#00BB78' }} /> Details
                       </button>
                       {token.status === 'Minted' && (
                          <button onClick={() => { setSelectedToken(token); setShowTransfer(true); }} className="py-3 text-[11px] font-bold flex justify-center items-center gap-1.5 transition-colors hover:bg-green-50" style={{ color: '#00BB78' }}>
                             <ArrowRightLeft size={12} /> Transfer
                          </button>
                       )}
                    </div>
                 </div>
              ))}
           </div>
        ) : (
           <div className="pl-4 py-2 border-l-2 border-gray-200 ml-4 space-y-6">
              {[...tokens].sort((a,b) => a.sequence_number - b.sequence_number).map(token => (
                 <div key={token.token_id} className="relative">
                    <div className="absolute -left-6 w-4 h-4 rounded-full bg-white border-4 top-1" style={{ borderColor: '#00BB78' }} />
                    <div className="bg-white p-4 rounded-2xl border shadow-sm ml-2" style={{ borderColor: '#F0F0F0' }}>
                       <div className="flex justify-between items-center mb-1">
                          <p className="text-[9px] font-black uppercase tracking-wider" style={{ color: '#00BB78' }}>Block #{token.sequence_number}</p>
                          <button onClick={() => navigateTo('trace-verify', { tokenId: token.token_id })} className="text-[10px] font-bold text-emerald-700 hover:underline">View Certificate →</button>
                       </div>
                       <h4 className="text-sm font-bold" style={{ color: '#001A11' }}>{token.token_id}</h4>
                       <p className="text-xs font-mono text-gray-400 mt-2 break-all">{token.token_hash?.slice(0,32)}...</p>
                    </div>
                 </div>
              ))}
           </div>
        )}
      </div>

      <AnimatePresence>
         {showIntro && <CycleIntro onDone={() => setShowIntro(false)} />}
         {showMint && <MintWizard plots={plots} onClose={() => setShowMint(false)} onSuccess={load} />}
         {showScan && (
           <QRScannerPanel
             onClose={() => setShowScan(false)}
             onResolved={(id) => {
               setShowScan(false);
               navigateTo('trace-verify', { tokenId: id });
             }}
           />
         )}
         {showQR && selectedToken && (
           <QRPanel
             token={selectedToken}
             onClose={() => setShowQR(false)}
             onViewFull={() => {
               setShowQR(false);
               navigateTo('trace-verify', { tokenId: selectedToken.token_id });
             }}
           />
         )}
         {showTransfer && selectedToken && <TransferPanel token={selectedToken} onClose={() => setShowTransfer(false)} onSuccess={load} />}
      </AnimatePresence>
    </div>
  );
};

export default TraceabilityScreen;
