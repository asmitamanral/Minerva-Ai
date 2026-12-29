"""Automated tests covering MinervaAI v1.0 MVP acceptance criteria."""

from __future__ import annotations

import io
import sys
import time
from collections import deque
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend import main as main_module
from backend.config import ALLOW_SIMULATED_PREVIEW, MAX_FILE_SIZE_BYTES
from backend.detector import SmaugImageDetectorAdapter
from backend.main import app

client = TestClient(app)


def _make_image_bytes(fmt: str = "PNG", size: tuple[int, int] = (128, 128), color=(60, 120, 180)) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", size, color=color)
    img.save(buf, format=fmt)
    return buf.getvalue()


def test_health_endpoint_and_security_headers():
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("X-Frame-Options") == "DENY"
    assert res.headers.get("Referrer-Policy") == "no-referrer"
    csp = res.headers.get("Content-Security-Policy", "")
    assert "default-src 'self'" in csp
    assert "img-src 'self' blob:" in csp
    assert "frame-ancestors 'none'" in csp
    assert res.headers.get("Permissions-Policy") == "camera=(), microphone=(), geolocation=()"

    body = res.json()
    assert body["status"] == "ok"
    assert body["app"] == "MinervaAI"
    assert body["privacy"]["in_memory_only"] is True
    assert body["limits"]["max_file_size_bytes"] == MAX_FILE_SIZE_BYTES
    assert set(body["limits"]["allowed_formats"]) == {"JPEG", "PNG", "WEBP"}
    assert "state" in body["detector"]


def test_simulated_preview_disabled_by_default_in_production():
    assert ALLOW_SIMULATED_PREVIEW is False
    img_bytes = _make_image_bytes("PNG")
    res = client.post(
        "/api/v1/detect/image?preview_simulated=true",
        files={"file": ("sample.png", img_bytes, "image/png")},
    )
    # Without explicit dev opt-in, must NEVER return a simulated preview result.
    if res.status_code == 503:
        assert res.json()["error"]["code"] == "MODEL_UNAVAILABLE"
    else:
        assert res.status_code == 200
        assert res.json()["is_simulated"] is False


def test_rate_limiter_evicts_stale_entries():
    main_module._request_log.clear()
    main_module._last_eviction = 0.0
    old_ts = time.monotonic() - 9999
    main_module._request_log["203.0.113.10"] = deque([old_ts])
    main_module._evict_stale_rate_limit_entries(time.monotonic())
    assert "203.0.113.10" not in main_module._request_log


def test_smaug_adapter_blocks_unpinned_remote_model_by_default(monkeypatch):
    adapter = SmaugImageDetectorAdapter(revision=None, allow_unpinned=False)
    monkeypatch.setattr(adapter, "_missing_dependencies", lambda: [])
    status = adapter.status()
    assert status["state"] == "revision_not_pinned"
    assert status["ready"] is False


def test_frontend_serves_index():
    res = client.get("/")
    assert res.status_code == 200
    assert "Minerva" in res.text
    assert "Protecting identity in an" in res.text
    assert "AI-generated" in res.text


def test_real_mode_returns_honest_503_when_ml_deps_missing():
    img_bytes = _make_image_bytes("PNG")
    res = client.post(
        "/api/v1/detect/image",
        files={"file": ("sample.png", img_bytes, "image/png")},
    )
    # In environments without torch/transformers/huggingface_hub, must return 503 honestly.
    assert res.status_code in {200, 503}
    if res.status_code == 503:
        err = res.json()["error"]
        assert err["code"] == "MODEL_UNAVAILABLE"


def test_valid_jpeg_png_webp_in_simulated_preview_mode(monkeypatch):
    monkeypatch.setattr(main_module, "ALLOW_SIMULATED_PREVIEW", True)
    for fmt, mime, ext in [
        ("JPEG", "image/jpeg", "jpg"),
        ("PNG", "image/png", "png"),
        ("WEBP", "image/webp", "webp"),
    ]:
        data = _make_image_bytes(fmt, size=(96, 96))
        res = client.post(
            "/api/v1/detect/image?preview_simulated=true",
            files={"file": (f"test.{ext}", data, mime)},
        )
        assert res.status_code == 200, f"Failed for {fmt}: {res.text}"
        body = res.json()
        assert body["status"] == "completed"
        assert body["report_id"].startswith("MNV-")
        assert body["is_simulated"] is True
        assert 0.0 <= body["score"] <= 1.0
        assert "SIMULATED" in body["prediction_label"]
        assert body["image_info"]["format"] == fmt
        assert body["image_info"]["retained_on_server"] is False
        assert len(body["limitations"]) >= 4
        assert len(body["next_steps"]) >= 2
        assert "does not prove" in body["limitations"][1].lower() or "not prove" in " ".join(body["limitations"]).lower()


def test_rejects_empty_file():
    res = client.post(
        "/api/v1/detect/image?preview_simulated=true",
        files={"file": ("empty.png", b"", "image/png")},
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "EMPTY_FILE"


def test_rejects_spoofed_extension():
    res = client.post(
        "/api/v1/detect/image?preview_simulated=true",
        files={"file": ("fake.jpg", b"not actually an image file at all", "image/jpeg")},
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_IMAGE"


def test_rejects_unsupported_format_gif():
    gif_bytes = _make_image_bytes("GIF", size=(64, 64))
    res = client.post(
        "/api/v1/detect/image?preview_simulated=true",
        files={"file": ("anim.gif", gif_bytes, "image/gif")},
    )
    assert res.status_code == 415
    assert res.json()["error"]["code"] == "UNSUPPORTED_FORMAT"


def test_rejects_oversized_file():
    oversized = b"x" * (MAX_FILE_SIZE_BYTES + 10)
    res = client.post(
        "/api/v1/detect/image?preview_simulated=true",
        files={"file": ("huge.png", oversized, "image/png")},
    )
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "FILE_TOO_LARGE"


def test_rejects_too_small_image():
    tiny = _make_image_bytes("PNG", size=(8, 8))
    res = client.post(
        "/api/v1/detect/image?preview_simulated=true",
        files={"file": ("tiny.png", tiny, "image/png")},
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "IMAGE_TOO_SMALL"


def test_sanitizes_path_traversal_filename(monkeypatch):
    monkeypatch.setattr(main_module, "ALLOW_SIMULATED_PREVIEW", True)
    data = _make_image_bytes("PNG", size=(64, 64))
    res = client.post(
        "/api/v1/detect/image?preview_simulated=true",
        files={"file": ("../../etc/passwd.png", data, "image/png")},
    )
    assert res.status_code == 200
    filename = res.json()["image_info"]["filename"]
    assert "/" not in filename
    assert "\\" not in filename
    assert filename == "passwd.png"


def test_forensics_inspect_hash_and_software_hint():
    import hashlib
    from PIL.PngImagePlugin import PngInfo

    meta = PngInfo()
    meta.add_text("Software", "Adobe Photoshop Test Build")
    buf = io.BytesIO()
    img = Image.new("RGB", (64, 64), color=(10, 180, 220))
    img.save(buf, format="PNG", pnginfo=meta)
    raw = buf.getvalue()

    res = client.post(
        "/api/v1/forensics/inspect",
        files={"file": ("sample.png", raw, "image/png")},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["hashes"]["sha256"] == hashlib.sha256(raw).hexdigest()
    assert "photoshop" in body["software_hints"]
    assert body["privacy"]["retained_on_server"] is False


def test_forensics_ela_returns_real_heatmap():
    data = _make_image_bytes("JPEG", size=(96, 96), color=(180, 40, 120))
    res = client.post(
        "/api/v1/forensics/ela?quality=85",
        files={"file": ("photo.jpg", data, "image/jpeg")},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "completed"
    assert body["original_data_uri"].startswith("data:image/png;base64,")
    assert body["ela_data_uri"].startswith("data:image/png;base64,")
    assert body["quality"] == 85
    assert "mean_diff" in body["stats"]


def test_forensics_scrub_strips_png_text_metadata():
    from PIL.PngImagePlugin import PngInfo

    meta = PngInfo()
    meta.add_text("Author", "Sensitive User Name")
    meta.add_text("Software", "Secret Camera App")
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color=(30, 60, 90)).save(buf, format="PNG", pnginfo=meta)
    raw = buf.getvalue()

    res = client.post(
        "/api/v1/forensics/scrub",
        files={"file": ("private.png", raw, "image/png")},
    )
    assert res.status_code == 200
    assert res.headers.get("X-Minerva-Scrubbed") == "true"
    with Image.open(io.BytesIO(res.content)) as clean_img:
        assert "Author" not in clean_img.info
        assert "Software" not in clean_img.info


def test_financial_message_bank_example_flags_signals_honestly():
    res = client.post(
        "/api/v1/financial/analyze-message",
        json={
            "text": "Your bank account requires immediate verification. Contact our support team to avoid account restrictions.",
            "claimed_sender": "+1-555-0199",
            "context": "bank",
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "completed"
    assert body["privacy"]["outbound_request_made"] is False
    assert body["privacy"]["retained_on_server"] is False
    assert body["score"] >= 50
    signals = " ".join(i["signal"] for i in body["indicators"]).lower()
    assert "urgent" in signals
    assert "verification" in signals or "restriction" in signals
    assert "not prove" in " ".join(body["limitations"]).lower()


def test_financial_message_urgent_only_not_labeled_fraud():
    res = client.post(
        "/api/v1/financial/analyze-message",
        json={"text": "Please reply ASAP so we can confirm tomorrow's lunch meeting.", "context": "general"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["risk_level"] != "elevated_indicators"


def test_financial_url_static_inspection():
    bad = client.post(
        "/api/v1/financial/analyze-url",
        json={"url": "http://secure-paypal-kyc.xyz/login?verify=1"},
    )
    assert bad.status_code == 200
    b = bad.json()
    assert b["privacy"]["outbound_request_made"] is False
    assert b["score"] >= 55
    assert b["assessment_label"] == "Potentially suspicious"

    clean = client.post(
        "/api/v1/financial/analyze-url",
        json={"url": "https://www.ftc.gov/scams"},
    )
    assert clean.status_code == 200
    assert clean.json()["score"] < 25


def test_email_header_analyzer_flags_spf_fail_and_reply_mismatch():
    raw_headers = (
        "From: Security Desk <alerts@mybank.com>\n"
        "Reply-To: Support <verify@evil-domain.xyz>\n"
        "Return-Path: <bounce@other.tk>\n"
        "Subject: Urgent Account Verification\n"
        "Authentication-Results: mx.example.com; spf=fail; dkim=fail; dmarc=fail\n"
        "Received: from mail.evil-domain.xyz (203.0.113.55) by mx.example.com; Mon, 29 Dec 2026 12:00:00 +0000\n"
    )
    res = client.post("/api/v1/financial/analyze-headers", json={"headers": raw_headers})
    assert res.status_code == 200
    body = res.json()
    assert body["auth"]["spf"] == "fail"
    assert body["auth"]["dkim"] == "fail"
    assert body["auth"]["dmarc"] == "fail"
    assert body["score"] >= 50
    assert body["hop_count"] == 1
    assert body["privacy"]["outbound_request_made"] is False


def test_evidence_pdf_export_returns_valid_pdf():
    res = client.post(
        "/api/v1/evidence/export-pdf",
        json={
            "id": "INC-TEST01",
            "title": "Fake Bank SMS Evidence",
            "category": "Financial Scam / Phishing",
            "status": "Open",
            "notes": "Received suspicious verification text with phishing URL.",
            "hashes": {"sha256": "abc123def456"},
        },
    )
    assert res.status_code == 200
    assert res.headers.get("content-type", "").startswith("application/pdf")
    assert res.content.startswith(b"%PDF")


def test_auth_register_login_me_logout_flow(tmp_path, monkeypatch):
    from backend import auth as auth_module

    monkeypatch.setattr(auth_module, "DATA_DIR", tmp_path)
    monkeypatch.setattr(auth_module, "DB_PATH", tmp_path / "test_auth.db")
    auth_module.init_auth_db()

    # Initially unauthenticated
    me0 = client.get("/api/v1/auth/me")
    assert me0.status_code == 200
    assert me0.json()["authenticated"] is False

    # Register
    reg = client.post(
        "/api/v1/auth/register",
        json={"email": "alice@example.com", "password": "strongpassword123", "display_name": "Alice"},
    )
    assert reg.status_code == 201
    assert reg.json()["authenticated"] is True
    assert reg.json()["user"]["email"] == "alice@example.com"
    assert "minerva_session" in reg.cookies

    # Duplicate register rejected
    dup = client.post(
        "/api/v1/auth/register",
        json={"email": "alice@example.com", "password": "strongpassword123", "display_name": "Alice"},
    )
    assert dup.status_code == 409

    # Authenticated /me
    me1 = client.get("/api/v1/auth/me")
    assert me1.json()["authenticated"] is True
    assert me1.json()["user"]["display_name"] == "Alice"

    # Logout clears session
    out = client.post("/api/v1/auth/logout")
    assert out.status_code == 200
    assert out.json()["authenticated"] is False

    # Wrong password rejected
    bad = client.post("/api/v1/auth/login", json={"email": "alice@example.com", "password": "wrongpassword"})
    assert bad.status_code == 401

    # Valid login succeeds
    ok = client.post("/api/v1/auth/login", json={"email": "alice@example.com", "password": "strongpassword123"})
    assert ok.status_code == 200
    assert ok.json()["authenticated"] is True
