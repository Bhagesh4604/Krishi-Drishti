"""
Bioacoustic pest-detection analyzer combining deterministic WAV spectral DSP
with optional Gemini multimodal audio verification.

Designed to run cleanly inside the main FastAPI backend without heavy ML/C++
runtime dependencies (uses Python stdlib ``wave`` + ``numpy`` + ``google-genai``).
"""

import asyncio
import io
import json
import logging
import math
import re
import wave
from typing import Any, Dict, Optional

import numpy as np

from .gemini_client import build_genai_client, get_gemini_api_key

try:
    from google import genai
    from google.genai import types as genai_types
except ModuleNotFoundError:
    genai = None
    genai_types = None

logger = logging.getLogger(__name__)

MAX_AUDIO_BYTES = 15 * 1024 * 1024  # 15 MB safety cap
MAX_GEMINI_AUDIO_BYTES = 10 * 1024 * 1024
MAX_ANALYSIS_SECONDS = 30.0

AUDIO_EXTENSIONS = {
    ".wav",
    ".webm",
    ".ogg",
    ".mp3",
    ".m4a",
    ".aac",
    ".flac",
    ".mp4",
}

PEST_RECOMMENDATIONS: Dict[str, str] = {
    "Cicada / Leafhopper": (
        "Deploy yellow sticky traps along crop borders and spray cold-pressed "
        "neem oil (1500 ppm at 3 mL/L) on leaf undersides during cool hours."
    ),
    "Locust / Cricket": (
        "Inspect bunds at dusk, apply neem-based barrier sprays around field edges, "
        "and clear dense grassy weeds where nymphs shelter."
    ),
    "Beetle / Weevil": (
        "Hand-collect visible adults in early morning, dust diatomaceous earth "
        "near stem bases, and check stored or maturing grain heads for boreholes."
    ),
    "Grub / Stem Borer": (
        "Inspect stems for frass or pinhole entry marks, rogue out dead-heart tillers, "
        "and drench root zones with biological Metarhizium/Beauveria or beneficial nematodes."
    ),
    "Aphid / Whitefly Buzz": (
        "Hang yellow sticky cards (8-10/acre) and mist foliage undersides with potassium "
        "insecticidal soap or neem oil emulsion."
    ),
    "Unidentified Pest": (
        "Inspect stems and leaf undersides at dawn, pair with a leaf photo scan in "
        "Vision Scanner, and consult a local agronomy officer if feeding increases."
    ),
}


def validate_audio_payload(
    audio_bytes: bytes,
    filename: str = "",
    content_type: str = "",
) -> str:
    """Validate uploaded audio bytes/metadata and return normalized MIME type."""
    if not audio_bytes:
        raise ValueError("Uploaded audio file is empty.")
    if len(audio_bytes) > MAX_AUDIO_BYTES:
        raise ValueError("Audio file exceeds the 15 MB upload limit.")

    ext = ""
    if filename and "." in filename:
        ext = "." + filename.rsplit(".", 1)[-1].lower()
    ctype = (content_type or "").split(";")[0].strip().lower()
    is_riff_wav = len(audio_bytes) >= 12 and audio_bytes[:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE"

    if not ctype.startswith("audio/") and ext not in AUDIO_EXTENSIONS and not is_riff_wav:
        raise ValueError(
            "Unsupported file type. Record with the microphone or upload WAV, MP3, WebM, OGG, or M4A audio."
        )

    if is_riff_wav or ext == ".wav":
        return "audio/wav"
    if ctype.startswith("audio/"):
        return ctype
    ext_to_mime = {
        ".webm": "audio/webm",
        ".ogg": "audio/ogg",
        ".mp3": "audio/mp3",
        ".m4a": "audio/mp4",
        ".mp4": "audio/mp4",
        ".aac": "audio/aac",
        ".flac": "audio/flac",
    }
    return ext_to_mime.get(ext, "audio/wav")


def _decode_pcm_samples(raw_frames: bytes, sample_width: int, channels: int) -> np.ndarray:
    """Decode raw PCM frames (8/16/24/32-bit) into mono float32 samples in [-1, 1]."""
    if sample_width == 1:
        data = (np.frombuffer(raw_frames, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sample_width == 2:
        data = np.frombuffer(raw_frames, dtype=np.int16).astype(np.float32) / 32768.0
    elif sample_width == 3:
        triplets = np.frombuffer(raw_frames, dtype=np.uint8).reshape(-1, 3)
        signed = (
            triplets[:, 0].astype(np.int32)
            | (triplets[:, 1].astype(np.int32) << 8)
            | (triplets[:, 2].astype(np.int32) << 16)
        )
        signed = np.where(signed & 0x800000, signed - 0x1000000, signed)
        data = signed.astype(np.float32) / 8388608.0
    elif sample_width == 4:
        data = np.frombuffer(raw_frames, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sample_width * 8}-bit")

    if channels > 1:
        usable = (data.size // channels) * channels
        data = data[:usable].reshape(-1, channels).mean(axis=1)
    return data


def extract_wav_features(audio_bytes: bytes) -> Optional[Dict[str, float]]:
    """
    Extract spectral and temporal bioacoustic features from RIFF/WAV PCM bytes.
    Returns None when the payload is not standard PCM WAV (e.g. compressed WebM/MP3).
    """
    try:
        with wave.open(io.BytesIO(audio_bytes), "rb") as wf:
            sample_rate = wf.getframerate()
            channels = wf.getnchannels()
            sample_width = wf.getsampwidth()
            n_frames = wf.getnframes()
            if sample_rate <= 0 or channels <= 0 or n_frames <= 0:
                return None
            max_frames = int(min(n_frames, sample_rate * MAX_ANALYSIS_SECONDS))
            raw_frames = wf.readframes(max_frames)
    except Exception:
        return None

    samples = _decode_pcm_samples(raw_frames, sample_width, channels)
    if samples.size < 64:
        return None

    samples = samples - float(np.mean(samples))
    duration_sec = float(samples.size / sample_rate)
    rms = float(np.sqrt(np.mean(samples ** 2)))
    peak_amplitude = float(np.max(np.abs(samples)))

    signs = np.signbit(samples)
    zero_crossings = int(np.count_nonzero(signs[1:] != signs[:-1]))
    zcr_hz = float((zero_crossings / 2.0) / max(duration_sec, 1e-6))

    # Hann-windowed FFT focused above 120 Hz to ignore DC drift and 50/60 Hz hum
    window = np.hanning(samples.size).astype(np.float32)
    spectrum = np.abs(np.fft.rfft(samples * window))
    freqs = np.fft.rfftfreq(samples.size, d=1.0 / sample_rate)

    band_mask = freqs >= 120.0
    if not np.any(band_mask):
        return None

    band_freqs = freqs[band_mask]
    band_mag = spectrum[band_mask]
    mag_sum = float(np.sum(band_mag)) + 1e-12

    dominant_frequency_hz = float(band_freqs[int(np.argmax(band_mag))])
    spectral_centroid_hz = float(np.sum(band_freqs * band_mag) / mag_sum)

    insect_band_energy = float(np.sum((band_mag[band_freqs >= 1200.0]) ** 2))
    total_band_energy = float(np.sum(band_mag ** 2)) + 1e-12
    high_freq_energy_ratio = float(insect_band_energy / total_band_energy)

    # Spectral flatness helps distinguish broadband static/wind from tonal stridulation
    power = (band_mag ** 2) + 1e-12
    spectral_flatness = float(
        math.exp(float(np.mean(np.log(power)))) / float(np.mean(power))
    )

    # 25 ms frame RMS coefficient of variation captures impulsive chewing / stridulation bursts
    frame_size = max(16, int(0.025 * sample_rate))
    num_frames = samples.size // frame_size
    if num_frames >= 3:
        frames = samples[: num_frames * frame_size].reshape(num_frames, frame_size)
        frame_rms = np.sqrt(np.mean(frames ** 2, axis=1))
        pulse_cv = float(np.std(frame_rms) / (float(np.mean(frame_rms)) + 1e-9))
    else:
        pulse_cv = 0.0

    return {
        "sample_rate": float(sample_rate),
        "duration_sec": round(duration_sec, 2),
        "rms": round(rms, 5),
        "peak_amplitude": round(peak_amplitude, 4),
        "zcr_hz": round(zcr_hz, 1),
        "dominant_frequency_hz": round(dominant_frequency_hz, 1),
        "spectral_centroid_hz": round(spectral_centroid_hz, 1),
        "high_freq_energy_ratio": round(high_freq_energy_ratio, 3),
        "spectral_flatness": round(spectral_flatness, 4),
        "pulse_cv": round(pulse_cv, 3),
    }


def classify_acoustic_features(features: Dict[str, float]) -> Dict[str, Any]:
    """Classify WAV spectral/temporal metrics conservatively without hallucinating on silence or noise."""
    duration = features["duration_sec"]
    rms = features["rms"]
    peak = features["peak_amplitude"]
    dominant_hz = features["dominant_frequency_hz"]
    centroid_hz = features["spectral_centroid_hz"]
    high_ratio = features["high_freq_energy_ratio"]
    flatness = features["spectral_flatness"]
    pulse_cv = features["pulse_cv"]
    zcr_hz = features["zcr_hz"]

    base_metrics = {
        "dominant_frequency_hz": dominant_hz,
        "spectral_centroid_hz": centroid_hz,
        "duration_sec": duration,
        "rms": rms,
        "high_freq_energy_ratio": high_ratio,
    }

    # Gate 1: Silence / near-silent mic input
    if duration < 0.25 or rms < 0.008 or peak < 0.03:
        return {
            "pest_detected": False,
            "confidence": 0.86,
            "pest_type": "None",
            "heuristic": True,
            "analysis_method": "Acoustic Spectral DSP",
            "summary": "Audio level is too low or too short to isolate insect feeding or stridulation.",
            "recommended_action": "Press the contact mic lightly against the stem and record 5-10 seconds close to suspect damage.",
            "spectral_metrics": base_metrics,
        }

    # Gate 2: Low-frequency speech, wind, or machinery rumble
    if dominant_hz < 500.0 and high_ratio < 0.18 and zcr_hz < 700.0:
        return {
            "pest_detected": False,
            "confidence": 0.80,
            "pest_type": "None",
            "heuristic": True,
            "analysis_method": "Acoustic Spectral DSP",
            "summary": (
                f"Predominantly low-frequency sound ({dominant_hz:.0f} Hz) consistent with wind, "
                "speech, or handling rather than insect activity."
            ),
            "recommended_action": "No pest acoustic signature found. Keep field monitoring routine.",
            "spectral_metrics": base_metrics,
        }

    # Gate 3: Continuous broadband noise/static (high flatness + steady envelope)
    if flatness > 0.68 and pulse_cv < 0.28:
        return {
            "pest_detected": False,
            "confidence": 0.72,
            "pest_type": "None",
            "heuristic": True,
            "analysis_method": "Acoustic Spectral DSP",
            "summary": "Signal matches continuous broadband background noise rather than distinct pest chirps or bites.",
            "recommended_action": "Shield the microphone from wind and re-test near the stem if damage is visible.",
            "spectral_metrics": base_metrics,
        }

    # Classify candidate insect frequency bands
    ref_hz = centroid_hz if high_ratio >= 0.45 else dominant_hz
    pest_type = "None"
    pest_detected = False

    if high_ratio >= 0.22 and rms >= 0.012:
        if ref_hz >= 4800.0:
            pest_type = "Cicada / Leafhopper"
            pest_detected = True
        elif ref_hz >= 2600.0:
            pest_type = "Locust / Cricket"
            pest_detected = True
        elif ref_hz >= 1400.0:
            pest_type = "Beetle / Weevil"
            pest_detected = True
        elif ref_hz >= 650.0 and (pulse_cv >= 0.25 or flatness < 0.45):
            pest_type = "Grub / Stem Borer"
            pest_detected = True
    elif dominant_hz >= 650.0 and rms >= 0.015 and pulse_cv >= 0.35 and flatness < 0.50:
        pest_type = "Grub / Stem Borer"
        pest_detected = True

    if not pest_detected:
        return {
            "pest_detected": False,
            "confidence": 0.74,
            "pest_type": "None",
            "heuristic": True,
            "analysis_method": "Acoustic Spectral DSP",
            "summary": (
                f"No clear pest stridulation or boring pattern confirmed (peak {dominant_hz:.0f} Hz, "
                f"centroid {centroid_hz:.0f} Hz)."
            ),
            "recommended_action": "Field audio appears clear. Re-scan suspicious stems or inspect visually.",
            "spectral_metrics": base_metrics,
        }

    raw_conf = 0.56 + min(0.18, high_ratio * 0.20) + min(0.12, (1.0 - min(flatness, 1.0)) * 0.14)
    confidence = round(max(0.55, min(0.89, raw_conf)), 4)

    return {
        "pest_detected": True,
        "confidence": confidence,
        "pest_type": pest_type,
        "heuristic": True,
        "analysis_method": "Acoustic Spectral DSP",
        "summary": (
            f"Acoustic energy peaked around {dominant_hz:.0f} Hz (spectral centroid {centroid_hz:.0f} Hz), "
            f"matching the {pest_type} acoustic band. Screening only — confirm visually on crop."
        ),
        "recommended_action": PEST_RECOMMENDATIONS.get(pest_type, PEST_RECOMMENDATIONS["Unidentified Pest"]),
        "spectral_metrics": base_metrics,
    }


def _parse_gemini_audio_json(raw_text: str, dsp_fallback: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Parse structured JSON returned by Gemini multimodal audio analysis."""
    cleaned = re.sub(r"```json|```", "", raw_text or "").strip()
    try:
        parsed = json.loads(cleaned)
    except Exception:
        match = re.search(r"\{[\s\S]*\}", cleaned)
        if not match:
            raise ValueError("No JSON object found in Gemini audio response")
        parsed = json.loads(match.group(0))

    pest_detected = bool(parsed.get("pest_detected", False))
    try:
        confidence = float(parsed.get("confidence", 0.65))
    except (TypeError, ValueError):
        confidence = 0.65
    confidence = round(max(0.05, min(0.95, confidence)), 4)

    pest_type = str(parsed.get("pest_type") or "None").strip()
    if not pest_detected:
        pest_type = "None"
    elif not pest_type or pest_type.lower() == "none":
        pest_type = "Unidentified Pest"

    default_action = (
        PEST_RECOMMENDATIONS.get(pest_type, PEST_RECOMMENDATIONS["Unidentified Pest"])
        if pest_detected
        else "No pest activity detected in this clip."
    )
    summary = str(parsed.get("summary") or "").strip() or (
        f"AI audio screening flagged {pest_type}." if pest_detected else "No clear pest acoustic activity detected."
    )
    recommended_action = str(parsed.get("recommended_action") or "").strip() or default_action

    result: Dict[str, Any] = {
        "pest_detected": pest_detected,
        "confidence": confidence,
        "pest_type": pest_type,
        "heuristic": False,
        "analysis_method": "Gemini Bioacoustic AI",
        "summary": summary,
        "recommended_action": recommended_action,
    }
    if dsp_fallback and "spectral_metrics" in dsp_fallback:
        result["spectral_metrics"] = dsp_fallback["spectral_metrics"]
    return result


async def analyze_bioacoustic_audio(
    audio_bytes: bytes,
    filename: str = "acoustic_signature.wav",
    content_type: str = "audio/wav",
    timeout_seconds: float = 20.0,
) -> Dict[str, Any]:
    """
    Analyze an agricultural audio clip for insect/pest activity.

    Strategy:
    1. Validate size & MIME/header.
    2. Compute deterministic WAV spectral metrics if PCM WAV.
       - Return honest negative result immediately if signal is pure silence/short.
    3. Try Gemini multimodal audio analysis when configured (passing audio Part + DSP metrics).
    4. Fall back cleanly to DSP spectral classification (if WAV) or clear screening guidance.
    """
    mime_type = validate_audio_payload(audio_bytes, filename=filename, content_type=content_type)
    features = extract_wav_features(audio_bytes)
    dsp_result = classify_acoustic_features(features) if features is not None else None

    # Short-circuit silence/near-silent WAV clips without wasting an LLM call or risking hallucination
    if features is not None and (
        features["duration_sec"] < 0.25 or features["rms"] < 0.008 or features["peak_amplitude"] < 0.03
    ):
        return dsp_result  # type: ignore[return-value]

    api_key = get_gemini_api_key()
    client = build_genai_client(api_key=api_key, genai_mod=genai) if (genai and api_key) else None

    if client is not None and genai_types is not None and len(audio_bytes) <= MAX_GEMINI_AUDIO_BYTES:
        metrics_note = (
            f"Measured WAV DSP features: duration={features['duration_sec']}s, "
            f"rms={features['rms']}, dominant_frequency_hz={features['dominant_frequency_hz']}, "
            f"spectral_centroid_hz={features['spectral_centroid_hz']}, "
            f"high_freq_energy_ratio={features['high_freq_energy_ratio']}, "
            f"pulse_cv={features['pulse_cv']}."
            if features
            else "Compressed non-WAV upload; infer directly from audio track."
        )
        prompt = (
            "You are an agricultural bioacoustic specialist analyzing a farm/crop microphone recording. "
            f"{metrics_note}\n"
            "Listen carefully to the audio track and determine whether it contains genuine crop pest or "
            "insect acoustic signals (stridulation, cricket/locust chirps, cicada buzzing, beetle/weevil "
            "clicking, or stem borer chewing/boring transients) versus silence, wind, human speech, birds, "
            "vehicles, or electronic noise.\n"
            "Never invent a pest detection from silence, ambient room noise, speech, or wind.\n"
            "Return ONLY valid JSON with keys:\n"
            "{\n"
            '  "pest_detected": true or false,\n'
            '  "confidence": float between 0.0 and 0.95,\n'
            '  "pest_type": "None" | "Cicada / Leafhopper" | "Locust / Cricket" | "Beetle / Weevil" | "Grub / Stem Borer" | "Aphid / Whitefly Buzz" | "Unidentified Pest",\n'
            '  "summary": "1-2 concise sentences describing what acoustic pattern was heard",\n'
            '  "recommended_action": "1 practical low-risk organic/IPM field action"\n'
            "}"
        )

        def _run_gemini():
            audio_part = genai_types.Part.from_bytes(data=audio_bytes, mime_type=mime_type)
            for model_name in ("gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"):
                try:
                    resp = client.models.generate_content(
                        model=model_name,
                        contents=[prompt, audio_part],
                    )
                    if resp and getattr(resp, "text", None):
                        return resp.text
                except Exception as exc:
                    logger.warning("[bioacoustic] Gemini model %s failed: %s", model_name, exc)
            raise RuntimeError("All Gemini audio candidates failed")

        loop = asyncio.get_running_loop()
        try:
            raw_text = await asyncio.wait_for(
                loop.run_in_executor(None, _run_gemini),
                timeout=timeout_seconds,
            )
            return _parse_gemini_audio_json(raw_text, dsp_result)
        except Exception as exc:
            logger.warning("[bioacoustic] Gemini audio analysis fallback triggered: %s", exc)

    if dsp_result is not None:
        return dsp_result

    raise ValueError(
        "Live AI audio decoding is temporarily unavailable and this file is not uncompressed PCM WAV. "
        "Please record directly with the microphone or upload a .wav file."
    )
