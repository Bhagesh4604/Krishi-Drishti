"""
End-to-end tests for the simplified carbon credit issuing procedure:
1. Plot enrollment with minimal inputs (default current/planned practice)
2. Evidence upload -> auto-transition from Intake_Submitted -> Evidence_Pending -> Under_Review
3. Admin 1-click quick-issue (/quick-issue and simple /approve) -> immediately mints CarbonCreditToken and credits farmer wallet
4. Reject flow (/reject) -> Audit_Failed with reason
"""
import io
from pathlib import Path
from PIL import Image
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker


@pytest.fixture()
def isolated_client(tmp_path, monkeypatch):
    from backend.main import app
    from backend.database import Base, get_db
    from backend.models import User, Plot
    from backend.auth_utils import create_access_token

    monkeypatch.setenv("ADMIN_SECRET_TOKEN", "test_admin_secret_123")

    db_file = tmp_path / "carbon_simple_test.db"
    test_engine = create_engine(
        f"sqlite:///{db_file}", connect_args={"check_same_thread": False}
    )
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    Base.metadata.create_all(bind=test_engine)

    def _override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_get_db

    db = TestingSession()
    farmer = User(phone="+919876500001", name="Test Demo Farmer", district="Bengaluru")
    db.add(farmer)
    db.commit()
    db.refresh(farmer)

    plot_a = Plot(
        user_id=farmer.id,
        name="East Paddy Block",
        area=4.0,
        crop_type="Paddy",
        coordinates='[{"lat":13.0,"lng":77.5},{"lat":13.0,"lng":77.51},{"lat":13.01,"lng":77.51}]',
    )
    plot_b = Plot(
        user_id=farmer.id,
        name="West Orchard",
        area=2.0,
        crop_type="Mango",
        coordinates='[{"lat":13.02,"lng":77.5},{"lat":13.02,"lng":77.51},{"lat":13.03,"lng":77.51}]',
    )
    db.add_all([plot_a, plot_b])
    db.commit()
    db.refresh(plot_a)
    db.refresh(plot_b)
    plot_a_id, plot_b_id = plot_a.id, plot_b.id
    db.close()

    farmer_jwt = create_access_token({"sub": "+919876500001"})
    existing_uploads = set(Path("uploads/evidence").glob("evidence_*.jpg")) if Path("uploads/evidence").exists() else set()

    try:
        with TestClient(app) as client:
            yield {
                "client": client,
                "farmer_headers": {"Authorization": f"Bearer {farmer_jwt}"},
                "admin_headers": {"Authorization": "Bearer test_admin_secret_123"},
                "plot_a_id": plot_a_id,
                "plot_b_id": plot_b_id,
            }
    finally:
        app.dependency_overrides.clear()
        test_engine.dispose()
        if Path("uploads/evidence").exists():
            for file_path in set(Path("uploads/evidence").glob("evidence_*.jpg")) - existing_uploads:
                file_path.unlink(missing_ok=True)


def test_simple_carbon_flow_enroll_upload_quick_issue_and_wallet(isolated_client):
    client = isolated_client["client"]
    farmer_headers = isolated_client["farmer_headers"]
    admin_headers = isolated_client["admin_headers"]
    plot_a_id = isolated_client["plot_a_id"]

    # 1. Farmer enrolls plot with minimal fields (defaults apply automatically)
    enroll_res = client.post(
        "/api/carbon/enroll",
        headers=farmer_headers,
        json={
            "plot_id": plot_a_id,
            "methodology": "no-till",
            "intake_data": {"farmer_consent": True},
        },
    )
    assert enroll_res.status_code == 200, enroll_res.text
    project_id = enroll_res.json()["id"]
    assert enroll_res.json()["status"] == "Intake_Submitted"

    # 2. Farmer uploads field photo (now works from Intake_Submitted!) and submits for review
    img_buf = io.BytesIO()
    Image.new("RGB", (16, 16), color=(34, 139, 34)).save(img_buf, format="JPEG")
    img_buf.seek(0)
    up_res = client.post(
        f"/api/carbon/{project_id}/evidence",
        headers=farmer_headers,
        data={"description": "Mulch cover visible", "geo_lat": "13.005", "geo_lng": "77.505"},
        files={"file": ("field.jpg", img_buf, "image/jpeg")},
    )
    assert up_res.status_code == 200, up_res.text
    assert up_res.json()["status"] == "Evidence_Pending"
    assert up_res.json()["image_url"].startswith(("data:image/jpeg;base64,", "https://", "http://", "/uploads/"))

    ver_res = client.post(f"/api/carbon/{project_id}/verify", headers=farmer_headers)
    assert ver_res.status_code == 200, ver_res.text
    ver_body = ver_res.json()
    assert ver_body["status"] == "Under_Review"
    assert "ai_verification" in ver_body
    assert ver_body["ai_verification"]["reason"]

    # Admin can also trigger AI evidence verification directly on stored evidence
    ai_admin_res = client.post(f"/api/admin/carbon/{project_id}/ai-verify", headers=admin_headers)
    assert ai_admin_res.status_code == 200, ai_admin_res.text
    ai_admin_body = ai_admin_res.json()
    assert ai_admin_body["evidence_id"] == up_res.json()["evidence_id"]
    assert "confidence" in ai_admin_body
    assert ai_admin_body["detected_practice"]
    assert ai_admin_body["is_valid"] is False
    assert ai_admin_body["status"] == "Audit_Failed"

    # Query-param token without Bearer header must still be rejected
    bad_admin = client.post(
        f"/api/admin/carbon/{project_id}/quick-issue?token=test_admin_secret_123",
        json={"credits_to_issue": 10.0},
    )
    assert bad_admin.status_code == 401

    # 3. Admin executes 1-click approval & credit issuance
    issue_res = client.post(
        f"/api/admin/carbon/{project_id}/quick-issue",
        headers=admin_headers,
        json={"credits_to_issue": 12.5, "admin_note": "Approved in demo"},
    )
    assert issue_res.status_code == 200, issue_res.text
    issue_data = issue_res.json()
    assert issue_data["status"] == "Farmer_Allocated"
    assert issue_data["available_credits"] == 12.5
    assert issue_data["token_id"].startswith("KD-C-")
    assert issue_data["registry_issuance_reference"].startswith("KD-ISS-")

    # 4. Farmer wallet & tokens & admin queue immediately show the issued credits
    wallet_res = client.get("/api/carbon/wallet", headers=farmer_headers)
    assert wallet_res.status_code == 200
    assert wallet_res.json()["total_available_credits"] == 12.5
    assert wallet_res.json()["total_verified_credits"] == 12.5

    tokens_res = client.get("/api/carbon/my-tokens", headers=farmer_headers)
    assert tokens_res.status_code == 200
    tokens = tokens_res.json()
    assert len(tokens) == 1
    assert tokens[0]["amount"] == 12.5
    assert tokens[0]["token_id"] == issue_data["token_id"]

    queue_res = client.get("/api/admin/carbon/queue", headers=admin_headers)
    assert queue_res.status_code == 200
    q_proj = next(p for p in queue_res.json()["projects"] if p["project_id"] == project_id)
    assert q_proj["status"] == "Farmer_Allocated"
    assert q_proj["available_credits"] == 12.5
    assert q_proj["token_id"] == issue_data["token_id"]
    assert q_proj["evidence_count"] == 1
    assert len(q_proj["evidence"]) == 1
    assert q_proj["evidence"][0]["image_url"] == up_res.json()["image_url"]
    assert q_proj["evidence"][0]["geo_lat"] == 13.005
    assert q_proj["evidence"][0]["geo_lng"] == 77.505

    detail_res = client.get(f"/api/admin/farmers/{q_proj['farmer_id']}", headers=admin_headers)
    assert detail_res.status_code == 200, detail_res.text
    detail_proj = next(p for p in detail_res.json()["projects"] if p["id"] == project_id)
    assert detail_proj["evidence_count"] == 1
    assert detail_proj["evidence"][0]["image_url"] == up_res.json()["image_url"]
    assert q_proj["ai_verification"] is not None
    assert detail_proj["ai_verification"] is not None

    # 5. Farmer sells 5.0 tCO2e directly via Marketplace quick-sell and receives INR payout
    sell_res = client.post(
        "/api/marketplace/quick-sell",
        headers=farmer_headers,
        json={"project_id": project_id, "quantity_tco2e": 5.0, "price_per_tco2e_inr": 1200.0},
    )
    assert sell_res.status_code == 200, sell_res.text
    sell_data = sell_res.json()
    assert sell_data["farmer_payout_inr"] == 6000.0
    assert sell_data["remaining_available_credits"] == 7.5
    assert sell_data["certificate_id"].startswith("KD-RET-")

    # 6. Admin settles remaining 7.5 tCO2e via Admin Dashboard quick-settle
    settle_res = client.post(
        f"/api/admin/carbon/{project_id}/quick-settle",
        headers=admin_headers,
        json={"credits_sold": 7.5, "price_per_tco2e_inr": 1000.0, "buyer_name": "Demo ESG Buyer"},
    )
    assert settle_res.status_code == 200, settle_res.text
    settle_data = settle_res.json()
    assert settle_data["farmer_payout_inr"] == 7500.0
    assert settle_data["remaining_available_credits"] == 0.0

    # 7. Verify final wallet, projects ledger, transactions, and settled token state
    final_wallet = client.get("/api/carbon/wallet", headers=farmer_headers).json()
    assert final_wallet["total_available_credits"] == 0.0
    proj_item = next(p for p in final_wallet["projects"] if p["id"] == project_id)
    assert proj_item["credits_sold"] == 12.5
    assert proj_item["farmer_payout_paid_inr"] == 13500.0
    assert proj_item["farmer_payout_due_inr"] == 13500.0

    tx_list = client.get("/api/carbon/transactions", headers=farmer_headers).json()
    assert len(tx_list) == 2
    assert sum(t["farmer_payout"] for t in tx_list) == 13500.0

    tokens_after = client.get("/api/carbon/my-tokens", headers=farmer_headers).json()
    assert tokens_after[0]["status"] == "Settled"

    cert_res = client.get(f"/api/marketplace/certificate/{sell_data['certificate_id']}")
    assert cert_res.status_code == 200
    assert cert_res.json()["credit"]["quantity_tco2e"] == 5.0


def test_approve_simple_payload_direct_from_enroll_and_reject_flow(isolated_client):
    client = isolated_client["client"]
    farmer_headers = isolated_client["farmer_headers"]
    admin_headers = isolated_client["admin_headers"]
    plot_a_id = isolated_client["plot_a_id"]
    plot_b_id = isolated_client["plot_b_id"]

    # Enroll plot A and approve via /approve directly from Intake_Submitted
    r1 = client.post(
        "/api/carbon/enroll",
        headers=farmer_headers,
        json={"plot_id": plot_a_id, "methodology": "agroforestry", "intake_data": {"farmer_consent": True}},
    )
    assert r1.status_code == 200
    p1 = r1.json()["id"]

    appr_res = client.post(
        f"/api/admin/carbon/{p1}/approve",
        headers=admin_headers,
        json={"credits_to_issue": 7.25, "admin_note": "Direct demo approval"},
    )
    assert appr_res.status_code == 200, appr_res.text
    assert appr_res.json()["status"] == "Farmer_Allocated"
    assert appr_res.json()["available_credits"] == 7.25

    # Re-issuing on already allocated project returns 409
    dup_res = client.post(
        f"/api/admin/carbon/{p1}/quick-issue",
        headers=admin_headers,
        json={"credits_to_issue": 5.0},
    )
    assert dup_res.status_code == 409

    # Enroll plot B and test admin /reject
    r2 = client.post(
        "/api/carbon/enroll",
        headers=farmer_headers,
        json={"plot_id": plot_b_id, "methodology": "cover-crop", "intake_data": {"farmer_consent": True}},
    )
    assert r2.status_code == 200
    p2 = r2.json()["id"]

    rej_res = client.post(
        f"/api/admin/carbon/{p2}/reject",
        headers=admin_headers,
        json={"rejection_reason": "Unclear photo"},
    )
    assert rej_res.status_code == 200, rej_res.text
    assert rej_res.json()["status"] == "Audit_Failed"


def test_admin_queue_handles_multiple_tokens_and_all_dashboard_endpoints(isolated_client):
    """Regression test: credit_queue must not raise MultipleResultsFound when >1 CarbonCreditToken rows exist."""
    from backend.main import app
    from backend.database import get_db
    from backend.models import CarbonCreditToken

    client = isolated_client["client"]
    farmer_headers = isolated_client["farmer_headers"]
    admin_headers = isolated_client["admin_headers"]
    plot_a_id = isolated_client["plot_a_id"]

    enroll = client.post(
        "/api/carbon/enroll",
        headers=farmer_headers,
        json={"plot_id": plot_a_id, "methodology": "no-till", "intake_data": {"farmer_consent": True}},
    )
    assert enroll.status_code == 200
    project_id = enroll.json()["id"]

    issue = client.post(
        f"/api/admin/carbon/{project_id}/quick-issue",
        headers=admin_headers,
        json={"credits_to_issue": 8.0, "admin_note": "Multi-token regression check"},
    )
    assert issue.status_code == 200

    # Insert a second CarbonCreditToken row for the same project
    db_gen = app.dependency_overrides[get_db]()
    db = next(db_gen)
    try:
        second_token = CarbonCreditToken(
            token_id=f"KD-C-2026-{project_id:04d}-00999",
            project_id=project_id,
            user_id=1,
            amount=2.0,
            token_hash="b" * 64,
            sequence_number=999,
            status="Active",
        )
        db.add(second_token)
        db.commit()
    finally:
        db_gen.close()

    queue_res = client.get("/api/admin/carbon/queue?limit=50", headers=admin_headers)
    assert queue_res.status_code == 200, queue_res.text
    proj_row = next(p for p in queue_res.json()["projects"] if p["project_id"] == project_id)
    assert proj_row["token_id"] == f"KD-C-2026-{project_id:04d}-00999"

    stats_res = client.get("/api/admin/stats", headers=admin_headers)
    assert stats_res.status_code == 200
    assert stats_res.json()["total_farmers"] >= 1

    farmers_res = client.get("/api/admin/farmers?search=&page=1&limit=20", headers=admin_headers)
    assert farmers_res.status_code == 200
    assert len(farmers_res.json()["farmers"]) >= 1

    ops_res = client.get("/api/admin/operations?limit=50", headers=admin_headers)
    assert ops_res.status_code == 200
    assert len(ops_res.json()["logs"]) >= 1


def test_payout_account_persistence_and_legacy_records_visibility(isolated_client):
    """Verify farmer payout account persists to DB, syncs to admin payouts ledger, and legacy Issued/Transaction rows appear."""
    from backend.main import app
    from backend.database import get_db
    from backend.models import CarbonProject, AdminCreditDecision, CarbonTransaction

    client = isolated_client["client"]
    farmer_headers = isolated_client["farmer_headers"]
    admin_headers = isolated_client["admin_headers"]
    plot_a_id = isolated_client["plot_a_id"]
    plot_b_id = isolated_client["plot_b_id"]

    # 1. Farmer saves UPI payout account via mobile endpoint
    save_acct = client.put(
        "/api/carbon/payout-account",
        headers=farmer_headers,
        json={
            "account_holder_name": "Test Demo Farmer",
            "preferred_method": "UPI",
            "upi_id": "farmerdemo@ybl",
        },
    )
    assert save_acct.status_code == 200, save_acct.text
    assert save_acct.json()["upi_id"] == "farmerdemo@ybl"

    get_acct = client.get("/api/carbon/payout-account", headers=farmer_headers)
    assert get_acct.status_code == 200
    assert get_acct.json()["upi_id"] == "farmerdemo@ybl"

    # 2. Enroll, issue, and settle via Admin Dashboard with payout account attached
    enroll = client.post(
        "/api/carbon/enroll",
        headers=farmer_headers,
        json={"plot_id": plot_a_id, "methodology": "cover-crop", "intake_data": {"farmer_consent": True}},
    )
    assert enroll.status_code == 200
    pid = enroll.json()["id"]

    issue = client.post(
        f"/api/admin/carbon/{pid}/quick-issue",
        headers=admin_headers,
        json={"credits_to_issue": 4.0},
    )
    assert issue.status_code == 200

    settle = client.post(
        f"/api/admin/carbon/{pid}/quick-settle",
        headers=admin_headers,
        json={"price_per_tco2e_inr": 1000.0, "buyer_name": "AgriESG Corp"},
    )
    assert settle.status_code == 200, settle.text
    assert settle.json()["farmer_payout_inr"] == 4000.0
    assert settle.json()["payout_destination"] == "farmerdemo@ybl"

    # 3. Also insert a legacy Issued project + approved decision + CarbonTransaction
    db_gen = app.dependency_overrides[get_db]()
    db = next(db_gen)
    try:
        legacy_proj = CarbonProject(
            plot_id=plot_b_id,
            user_id=1,
            methodology="no-till",
            status="Issued",
            verified_credits=6.0,
            available_credits=1.0,
        )
        db.add(legacy_proj)
        db.flush()
        db.add(AdminCreditDecision(project_id=legacy_proj.id, action="approved", credits_issued=6.0, admin_note="Legacy approval"))
        db.add(CarbonTransaction(
            project_id=legacy_proj.id,
            user_id=1,
            amount_credits=5.0,
            amount_inr=6000.0,
            aggregator_fee_inr=1200.0,
            farmer_payout_inr=4800.0,
            status="Completed",
        ))
        db.commit()
        legacy_id = legacy_proj.id
    finally:
        db_gen.close()

    # Verify Admin Payouts Ledger, Stats, Farmers, and Mobile Projects all show both new + legacy records cleanly
    payouts_res = client.get("/api/admin/payouts", headers=admin_headers)
    assert payouts_res.status_code == 200, payouts_res.text
    assert payouts_res.json()["total_payout_inr"] == 8800.0
    assert len(payouts_res.json()["payouts"]) == 2
    assert any(r["payout_destination"] == "farmerdemo@ybl" and r["farmer_payout_inr"] == 4000.0 for r in payouts_res.json()["payouts"])

    stats_res = client.get("/api/admin/stats", headers=admin_headers)
    assert stats_res.status_code == 200
    assert stats_res.json()["total_credits_issued"] == 10.0
    assert stats_res.json()["total_payout_inr"] == 8800.0
    assert stats_res.json()["pending_queue"] == 0

    farmers_res = client.get("/api/admin/farmers", headers=admin_headers)
    assert farmers_res.status_code == 200
    assert farmers_res.json()["farmers"][0]["payout_account"]["upi_id"] == "farmerdemo@ybl"
    assert farmers_res.json()["farmers"][0]["total_payout_inr"] == 8800.0

    mobile_projects = client.get("/api/carbon/projects", headers=farmer_headers)
    assert mobile_projects.status_code == 200
    legacy_row = next(p for p in mobile_projects.json() if p["id"] == legacy_id)
    assert legacy_row["status"] == "Issued"
    assert legacy_row["farmer_payout_paid_inr"] == 4800.0
    assert legacy_row["available_credits"] == 1.0


def test_ai_verifier_rejects_room_photo_and_passes_farm_photo(monkeypatch):
    """Heuristic AI evidence scanner must reject indoor room photos and accept outdoor vegetated farm photos."""
    import asyncio
    import numpy as np
    from backend.services.carbon_verifier import verify_evidence_image

    # Force offline fallback check deterministically
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    loop = asyncio.new_event_loop()
    try:
        # 1. Synthetic indoor room photo (beige painted walls + neutral dark furniture + blue shirt, std ~ 55, greenness ~ +0.01)
        room = np.zeros((240, 320, 3), dtype=np.uint8)
        room[:, :] = [196, 189, 174]        # Warm cream/beige interior wall
        room[:, 220:] = [45, 52, 68]        # Dark closet / doorframe
        room[40:140, 120:190] = [70, 95, 130]  # Hanging blue/grey garment
        room_buf = io.BytesIO()
        Image.fromarray(room, mode="RGB").save(room_buf, format="JPEG", quality=90)

        room_res = loop.run_until_complete(verify_evidence_image(room_buf.getvalue(), "agroforestry", "Field trees"))
        assert room_res["is_valid"] is False, room_res
        assert room_res["recommendation"] == "Reject"
        assert room_res["confidence"] < 40

        # 2. Synthetic outdoor agroforestry / farm photo (green crop & tree canopy + textured brown earth + blue sky)
        farm = np.zeros((240, 320, 3), dtype=np.uint8)
        farm[:50, :] = [135, 185, 225]      # Sky
        farm[50:165, :] = [48, 122, 42]     # Green crop / tree canopy
        farm[165:, :] = [118, 86, 52]       # Textured agricultural soil
        rng = np.random.default_rng(7)
        noise = rng.integers(-18, 19, size=farm.shape, dtype=np.int16)
        farm_noisy = np.clip(farm.astype(np.int16) + noise, 0, 255).astype(np.uint8)
        farm_buf = io.BytesIO()
        Image.fromarray(farm_noisy, mode="RGB").save(farm_buf, format="JPEG", quality=90)

        farm_res = loop.run_until_complete(verify_evidence_image(farm_buf.getvalue(), "agroforestry", "Teak trees on plot"))
        assert farm_res["is_valid"] is True, farm_res
        assert farm_res["recommendation"] == "Pass"
        assert farm_res["confidence"] >= 70
    finally:
        loop.close()


def test_spotted_diseased_leaf_never_diagnosed_healthy(monkeypatch):
    """Local disease predictor must catch visible leaf spots even if the tiny TFLite model votes healthy."""
    import numpy as np
    from backend.ml_models import local_disease_predictor as ldp

    # Build a synthetic green cotton-like leaf against blue sky covered in white/brown necrotic leaf spots
    leaf = np.zeros((224, 224, 3), dtype=np.uint8)
    leaf[:, :] = [135, 178, 225]          # Blue sky background
    leaf[30:200, 30:195] = [62, 118, 52]  # Green leaf lamina
    for cy, cx in [(70, 75), (95, 115), (125, 85), (150, 140), (110, 155), (165, 95)]:
        leaf[cy - 12:cy + 13, cx - 12:cx + 13] = [110, 78, 52]  # Brown necrotic border
        leaf[cy - 7:cy + 8, cx - 7:cx + 8] = [215, 205, 195]    # Pale necrotic center

    img = Image.fromarray(leaf, mode="RGB")
    pathology = ldp._assess_leaf_pathology(img)
    assert pathology["has_visible_disease"] is True, pathology
    assert len(pathology["observed_symptoms"]) > 0

    class _FakeHealthyKerasModel:
        def predict(self, arr, verbose=0):
            return np.array([[0.05, 0.95]], dtype=np.float32)

    monkeypatch.setattr(
        ldp,
        "_load_model_once",
        lambda: ("universal_keras", _FakeHealthyKerasModel(), ["Tomato_Septoria_leaf_spot", "Tomato_healthy"], None),
    )
    result = ldp.predict(img, mode="diagnosis")
    assert "healthy" not in result["diagnosis"].lower(), result
    assert len(result.get("observed_symptoms") or []) > 0, result


def test_twilio_rest_otp_dispatch_formats_e164_and_handles_spaces(monkeypatch):
    """Twilio SMS dispatch must work via REST without twilio SDK and normalize Indian/spaced numbers."""
    import asyncio
    import random as _random
    import requests
    import backend.routers.auth as auth_router

    captured = {}

    class _FakeResponse:
        status_code = 201
        text = '{"sid": "SM123"}'

    def _fake_post(url, data=None, auth=None, timeout=8):
        captured["url"] = url
        captured["data"] = data
        captured["auth"] = auth
        return _FakeResponse()

    monkeypatch.setenv("SMS_PROVIDER", "twilio")
    monkeypatch.setenv("TWILIO_ACCOUNT_SID", "AC_TEST_SID")
    monkeypatch.setenv("TWILIO_AUTH_TOKEN", "test_auth_token")
    monkeypatch.setenv("TWILIO_FROM_NUMBER", "+1 252 557 8172")
    monkeypatch.setattr(requests, "post", _fake_post)
    monkeypatch.setattr(_random, "randint", lambda a, b: 8421)

    loop = asyncio.new_event_loop()
    try:
        res = loop.run_until_complete(auth_router.send_otp(auth_router.LoginRequest(phone="7483159830")))
    finally:
        loop.close()

    assert res["message"] == "OTP sent successfully."
    assert captured["url"].endswith("/Accounts/AC_TEST_SID/Messages.json")
    assert captured["data"]["To"] == "+917483159830"
    assert captured["data"]["From"] == "+12525578172"
    assert auth_router.otp_store.get("+917483159830") in captured["data"]["Body"]

    # When ALLOW_DEMO_AUTH is false alongside SMS_PROVIDER=twilio, the demo code must be rejected
    monkeypatch.setenv("ALLOW_DEMO_AUTH", "false")
    from fastapi import HTTPException
    from backend.database import SessionLocal
    db = SessionLocal()
    try:
        loop2 = asyncio.new_event_loop()
        try:
            import pytest as _pytest
            with _pytest.raises(HTTPException) as exc:
                loop2.run_until_complete(
                    auth_router.verify_otp(
                        auth_router.OTPVerifyRequest(phone="7483159830", otp=auth_router._DEMO_CODE_PRIMARY),
                        db=db,
                    )
                )
            assert exc.value.status_code == 400
        finally:
            loop2.close()
    finally:
        db.close()

    # Twilio 21608 Trial unverified error should surface a clear actionable 502 detail
    class _TrialFailResponse:
        status_code = 400
        text = '{"code": 21608, "message": "The number +917483159830 is unverified."}'

    monkeypatch.setattr(requests, "post", lambda *a, **kw: _TrialFailResponse())
    loop3 = asyncio.new_event_loop()
    try:
        import pytest as _pytest
        with _pytest.raises(HTTPException) as exc502:
            loop3.run_until_complete(auth_router.send_otp(auth_router.LoginRequest(phone="7483159830")))
        assert exc502.value.status_code == 502
        assert "21608" in str(exc502.value.detail)
    finally:
        auth_router.sms_fallback_phones.clear()
        loop3.close()


def test_twilio_limit_exceeded_63038_allows_demo_fallback(isolated_client, monkeypatch):
    """When Twilio returns 63038 daily limit exceeded, explicit demo_fallback login succeeds cleanly."""
    import requests
    import backend.routers.auth as auth_router

    client = isolated_client["client"]
    auth_router.sms_fallback_phones.clear()

    class _LimitFailResponse:
        status_code = 429
        text = '{"code": 63038, "message": "Account exceeded the 50 daily messages limit"}'

    monkeypatch.setenv("SMS_PROVIDER", "twilio")
    monkeypatch.setenv("TWILIO_ACCOUNT_SID", "AC_TEST_SID")
    monkeypatch.setenv("TWILIO_AUTH_TOKEN", "test_auth_token")
    monkeypatch.setenv("TWILIO_FROM_NUMBER", "+12525578172")
    monkeypatch.setenv("ALLOW_DEMO_AUTH", "false")
    monkeypatch.setattr(requests, "post", lambda *a, **kw: _LimitFailResponse())

    res_send = client.post("/api/auth/send-otp", json={"phone": "7483159830"})
    assert res_send.status_code == 502
    assert "63038" in res_send.json()["detail"]

    res_verify = client.post(
        "/api/auth/verify-otp",
        json={"phone": "7483159830", "otp": auth_router._DEMO_CODE_PRIMARY, "demo_fallback": True},
    )
    assert res_verify.status_code == 200, res_verify.text
    assert res_verify.json()["access_token"]
    assert res_verify.json()["token_type"] == "bearer"


def test_gemini_client_handles_vertex_express_and_ai_studio_keys(monkeypatch):
    """AI Studio keys use the Developer API unless Vertex Express is explicitly selected."""
    from types import SimpleNamespace
    from backend.services.gemini_client import build_genai_client, get_gemini_mode_info

    calls = []

    class _FakeGenai:
        @staticmethod
        def Client(**kwargs):
            calls.append(kwargs)
            return SimpleNamespace(**kwargs)

    monkeypatch.delenv("GOOGLE_GENAI_USE_VERTEXAI", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "AQ.FakeVertexExpressToken12345678901234567890123456")
    assert get_gemini_mode_info() == {"gemini_configured": True, "gemini_mode": "ai_studio"}
    build_genai_client(genai_mod=_FakeGenai)
    assert calls[-1]["vertexai"] is False

    monkeypatch.setenv("GOOGLE_GENAI_USE_VERTEXAI", "true")
    info_vx = get_gemini_mode_info()
    assert info_vx == {"gemini_configured": True, "gemini_mode": "vertex_express"}
    c1 = build_genai_client(genai_mod=_FakeGenai)
    assert c1.vertexai is True

    monkeypatch.delenv("GOOGLE_GENAI_USE_VERTEXAI", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyFakeAiStudioKey12345678901234567")
    info_std = get_gemini_mode_info()
    assert info_std == {"gemini_configured": True, "gemini_mode": "ai_studio"}
    c2 = build_genai_client(genai_mod=_FakeGenai)
    assert calls[-1]["vertexai"] is False


def test_ai_status_endpoint_reports_non_secret_probe(isolated_client, monkeypatch):
    """GET /api/ai/status must redact keys if Gemini fails and never crash."""
    import backend.routers.ai as ai_router
    from types import SimpleNamespace

    client = isolated_client["client"]
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyFakeAiStudioKey12345678901234567")

    class _FailModel:
        def generate_content(self, _):
            raise RuntimeError("400 API key expired for AIzaSyFakeAiStudioKey12345678901234567")

    monkeypatch.setattr(ai_router, "_get_gemini_model", lambda: _FailModel())
    res_fail = client.get("/api/ai/status")
    assert res_fail.status_code == 200
    body_fail = res_fail.json()
    assert body_fail["probe_ok"] is False
    assert "AIzaSyFake" not in body_fail["probe_error"]
    assert "[REDACTED_KEY]" in body_fail["probe_error"]

    class _OkModel:
        def generate_content(self, _):
            return SimpleNamespace(text="OK")

    monkeypatch.setattr(ai_router, "_get_gemini_model", lambda: _OkModel())
    res_ok = client.get("/api/ai/status")
    assert res_ok.status_code == 200
    assert res_ok.json()["probe_ok"] is True


def _make_test_wav(freq_hz: float, duration_sec: float = 1.0, amplitude: float = 0.25, sample_rate: int = 16000) -> bytes:
    """Create a 16-bit mono PCM WAV buffer in memory for acoustic scanner tests."""
    import wave
    import numpy as np

    t = np.linspace(0.0, duration_sec, int(sample_rate * duration_sec), endpoint=False, dtype=np.float32)
    signal = amplitude * np.sin(2.0 * np.pi * freq_hz * t) if amplitude > 0 else np.zeros_like(t)
    pcm = np.clip(signal * 32767.0, -32768, 32767).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())
    return buf.getvalue()


def test_bioacoustic_endpoints_dsp_and_validation(isolated_client, monkeypatch):
    """Verify both /api/ai/analyze-audio and /analyze-audio handle silence, stridulation, speech, and invalid files."""
    import backend.services.bioacoustic as bioacoustic_svc

    client = isolated_client["client"]
    monkeypatch.setattr(bioacoustic_svc, "get_gemini_api_key", lambda: "")

    # 1. Near-silent clip -> honest negative without hallucination
    silent_wav = _make_test_wav(0.0, duration_sec=0.8, amplitude=0.0)
    res_silent = client.post(
        "/api/ai/analyze-audio",
        files={"file": ("silent.wav", silent_wav, "audio/wav")},
    )
    assert res_silent.status_code == 200, res_silent.text
    body_silent = res_silent.json()
    assert body_silent["pest_detected"] is False
    assert body_silent["pest_type"] == "None"
    assert body_silent["heuristic"] is True

    # 2. Low-frequency hum / voice fundamental (220 Hz) -> negative ambient classification
    low_wav = _make_test_wav(220.0, duration_sec=1.0, amplitude=0.25)
    res_low = client.post(
        "/analyze-audio",
        files={"file": ("voice_hum.wav", low_wav, "audio/wav")},
    )
    assert res_low.status_code == 200, res_low.text
    assert res_low.json()["pest_detected"] is False

    # 3. 3.5 kHz insect stridulation band -> Locust / Cricket detected on both routes
    insect_wav = _make_test_wav(3500.0, duration_sec=1.0, amplitude=0.25)
    res_pest = client.post(
        "/api/ai/analyze-audio",
        files={"file": ("insect.wav", insect_wav, "audio/wav")},
    )
    assert res_pest.status_code == 200, res_pest.text
    body_pest = res_pest.json()
    assert body_pest["pest_detected"] is True
    assert body_pest["pest_type"] == "Locust / Cricket"
    assert body_pest["spectral_metrics"]["dominant_frequency_hz"] >= 3400
    assert body_pest["recommended_action"]

    res_root = client.post(
        "/analyze-audio",
        files={"file": ("insect.wav", insect_wav, "audio/wav")},
    )
    assert res_root.status_code == 200, res_root.text
    assert res_root.json()["pest_type"] == "Locust / Cricket"

    # 4. Non-audio upload rejected cleanly with HTTP 400
    res_bad = client.post(
        "/api/ai/analyze-audio",
        files={"file": ("notes.txt", b"hello world", "text/plain")},
    )
    assert res_bad.status_code == 400


def test_bioacoustic_gemini_multimodal_path(isolated_client, monkeypatch):
    """When Gemini returns structured JSON for non-silent audio, endpoint preserves Gemini classification + DSP metrics."""
    import backend.services.bioacoustic as bioacoustic_svc

    client = isolated_client["client"]

    class _FakeModels:
        def generate_content(self, model, contents):
            class _Resp:
                text = (
                    '{"pest_detected": true, "confidence": 0.87, "pest_type": "Cicada / Leafhopper", '
                    '"summary": "High-pitched rhythmic insect stridulation around 5.2 kHz.", '
                    '"recommended_action": "Install yellow sticky traps and apply neem oil 3 mL/L."}'
                )

            return _Resp()

    class _FakeClient:
        models = _FakeModels()

    monkeypatch.setattr(bioacoustic_svc, "get_gemini_api_key", lambda: "AIzaFakeKeyForUnitTest")
    monkeypatch.setattr(bioacoustic_svc, "build_genai_client", lambda api_key, genai_mod: _FakeClient())

    cicada_wav = _make_test_wav(5200.0, duration_sec=0.8, amplitude=0.25)
    res = client.post(
        "/api/ai/analyze-audio",
        files={"file": ("cicada.wav", cicada_wav, "audio/wav")},
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["pest_detected"] is True
    assert data["pest_type"] == "Cicada / Leafhopper"
    assert data["confidence"] == 0.87
    assert data["heuristic"] is False
    assert data["analysis_method"] == "Gemini Bioacoustic AI"
    assert data["spectral_metrics"]["dominant_frequency_hz"] >= 5000


def test_traceability_public_certificate_shows_complete_sections(isolated_client):
    """Minting a harvest token produces complete public JSON verify and HTML certificate pages."""
    client = isolated_client["client"]
    farmer_headers = isolated_client["farmer_headers"]
    plot_a_id = isolated_client["plot_a_id"]

    mint_res = client.post(
        "/api/trace/mint",
        headers=farmer_headers,
        json={
            "plot_id": plot_a_id,
            "crop_type": "Paddy",
            "variety": "Sona Masuri",
            "harvest_date": "2026-12-20",
            "yield_kg": 1800,
            "area_harvested_acres": 2.0,
            "chemical_inputs": [
                {"name": "Neem Cake", "quantity": "25", "unit": "kg/ha", "applied_date": "2026-11-10"}
            ],
            "geo_lat": 13.005,
            "geo_lng": 77.505,
        },
    )
    assert mint_res.status_code == 200, mint_res.text
    token_id = mint_res.json()["token_id"]

    verify_res = client.get(f"/api/trace/verify/{token_id}")
    assert verify_res.status_code == 200
    assert verify_res.json()["hash_payload"]
    assert verify_res.json()["crop_type"] == "Paddy"

    cert_res = client.get(f"/api/trace/certificate/{token_id}")
    assert cert_res.status_code == 200
    assert "text/html" in cert_res.headers.get("content-type", "")
    html_body = cert_res.text
    for expected in (
        token_id,
        "SHA-256 HASH INTEGRITY VERIFIED",
        "Sona Masuri",
        "Neem Cake",
        "East Paddy Block",
        "Supply Chain Custody Chain",
        "Cryptographic Audit Proof",
    ):
        assert expected in html_body, f"Missing '{expected}' in public certificate HTML"

    assert client.get("/api/trace/certificate/KD-HTK-NONEXISTENT").status_code == 404
