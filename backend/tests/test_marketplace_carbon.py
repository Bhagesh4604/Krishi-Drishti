"""
Integration tests for Carbon Credit Lifecycle & Marketplace endpoints.
Tests verify:
- Browse marketplace listings
- Querying tokens
- Carbon schemes workflow definitions
- Protected routes require authentication
"""
import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def client():
    from backend.main import app
    from backend.database import engine, Base
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        yield c
    engine.dispose()


def test_marketplace_listings_filtering(client):
    """Test marketplace listings with query parameters."""
    r = client.get("/api/marketplace/listings?max_price=5000&min_qty=0.1")
    assert r.status_code == 200
    assert isinstance(r.json(), list)


def test_marketplace_tokens_requires_auth(client):
    """Tokens endpoint under marketplace router requires user authentication."""
    r = client.get("/api/marketplace/tokens")
    assert r.status_code == 401


def test_marketplace_my_purchases_requires_auth(client):
    """My purchases endpoint requires user authentication."""
    r = client.get("/api/marketplace/my-purchases")
    assert r.status_code == 401


def test_carbon_my_tokens_requires_auth(client):
    """Farmer my-tokens endpoint requires authentication."""
    r = client.get("/api/carbon/my-tokens")
    assert r.status_code == 401


def test_carbon_transactions_requires_auth(client):
    """Carbon transactions ledger endpoint requires authentication."""
    r = client.get("/api/carbon/transactions")
    assert r.status_code == 401


def test_carbon_schemes_stages(client):
    """Ensure registry workflow stages are correctly enumerated."""
    r = client.get("/api/carbon/schemes")
    assert r.status_code == 200
    data = r.json()
    stages = data.get("registry_workflow", {}).get("stages", [])
    stage_ids = [s["id"] for s in stages]
    assert "Intake_Submitted" in stage_ids
    assert "Validation" in stage_ids
    assert "Registered" in stage_ids
    assert "Monitoring" in stage_ids
    assert "Verified" in stage_ids
    assert "Issued" in stage_ids
    assert "Allocation_Pending" in stage_ids
    assert "Farmer_Allocated" in stage_ids

