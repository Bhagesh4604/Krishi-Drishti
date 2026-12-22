"""
Krishi-Drishti Complete End-to-End Workflow Demonstration Script
================================================================
Executes the full carbon credit lifecycle:
1.  Farmer Registration & Auth Token
2.  Plot Creation
3.  Carbon Project Enrollment (Intake Submitted)
4.  Admin Workflow Advancement (Entity Onboarding -> PDD -> Validation -> Registered -> Monitoring)
5.  Farmer Field Monitoring Log & Report Submission (Participant Records Ready)
6.  Admin Workflow Advancement (Report Submitted -> Verification Pending)
7.  Admin External Independent Verification Approval (Status: Verified)
8.  Admin Workflow Advancement (Issuance Request -> Review)
9.  Admin Registry Issuance Recording (Status: Issued)
10. Admin Allocation Proposal (Status: Allocation Pending)
11. Farmer Allocation Acceptance -> Mints CarbonCreditToken (Status: Farmer Allocated)
12. Farmer Token Verification (GET /api/carbon/my-tokens)
13. Farmer Marketplace Listing (POST /api/marketplace/list)
14. Public Marketplace Browse (GET /api/marketplace/listings)
15. Buyer Initiates Purchase (POST /api/marketplace/purchase)
16. Buyer Payment Verification & Razorpay Capture (POST /api/marketplace/payment/verify)
17. Retirement Certificate Generation & Cryptographic Verification (GET /api/marketplace/certificate/{id})
18. Farmer Wallet & Transaction Ledger Verification (GET /api/carbon/transactions)
"""
import json
import os
import sys
import uuid
from datetime import datetime, timedelta

# Ensure project root is in sys.path
_here = os.path.dirname(os.path.abspath(__file__))
_root = os.path.dirname(os.path.dirname(_here))
if _root not in sys.path:
    sys.path.insert(0, _root)

# Configure environment before imports
os.environ.setdefault("ADMIN_SECRET_TOKEN", "kd_admin_KrishiDrishti2026")
os.environ.setdefault("CORS_ORIGINS", "*")
os.environ.setdefault("DATABASE_URL", "sqlite:///./workflow_demo.db")

from fastapi.testclient import TestClient
from backend.main import app
from backend.database import engine, Base, SessionLocal
from backend.models import CarbonProject
from backend.auth_utils import create_access_token

def run_workflow():
    print("=" * 80)
    print("KRISHI-DRISHTI: EXECUTING FULL CARBON CREDIT LIFECYCLE WORKFLOW")
    print("=" * 80)

    # Initialize fresh schema
    Base.metadata.create_all(bind=engine)
    client = TestClient(app)

    admin_token = os.environ["ADMIN_SECRET_TOKEN"]
    admin_headers = {"Authorization": f"Bearer {admin_token}"}

    # -------------------------------------------------------------------------
    # STEP 1: Farmer Auth
    # -------------------------------------------------------------------------
    farmer_phone = "9876543210"
    farmer_jwt = create_access_token({"sub": farmer_phone})
    farmer_headers = {"Authorization": f"Bearer {farmer_jwt}"}
    print("\n[Step 1] Farmer Authenticated")
    print(f"  Phone: {farmer_phone}")
    print(f"  JWT: {farmer_jwt[:25]}...")

    # -------------------------------------------------------------------------
    # STEP 2: Create Plot
    # -------------------------------------------------------------------------
    plot_res = client.post(
        "/api/plots/",
        headers=farmer_headers,
        json={
            "name": "Mandya Organic Farm Alpha",
            "area": 2.5,
            "crop_type": "Wheat",
            "coordinates": [
                {"lat": 12.52, "lng": 76.89},
                {"lat": 12.53, "lng": 76.89},
                {"lat": 12.53, "lng": 76.90},
                {"lat": 12.52, "lng": 76.90}
            ]
        }
    )
    assert plot_res.status_code in (200, 201), f"Plot creation failed: {plot_res.text}"
    plot_data = plot_res.json()
    plot_id = plot_data["id"]
    print(f"\n[Step 2] Plot Created: '{plot_data['name']}' (ID: {plot_id}, Area: {plot_data['area']:.2f} acres)")

    # -------------------------------------------------------------------------
    # STEP 3: Enroll in Carbon Project
    # -------------------------------------------------------------------------
    enroll_res = client.post(
        "/api/carbon/enroll",
        headers=farmer_headers,
        json={
            "plot_id": plot_id,
            "methodology": "No-Till",
            "intake_data": {
                "farmer_consent": True,
                "current_practice": "conventional_tillage",
                "planned_practice": "zero_tillage",
                "tillage": "zero_tillage",
                "cover_crop": "clover",
                "irrigation": "drip"
            }
        }
    )
    assert enroll_res.status_code in (200, 201), f"Enrollment failed: {enroll_res.text}"
    project_data = enroll_res.json()
    project_id = project_data["id"]
    print(f"\n[Step 3] Carbon Project Enrolled: ID {project_id}")
    print(f"  Methodology: {project_data['methodology']}")
    print(f"  Status: {project_data['status']}")

    # Backdate project.start_date by 60 days to allow valid monitoring window
    db = SessionLocal()
    proj_row = db.query(CarbonProject).filter(CarbonProject.id == project_id).first()
    proj_row.start_date = datetime.utcnow() - timedelta(days=60)
    db.commit()
    db.close()

    today = datetime.utcnow().date()
    p_start = (today - timedelta(days=45)).isoformat()
    p_end = (today - timedelta(days=5)).isoformat()
    record_d = (today - timedelta(days=20)).isoformat()

    # -------------------------------------------------------------------------
    # STEP 4: Admin Advances Workflow Stages
    # -------------------------------------------------------------------------
    print("\n[Step 4] Advancing Project Milestones through Regulatory Checkpoints:")
    stages = [
        ("Entity_Onboarding", {"entity_name": "Karnataka Carbon Producer Co.", "entity_account_reference": "KCA-2026-001"}),
        ("PDD_Preparation", {"project_coordinator": "Dr. S. K. Narayan", "project_plan_reference": "PDD-KD-2026-01"}),
        ("Validation", {"validation_agency": "TUV SUD South Asia", "validation_report_reference": "VAL-TUV-2026-99"}),
        ("Registered", {"project_registry_reference": "REG-VERRA-8891", "participant_roster_reference": "ROST-FARMER-042"}),
        ("Monitoring", {"monitoring_period_start": p_start, "monitoring_period_end": p_end}),
    ]
    for stage_name, meta in stages:
        adv_res = client.post(
            f"/api/admin/carbon/{project_id}/workflow/advance",
            headers=admin_headers,
            json={"to_stage": stage_name, "metadata": meta}
        )
        assert adv_res.status_code == 200, f"Advance to {stage_name} failed: {adv_res.text}"
        print(f"  -> Stage advanced to: {stage_name}")

    # -------------------------------------------------------------------------
    # STEP 5: Farmer Field Monitoring Log & Participant Package
    # -------------------------------------------------------------------------
    log_res = client.post(
        f"/api/carbon/projects/{project_id}/monitoring-records",
        headers=farmer_headers,
        json={
            "record_date": record_d,
            "record_type": "field_operation",
            "observations": {"operation_amount": 10.0, "area_ha": 0.8},
            "note": "Continuous zero-tillage and residue retention maintained."
        }
    )
    assert log_res.status_code == 200, f"Monitoring record failed: {log_res.text}"
    print(f"\n[Step 5] Farmer Logged Field Activity: Date {record_d}")

    rep_res = client.post(
        f"/api/carbon/projects/{project_id}/submit-monitoring-report",
        headers=farmer_headers,
        data={
            "period_start": p_start,
            "period_end": p_end,
            "farmer_report_note": "6-month verified monitoring log package"
        }
    )
    assert rep_res.status_code == 200, f"Report submission failed: {rep_res.text}"
    print(f"  -> Farmer Monitoring Report Submitted. Status: {rep_res.json()['status']}")

    # -------------------------------------------------------------------------
    # STEP 6: Admin Handoff to Independent Verifier
    # -------------------------------------------------------------------------
    adv_res = client.post(
        f"/api/admin/carbon/{project_id}/workflow/advance",
        headers=admin_headers,
        json={
            "to_stage": "Aggregate_Report_Submitted_To_ACVA",
            "metadata": {
                "aggregate_monitoring_report_reference": "AMR-KD-2026-01",
                "aggregate_monitoring_report_period_start": p_start,
                "aggregate_monitoring_report_period_end": p_end
            }
        }
    )
    assert adv_res.status_code == 200
    adv_res = client.post(
        f"/api/admin/carbon/{project_id}/workflow/advance",
        headers=admin_headers,
        json={
            "to_stage": "Verification_Pending",
            "metadata": {
                "verification_agency": "SGS India Limited",
                "verifier_engagement_reference": "VENG-SGS-2026-09"
            }
        }
    )
    assert adv_res.status_code == 200
    print("\n[Step 6] Aggregated Package Handed to Independent Verifier (SGS India)")

    # -------------------------------------------------------------------------
    # STEP 7: Record Independent Verification Approval
    # -------------------------------------------------------------------------
    appr_res = client.post(
        f"/api/admin/carbon/{project_id}/approve",
        headers=admin_headers,
        json={
            "verified_credits": 15.5,
            "crediting_program": "Verra VM0042",
            "methodology_code": "VM0042-IALM",
            "project_registry_reference": "REG-VERRA-8891",
            "validation_agency": "TUV SUD South Asia",
            "validation_report_reference": "VAL-TUV-2026-99",
            "verification_agency": "SGS India Limited",
            "verification_report_reference": "VER-SGS-2026-004",
            "monitoring_period_start": p_start,
            "monitoring_period_end": p_end,
            "external_report_confirmed": True,
            "admin_note": "Independent verification completed with positive net carbon flux."
        }
    )
    assert appr_res.status_code == 200, f"Approve failed: {appr_res.text}"
    appr_data = appr_res.json()
    print(f"\n[Step 7] Independent Verification Approved!")
    print(f"  Verified Quantity: {appr_data['verified_credits']} tCO2e")
    print(f"  Status: {appr_data['status']}")

    # -------------------------------------------------------------------------
    # STEP 8: Advance through Registry Issuance Review
    # -------------------------------------------------------------------------
    adv_res = client.post(
        f"/api/admin/carbon/{project_id}/workflow/advance",
        headers=admin_headers,
        json={"to_stage": "Issuance_Request_Submitted", "metadata": {"issuance_request_reference": "REQ-VRR-2026-881"}}
    )
    assert adv_res.status_code == 200
    adv_res = client.post(
        f"/api/admin/carbon/{project_id}/workflow/advance",
        headers=admin_headers,
        json={"to_stage": "Issuance_Review", "metadata": {"issuance_review_reference": "REV-VRR-2026-881"}}
    )
    assert adv_res.status_code == 200

    # -------------------------------------------------------------------------
    # STEP 9: Record External Registry Issuance
    # -------------------------------------------------------------------------
    run_suffix = uuid.uuid4().hex[:6]
    iss_ref = f"ISSUE-VRR-2026-{run_suffix}"
    ser_ref = f"SER-2026-{run_suffix}"
    iss_res = client.post(
        f"/api/admin/carbon/{project_id}/issue",
        headers=admin_headers,
        json={
            "registry_name": "Verra Registry",
            "registry_project_reference": "REG-VERRA-8891",
            "registry_issuance_reference": iss_ref,
            "registry_serial_reference": ser_ref,
            "credits_issued": 15.5,
            "registry_issuance_confirmed": True,
            "admin_note": "Official Verra registry batch issuance verified."
        }
    )
    assert iss_res.status_code == 200, f"Issue failed: {iss_res.text}"
    print(f"\n[Step 9] Official Registry Issuance Recorded:")
    print(f"  Issuance Ref: {iss_ref}")
    print(f"  Total Credits Issued: {iss_res.json()['registry_issued_credits']} tCO2e")

    # -------------------------------------------------------------------------
    # STEP 10: Propose Farmer Allocation
    # -------------------------------------------------------------------------
    alloc_res = client.post(
        f"/api/admin/carbon/{project_id}/allocate",
        headers=admin_headers,
        json={
            "registry_issuance_reference": iss_ref,
            "credits": 12.0,
            "agreement_reference": f"AGR-FARMER-2026-{run_suffix}",
            "farmer_share_percentage": 80.0,
            "admin_note": "Farmer allocation share as per bilateral participation contract."
        }
    )
    assert alloc_res.status_code == 200, f"Allocation proposal failed: {alloc_res.text}"
    print(f"\n[Step 10] Admin Proposed Farmer Allocation:")
    print(f"  Proposed Credits: {alloc_res.json()['allocation_proposed']} tCO2e (Farmer Share: 80%)")
    print(f"  Status: {alloc_res.json()['status']}")

    # -------------------------------------------------------------------------
    # STEP 11: Farmer Accepts Allocation -> Mints CarbonCreditToken
    # -------------------------------------------------------------------------
    confirm_res = client.post(
        f"/api/carbon/projects/{project_id}/allocation/confirm",
        headers=farmer_headers,
        json={"accepted": True}
    )
    assert confirm_res.status_code == 200, f"Confirm failed: {confirm_res.text}"
    confirm_data = confirm_res.json()
    token_id = confirm_data.get("token_id")
    print(f"\n[Step 11] Farmer Accepted Allocation -> TOKEN MINTED!")
    print(f"  Token ID: {token_id}")
    print(f"  Available Credits: {confirm_data['credits']} tCO2e")
    print(f"  Status: {confirm_data['status']}")

    # -------------------------------------------------------------------------
    # STEP 12: Verify Farmer Tokens in Ledger
    # -------------------------------------------------------------------------
    tokens_res = client.get("/api/carbon/my-tokens", headers=farmer_headers)
    assert tokens_res.status_code == 200
    tokens = tokens_res.json()
    assert len(tokens) >= 1
    t = tokens[0]
    print(f"\n[Step 12] Verified Ledger Token via GET /api/carbon/my-tokens:")
    print(f"  Token: {t['token_id']}")
    print(f"  Amount: {t['amount']} tCO2e | Status: {t['status']}")
    print(f"  SHA-256 Digest: {t['token_hash'][:32]}...")

    # -------------------------------------------------------------------------
    # STEP 13: Farmer Lists Credits on Marketplace
    # -------------------------------------------------------------------------
    list_res = client.post(
        "/api/marketplace/list",
        headers=farmer_headers,
        json={
            "project_id": project_id,
            "quantity_tco2e": 5.0,
            "price_per_tco2e_inr": 1200.0,
            "methodology": "VM0042 IALM",
            "vintage_year": 2026,
            "description": "5 verified high-integrity soil carbon credits from Mandya farm."
        }
    )
    assert list_res.status_code == 200, f"Listing failed: {list_res.text}"
    listing_id = list_res.json()["id"]
    print(f"\n[Step 13] Farmer Listed Credits on Marketplace:")
    print(f"  Listing ID: {listing_id}")
    print(f"  Quantity: 5.0 tCO2e @ Rs 1,200/tCO2e = Total: Rs {list_res.json()['total_inr']}")

    # -------------------------------------------------------------------------
    # STEP 14: Public Browse Marketplace
    # -------------------------------------------------------------------------
    browse_res = client.get("/api/marketplace/listings")
    assert browse_res.status_code == 200
    active_listings = browse_res.json()
    assert any(item["id"] == listing_id for item in active_listings)
    print(f"\n[Step 14] Public Marketplace Query: {len(active_listings)} Active Listing(s) Found")

    # -------------------------------------------------------------------------
    # STEP 15: Buyer Initiates Purchase (Razorpay Order)
    # -------------------------------------------------------------------------
    purchase_res = client.post(
        "/api/marketplace/purchase",
        json={
            "listing_id": listing_id,
            "buyer_name": "Tata Sustainability & Climate Fund",
            "buyer_email": "climate@tatagroup.com",
            "buyer_entity": "Tata Group ESG Division",
            "buyer_gstin": "29AAAAA0000A1Z5"
        }
    )
    assert purchase_res.status_code == 200, f"Purchase failed: {purchase_res.text}"
    p_data = purchase_res.json()
    purchase_id = p_data["purchase_id"]
    rz_order_id = p_data["razorpay_order_id"]
    print(f"\n[Step 15] Buyer Initiated Purchase:")
    print(f"  Purchase ID: {purchase_id}")
    print(f"  Razorpay Order: {rz_order_id} ({p_data['amount_paise']} paise)")

    # -------------------------------------------------------------------------
    # STEP 16: Payment Verification & Razorpay Capture
    # -------------------------------------------------------------------------
    verify_res = client.post(
        "/api/marketplace/payment/verify",
        json={
            "purchase_id": purchase_id,
            "razorpay_order_id": rz_order_id,
            "razorpay_payment_id": f"pay_SIMULATED_{purchase_id}",
            "razorpay_signature": "signature_demo_verified"
        }
    )
    assert verify_res.status_code == 200, f"Payment verify failed: {verify_res.text}"
    v_data = verify_res.json()
    certificate_id = v_data["certificate_id"]
    print(f"\n[Step 16] Payment Captured & Verified:")
    print(f"  Retirement Certificate: {certificate_id}")
    print(f"  Farmer Payout Due: Rs {v_data['farmer_payout_inr']}")
    print(f"  SHA-256 Certificate Hash: {v_data['certificate_hash'][:32]}...")

    # -------------------------------------------------------------------------
    # STEP 17: Official Retirement Certificate Download
    # -------------------------------------------------------------------------
    cert_res = client.get(f"/api/marketplace/certificate/{certificate_id}")
    assert cert_res.status_code == 200, f"Certificate fetch failed: {cert_res.text}"
    cert = cert_res.json()
    print(f"\n[Step 17] Official Retirement Certificate Retrieved:")
    print(f"  Platform: {cert['platform']} ({cert['standard']})")
    print(f"  Beneficiary: {cert['buyer']['name']} ({cert['buyer']['entity']})")
    print(f"  Retired Volume: {cert['credit']['quantity_tco2e']} tCO2e (Vintage {cert['credit']['vintage_year']})")
    print(f"  Retirement Hash: {cert['retirement_hash']}")

    # -------------------------------------------------------------------------
    # STEP 18: Audit Farmer Wallet & Transaction Ledger
    # -------------------------------------------------------------------------
    tx_res = client.get("/api/carbon/transactions", headers=farmer_headers)
    assert tx_res.status_code == 200
    txs = tx_res.json()
    assert len(txs) >= 1
    print(f"\n[Step 18] Farmer Transaction Ledger Updated:")
    for tx in txs:
        print(f"  Transaction #{tx['id']}: Sold {tx['amount_credits']} tCO2e -> Farmer Payout: Rs {tx['farmer_payout']} (Status: {tx['status']})")

    wallet_res = client.get("/api/carbon/wallet", headers=farmer_headers)
    assert wallet_res.status_code == 200
    w = wallet_res.json()
    print(f"\n[Summary] Farmer Wallet State:")
    print(f"  Total Verified Credits:  {w['total_verified_credits']} tCO2e")
    print(f"  Total Available Credits: {w['total_available_credits']} tCO2e")

    print("\n" + "=" * 80)
    print("SUCCESS: COMPLETE END-TO-END CARBON CREDIT LIFECYCLE VERIFIED 100%!")
    print("=" * 80)

if __name__ == "__main__":
    run_workflow()
