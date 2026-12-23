export interface BioacousticSpectralMetrics {
  dominant_frequency_hz?: number;
  spectral_centroid_hz?: number;
  duration_sec?: number;
  rms?: number;
  high_freq_energy_ratio?: number;
}

export interface BioacousticAnalysisResult {
  pest_detected: boolean;
  confidence: number;
  pest_type: string;
  heuristic?: boolean;
  analysis_method?: string;
  summary?: string;
  recommended_action?: string;
  spectral_metrics?: BioacousticSpectralMetrics;
}

const PEST_ADVICE_MAP: Record<string, string> = {
  'Cicada / Leafhopper':
    'Use yellow sticky traps along crop borders, spray cold-pressed neem oil (1500 ppm at 3 mL/L) on leaf undersides, or encourage ladybugs and lacewings.',
  'Locust / Cricket':
    'Inspect field borders at dusk, clear dense sheltering weeds, and apply neem-based perimeter barrier sprays.',
  'Beetle / Weevil':
    'Hand-collect adult beetles in early morning, dust diatomaceous earth near stem bases, and inspect stems or grain heads for boreholes.',
  'Grub / Stem Borer':
    'Remove and destroy dead-heart stems showing frass, and treat root zones with beneficial nematodes (Steinernema carpocapsae) or Metarhizium.',
  'Aphid / Whitefly Buzz':
    'Install yellow sticky traps (8-10/acre) and mist foliage undersides with potassium insecticidal soap or neem oil.',
};

export const getPestAdvice = (pestType: string): string =>
  PEST_ADVICE_MAP[pestType] ||
  'Inspect suspect stems and leaf undersides up close, take a photo in Vision Scanner for confirmation, and consult a local agronomy officer.';

export const getSupportedRecorderMimeType = (): string | undefined => {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/aac',
  ];
  return candidates.find((mime) => {
    try {
      return MediaRecorder.isTypeSupported(mime);
    } catch {
      return false;
    }
  });
};

const createAudioContext = (): AudioContext => {
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctx) {
    throw new Error('Web Audio API is unavailable in this browser.');
  }
  return new Ctx();
};

export const isRiffWavBlob = async (blob: Blob): Promise<boolean> => {
  if (blob.size < 44) return false;
  try {
    const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const riff = String.fromCharCode(header[0], header[1], header[2], header[3]);
    const wave = String.fromCharCode(header[8], header[9], header[10], header[11]);
    return riff === 'RIFF' && wave === 'WAVE';
  } catch {
    return false;
  }
};

export const convertBlobToWav = async (blob: Blob): Promise<Blob> => {
  if (!blob || blob.size === 0) {
    throw new Error('Empty audio recording.');
  }
  const arrayBuffer = await blob.arrayBuffer();
  const audioContext = createAudioContext();
  try {
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer.slice(0));
    return audioBufferToWav(audioBuffer);
  } finally {
    await audioContext.close().catch(() => {});
  }
};

export const prepareAudioUploadFile = async (file: File, fallbackStem = 'acoustic_signature'): Promise<File> => {
  if (await isRiffWavBlob(file)) {
    return file;
  }
  try {
    const wavBlob = await convertBlobToWav(file);
    const stem = (file.name || fallbackStem).replace(/\.[^/.]+$/, '');
    return new File([wavBlob], `${stem || fallbackStem}.wav`, { type: 'audio/wav' });
  } catch {
    return file;
  }
};

export const heuristicAnalyzeAudio = async (file: File): Promise<BioacousticAnalysisResult> => {
  const buffer = await file.arrayBuffer();
  const audioCtx = createAudioContext();
  try {
    const decoded = await audioCtx.decodeAudioData(buffer.slice(0));
    const channelData = decoded.getChannelData(0);
    const durationSec = decoded.duration || channelData.length / Math.max(decoded.sampleRate, 1);

    let sumSq = 0;
    let peak = 0;
    let zeroCrossings = 0;
    for (let i = 0; i < channelData.length; i++) {
      const sample = channelData[i];
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
      if (i > 0 && ((channelData[i] >= 0) !== (channelData[i - 1] >= 0))) {
        zeroCrossings++;
      }
    }

    const rms = Math.sqrt(sumSq / Math.max(channelData.length, 1));
    const zcrHz = (zeroCrossings / 2) / Math.max(durationSec, 0.1);

    if (durationSec < 0.25 || rms < 0.008 || peak < 0.03) {
      return {
        pest_detected: false,
        confidence: 0.85,
        pest_type: 'None',
        heuristic: true,
        analysis_method: 'On-Device Spectral Heuristic',
        summary: 'Recording is quiet or too short to isolate insect stridulation or stem boring vibrations.',
        recommended_action: 'Hold the microphone steady against the plant stem and record 5-10 seconds.',
        spectral_metrics: {
          duration_sec: Number(durationSec.toFixed(2)),
          rms: Number(rms.toFixed(4)),
          dominant_frequency_hz: Math.round(zcrHz),
        },
      };
    }

    if (zcrHz < 650) {
      return {
        pest_detected: false,
        confidence: 0.78,
        pest_type: 'None',
        heuristic: true,
        analysis_method: 'On-Device Spectral Heuristic',
        summary: `Low-frequency sound (~${Math.round(zcrHz)} Hz) matches wind, speech, or handling noise rather than pest activity.`,
        recommended_action: 'No insect acoustic signature detected on-device.',
        spectral_metrics: {
          duration_sec: Number(durationSec.toFixed(2)),
          rms: Number(rms.toFixed(4)),
          dominant_frequency_hz: Math.round(zcrHz),
        },
      };
    }

    let pest_type = 'None';
    let confidence = 0.62;
    let pest_detected = false;

    if (zcrHz >= 4500) {
      pest_type = 'Cicada / Leafhopper';
      confidence = 0.72;
      pest_detected = true;
    } else if (zcrHz >= 2600) {
      pest_type = 'Locust / Cricket';
      confidence = 0.68;
      pest_detected = true;
    } else if (zcrHz >= 1400) {
      pest_type = 'Beetle / Weevil';
      confidence = 0.63;
      pest_detected = true;
    } else if (zcrHz >= 700 && rms >= 0.015) {
      pest_type = 'Grub / Stem Borer';
      confidence = 0.58;
      pest_detected = true;
    }

    return {
      pest_detected,
      confidence,
      pest_type,
      heuristic: true,
      analysis_method: 'On-Device Spectral Heuristic',
      summary: pest_detected
        ? `Offline zero-crossing frequency (${Math.round(zcrHz)} Hz) overlaps ${pest_type} bands. Confirm visually in field.`
        : 'No consistent high-frequency insect signature isolated.',
      recommended_action: pest_detected ? getPestAdvice(pest_type) : undefined,
      spectral_metrics: {
        duration_sec: Number(durationSec.toFixed(2)),
        rms: Number(rms.toFixed(4)),
        dominant_frequency_hz: Math.round(zcrHz),
      },
    };
  } finally {
    await audioCtx.close().catch(() => {});
  }
};

export const isRecoverableBioacousticError = (error: any): boolean => {
  const status = error?.response?.status;
  if (status === 400 || status === 413 || status === 415 || status === 422) {
    return false;
  }
  const detail = String(error?.response?.data?.detail ?? '');
  return (
    detail.includes('Model is not loaded') ||
    status === 404 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    !status ||
    error?.code === 'ECONNREFUSED' ||
    error?.code === 'ERR_NETWORK' ||
    error?.code === 'ECONNABORTED'
  );
};

const audioBufferToWav = (buffer: AudioBuffer): Blob => {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const bitDepth = 16;

  const samples =
    numChannels >= 2
      ? interleave(buffer.getChannelData(0), buffer.getChannelData(1))
      : buffer.getChannelData(0);

  const dataSize = samples.length * (bitDepth / 8);
  const bufferArray = new ArrayBuffer(44 + dataSize);
  const view = new DataView(bufferArray);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels >= 2 ? 2 : 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * (numChannels >= 2 ? 2 : 1) * (bitDepth / 8), true);
  view.setUint16(32, (numChannels >= 2 ? 2 : 1) * (bitDepth / 8), true);
  view.setUint16(34, bitDepth, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  floatTo16BitPCM(view, 44, samples);
  return new Blob([view], { type: 'audio/wav' });
};

const interleave = (left: Float32Array, right: Float32Array): Float32Array => {
  const result = new Float32Array(left.length + right.length);
  for (let i = 0, j = 0; i < left.length; i++) {
    result[j++] = left[i];
    result[j++] = right[i];
  }
  return result;
};

const writeString = (view: DataView, offset: number, str: string) => {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
};

const floatTo16BitPCM = (view: DataView, offset: number, input: Float32Array) => {
  for (let i = 0; i < input.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, input[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
};
