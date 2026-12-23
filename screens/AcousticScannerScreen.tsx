import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Mic, FileAudio, Loader2, ShieldAlert, ArrowLeft, Activity, Cpu, Square } from 'lucide-react';
import { aiService } from '../src/services/api';
import {
  BioacousticAnalysisResult,
  convertBlobToWav,
  getPestAdvice,
  getSupportedRecorderMimeType,
  heuristicAnalyzeAudio,
  isRecoverableBioacousticError,
  prepareAudioUploadFile,
} from '../src/services/bioacoustic';

const RECORDING_SECONDS = 10;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

const AcousticScannerScreen: React.FC<{ navigation?: { goBack: () => void } }> = ({ navigation }) => {
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [timeLeft, setTimeLeft] = useState<number>(RECORDING_SECONDS);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [result, setResult] = useState<BioacousticAnalysisResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [dynamicAdvice, setDynamicAdvice] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerIntervalRef = useRef<number | null>(null);
  const stopTimeoutRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const unmountedRef = useRef<boolean>(false);

  const releaseMediaResources = useCallback(() => {
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (stopTimeoutRef.current !== null) {
      window.clearTimeout(stopTimeoutRef.current);
      stopTimeoutRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore if already inactive
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      unmountedRef.current = true;
      releaseMediaResources();
    };
  }, [releaseMediaResources]);

  const enrichPestAdvice = async (analysis: BioacousticAnalysisResult) => {
    if (!analysis.pest_detected) {
      setDynamicAdvice(null);
      return;
    }
    if (analysis.recommended_action) {
      setDynamicAdvice(analysis.recommended_action);
      return;
    }
    const fallbackAdvice = getPestAdvice(analysis.pest_type);
    setDynamicAdvice('Consulting Krishi AI Agronomist on this pattern...');
    try {
      const aiChat = await aiService.chat(
        `Bioacoustic scanner detected ${analysis.pest_type} pest frequency patterns in my crop. Provide 1 specific, practical organic recommended action in English.`
      );
      if (!unmountedRef.current) {
        setDynamicAdvice(aiChat?.response || fallbackAdvice);
      }
    } catch {
      if (!unmountedRef.current) {
        setDynamicAdvice(fallbackAdvice);
      }
    }
  };

  const analyzeAudioFile = async (rawFile: File) => {
    if (rawFile.size === 0) {
      setErrorMsg('Selected audio file is empty. Please record or choose another clip.');
      return;
    }
    if (rawFile.size > MAX_UPLOAD_BYTES) {
      setErrorMsg('Audio file exceeds the 15 MB limit. Please trim or record a 10-second sample.');
      return;
    }

    setIsAnalyzing(true);
    setResult(null);
    setErrorMsg(null);
    setStatusNote(null);
    setDynamicAdvice(null);

    const preparedFile = await prepareAudioUploadFile(rawFile);

    try {
      const response = await aiService.analyzeAudio(preparedFile);
      if (unmountedRef.current) return;
      setResult(response);
      await enrichPestAdvice(response);
    } catch (error: any) {
      if (unmountedRef.current) return;
      if (isRecoverableBioacousticError(error)) {
        try {
          const localResult = await heuristicAnalyzeAudio(preparedFile);
          if (unmountedRef.current) return;
          setStatusNote('Cloud bioacoustic model unreachable — using on-device spectral analysis.');
          setResult(localResult);
          setDynamicAdvice(localResult.recommended_action || (localResult.pest_detected ? getPestAdvice(localResult.pest_type) : null));
          return;
        } catch (heuristicErr) {
          console.error('[AcousticScanner] Heuristic fallback failed:', heuristicErr);
        }
      }
      const detail = error?.response?.data?.detail;
      setErrorMsg(
        typeof detail === 'string' && detail.trim()
          ? detail
          : 'Could not analyze audio file. Try recording directly or uploading a standard WAV/MP3 clip.'
      );
    } finally {
      if (!unmountedRef.current) {
        setIsAnalyzing(false);
      }
    }
  };

  const pickDocument = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (file) {
      await analyzeAudioFile(file);
    }
  };

  const stopRecording = () => {
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (stopTimeoutRef.current !== null) {
      window.clearTimeout(stopTimeoutRef.current);
      stopTimeoutRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const startRecording = async () => {
    setErrorMsg(null);
    setStatusNote(null);

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMsg('Live microphone recording is unsupported here. Upload a recorded audio clip instead.');
      return;
    }

    let stream: MediaStream;
    try {
      // Disable voice noise suppression so faint insect stridulations and feeding clicks remain intact
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
        },
      });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        console.error('[AcousticScanner] Microphone permission/device error:', err);
        setErrorMsg('Microphone permission is required for live scanning. Enable mic access in Settings or upload audio.');
        setIsRecording(false);
        return;
      }
    }

    streamRef.current = stream;
    audioChunksRef.current = [];

    const preferredMime = getSupportedRecorderMimeType();
    const mediaRecorder = preferredMime
      ? new MediaRecorder(stream, { mimeType: preferredMime })
      : new MediaRecorder(stream);

    mediaRecorderRef.current = mediaRecorder;

    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        audioChunksRef.current.push(event.data);
      }
    };

    mediaRecorder.onstop = async () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      if (unmountedRef.current) return;

      const actualMime = mediaRecorder.mimeType || preferredMime || 'audio/webm';
      const rawBlob = new Blob(audioChunksRef.current, { type: actualMime });
      if (rawBlob.size === 0) {
        setErrorMsg('No audio was captured. Check your microphone input or try uploading an audio file.');
        return;
      }

      try {
        const wavBlob = await convertBlobToWav(rawBlob);
        const wavFile = new File([wavBlob], 'acoustic_signature.wav', { type: 'audio/wav' });
        await analyzeAudioFile(wavFile);
      } catch {
        const ext = actualMime.includes('mp4') || actualMime.includes('aac') ? 'm4a' : actualMime.includes('ogg') ? 'ogg' : 'webm';
        const rawFile = new File([rawBlob], `acoustic_signature.${ext}`, { type: actualMime });
        await analyzeAudioFile(rawFile);
      }
    };

    mediaRecorder.start(250);
    setIsRecording(true);
    setTimeLeft(RECORDING_SECONDS);
    setResult(null);

    timerIntervalRef.current = window.setInterval(() => {
      setTimeLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    stopTimeoutRef.current = window.setTimeout(() => {
      stopRecording();
    }, RECORDING_SECONDS * 1000);
  };

  return (
    <div
      className="flex-1 min-h-full w-full bg-gray-50 flex flex-col pt-0 font-sans relative"
      style={{ paddingBottom: 'calc(max(var(--kd-safe-bottom), 16px) + 1rem)' }}
    >
      {/* Header */}
      <div
        className="bg-white px-6 pb-6 shadow-sm border-b border-gray-100 sticky top-0 z-20 flex items-center justify-between rounded-b-[2rem]"
        style={{ paddingTop: 'calc(max(var(--kd-safe-top), 24px) + 0.75rem)' }}
      >
        <button
          onClick={() => {
            releaseMediaResources();
            navigation?.goBack();
          }}
          className="w-10 h-10 bg-gray-50 rounded-full flex items-center justify-center text-gray-700 active:scale-95 transition-transform"
        >
          <ArrowLeft size={20} />
        </button>
        <div className="text-center flex-1">
          <h2 className="text-xl font-black text-gray-900 tracking-tight">Acoustic Scanner</h2>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-widest mt-0.5">Bioacoustic AI</p>
        </div>
        <div className="w-10" />
      </div>

      <div className="p-6 flex flex-col items-center">
        {/* Hero Card */}
        <div className="bg-gradient-to-br from-green-50 to-emerald-50/30 p-7 rounded-[2rem] border border-green-100/50 w-full max-w-sm mb-6 relative overflow-hidden flex flex-col items-center text-center">
          <div className="absolute top-0 right-0 w-32 h-32 bg-green-200 rounded-full blur-3xl opacity-30 -mr-10 -mt-10" />
          <div className="w-14 h-14 bg-white rounded-2xl shadow-sm border border-green-100 flex items-center justify-center mb-3 text-green-700">
            <Activity size={28} />
          </div>
          <h3 className="text-lg font-bold text-gray-900 mb-1.5">Detect Pests from Sound</h3>
          <p className="text-sm text-gray-600 leading-relaxed">
            Hold the phone microphone against the plant stem or upload a field recording to screen for borer and stridulating pests.
          </p>
        </div>

        {statusNote && (
          <div className="bg-amber-50 text-amber-800 border border-amber-200 px-4 py-3 rounded-xl mb-4 text-xs font-semibold text-center w-full max-w-sm">
            {statusNote}
          </div>
        )}

        {errorMsg && (
          <div className="bg-red-50 text-red-700 border border-red-100 p-4 rounded-xl mb-5 text-sm font-medium text-center shadow-sm w-full max-w-sm">
            {errorMsg}
          </div>
        )}

        {/* Controls */}
        {isRecording ? (
          <div className="flex flex-col items-center justify-center p-8 bg-white rounded-[2rem] shadow-sm border border-gray-100 w-full max-w-sm">
            <div className="relative w-32 h-32 flex items-center justify-center mb-6">
              <div className="absolute inset-0 bg-red-500/20 rounded-full animate-ping" style={{ animationDuration: '2s' }} />
              <div className="absolute inset-2 bg-red-500/30 rounded-full animate-ping" style={{ animationDuration: '2.5s' }} />
              <div className="w-20 h-20 bg-red-50 text-red-500 rounded-full flex items-center justify-center shadow-inner z-10">
                <Mic size={32} />
              </div>
            </div>
            <div className="text-3xl font-black text-gray-900 mb-2 font-mono tracking-tighter">
              00:{timeLeft.toString().padStart(2, '0')}
            </div>
            <p className="text-sm font-semibold text-red-500 animate-pulse uppercase tracking-widest mb-8">Listening...</p>

            <button
              onClick={stopRecording}
              className="w-full bg-gray-900 text-white py-4 rounded-2xl font-bold max-w-xs shadow-lg shadow-gray-200 flex items-center justify-center gap-2 active:scale-95 transition-transform"
            >
              <Square size={16} fill="currentColor" />
              Stop & Analyze
            </button>
          </div>
        ) : isAnalyzing ? (
          <div className="flex flex-col items-center justify-center p-12 bg-white rounded-[2rem] shadow-sm border border-gray-100 w-full max-w-sm">
            <Loader2 size={40} className="text-green-600 animate-spin mb-6" />
            <div className="text-lg font-bold text-gray-900">Processing Signature</div>
            <p className="text-sm text-gray-500 mt-2 text-center">Isolating frequency bands and screening acoustic patterns...</p>
          </div>
        ) : (
          <div className="flex flex-col gap-4 w-full max-w-sm">
            <button
              onClick={startRecording}
              className="bg-green-700 hover:bg-green-800 text-white py-5 rounded-[2rem] shadow-xl shadow-green-700/20 flex items-center justify-center gap-3 font-bold text-lg transition-transform active:scale-95"
            >
              <Mic size={24} />
              Start Active Scan
            </button>

            <button
              onClick={pickDocument}
              className="bg-white border-2 border-gray-100 text-gray-700 py-5 rounded-[2rem] shadow-sm hover:bg-gray-50 flex items-center justify-center gap-3 font-bold transition-transform active:scale-95"
            >
              <FileAudio size={22} className="text-gray-400" />
              Upload Reference Audio
            </button>
            <input
              type="file"
              accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm,.aac"
              ref={fileInputRef}
              onChange={handleFileChange}
              className="hidden"
            />
          </div>
        )}

        {/* Result Card */}
        {result && (
          <div className="mt-7 w-full max-w-sm flex flex-col gap-4 animate-in fade-in slide-in-from-bottom-4">
            <div className="bg-white p-6 rounded-[2rem] shadow-sm border border-gray-100">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-bold text-gray-400 uppercase tracking-widest">Analysis Result</h2>
                {result.heuristic && (
                  <span className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full bg-amber-50 text-amber-600 border border-amber-200">
                    <Cpu size={10} /> Spectral DSP
                  </span>
                )}
              </div>

              <div className="space-y-3.5">
                <div className="flex justify-between items-center bg-gray-50 p-4 rounded-2xl">
                  <span className="font-semibold text-gray-600">Signal Detection</span>
                  <span className={`font-black px-4 py-1.5 rounded-full text-xs tracking-wider ${result.pest_detected ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                    {result.pest_detected ? 'POSITIVE' : 'CLEAR'}
                  </span>
                </div>

                {result.pest_detected && (
                  <div className="flex justify-between items-center px-2">
                    <span className="font-semibold text-gray-500">Pest Signature</span>
                    <span className="text-gray-900 font-bold">{result.pest_type}</span>
                  </div>
                )}

                <div className="flex justify-between items-center px-2">
                  <span className="font-semibold text-gray-500">Confidence</span>
                  <span className="text-gray-900 font-bold">{(result.confidence * 100).toFixed(1)}%</span>
                </div>

                {result.spectral_metrics?.dominant_frequency_hz !== undefined && (
                  <div className="flex justify-between items-center px-2">
                    <span className="font-semibold text-gray-500">Peak Frequency</span>
                    <span className="text-gray-900 font-bold">{Math.round(result.spectral_metrics.dominant_frequency_hz)} Hz</span>
                  </div>
                )}

                {result.summary && (
                  <p className="text-xs text-gray-600 leading-relaxed bg-gray-50/80 p-3.5 rounded-2xl border border-gray-100">
                    {result.summary}
                  </p>
                )}
              </div>
            </div>

            {(result.pest_detected || result.recommended_action) && (
              <div className={`p-6 rounded-[2rem] shadow-sm border mb-4 relative overflow-hidden ${result.pest_detected ? 'bg-amber-50 border-amber-200/60' : 'bg-emerald-50/70 border-emerald-200/60'}`}>
                <h3 className={`text-base font-bold mb-2.5 flex items-center gap-2 ${result.pest_detected ? 'text-amber-900' : 'text-emerald-900'}`}>
                  <ShieldAlert size={18} className={result.pest_detected ? 'text-amber-600' : 'text-emerald-600'} />
                  {result.pest_detected ? 'Recommended Action' : 'Field Guidance'}
                </h3>
                <p className={`text-sm leading-relaxed font-medium ${result.pest_detected ? 'text-amber-800' : 'text-emerald-800'}`}>
                  {dynamicAdvice || result.recommended_action || getPestAdvice(result.pest_type)}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default AcousticScannerScreen;
