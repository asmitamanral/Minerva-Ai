"""MinervaAI Cloud GPU Worker (run on Google Colab T4 / Modal / RunPod).

Endpoints:
  GET  /health               - Confirms CUDA GPU availability & worker status
  POST /v1/detect/video      - Samples frames from an uploaded video and scores
                               each frame on GPU with abacusai/Smaug-AI-Image-Detector
  POST /v1/avatar/generate   - Template hook for TTS + Wav2Lip/SadTalker MP4 rendering

Security:
  Set WORKER_API_TOKEN env var to require `Authorization: Bearer <token>`.
"""

from __future__ import annotations

import os
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List

import torch
from fastapi import FastAPI, File, Header, HTTPException, Query, UploadFile
from PIL import Image

app = FastAPI(title="MinervaAI Cloud GPU Worker", version="1.0.0")

API_TOKEN = os.getenv("WORKER_API_TOKEN", "").strip()
MODEL_ID = "abacusai/Smaug-AI-Image-Detector"
MODEL_REV = "c7c95951e04a87b884a4ad79401b1128c3903bd"

_detector: Any = None
_device = "cuda" if torch.cuda.is_available() else "cpu"


def _check_auth(authorization: str | None) -> None:
    if not API_TOKEN:
        return
    if not authorization or authorization.strip() != f"Bearer {API_TOKEN}":
        raise HTTPException(status_code=401, detail="Invalid or missing Bearer token.")


def _get_detector() -> Any:
    global _detector
    if _detector is not None:
        return _detector
    import sys
    from huggingface_hub import snapshot_download

    repo_path = snapshot_download(MODEL_ID, revision=MODEL_REV)
    if repo_path not in sys.path:
        sys.path.insert(0, repo_path)
    from smaug_image_detect import SmaugImageDetect  # type: ignore

    _detector = SmaugImageDetect.from_pretrained(repo_path, device=_device)
    return _detector


@app.get("/health")
def health():
    return {
        "status": "ok",
        "device": _device,
        "cuda_available": torch.cuda.is_available(),
        "gpu_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
        "ffmpeg_available": bool(shutil.which("ffmpeg")),
        "model_loaded": _detector is not None,
    }


@app.post("/v1/detect/image")
async def detect_image(
    file: UploadFile = File(...),
    authorization: str | None = Header(default=None),
):
    """Score a single uploaded image on the Cloud GPU with Smaug."""
    import io

    _check_auth(authorization)
    start = time.perf_counter()
    data = await file.read(10 * 1024 * 1024 + 1)
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Image exceeds 10 MB limit.")
    try:
        pil = Image.open(io.BytesIO(data)).convert("RGB")
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid image file.") from exc

    detector = _get_detector()
    crops = 3 if _device == "cuda" else 1
    score = float(max(0.0, min(1.0, float(detector(pil, crops=crops)))))
    elapsed_ms = int((time.perf_counter() - start) * 1000)
    return {
        "prediction": "ai_generated_estimate" if score >= 0.5 else "no_strong_ai_signal",
        "prediction_label": (
            "Potentially AI-generated (estimate)" if score >= 0.5 else "No strong AI-generation signal detected"
        ),
        "score": round(score, 4),
        "threshold": 0.5,
        "model_name": MODEL_ID,
        "model_version": MODEL_REV[:8],
        "device": _device,
        "inference_ms": elapsed_ms,
        "is_simulated": False,
    }


@app.post("/v1/detect/video")
async def detect_video(
    file: UploadFile = File(...),
    sample_fps: float = Query(default=1.0, ge=0.2, le=4.0),
    max_frames: int = Query(default=24, ge=1, le=120),
    authorization: str | None = Header(default=None),
):
    """Sample frames from an uploaded video and score each on the Cloud GPU."""
    _check_auth(authorization)
    import cv2

    start = time.perf_counter()
    tmp_dir = Path(tempfile.mkdtemp(prefix="minerva_vid_"))
    vid_path = tmp_dir / "upload.mp4"
    try:
        data = await file.read(50 * 1024 * 1024 + 1)
        if len(data) > 50 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="Video exceeds 50 MB limit.")
        vid_path.write_bytes(data)

        cap = cv2.VideoCapture(str(vid_path))
        if not cap.isOpened():
            raise HTTPException(status_code=400, detail="Could not decode video stream.")

        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        duration_s = round(total_frames / fps, 2) if fps > 0 else 0.0
        step = max(1, int(round(fps / sample_fps)))

        detector = _get_detector()
        crops = 3 if _device == "cuda" else 1
        frame_scores: List[Dict[str, Any]] = []
        frame_idx = 0

        while len(frame_scores) < max_frames:
            ok, bgr = cap.read()
            if not ok:
                break
            if frame_idx % step == 0:
                rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
                pil = Image.fromarray(rgb)
                score = float(max(0.0, min(1.0, float(detector(pil, crops=crops)))))
                frame_scores.append({
                    "frame_index": frame_idx,
                    "timestamp_s": round(frame_idx / fps, 2),
                    "ai_score": round(score, 4),
                })
            frame_idx += 1

        cap.release()
        if not frame_scores:
            raise HTTPException(status_code=400, detail="No frames could be extracted.")

        vals = [f["ai_score"] for f in frame_scores]
        avg_score = round(sum(vals) / len(vals), 4)
        peak_score = round(max(vals), 4)
        elapsed_ms = int((time.perf_counter() - start) * 1000)

        return {
            "status": "completed",
            "device": _device,
            "duration_s": duration_s,
            "sampled_frames": len(frame_scores),
            "sample_fps": sample_fps,
            "avg_ai_score": avg_score,
            "peak_ai_score": peak_score,
            "frames": frame_scores,
            "inference_ms": elapsed_ms,
            "limitations": [
                "Sampled-frame image-level detection only — does not analyze audio tracks or temporal lip-sync physics.",
                "Heavy video compression can shift frame scores; treat results as probabilistic indicators, not proof.",
            ],
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
