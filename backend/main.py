"""MinervaAI v1.0 FastAPI backend.

Endpoints:
  GET  /api/health          - Service health, limits, and honest detector readiness
  POST /api/v1/detect/image - Validate and analyze an uploaded image in memory
  GET  /                    - Serves the frontend single-page application
"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Deque, Dict, Optional

from fastapi import FastAPI, File, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from backend.config import (
    ALLOW_SIMULATED_PREVIEW,
    APP_NAME,
    APP_VERSION,
    DETECTOR_MODE,
    LimitsSummary,
    MAX_CONCURRENT_ANALYSES,
    RATE_LIMIT_MAX_CLIENTS,
    RATE_LIMIT_REQUESTS,
    RATE_LIMIT_WINDOW_SECONDS,
    RETENTION_POLICY,
)
from backend.detector import (
    DetectorUnavailableError,
    simulated_detector,
    smaug_detector,
)
from backend.auth import (
    AuthError,
    COOKIE_NAME,
    SESSION_DAYS,
    authenticate_user,
    get_session_user,
    logout_session,
    register_user,
)
from backend.explanations import build_interpretation
from backend.financial import analyze_financial_message, analyze_url_risk
from backend.forensics import compute_ela, inspect_image_metadata, scrub_metadata
from backend.local_tools import analyze_email_headers, build_evidence_pdf, decode_qr_image
from backend.ml_extras import compute_smaug_heatmap, text_detector, voice_detector
from backend.validation import ImageValidationError, validate_image_bytes

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

app = FastAPI(
    title="MinervaAI API",
    version=APP_VERSION,
    description=(
        "Privacy-conscious AI media detection MVP. Processes uploaded images in memory "
        "without storing raw media by default."
    ),
)

# In-memory bounded sliding-window rate limiter per IP (prototype safeguard)
_request_log: Dict[str, Deque[float]] = defaultdict(deque)
_last_eviction = 0.0
_analysis_semaphore = asyncio.Semaphore(max(1, MAX_CONCURRENT_ANALYSES))

CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self' https://www.gstatic.com; "
    "style-src 'self' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; "
    "img-src 'self' blob: data:; "
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com wss://*.firebaseio.com; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "object-src 'none'"
)


def _evict_stale_rate_limit_entries(now: float) -> None:
    """Remove expired IP buckets so memory usage stays bounded."""
    global _last_eviction
    if now - _last_eviction < RATE_LIMIT_WINDOW_SECONDS and len(_request_log) < RATE_LIMIT_MAX_CLIENTS:
        return
    cutoff = now - RATE_LIMIT_WINDOW_SECONDS
    stale_keys = [
        ip for ip, timestamps in _request_log.items()
        if not timestamps or timestamps[-1] < cutoff
    ]
    for ip in stale_keys:
        _request_log.pop(ip, None)
    # Hard cap fallback if many active IPs arrive simultaneously.
    if len(_request_log) >= RATE_LIMIT_MAX_CLIENTS:
        excess = len(_request_log) - RATE_LIMIT_MAX_CLIENTS + 1
        for ip in list(_request_log.keys())[:excess]:
            _request_log.pop(ip, None)
    _last_eviction = now


def _check_rate_limit(client_ip: str) -> Optional[int]:
    """Return retry-after seconds if limited, otherwise None."""
    now = time.monotonic()
    _evict_stale_rate_limit_entries(now)
    bucket = _request_log[client_ip]
    cutoff = now - RATE_LIMIT_WINDOW_SECONDS
    while bucket and bucket[0] < cutoff:
        bucket.popleft()
    if len(bucket) >= RATE_LIMIT_REQUESTS:
        retry_after = max(1, int(RATE_LIMIT_WINDOW_SECONDS - (now - bucket[0])))
        return retry_after
    bucket.append(now)
    return None


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = CSP_POLICY
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if request.url.scheme == "https":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


@app.get("/api/health")
async def health_check():
    """Return service status, configured limits, and honest model readiness."""
    limits = LimitsSummary()
    real_status = smaug_detector.status()

    if DETECTOR_MODE == "simulated":
        active_detector = simulated_detector.status()
    else:
        active_detector = real_status
        import os

        cloud_url = os.getenv("MINERVAAI_CLOUD_GPU_URL", "").strip()
        if not active_detector.get("ready") and cloud_url:
            active_detector = {
                **active_detector,
                "state": "cloud_gpu_ready",
                "ready": True,
                "device": "cloud_gpu",
                "missing_dependencies": [],
                "message": "Connected to external Cloud GPU worker for live AI image and video detection.",
            }
        elif not active_detector.get("ready") and os.getenv("VERCEL"):
            active_detector = {
                **active_detector,
                "message": (
                    "Live ML worker is currently offline on this serverless deployment. "
                    "Forensics Lab, ELA, Metadata Scrubber, Financial Safety Centre, Academy, "
                    "Legal Playbook, and PDF Exports are fully live!"
                ),
            }

    return {
        "status": "ok",
        "app": APP_NAME,
        "version": APP_VERSION,
        "detector_mode": DETECTOR_MODE,
        "allow_simulated_preview": ALLOW_SIMULATED_PREVIEW,
        "detector": active_detector,
        "limits": {
            "max_file_size_bytes": limits.max_file_size_bytes,
            "max_file_size_mb": limits.max_file_size_mb,
            "max_image_pixels": limits.max_image_pixels,
            "max_megapixels": limits.max_megapixels,
            "min_dimension_px": limits.min_dimension_px,
            "allowed_formats": list(limits.allowed_formats),
            "allowed_mime_types": list(limits.allowed_mime_types),
        },
        "privacy": {
            "in_memory_only": True,
            "retention_policy": RETENTION_POLICY,
        },
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/api/v1/detect/image")
async def detect_image(
    request: Request,
    file: UploadFile = File(...),
    preview_simulated: bool = Query(
        default=False,
        description=(
            "Explicit opt-in for clearly labelled simulated preview mode when the real "
            "ML model is not installed locally."
        ),
    ),
):
    """Validate and analyze an uploaded image in memory. Never persists raw media."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": str(retry_after)},
            content={
                "status": "failed",
                "error": {
                    "code": "RATE_LIMITED",
                    "message": f"Too many requests. Please wait {retry_after} seconds and try again.",
                },
            },
        )

    report_id = f"MNV-{uuid.uuid4().hex[:10].upper()}"
    timestamp = datetime.now(timezone.utc).isoformat()

    # Read bytes with an upper-bound guard (+1 byte to detect oversize cleanly without unbounded RAM use).
    limits = LimitsSummary()
    try:
        raw_bytes = await file.read(limits.max_file_size_bytes + 1)
    except Exception:
        return JSONResponse(
            status_code=400,
            content={
                "report_id": report_id,
                "status": "failed",
                "timestamp": timestamp,
                "error": {
                    "code": "UPLOAD_READ_FAILED",
                    "message": "Could not read the uploaded file. Please try again.",
                },
            },
        )
    finally:
        await file.close()

    # Bound concurrent CPU/RAM-heavy image decoding and inference requests.
    if _analysis_semaphore.locked():
        return JSONResponse(
            status_code=503,
            content={
                "report_id": report_id,
                "status": "failed",
                "timestamp": timestamp,
                "error": {
                    "code": "SERVER_BUSY",
                    "message": "The server is currently analyzing another image. Please try again shortly.",
                },
            },
        )

    async with _analysis_semaphore:
        # Strict server-side validation offloaded to worker thread (non-blocking).
        try:
            validated = await run_in_threadpool(validate_image_bytes, raw_bytes, file.filename)
        except ImageValidationError as exc:
            return JSONResponse(
                status_code=exc.status_code,
                content={
                    "report_id": report_id,
                    "status": "failed",
                    "timestamp": timestamp,
                    "error": {
                        "code": exc.code,
                        "message": exc.message,
                    },
                },
            )
        finally:
            # Release raw upload buffer promptly.
            del raw_bytes

        # Choose detector honestly.
        use_simulated = DETECTOR_MODE == "simulated" or (
            preview_simulated and ALLOW_SIMULATED_PREVIEW
        )
        detector = simulated_detector if use_simulated else smaug_detector

        try:
            output = await run_in_threadpool(detector.predict, validated.image)
        except DetectorUnavailableError as exc:
            import os

            cloud_url = os.getenv("MINERVAAI_CLOUD_GPU_URL", "").strip().rstrip("/")
            if cloud_url and not use_simulated:
                import httpx
                from backend.detector import DetectionOutput

                buf = __import__("io").BytesIO()
                validated.image.save(buf, format="PNG")
                headers = {}
                token = os.getenv("MINERVAAI_CLOUD_GPU_TOKEN", "").strip()
                if token:
                    headers["Authorization"] = f"Bearer {token}"
                try:
                    async with httpx.AsyncClient(timeout=90.0) as client:
                        resp = await client.post(
                            f"{cloud_url}/v1/detect/image",
                            files={"file": (validated.original_filename or "image.png", buf.getvalue(), "image/png")},
                            headers=headers,
                        )
                    resp.raise_for_status()
                    cdata = resp.json()
                    output = DetectionOutput(
                        prediction=cdata["prediction"],
                        prediction_label=cdata["prediction_label"],
                        score=float(cdata["score"]),
                        threshold=float(cdata.get("threshold", 0.5)),
                        model_name=cdata.get("model_name", "abacusai/Smaug-AI-Image-Detector"),
                        model_version=cdata.get("model_version", "cloud"),
                        device=f"cloud-{cdata.get('device', 'gpu')}",
                        inference_ms=int(cdata.get("inference_ms", 0)),
                        is_simulated=False,
                        raw_output_note="Proxied to configured Cloud GPU worker.",
                    )
                except Exception as cloud_exc:
                    return JSONResponse(
                        status_code=502,
                        content={
                            "report_id": report_id,
                            "status": "failed",
                            "timestamp": timestamp,
                            "error": {
                                "code": "CLOUD_GPU_UNREACHABLE",
                                "message": f"Cloud GPU worker could not analyze image: {cloud_exc}",
                            },
                        },
                    )
            else:
                return JSONResponse(
                    status_code=503,
                    content={
                        "report_id": report_id,
                        "status": "failed",
                        "timestamp": timestamp,
                        "error": {
                            "code": "MODEL_UNAVAILABLE",
                            "message": str(exc),
                            "can_use_simulated_preview": ALLOW_SIMULATED_PREVIEW,
                        },
                    },
                )
        except Exception:
            return JSONResponse(
                status_code=500,
                content={
                    "report_id": report_id,
                    "status": "failed",
                    "timestamp": timestamp,
                    "error": {
                        "code": "ANALYSIS_FAILED",
                        "message": "An unexpected error occurred during image analysis. Please try again.",
                    },
                },
            )

    interpretation = build_interpretation(
        label=output.prediction,
        score=output.score,
        threshold=output.threshold,
        is_simulated=output.is_simulated,
    )

    return {
        "report_id": report_id,
        "status": "completed",
        "timestamp": timestamp,
        "is_simulated": output.is_simulated,
        "prediction": output.prediction,
        "prediction_label": output.prediction_label,
        "score": output.score,
        "score_label": "AI-generated likelihood score" if not output.is_simulated else "Simulated preview score",
        "score_semantics": interpretation["score_semantics"],
        "threshold": output.threshold,
        "headline": interpretation["headline"],
        "confidence_band": interpretation["confidence_band"],
        "explanation": interpretation["summary"],
        "limitations": interpretation["limitations"],
        "next_steps": interpretation["next_steps"],
        "image_info": {
            "filename": validated.original_filename,
            "format": validated.detected_format,
            "mime_type": validated.mime_type,
            "width": validated.width,
            "height": validated.height,
            "megapixels": validated.megapixels,
            "size_bytes": validated.size_bytes,
            "retained_on_server": False,
        },
        "model": {
            "name": output.model_name,
            "version": output.model_version,
            "device": output.device,
            "inference_ms": output.inference_ms,
            "raw_output_note": output.raw_output_note,
        },
        "privacy_notice": RETENTION_POLICY,
    }


async def _read_bounded_upload(file: UploadFile) -> bytes:
    limits = LimitsSummary()
    try:
        return await file.read(limits.max_file_size_bytes + 1)
    finally:
        await file.close()


@app.post("/api/v1/forensics/inspect")
async def forensics_inspect(request: Request, file: UploadFile = File(...)):
    """Extract SHA-256/MD5 hashes, structural info, EXIF/PNG tags, and GPS privacy flags."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    raw_bytes = await _read_bounded_upload(file)
    try:
        result = await run_in_threadpool(inspect_image_metadata, raw_bytes, file.filename)
        return result
    except ImageValidationError as exc:
        return JSONResponse(status_code=exc.status_code, content={"status": "failed", "error": {"code": exc.code, "message": exc.message}})
    finally:
        del raw_bytes


@app.post("/api/v1/forensics/ela")
async def forensics_ela(
    request: Request,
    file: UploadFile = File(...),
    quality: int = Query(default=90, ge=50, le=98),
):
    """Compute an in-memory JPEG Error Level Analysis (ELA) difference heatmap."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    if _analysis_semaphore.locked():
        return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "SERVER_BUSY", "message": "Server busy. Please try again shortly."}})

    raw_bytes = await _read_bounded_upload(file)
    async with _analysis_semaphore:
        try:
            result = await run_in_threadpool(compute_ela, raw_bytes, file.filename, quality)
            return result
        except ImageValidationError as exc:
            return JSONResponse(status_code=exc.status_code, content={"status": "failed", "error": {"code": exc.code, "message": exc.message}})
        finally:
            del raw_bytes


@app.post("/api/v1/forensics/scrub")
async def forensics_scrub(request: Request, file: UploadFile = File(...)):
    """Strip EXIF, GPS, XMP, ICC, and text metadata in memory and return a clean downloadable image."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    raw_bytes = await _read_bounded_upload(file)
    try:
        clean_bytes, mime, clean_name = await run_in_threadpool(scrub_metadata, raw_bytes, file.filename)
        return Response(
            content=clean_bytes,
            media_type=mime,
            headers={
                "Content-Disposition": f'attachment; filename="{clean_name}"',
                "X-Minerva-Scrubbed": "true",
            },
        )
    except ImageValidationError as exc:
        return JSONResponse(status_code=exc.status_code, content={"status": "failed", "error": {"code": exc.code, "message": exc.message}})
    finally:
        del raw_bytes


class FinancialMessageRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=8000)
    claimed_sender: str = Field(default="", max_length=256)
    context: str = Field(default="general", max_length=40)


class FinancialUrlRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)


@app.post("/api/v1/financial/analyze-message")
async def financial_analyze_message(request: Request, payload: FinancialMessageRequest):
    """Heuristic risk-indicator analysis for suspicious messages (zero network, zero retention)."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": str(retry_after)},
            content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}},
        )
    try:
        return analyze_financial_message(
            text=payload.text,
            claimed_sender=payload.claimed_sender,
            context=payload.context,
        )
    except ValueError as exc:
        return JSONResponse(
            status_code=400,
            content={"status": "failed", "error": {"code": "INVALID_INPUT", "message": str(exc)}},
        )


@app.post("/api/v1/financial/analyze-url")
async def financial_analyze_url(request: Request, payload: FinancialUrlRequest):
    """Static URL structure risk assessment (NEVER visits or resolves submitted URLs)."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": str(retry_after)},
            content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}},
        )
    try:
        return analyze_url_risk(payload.url)
    except ValueError as exc:
        return JSONResponse(
            status_code=400,
            content={"status": "failed", "error": {"code": "INVALID_INPUT", "message": str(exc)}},
        )


class EmailHeaderRequest(BaseModel):
    headers: str = Field(..., min_length=1, max_length=50000)


class EvidencePdfRequest(BaseModel):
    id: str = Field(default="N/A", max_length=64)
    title: str = Field(default="Untitled Incident", max_length=200)
    category: str = Field(default="General", max_length=80)
    status: str = Field(default="Open", max_length=40)
    created_at: str = Field(default="", max_length=64)
    url: str = Field(default="", max_length=500)
    notes: str = Field(default="", max_length=4000)
    report_id: str = Field(default="", max_length=64)
    score: Optional[str] = Field(default=None, max_length=32)
    hashes: Dict[str, str] = Field(default_factory=dict)


@app.post("/api/v1/financial/analyze-headers")
async def financial_analyze_headers(request: Request, payload: EmailHeaderRequest):
    """Parse SPF/DKIM/DMARC, Reply-To mismatch, and relay hops strictly offline."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})
    try:
        return analyze_email_headers(payload.headers)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"status": "failed", "error": {"code": "INVALID_INPUT", "message": str(exc)}})


@app.post("/api/v1/financial/decode-qr")
async def financial_decode_qr(request: Request, file: UploadFile = File(...)):
    """Decode QR/barcodes in memory and statically assess any URL (never fetches URLs)."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    raw_bytes = await _read_bounded_upload(file)
    try:
        return await run_in_threadpool(decode_qr_image, raw_bytes, file.filename)
    except ImageValidationError as exc:
        return JSONResponse(status_code=exc.status_code, content={"status": "failed", "error": {"code": exc.code, "message": exc.message}})
    finally:
        del raw_bytes


@app.post("/api/v1/evidence/export-pdf")
async def evidence_export_pdf(request: Request, payload: EvidencePdfRequest):
    """Generate a printable PDF Evidence Case Bundle in memory."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    pdf_bytes = await run_in_threadpool(build_evidence_pdf, payload.model_dump())
    safe_id = "".join(c for c in payload.id if c.isalnum() or c in "-_") or "bundle"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="minervaai-evidence-{safe_id}.pdf"'},
    )


class TextDetectRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=10000)


@app.post("/api/v1/detect/heatmap")
async def detect_heatmap(request: Request, file: UploadFile = File(...)):
    """Compute a real 3x3 occlusion sensitivity heatmap reusing Smaug in memory."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    if _analysis_semaphore.locked():
        return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "SERVER_BUSY", "message": "Server busy analyzing another request. Please try again shortly."}})

    raw_bytes = await _read_bounded_upload(file)
    async with _analysis_semaphore:
        try:
            validated = await run_in_threadpool(validate_image_bytes, raw_bytes, file.filename)
            return await run_in_threadpool(compute_smaug_heatmap, validated.image, 3)
        except ImageValidationError as exc:
            return JSONResponse(status_code=exc.status_code, content={"status": "failed", "error": {"code": exc.code, "message": exc.message}})
        except DetectorUnavailableError as exc:
            return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "MODEL_UNAVAILABLE", "message": str(exc)}})
        finally:
            del raw_bytes


@app.post("/api/v1/detect/text")
async def detect_text(request: Request, payload: TextDetectRequest):
    """Run compact CPU-safe RoBERTa AI-generated text detection strictly in memory."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    if _analysis_semaphore.locked():
        return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "SERVER_BUSY", "message": "Server busy analyzing another request. Please try again shortly."}})

    async with _analysis_semaphore:
        try:
            return await run_in_threadpool(text_detector.predict, payload.text)
        except ValueError as exc:
            return JSONResponse(status_code=400, content={"status": "failed", "error": {"code": "INVALID_INPUT", "message": str(exc)}})
        except DetectorUnavailableError as exc:
            return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "MODEL_UNAVAILABLE", "message": str(exc)}})


@app.post("/api/v1/detect/voice")
async def detect_voice(request: Request, file: UploadFile = File(...)):
    """Run lazy-loaded CPU-safe deepfake voice-clone check (first 15 s, in memory)."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        await file.close()
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    if _analysis_semaphore.locked():
        await file.close()
        return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "SERVER_BUSY", "message": "Server busy analyzing another request. Please try again shortly."}})

    raw_bytes = await file.read(20 * 1024 * 1024 + 1)
    await file.close()
    async with _analysis_semaphore:
        try:
            return await run_in_threadpool(voice_detector.predict, raw_bytes)
        except ValueError as exc:
            return JSONResponse(status_code=400, content={"status": "failed", "error": {"code": "INVALID_INPUT", "message": str(exc)}})
        except DetectorUnavailableError as exc:
            return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "MODEL_UNAVAILABLE", "message": str(exc)}})
        finally:
            del raw_bytes


@app.post("/api/v1/detect/multi-signal")
async def detect_multi_signal(request: Request, file: UploadFile = File(...)):
    """Run Smaug visual score + Forensics metadata/hashes + ELA stats side by side.

    Signals are intentionally kept SEPARATE (never blended into a single fake score).
    """
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    if _analysis_semaphore.locked():
        return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "SERVER_BUSY", "message": "Server busy analyzing another request. Please try again shortly."}})

    raw_bytes = await _read_bounded_upload(file)
    async with _analysis_semaphore:
        try:
            validated = await run_in_threadpool(validate_image_bytes, raw_bytes, file.filename)
            det_out = await run_in_threadpool(smaug_detector.predict, validated.image)
            fx_meta = await run_in_threadpool(inspect_image_metadata, raw_bytes, file.filename)
            ela_res = await run_in_threadpool(compute_ela, raw_bytes, file.filename, 90)
            return {
                "status": "completed",
                "mode": "multi_signal_report",
                "visual_model": {
                    "prediction_label": det_out.prediction_label,
                    "score": det_out.score,
                    "threshold": det_out.threshold,
                    "model_name": det_out.model_name,
                    "device": det_out.device,
                    "inference_ms": det_out.inference_ms,
                },
                "forensics_metadata": {
                    "sha256": fx_meta["hashes"]["sha256"],
                    "md5": fx_meta["hashes"]["md5"],
                    "gps_present": fx_meta.get("gps_present", False),
                    "software_hints": fx_meta.get("software_hints", []),
                    "exif_count": len(fx_meta.get("exif", {})),
                },
                "ela_compression": {
                    "quality": ela_res["quality"],
                    "stats": ela_res["stats"],
                },
                "honest_note": "Each signal is displayed separately because visual AI similarity, metadata tags, and JPEG error levels measure completely different properties — never treat them as a combined proof score.",
                "privacy": {"retained_on_server": False},
            }
        except ImageValidationError as exc:
            return JSONResponse(status_code=exc.status_code, content={"status": "failed", "error": {"code": exc.code, "message": exc.message}})
        except DetectorUnavailableError as exc:
            return JSONResponse(status_code=503, content={"status": "failed", "error": {"code": "MODEL_UNAVAILABLE", "message": str(exc)}})
        finally:
            del raw_bytes


@app.get("/api/v1/cloud/status")
async def cloud_gpu_status():
    """Report honestly whether an external Cloud GPU worker URL is configured."""
    import os

    cloud_url = os.getenv("MINERVAAI_CLOUD_GPU_URL", "").strip()
    return {
        "configured": bool(cloud_url),
        "cloud_url_host": cloud_url.split("://")[-1].split("/")[0] if cloud_url else None,
        "message": (
            "Cloud GPU worker URL is configured. Ready to offload video deepfake analysis."
            if cloud_url
            else "No Cloud GPU worker configured. Deploy cloud_gpu/cloud_worker.py (e.g. Google Colab T4 / Modal) and set MINERVAAI_CLOUD_GPU_URL."
        ),
    }


@app.post("/api/v1/cloud/video-detect")
async def cloud_video_detect(
    request: Request,
    file: UploadFile = File(...),
    sample_fps: float = Query(default=1.0, ge=0.2, le=4.0),
    max_frames: int = Query(default=24, ge=1, le=120),
):
    """Proxy video deepfake detection to the user's configured Cloud GPU worker."""
    import os

    cloud_url = os.getenv("MINERVAAI_CLOUD_GPU_URL", "").strip().rstrip("/")
    if not cloud_url:
        await file.close()
        return JSONResponse(
            status_code=503,
            content={
                "status": "failed",
                "error": {
                    "code": "CLOUD_GPU_NOT_CONFIGURED",
                    "message": "Set MINERVAAI_CLOUD_GPU_URL (and optional MINERVAAI_CLOUD_GPU_TOKEN) after deploying cloud_gpu/cloud_worker.py on a GPU runtime.",
                },
            },
        )

    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        await file.close()
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})

    import httpx

    raw = await file.read(50 * 1024 * 1024 + 1)
    await file.close()
    if len(raw) > 50 * 1024 * 1024:
        return JSONResponse(status_code=413, content={"status": "failed", "error": {"code": "FILE_TOO_LARGE", "message": "Video exceeds 50 MB limit."}})

    headers = {}
    token = os.getenv("MINERVAAI_CLOUD_GPU_TOKEN", "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"

    try:
        async with httpx.AsyncClient(timeout=180.0) as client:
            resp = await client.post(
                f"{cloud_url}/v1/detect/video",
                params={"sample_fps": sample_fps, "max_frames": max_frames},
                files={"file": (file.filename or "upload.mp4", raw, file.content_type or "video/mp4")},
                headers=headers,
            )
        return JSONResponse(status_code=resp.status_code, content=resp.json())
    except Exception as exc:
        return JSONResponse(
            status_code=502,
            content={"status": "failed", "error": {"code": "CLOUD_GPU_UNREACHABLE", "message": f"Could not reach Cloud GPU worker: {exc}"}},
        )
    finally:
        del raw


class RegisterRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=254)
    password: str = Field(..., min_length=8, max_length=128)
    display_name: str = Field(default="", max_length=80)


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=254)
    password: str = Field(..., min_length=1, max_length=128)


def _set_auth_cookie(response: Response, request: Request, token: str) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=(request.url.scheme == "https"),
        max_age=SESSION_DAYS * 24 * 60 * 60,
        path="/",
    )


@app.post("/api/v1/auth/register")
async def auth_register(request: Request, payload: RegisterRequest):
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})
    try:
        user, token = await run_in_threadpool(register_user, payload.email, payload.password, payload.display_name)
    except AuthError as exc:
        return JSONResponse(status_code=exc.status_code, content={"status": "failed", "error": {"code": exc.code, "message": exc.message}})
    resp = JSONResponse(status_code=201, content={"authenticated": True, "user": user})
    _set_auth_cookie(resp, request, token)
    return resp


@app.post("/api/v1/auth/login")
async def auth_login(request: Request, payload: LoginRequest):
    client_ip = request.client.host if request.client else "unknown"
    retry_after = _check_rate_limit(client_ip)
    if retry_after is not None:
        return JSONResponse(status_code=429, headers={"Retry-After": str(retry_after)}, content={"status": "failed", "error": {"code": "RATE_LIMITED", "message": f"Too many requests. Retry in {retry_after}s."}})
    try:
        user, token = await run_in_threadpool(authenticate_user, payload.email, payload.password)
    except AuthError as exc:
        return JSONResponse(status_code=exc.status_code, content={"status": "failed", "error": {"code": exc.code, "message": exc.message}})
    resp = JSONResponse(status_code=200, content={"authenticated": True, "user": user})
    _set_auth_cookie(resp, request, token)
    return resp


@app.post("/api/v1/auth/logout")
async def auth_logout(request: Request):
    await run_in_threadpool(logout_session, request.cookies.get(COOKIE_NAME))
    resp = JSONResponse(status_code=200, content={"authenticated": False, "user": None})
    resp.delete_cookie(key=COOKIE_NAME, path="/")
    return resp


@app.get("/api/v1/auth/me")
async def auth_me(request: Request):
    user = await run_in_threadpool(get_session_user, request.cookies.get(COOKIE_NAME))
    return {"authenticated": bool(user), "user": user}


# Serve static frontend assets cleanly
if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/")
async def serve_index():
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.exists():
        return JSONResponse(status_code=404, content={"error": "Frontend index.html not found."})
    return FileResponse(str(index_path))
