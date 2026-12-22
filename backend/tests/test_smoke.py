"""
Smoke and integration tests for Krishi-Drishti API.
These tests verify that key backend routes, marketplace endpoints,
carbon credit tokens, and admin endpoints are correctly wired and functioning.
"""
import os
import pytest
from fastapi.testclient import TestClient

ADMIN_TOKEN = os.getenv("ADMIN_SECRET_TOKEN", "kd_admin_KrishiDrishti2026")


@pytest.fixture(scope="session")
def client():
    """Create a test client with the configured database."""
    from backend.main import app
    from backend.database import engine, Base
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        yield c
    engine.dispose()


def test_health(client):
    """Health endpoint must return 200."""
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_root(client):
    """Root endpoint must return welcome message."""
    r = client.get("/")
    assert r.status_code == 200
    assert "Krishi-Drishti" in r.json()["message"]


def test_marketplace_listings_no_auth(client):
    """Marketplace listings endpoint must be accessible without auth."""
    r = client.get("/api/marketplace/listings")
    assert r.status_code == 200
    assert isinstance(r.json(), list)


def test_carbon_schemes(client):
    """Carbon schemes endpoint must return workflow stages."""
    r = client.get("/api/carbon/schemes")
    assert r.status_code == 200
    data = r.json()
    assert "registry_workflow" in data


def test_admin_stats_requires_token(client):
    """Admin stats must reject requests without valid token."""
    r = client.get("/api/admin/stats")
    assert r.status_code in (401, 503)


def test_admin_stats_with_token(client):
    """Admin stats must return KPIs with valid token."""
    r = client.get(
        "/api/admin/stats",
        headers={"Authorization": f"Bearer {ADMIN_TOKEN}"}
    )
    assert r.status_code == 200
    data = r.json()
    assert "total_farmers" in data
    assert "total_credits_issued" in data
