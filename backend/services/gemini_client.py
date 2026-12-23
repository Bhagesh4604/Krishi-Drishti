"""
Shared Gemini Client Builder — Krishi-Drishti
Supports the Gemini Developer API and explicitly configured Vertex AI Express mode.
Both standard and authorization keys can be created in Google AI Studio.
"""

import logging
import os
from typing import Any, Optional

try:
    from google import genai as _default_genai
except ModuleNotFoundError:
    _default_genai = None

logger = logging.getLogger(__name__)


def get_gemini_api_key() -> str:
    """Return the normalized GEMINI_API_KEY from environment without logging secrets."""
    return (os.getenv("GEMINI_API_KEY") or "").strip().strip('"').strip("'")


def is_vertex_express_key(api_key: Optional[str] = None) -> bool:
    """Select Vertex Express only when explicitly configured.

    An AQ. prefix can also identify a Gemini Developer API authorization key.
    """
    flag = (os.getenv("GOOGLE_GENAI_USE_VERTEXAI") or "").strip().lower()
    if flag in {"true", "1", "yes"}:
        return True
    if flag in {"false", "0", "no"}:
        return False
    return False


def get_gemini_mode_info() -> dict[str, Any]:
    """Safe, non-secret status summary for /health diagnostics."""
    key = get_gemini_api_key()
    if not key:
        return {"gemini_configured": False, "gemini_mode": "unconfigured"}
    return {
        "gemini_configured": True,
        "gemini_mode": "vertex_express" if is_vertex_express_key(key) else "ai_studio",
    }


def build_genai_client(api_key: Optional[str] = None, genai_mod: Any = None) -> Any:
    """Instantiate a `google.genai.Client` configured for AI Studio or Vertex Express."""
    mod = genai_mod or _default_genai
    key = (api_key if api_key is not None else get_gemini_api_key()).strip().strip('"').strip("'")
    if not key or mod is None:
        return None
    if is_vertex_express_key(key):
        return mod.Client(vertexai=True, api_key=key)
    return mod.Client(api_key=key, vertexai=False)
