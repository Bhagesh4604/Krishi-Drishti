"""
Carbon Evidence Verification Service — Krishi-Drishti
Rigorous AI-driven verification of agricultural carbon practice evidence
using Gemini Vision and agronomic heuristics.
"""

import asyncio
import base64
import io
import json
import logging
import os
import re
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Optional, Dict, Any
from PIL import Image, ImageOps

logger = logging.getLogger(__name__)


def _extract_json(text: str) -> Optional[dict]:
    """Safely extracts a JSON object from LLM response text."""
    try:
        cleaned = text.strip()
        if "```json" in cleaned:
            cleaned = cleaned.split("```json")[1].split("```")[0].strip()
        elif "```" in cleaned:
            cleaned = cleaned.split("```")[1].split("```")[0].strip()
        try:
            return json.loads(cleaned)
        except json.JSONDecodeError:
            match = re.search(r"\{[\s\S]*\}", cleaned)
            if match:
                return json.loads(match.group(0))
            raise
    except Exception as e:
        logger.warning("[carbon_verifier] JSON extraction failed: %s", e)
        return None


async def verify_evidence_image(
    image_bytes: bytes,
    methodology: str,
    description: str = "",
) -> Dict[str, Any]:
    """
    Rigorously verifies whether an uploaded evidence photo authenticates
    the claimed regenerative agriculture methodology.

    Checks:
      1. Authenticity: Must be an authentic outdoor agricultural farm/field image.
         (Rejects indoor scenes, selfies, screenshots, vehicles, non-farm objects).
      2. Practice Alignment: Visual proof must correspond to the methodology:
         - 'Cover-Crop': Living green cover, ground vegetation between rows, clover/legume mulch.
         - 'No-Till' / 'Zero-Tillage': Crop residue/stubble retention on unplowed soil.
         - 'Biochar': Dark carbonized biochar application in soil.
         - 'Agroforestry': Trees intercropped or boundary planted with farm fields.
      3. Confidence Scoring: 0-100 score reflecting evidence validity.

    Returns:
      {
        "is_valid": bool,
        "confidence": int,
        "detected_practice": str,
        "reason": str,
        "recommendation": "Pass" | "Reject"
      }
    """
    # Step 1: Basic file integrity and dimension check
    try:
        pil_img = Image.open(io.BytesIO(image_bytes))
        width, height = pil_img.size
        if width < 100 or height < 100:
            return {
                "is_valid": False,
                "confidence": 0,
                "detected_practice": "Low-Resolution Artifact",
                "reason": "Image resolution is too low for MRV carbon practice verification (min 100x100px).",
                "recommendation": "Reject",
                "verification_mode": "Integrity Check",
            }
    except Exception as img_err:
        logger.error("[carbon_verifier] Corrupted image bytes: %s", img_err)
        return {
            "is_valid": False,
            "confidence": 0,
            "detected_practice": "Corrupted File",
            "reason": "Uploaded file is not a readable image.",
            "recommendation": "Reject",
            "verification_mode": "Integrity Check",
        }

    # Step 2: Gemini Vision AI Verification
    gemini_status_note = "Gemini Vision unavailable"
    try:
        from ..routers.ai import _get_gemini_model
        gemini = _get_gemini_model()
        api_key = getattr(gemini, "api_key", "") if gemini else ""
        if not gemini or not gemini.client or not api_key:
            gemini_status_note = "GEMINI_API_KEY not configured on server"
        else:
            rgb_img = ImageOps.exif_transpose(pil_img).convert("RGB")
            rgb_copy = rgb_img.copy()
            rgb_copy.thumbnail((1024, 1024))
            jpeg_buf = io.BytesIO()
            rgb_copy.save(jpeg_buf, format="JPEG", quality=85)
            jpeg_bytes = jpeg_buf.getvalue()

            prompt = f"""
You are an accredited MRV (Monitoring, Reporting, and Verification) Agricultural Carbon Auditor.
Evaluate whether this photo provides authentic, credible evidence of the claimed regenerative farming practice: '{methodology}'.
Farmer's submitted description: '{description}'.

Strict Auditing Criteria:
1. Authenticity: The image MUST be an authentic outdoor farm/field photo.
   - REJECT: Indoor photos, rooms, walls, furniture, clothes, selfies, computer screens, vehicles, random indoor/household objects, blank or solid-color images.
2. Practice Alignment for '{methodology}':
   - 'Cover-Crop': Must show living green ground cover, clover/legume/grass cover between rows, or organic green mulch protecting the soil surface.
   - 'No-Till' / 'Zero-Tillage': Must show untilled soil with standing stubble or previous crop residue covering the ground.
   - 'Biochar': Must show dark biochar amendment integrated into topsoil.
   - 'Agroforestry': Must show trees planted within agricultural fields or along farm borders.
   - Other practice: Must show legitimate agricultural soil/crop management outdoors.
3. Decision:
   - If the image shows an indoor room, person, screen, or does not clearly show farmland matching '{methodology}', set "is_valid": false, "confidence" < 40, and explain clearly what is actually in the photo.
   - If the image clearly shows the practice on outdoor farmland, set "is_valid": true, "confidence" >= 75.

Format your response EXACTLY as a JSON object:
{{
    "is_valid": true or false,
    "confidence": 0 to 100 (integer),
    "detected_practice": "Brief name of the primary subject or practice detected in the photo",
    "reason": "1-2 concise sentences explaining what is visible and why it passes or fails carbon audit.",
    "recommendation": "Pass" or "Reject"
}}
"""
            contents_payload: Any = [rgb_copy, prompt]
            try:
                from google.genai import types
                contents_payload = [
                    types.Part.from_bytes(data=jpeg_bytes, mime_type="image/jpeg"),
                    prompt,
                ]
            except Exception:
                pass

            loop = asyncio.get_running_loop()
            response = await asyncio.wait_for(
                loop.run_in_executor(None, lambda: gemini.generate_content(contents_payload)),
                timeout=15.0,
            )
            resp_text = getattr(response, "text", None) if response else None
            if resp_text:
                parsed = _extract_json(resp_text)
                if parsed and isinstance(parsed.get("is_valid"), bool):
                    logger.info(
                        "[carbon_verifier] AI Audit result: valid=%s, conf=%s, practice=%s",
                        parsed.get("is_valid"), parsed.get("confidence"), parsed.get("detected_practice")
                    )
                    return {
                        "is_valid": bool(parsed.get("is_valid")),
                        "confidence": int(parsed.get("confidence", 0)),
                        "detected_practice": str(parsed.get("detected_practice", "Unknown")),
                        "reason": str(parsed.get("reason", "AI verification completed.")),
                        "recommendation": "Pass" if parsed.get("is_valid") else "Reject",
                        "verification_mode": "Gemini Vision AI",
                    }
    except Exception as ai_err:
        gemini_status_note = f"Gemini error: {type(ai_err).__name__}"
        logger.warning("[carbon_verifier] Gemini Vision check failed or skipped: %s", ai_err)

    # Step 3: Strict Agronomic Heuristic Fallback (when Gemini Vision is unavailable)
    # Filters out blank images, indoor rooms/walls, screens, and non-vegetated non-farm photos.
    try:
        import numpy as np

        sample_img = ImageOps.exif_transpose(pil_img).convert("RGB")
        sample_img.thumbnail((320, 320))
        img_arr = np.array(sample_img, dtype=float)
        std_dev = float(np.std(img_arr))
        if std_dev < 15.0:
            return {
                "is_valid": False,
                "confidence": 10,
                "detected_practice": "Blank / Uniform Color Image",
                "reason": "The uploaded photo lacks visual texture and features expected of a farm field.",
                "recommendation": "Reject",
                "verification_mode": f"Agronomic Heuristic Scan ({gemini_status_note})",
            }

        r = img_arr[:, :, 0]
        g = img_arr[:, :, 1]
        b = img_arr[:, :, 2]
        max_c = np.maximum(np.maximum(r, g), b)
        min_c = np.minimum(np.minimum(r, g), b)
        chroma = max_c - min_c
        exg = 2.0 * g - r - b

        greenness = float(np.mean((g - r) / (g + r + 1e-5)))
        green_foliage_pct = float(
            np.mean((g > r + 4.0) & (g > b + 4.0) & (exg > 14.0) & (chroma > 14.0))
        )
        earthy_soil_pct = float(
            np.mean((r > g + 6.0) & (g > b + 6.0) & (chroma >= 24.0) & (max_c < 205.0))
        )
        neutral_pct = float(np.mean(chroma < 24.0))

        meth_lower = (methodology or "").lower()
        is_soil_method = any(
            kw in meth_lower for kw in ("no-till", "zero", "biochar", "soil", "mulch", "compost", "residue")
        )

        if is_soil_method:
            passes = green_foliage_pct >= 0.05 or (earthy_soil_pct >= 0.18 and neutral_pct < 0.52)
        else:
            passes = green_foliage_pct >= 0.07 or (
                green_foliage_pct >= 0.04 and greenness >= 0.025 and neutral_pct < 0.55
            )

        if not passes:
            detected_label = (
                "Indoor / Non-Agricultural Scene"
                if neutral_pct >= 0.45
                else "Insufficient Vegetation / Non-Farm Photo"
            )
            conf = max(12, min(36, int(12 + green_foliage_pct * 260)))
            return {
                "is_valid": False,
                "confidence": conf,
                "detected_practice": detected_label,
                "reason": (
                    f"Photo rejected: insufficient outdoor crops, trees, or soil evidence for {methodology} "
                    f"(foliage={green_foliage_pct * 100:.1f}%, greenness={greenness:+.2f}, "
                    f"neutral_surfaces={neutral_pct * 100:.0f}%). Upload an outdoor field photo."
                ),
                "recommendation": "Reject",
                "verification_mode": f"Agronomic Heuristic Scan ({gemini_status_note})",
            }

        conf = min(
            92,
            max(74, int(72 + green_foliage_pct * 45 + (earthy_soil_pct * 18 if is_soil_method else 0))),
        )
        return {
            "is_valid": True,
            "confidence": conf,
            "detected_practice": f"{methodology} (Agronomic Texture & Vegetation Scan)",
            "reason": (
                f"Outdoor agricultural foliage ({green_foliage_pct * 100:.1f}% canopy, "
                f"greenness={greenness:+.2f}, texture std={std_dev:.1f}) matches {methodology}."
            ),
            "recommendation": "Pass",
            "verification_mode": f"Agronomic Heuristic Scan ({gemini_status_note})",
        }
    except Exception as fallback_err:
        logger.error("[carbon_verifier] Fallback check failed: %s", fallback_err)
        return {
            "is_valid": False,
            "confidence": 20,
            "detected_practice": "Unverified Photo",
            "reason": "Automated image screening could not confirm outdoor farm features; manual visual verification required.",
            "recommendation": "Reject",
            "verification_mode": "Agronomic Heuristic Scan",
        }


def load_evidence_image_bytes(image_url: Optional[str]) -> Optional[bytes]:
    """Load stored evidence photo bytes from data URI, local uploads, or HTTPS URL."""
    if not image_url:
        return None
    try:
        if image_url.startswith("/uploads/"):
            local_path = Path(image_url.lstrip("/"))
            if local_path.exists():
                return local_path.read_bytes()
        elif image_url.startswith("data:image/") and "," in image_url:
            return base64.b64decode(image_url.split(",", 1)[1])
        elif image_url.startswith(("http://", "https://")):
            req = urllib.request.Request(
                image_url,
                headers={"User-Agent": "KrishiDrishti-EvidenceReview/1.0"},
            )
            with urllib.request.urlopen(req, timeout=10) as response:
                return response.read(10 * 1024 * 1024 + 1)
    except Exception as exc:
        logger.warning("[carbon_verifier] Could not load evidence bytes: %s", exc)
    return None


async def verify_stored_evidence(evidence: Any, methodology: str) -> Dict[str, Any]:
    """Run AI evidence verification against a CarbonEvidence record."""
    image_bytes = load_evidence_image_bytes(getattr(evidence, "image_url", None))
    if not image_bytes or len(image_bytes) > 10 * 1024 * 1024:
        return {
            "is_valid": False,
            "confidence": 0,
            "detected_practice": "Image Unavailable",
            "reason": "Evidence photo bytes could not be loaded for AI verification.",
            "recommendation": "Reject",
            "verification_mode": "Unavailable",
        }
    return await verify_evidence_image(
        image_bytes=image_bytes,
        methodology=methodology,
        description=getattr(evidence, "description", None) or "",
    )


def build_ai_audit_payload(
    triage: Dict[str, Any],
    evidence_id: Optional[int] = None,
    verified_by: str = "system",
) -> Dict[str, Any]:
    """Format a normalized AI verification payload for DB persistence and UI display."""
    is_valid = bool(triage.get("is_valid"))
    return {
        "evidence_id": evidence_id,
        "is_valid": is_valid,
        "result": "pass" if is_valid else "flagged",
        "confidence": int(triage.get("confidence") or 0),
        "detected_practice": str(triage.get("detected_practice") or "Unknown"),
        "reason": str(triage.get("reason") or "AI evidence inspection completed."),
        "recommendation": str(triage.get("recommendation") or ("Pass" if is_valid else "Reject")),
        "verification_mode": str(triage.get("verification_mode") or "AI Verification"),
        "verified_by": verified_by,
        "verified_at": datetime.utcnow().isoformat(),
    }


def get_latest_ai_verification(db: Any, project_id: int) -> Optional[Dict[str, Any]]:
    """Fetch the latest saved AI evidence verification verdict for a project."""
    from ..models import AdminCreditDecision, FarmerOperationLog

    decision = (
        db.query(AdminCreditDecision)
        .filter(
            AdminCreditDecision.project_id == project_id,
            AdminCreditDecision.action == "ai_evidence_audit",
        )
        .order_by(AdminCreditDecision.decided_at.desc(), AdminCreditDecision.id.desc())
        .first()
    )
    if decision and decision.admin_note:
        try:
            payload = json.loads(decision.admin_note)
            if isinstance(payload, dict):
                return payload
        except (TypeError, ValueError):
            pass

    op = (
        db.query(FarmerOperationLog)
        .filter(
            FarmerOperationLog.project_id == project_id,
            FarmerOperationLog.operation.in_([
                "ai_evidence_verified",
                "evidence_submitted_for_external_review",
                "verification_queued_for_admin",
                "verification_rejected",
            ]),
        )
        .order_by(FarmerOperationLog.created_at.desc(), FarmerOperationLog.id.desc())
        .first()
    )
    if op and op.detail:
        try:
            payload = json.loads(op.detail)
            if isinstance(payload, dict):
                if "is_valid" not in payload:
                    payload["is_valid"] = payload.get("result") == "pass"
                return payload
        except (TypeError, ValueError):
            pass
    return None

