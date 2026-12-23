import os
import sys
import warnings

# Ensure backend package context is preserved when executed from within backend/
if __package__ is None or __package__ == "":
    _here = os.path.dirname(os.path.abspath(__file__))
    _parent = os.path.dirname(_here)
    if _parent not in sys.path:
        sys.path.insert(0, _parent)
    __package__ = "backend"

warnings.filterwarnings("ignore", category=FutureWarning, module="google.generativeai")
from dotenv import load_dotenv

_here = os.path.dirname(os.path.abspath(__file__))
_parent = os.path.dirname(_here)
# Keep deployment environment variables ahead of local dotenv files.
load_dotenv(os.path.join(_here, ".env"), override=False)
load_dotenv(os.path.join(_parent, ".env"), override=False)

from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from .database import SessionLocal
from .routers import auth, users, market, marketplace, ai, finance, weather, news, schemes, community, plots, carbon, contracts, insurance, admin, jobs, traceability, corporate, crop_cycles, sse_analysis, translate, irrigation
from .celery_app import is_redis_available, configure_eager_fallback
from .rate_limiter import limiter
from .logger import scheduler_logger, api_logger
from apscheduler.schedulers.background import BackgroundScheduler
from .models import Plot, PlotHistory, DiseaseRiskAlert
from .ml_models.anomaly_detector import detect_anomalies
from .ml_models.disease_forecaster import evaluate_disease_risk
from .services.weather_fetcher import get_recent_weather
import json

# NOTE: Database schema is managed by Alembic.
# Run `alembic upgrade head` to apply migrations.
# Do NOT use Base.metadata.create_all() in production.

app = FastAPI(title="Krishi-Drishti API", version="1.0.0")

# ── Rate Limiter ──────────────────────────────────────────────────────────────
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# ── CORS Middleware ───────────────────────────────────────────────────────────
# Read allowed origins from env. Defaults to "*" only for local development
# convenience. Set CORS_ORIGINS to a comma-separated list of allowed origins
# in production, e.g. "https://app.krishidrishti.com,https://admin.krishidrishti.com".
_cors_env = os.getenv("CORS_ORIGINS", "*").strip()
CORS_ORIGINS = [o.strip().rstrip("/") or "*" for o in _cors_env.split(",") if o.strip()]

_allow_wildcard = CORS_ORIGINS == ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_origin_regex=None if not _allow_wildcard else None,
    allow_credentials=not _allow_wildcard,  # credentials forbidden with wildcard per CORS spec
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(users.router)
app.include_router(market.router)
app.include_router(marketplace.router)
app.include_router(ai.router)
app.include_router(ai.root_audio_router)
app.include_router(finance.router)
app.include_router(weather.router)
app.include_router(news.router)
app.include_router(schemes.router)
app.include_router(community.router)
app.include_router(plots.router)
app.include_router(carbon.router)
app.include_router(contracts.router)
app.include_router(insurance.router)
app.include_router(admin.router)
app.include_router(jobs.router)
app.include_router(traceability.router)
app.include_router(corporate.router)
app.include_router(crop_cycles.router)
app.include_router(sse_analysis.router)
app.include_router(translate.router)
app.include_router(irrigation.router)

os.makedirs("uploads/evidence", exist_ok=True)
app.mount("/uploads", StaticFiles(directory="uploads"), name="uploads")

@app.get("/")
def read_root():
    return {"message": "Welcome to Krishi-Drishti Backend API"}


@app.get("/health")
def health_check():
    from .services.gemini_client import get_gemini_mode_info
    return {
        "status": "ok",
        **get_gemini_mode_info(),
        "local_disease_primary": os.getenv("USE_LOCAL_DISEASE_MODEL", "false").strip().lower() == "true",
    }

@app.get("/admin", include_in_schema=False)
def serve_admin_dashboard():
    """Redirect to the admin dashboard frontend."""
    admin_url = os.getenv("ADMIN_URL", "http://localhost:3001")
    return RedirectResponse(url=admin_url)

# --- Periodic Tasks ---
def run_weekly_anomaly_detection():
    scheduler_logger.info("Starting weekly anomaly detection...")
    db = SessionLocal()
    try:
        all_plots = db.query(Plot).all()
        for plot in all_plots:
            history_records = db.query(PlotHistory).filter(PlotHistory.plot_id == plot.id).order_by(PlotHistory.date.asc()).all()
            if len(history_records) >= 4:
                ndvi_values = [r.ndvi for r in history_records if r.ndvi is not None]
                if len(ndvi_values) == len(history_records):
                    anomalies = detect_anomalies(ndvi_values)
                    for i, record in enumerate(history_records):
                        record.is_anomaly = anomalies[i]
        
        db.commit()
        scheduler_logger.info("Weekly anomaly detection completed successfully.")
    except Exception as e:
        scheduler_logger.exception("Weekly anomaly detection failed: %s", e)
    finally:
        db.close()

def run_daily_disease_forecasting():
    scheduler_logger.info("Starting daily disease spread forecasting...")
    db = SessionLocal()
    try:
        plots = db.query(Plot).all()
        for plot in plots:
             if not plot.crop_type: continue
             
             try:
                 coords = json.loads(plot.coordinates)
                 lat, lng = coords[0]['lat'], coords[0]['lng']
             except Exception:
                 scheduler_logger.warning("Skipping plot '%s' — invalid coordinates.", plot.name)
                 continue
             
             # Fetch REAL weather history from Open-Meteo for this plot's location
             recent_weather = get_recent_weather(lat, lng, days=5)
             scheduler_logger.info(
                 "Plot '%s': fetched %d days of weather for (%.2f, %.2f)",
                 plot.name, len(recent_weather), lat, lng
             )
             
             # Run Epidemiology ML model
             alerts = evaluate_disease_risk(recent_weather, plot.crop_type)
             
             # Deactivate old alerts for this plot
             db.query(DiseaseRiskAlert).filter(DiseaseRiskAlert.plot_id == plot.id).update({"is_active": False})
             
             # Save new alerts
             for alert_data in alerts:
                 new_alert = DiseaseRiskAlert(
                     plot_id=plot.id,
                     user_id=plot.user_id,
                     disease_name=alert_data["disease_name"],
                     risk_level=alert_data["risk_level"],
                     recommendation=alert_data["recommendation"]
                 )
                 db.add(new_alert)
                 
        db.commit()
        scheduler_logger.info("Daily disease forecasting completed successfully.")
    except Exception as e:
        scheduler_logger.exception("Daily disease forecasting failed: %s", e)
    finally:
        db.close()

from .database import engine, Base

# Start scheduler on startup
@app.on_event("startup")
def startup_event():
    # Automatically create tables if they don't exist (fixes missing tables on Render)
    api_logger.info("Ensuring database tables exist...")
    Base.metadata.create_all(bind=engine)

    # --- Celery / Redis ---
    if is_redis_available():
        api_logger.info("Redis reachable — Celery async mode active.")
        api_logger.info("  Start a worker with: celery -A backend.celery_app worker --loglevel=info --pool=solo")
    else:
        configure_eager_fallback()

    # --- Optional local disease-model warm-up ---
    # Gemini is the primary image-analysis path by default. Loading TensorFlow
    # on every cloud-first deployment consumes memory, so warm the local model
    # only when it is selected, Gemini is not configured, or explicitly requested.
    warm_local_model = (
        os.getenv("USE_LOCAL_DISEASE_MODEL", "false").strip().lower() == "true"
        or not os.getenv("GEMINI_API_KEY", "").strip()
        or os.getenv("WARM_LOCAL_DISEASE_MODEL", "false").strip().lower() == "true"
    )
    if warm_local_model:
        import threading
        def _warmup_disease_model():
            try:
                api_logger.info("[startup] Pre-loading local disease vision fallback...")
                from .ml_models.local_disease_predictor import is_model_ready
                ready, err = is_model_ready()
                if ready:
                    api_logger.info("[startup] Local disease model warm-started successfully.")
                else:
                    api_logger.warning("[startup] Local disease model NOT ready: %s", err)
            except Exception as e:
                api_logger.warning("[startup] Disease model warm-start failed: %s", e)

        threading.Thread(target=_warmup_disease_model, daemon=True, name="model-warmup").start()
    else:
        api_logger.info("[startup] Skipping TensorFlow disease-model warm-up; cloud vision is primary.")

    # --- Background ML Scheduler ---
    scheduler = BackgroundScheduler()
    scheduler.add_job(run_weekly_anomaly_detection, 'interval', days=7)
    scheduler.add_job(run_daily_disease_forecasting, 'interval', days=1)
    scheduler.start()
    api_logger.info("Background ML scheduler started (anomaly: 7d, disease: 1d).")


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 10000))
    host = os.environ.get("HOST", "0.0.0.0")
    print(f"Starting Krishi-Drishti FastAPI Server on {host}:{port}...")
    uvicorn.run(app, host=host, port=port, log_level="info")
