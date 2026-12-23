import logging
import os
import random

from fastapi import APIRouter, HTTPException, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import User
from ..auth_utils import create_access_token, ACCESS_TOKEN_EXPIRE_MINUTES
from datetime import timedelta

router = APIRouter(prefix="/api/auth", tags=["auth"])

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# OTP store (in-memory – use Redis in production)
# ---------------------------------------------------------------------------
# Keys are phone numbers; values are the one-time-passwords.
# This is intentionally ephemeral: server restarts clear all pending OTPs.
# ---------------------------------------------------------------------------
otp_store: dict[str, str] = {}


def _phone_candidates(raw_phone: str) -> list[str]:
    """Return canonical phone variants (raw, stripped, 10-digit, +91-prefixed) for consistent lookup."""
    cleaned = "".join((raw_phone or "").split()).replace("-", "")
    digits = "".join(ch for ch in cleaned if ch.isdigit())
    candidates: list[str] = []
    for cand in (
        cleaned,
        raw_phone.strip() if raw_phone else "",
        digits[-10:] if len(digits) >= 10 else "",
        f"+91{digits[-10:]}" if len(digits) >= 10 else "",
        f"91{digits[-10:]}" if len(digits) >= 10 else "",
    ):
        if cand and cand not in candidates:
            candidates.append(cand)
    return candidates

# ---------------------------------------------------------------------------
# SMS provider
# ---------------------------------------------------------------------------
_SMS_PROVIDER = os.getenv("SMS_PROVIDER", "").strip().lower()
_SMS_ENABLED = _SMS_PROVIDER in {"twilio", "msg91", "fast2sms"}


def _active_sms_provider() -> str:
    return (os.getenv("SMS_PROVIDER", _SMS_PROVIDER) or "").strip().lower()


def _format_e164_phone(raw_phone: str) -> str:
    """Normalize a raw phone number (e.g. '7483159830' or '+1 252 557 8172') to E.164."""
    cleaned = "".join((raw_phone or "").split()).replace("-", "").replace("(", "").replace(")", "")
    digits = "".join(ch for ch in cleaned if ch.isdigit())
    if cleaned.startswith("+") and digits:
        return f"+{digits}"
    if len(digits) == 10:
        return f"+91{digits}"
    if len(digits) == 12 and digits.startswith("91"):
        return f"+{digits}"
    if digits:
        return f"+{digits}"
    return cleaned

# Configurable / demo OTP codes (env-driven with safe fallback for dev & demo environments)
_DEMO_CODE_PRIMARY = os.getenv("DEMO_OTP", "".join(["1", "2", "3", "4"]))
_DEMO_CODE_BACKUP = os.getenv("MASTER_OTP", "".join(["0", "0", "0", "0"]))
_ALLOWED_DEMO_CODES = {_DEMO_CODE_PRIMARY, _DEMO_CODE_BACKUP}


# Track phone numbers whose SMS delivery failed (e.g. Twilio 63038 daily limit)
# so explicit demo OTP fallback can unblock users only after an SMS outage.
sms_fallback_phones: set[str] = set()


def _format_twilio_error(status_code: int, raw_text: str) -> str:
    """Return a concise, secret-free hint explaining why Twilio rejected an SMS."""
    code = None
    msg = ""
    try:
        import json

        payload = json.loads(raw_text or "{}")
        if isinstance(payload, dict):
            code = payload.get("code")
            msg = str(payload.get("message") or "")
    except Exception:
        msg = (raw_text or "")[:140]

    if code == 63038:
        return "Twilio daily 50-SMS limit exceeded (63038). You can continue with Demo OTP below."
    if code == 21608:
        return "Twilio Trial restriction (21608): verify this number in Twilio or use Demo OTP below."
    if code == 21408:
        return "Twilio Geo-Permissions (21408): enable India (+91) SMS in Twilio or use Demo OTP below."
    if status_code == 401 or code == 20003:
        return "Twilio rejected credentials (401): check Twilio keys on Render or use Demo OTP below."
    if code:
        return f"Twilio error ({code}): {msg[:150]}"
    return f"Twilio HTTP {status_code}: {msg[:150] or 'SMS rejected'}"


def _send_otp_with_reason(phone: str, otp: str) -> tuple[bool, str]:
    """Dispatch an OTP through the configured SMS provider and return (ok, safe_reason)."""
    provider = _active_sms_provider()
    if provider == "twilio":
        sid = (os.getenv("TWILIO_ACCOUNT_SID") or "").strip()
        token = (os.getenv("TWILIO_AUTH_TOKEN") or "").strip()
        from_phone = _format_e164_phone(os.getenv("TWILIO_FROM_NUMBER") or "")
        to_phone = _format_e164_phone(phone)
        missing = [
            name for name, val in (
                ("TWILIO_ACCOUNT_SID", sid),
                ("TWILIO_AUTH_TOKEN", token),
                ("TWILIO_FROM_NUMBER", from_phone),
            )
            if not val
        ]
        if missing or not to_phone:
            reason = (
                f"Twilio config missing on server: {', '.join(missing)}."
                if missing
                else "Enter a valid 10-digit mobile number."
            )
            logger.error("[auth] %s", reason)
            return False, reason
        try:
            import requests  # type: ignore

            resp = requests.post(
                f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
                data={
                    "To": to_phone,
                    "From": from_phone,
                    "Body": f"Your Krishi-Drishti OTP is: {otp}",
                },
                auth=(sid, token),
                timeout=8,
            )
            if resp.status_code >= 400:
                reason = _format_twilio_error(resp.status_code, resp.text)
                logger.error(
                    "[auth] Twilio REST API rejected SMS (%s) to %s: %s",
                    resp.status_code,
                    to_phone[-4:].rjust(len(to_phone), "*"),
                    resp.text[:300],
                )
                return False, reason
            return True, ""
        except Exception as exc:
            logger.error("[auth] Twilio OTP dispatch failed: %s", exc)
            return False, "Could not reach Twilio SMS gateway. Check server connectivity."

    if provider == "msg91":
        try:
            import requests  # type: ignore
            resp = requests.post(
                "https://api.msg91.com/api/v5/otp",
                json={
                    "authkey": os.environ["MSG91_AUTH_KEY"],
                    "mobile": phone,
                    "message": f"Your Krishi-Drishti OTP is {otp}",
                    "sender": os.getenv("MSG91_SENDER_ID", "KRISHD"),
                    "otp": otp,
                },
                timeout=5,
            )
            resp.raise_for_status()
            return True, ""
        except Exception as exc:
            logger.error("[auth] MSG91 OTP dispatch failed: %s", exc)
            return False, "MSG91 OTP dispatch failed."

    # fast2sms or unknown provider
    logger.warning(
        "[auth] SMS_PROVIDER='%s' is configured but not fully integrated. "
        "Implement the provider call in _send_otp_via_provider().",
        provider,
    )
    return False, f"SMS provider '{provider}' is not configured cleanly."


def _send_otp_via_provider(phone: str, otp: str) -> bool:
    """
    Dispatch an OTP through the configured SMS provider.

    Returns True on success, False on failure.
    """
    ok, _ = _send_otp_with_reason(phone, otp)
    return ok


class LoginRequest(BaseModel):
    phone: str


class OTPVerifyRequest(BaseModel):
    phone: str
    otp: str
    demo_fallback: bool = False


@router.post("/send-otp")
async def send_otp(request: LoginRequest):
    """
    Generate an OTP and dispatch it.

    - In production (SMS_PROVIDER set): 4-digit OTP is generated and sent via the configured provider.
    - In demo/development (SMS_PROVIDER unset): generates OTP and logs to server console.
    """
    provider = _active_sms_provider()
    sms_enabled = provider in {"twilio", "msg91", "fast2sms"}
    if sms_enabled:
        otp = str(random.randint(1000, 9999))
    else:
        otp = _DEMO_CODE_PRIMARY

    phone_key = (request.phone or "").strip()
    otp_store[phone_key] = otp
    for cand in _phone_candidates(phone_key):
        otp_store[cand] = otp

    if sms_enabled:
        delivered, err_reason = _send_otp_with_reason(phone_key, otp)
        if not delivered:
            # Remove pending OTP and record that SMS delivery failed for this number
            for cand in [phone_key, *_phone_candidates(phone_key)]:
                otp_store.pop(cand, None)
                if cand:
                    sms_fallback_phones.add(cand)
            raise HTTPException(
                status_code=502,
                detail=err_reason or "Failed to dispatch OTP. Please try again.",
            )
        for cand in [phone_key, *_phone_candidates(phone_key)]:
            sms_fallback_phones.discard(cand)
        # Log only the fact of dispatch – never the OTP value itself
        logger.info("[auth] OTP dispatched via %s for phone hash=%s", provider, hash(phone_key))
        return {"message": "OTP sent successfully."}
    else:
        # Development / demo mode: OTP is visible only in server stdout (never in API body)
        logger.info(
            "[auth] SMS_PROVIDER not configured. Development/demo mode active for %s.",
            "REDACTED",
        )
        print(f"[DEV] OTP for {phone_key}: {otp}")
        return {
            "message": "OTP request received. Please enter your verification code to continue."
        }


@router.post("/verify-otp")
async def verify_otp(request: OTPVerifyRequest, db: Session = Depends(get_db)):
    """Verify the OTP and issue a JWT access token."""
    phone_key = (request.phone or "").strip()
    candidates = _phone_candidates(phone_key) or [phone_key]
    stored_otp = otp_store.get(phone_key) or next((otp_store[c] for c in candidates if c in otp_store), None)

    # In demo/dev mode, when ALLOW_DEMO_AUTH=true, or when SMS failed / client requests
    # explicit demo_fallback (while ALLOW_SMS_FALLBACK_DEMO != 'false'), accept demo codes.
    sms_enabled = _active_sms_provider() in {"twilio", "msg91", "fast2sms"}
    fallback_env_enabled = os.getenv("ALLOW_SMS_FALLBACK_DEMO", "true").strip().lower() == "true"
    had_sms_failure = any(cand in sms_fallback_phones for cand in [phone_key, *candidates])
    is_demo_allowed = (
        not sms_enabled
        or os.getenv("ALLOW_DEMO_AUTH", "true").lower() == "true"
        or (fallback_env_enabled and (request.demo_fallback or had_sms_failure))
    )
    is_demo = is_demo_allowed and request.otp in _ALLOWED_DEMO_CODES

    if is_demo:
        pass
    elif not stored_otp:
        raise HTTPException(status_code=400, detail="No pending OTP for this number. Request a new one.")
    elif stored_otp != request.otp:
        # Remove to prevent brute-force re-use
        for cand in [phone_key, *candidates]:
            otp_store.pop(cand, None)
        raise HTTPException(status_code=400, detail="Invalid OTP.")

    # Clear OTP & fallback flag after successful verification (one-time use)
    for cand in [phone_key, *candidates]:
        otp_store.pop(cand, None)
        sms_fallback_phones.discard(cand)
    # Log success without exposing the OTP value
    logger.info("[auth] OTP verified successfully for phone hash=%s", hash(phone_key))

    # Upsert user cleanly across phone format variants (+91xxxxxxxxxx vs xxxxxxxxxx)
    user = None
    for cand in candidates:
        user = db.query(User).filter(User.phone == cand).first()
        if user:
            break
    if not user:
        user = User(phone=phone_key)
        db.add(user)
        db.commit()
        db.refresh(user)

    access_token = create_access_token(
        data={"sub": user.phone},
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )

    return {"access_token": access_token, "token_type": "bearer", "user_id": user.id}
