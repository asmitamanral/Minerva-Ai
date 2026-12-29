"""Modular image detection service with pluggable model adapters.

Architecture note (Blueprint Section 6.3):
  The starter model `abacusai/Smaug-AI-Image-Detector` ships its own custom
  wrapper script (`smaug_image_detect.py`) with `SmaugImageDetect.from_pretrained(...)`
  rather than a generic `transformers.pipeline("image-classification")` contract.
  The real adapter below follows that native wrapper contract and reports honest
  availability status if ML dependencies or model weights are not installed yet.
"""

from __future__ import annotations

import hashlib
import importlib.util
import io
import os
import shutil
import sys
import tempfile
import threading
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Optional

from PIL import Image

from backend.config import (
    ALLOW_UNPINNED_MODEL,
    DECISION_THRESHOLD,
    DEFAULT_MODEL_ID,
    DEFAULT_MODEL_VERSION,
    MODEL_REVISION,
)


class DetectorUnavailableError(RuntimeError):
    """Raised when the configured real ML detector cannot be loaded or run."""


@dataclass(frozen=True)
class DetectionOutput:
    """Normalized internal output returned by any detector adapter."""

    prediction: str  # "ai_generated_estimate" | "no_strong_ai_signal"
    prediction_label: str
    score: float  # Raw/model score in [0.0, 1.0]
    threshold: float
    model_name: str
    model_version: str
    device: str
    inference_ms: int
    is_simulated: bool
    raw_output_note: str


class BaseImageDetector(ABC):
    """Interface for replaceable image detection models."""

    @abstractmethod
    def status(self) -> Dict[str, Any]:
        """Return honest readiness info without downloading large weights."""

    @abstractmethod
    def predict(self, image: Image.Image) -> DetectionOutput:
        """Run inference on an in-memory RGB Pillow image."""


def _package_installed(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


class SmaugImageDetectorAdapter(BaseImageDetector):
    """Native wrapper adapter for `abacusai/Smaug-AI-Image-Detector`.

    Loads lazily on first inference request so API startup and /api/health stay fast.
    Uses a temporary file only if the wrapper expects a path, and deletes it immediately
    in a `finally` block.
    """

    def __init__(
        self,
        model_id: str = DEFAULT_MODEL_ID,
        model_version: str = DEFAULT_MODEL_VERSION,
        threshold: float = DECISION_THRESHOLD,
        revision: Optional[str] = MODEL_REVISION,
        allow_unpinned: bool = ALLOW_UNPINNED_MODEL,
    ) -> None:
        self.model_id = model_id
        self.model_version = model_version
        self.threshold = threshold
        self.revision = revision
        self.allow_unpinned = allow_unpinned
        self._lock = threading.Lock()
        self._model: Any = None
        self._load_error: Optional[str] = None
        self._device = "cpu"
        self._temp_root = Path(tempfile.gettempdir()) / "minervaai_ephemeral"
        self._cleanup_stale_temp_files()

    def _cleanup_stale_temp_files(self) -> None:
        """Remove any leftover ephemeral temp files from a prior hard crash."""
        if not self._temp_root.exists():
            return
        try:
            shutil.rmtree(self._temp_root, ignore_errors=True)
        except OSError:
            pass

    def _missing_dependencies(self) -> list[str]:
        required = ["torch", "torchvision", "sentence_transformers", "transformers", "huggingface_hub"]
        return [pkg for pkg in required if not _package_installed(pkg)]

    def status(self) -> Dict[str, Any]:
        missing = self._missing_dependencies()
        if self._model is not None:
            return {
                "adapter": "smaug",
                "model_name": self.model_id,
                "model_version": self.model_version,
                "revision_pinned": bool(self.revision),
                "state": "loaded",
                "ready": True,
                "device": self._device,
                "is_simulated": False,
                "missing_dependencies": [],
                "message": "Model is loaded in memory and ready for inference.",
            }
        if missing:
            return {
                "adapter": "smaug",
                "model_name": self.model_id,
                "model_version": self.model_version,
                "revision_pinned": bool(self.revision),
                "state": "dependencies_missing",
                "ready": False,
                "device": "unknown",
                "is_simulated": False,
                "missing_dependencies": missing,
                "message": (
                    f"Real detector dependencies are not installed yet ({', '.join(missing)}). "
                    "Install backend/requirements-ml.txt after verifying RAM, disk space, and Python compatibility."
                ),
            }
        if not self.revision and not self.allow_unpinned:
            return {
                "adapter": "smaug",
                "model_name": self.model_id,
                "model_version": self.model_version,
                "revision_pinned": False,
                "state": "revision_not_pinned",
                "ready": False,
                "device": "unknown",
                "is_simulated": False,
                "missing_dependencies": [],
                "message": (
                    "Refusing to execute unpinned remote model code. Set MINERVAAI_MODEL_REVISION "
                    "to an audited commit SHA (or MINERVAAI_ALLOW_UNPINNED_MODEL=true only in isolated dev)."
                ),
            }
        if self._load_error:
            return {
                "adapter": "smaug",
                "model_name": self.model_id,
                "model_version": self.model_version,
                "revision_pinned": bool(self.revision),
                "state": "load_error",
                "ready": False,
                "device": self._device,
                "is_simulated": False,
                "missing_dependencies": [],
                "message": f"Model failed to load: {self._load_error}",
            }
        return {
            "adapter": "smaug",
            "model_name": self.model_id,
            "model_version": self.model_version,
            "revision_pinned": bool(self.revision),
            "state": "ready_to_load",
            "ready": True,
            "device": self._device,
            "is_simulated": False,
            "missing_dependencies": [],
            "message": "Dependencies installed. Model weights will be downloaded/loaded on the first analysis request.",
        }

    def _ensure_loaded(self) -> Any:
        missing = self._missing_dependencies()
        if missing:
            raise DetectorUnavailableError(
                f"Real AI detector dependencies are not installed ({', '.join(missing)}). "
                "Install backend/requirements-ml.txt to enable live inference, or explicitly "
                "use the clearly labelled Simulated Preview mode to test the UI workflow."
            )
        if not self.revision and not self.allow_unpinned:
            raise DetectorUnavailableError(
                "Remote model loading is blocked because MINERVAAI_MODEL_REVISION is not pinned "
                "to an audited commit SHA. Pin a verified commit SHA to prevent unverified remote code execution."
            )

        with self._lock:
            if self._model is not None:
                return self._model
            try:
                import torch
                from huggingface_hub import snapshot_download

                self._device = "cuda" if torch.cuda.is_available() else "cpu"
                download_kwargs: Dict[str, Any] = {}
                if self.revision:
                    download_kwargs["revision"] = self.revision
                repo_path = snapshot_download(self.model_id, **download_kwargs)
                if repo_path not in sys.path:
                    sys.path.insert(0, repo_path)

                from smaug_image_detect import SmaugImageDetect  # type: ignore[import-not-found]

                # Pass the pinned local snapshot directory directly (wrapper accepts name_or_path, device=None).
                self._model = SmaugImageDetect.from_pretrained(repo_path, device=self._device)
                self._load_error = None
                return self._model
            except Exception as exc:
                self._load_error = str(exc)
                raise DetectorUnavailableError(
                    f"Unable to load {self.model_id}: {exc}. "
                    "Verify network access, disk space, and the model card contract."
                ) from exc

    def predict(self, image: Image.Image) -> DetectionOutput:
        model = self._ensure_loaded()
        start = time.perf_counter()

        # Verified contract: SmaugImageDetect accepts a PIL.Image directly in memory (zero temp files!).
        # Use crops=1 on CPU for 3x faster, lower-memory inference on laptops.
        crops = 1 if self._device == "cpu" else 3
        try:
            raw_score = model(image, crops=crops)
            score = float(raw_score)
            score = max(0.0, min(1.0, score))
        except DetectorUnavailableError:
            raise
        except Exception as exc:
            raise DetectorUnavailableError(f"Model inference failed: {exc}") from exc

        elapsed_ms = int((time.perf_counter() - start) * 1000)
        is_ai = score >= self.threshold
        return DetectionOutput(
            prediction="ai_generated_estimate" if is_ai else "no_strong_ai_signal",
            prediction_label=(
                "Potentially AI-generated (estimate)"
                if is_ai
                else "No strong AI-generation signal (estimate)"
            ),
            score=round(score, 4),
            threshold=self.threshold,
            model_name=self.model_id,
            model_version=f"{self.model_version} · crops={crops}",
            device=self._device,
            inference_ms=elapsed_ms,
            is_simulated=False,
            raw_output_note=(
                f"In-memory inference via pinned SmaugImageDetect wrapper ({self.revision[:8] if self.revision else 'unpinned'}, crops={crops})."
            ),
        )


class SimulatedPreviewDetector(BaseImageDetector):
    """Deterministic, clearly labelled simulator for UI & pipeline testing ONLY.

    Never claims to be a real AI detector. Computes a reproducible score from the
    image digest so the user can test every workflow state (validation, progress,
    report rendering, error states) before downloading large ML weights.
    """

    def __init__(self, threshold: float = DECISION_THRESHOLD) -> None:
        self.threshold = threshold

    def status(self) -> Dict[str, Any]:
        return {
            "adapter": "simulated_preview",
            "model_name": "MinervaAI-Workflow-Simulator",
            "model_version": "dev-preview-1",
            "state": "simulated",
            "ready": True,
            "device": "cpu (simulated)",
            "is_simulated": True,
            "missing_dependencies": [],
            "message": (
                "Development preview mode active. Results are deterministic mock outputs "
                "and NOT real AI-image detection predictions."
            ),
        }

    def predict(self, image: Image.Image) -> DetectionOutput:
        start = time.perf_counter()
        buf = io.BytesIO()
        thumb = image.resize((64, 64))
        thumb.save(buf, format="PNG")
        digest = hashlib.sha256(buf.getvalue()).digest()
        # Map digest deterministically into [0.08, 0.92]
        raw = int.from_bytes(digest[:2], "big") / 65535.0
        score = round(0.08 + raw * 0.84, 4)
        # Brief delay so progress UI state is observable in testing
        time.sleep(0.35)
        elapsed_ms = int((time.perf_counter() - start) * 1000)

        is_ai = score >= self.threshold
        return DetectionOutput(
            prediction="ai_generated_estimate" if is_ai else "no_strong_ai_signal",
            prediction_label=(
                "SIMULATED: Potentially AI-generated"
                if is_ai
                else "SIMULATED: No strong AI-generation signal"
            ),
            score=score,
            threshold=self.threshold,
            model_name="MinervaAI-Workflow-Simulator (NOT A REAL MODEL)",
            model_version="dev-preview-1",
            device="cpu (simulated)",
            inference_ms=elapsed_ms,
            is_simulated=True,
            raw_output_note=(
                "Deterministic score derived from image hash for testing only. "
                "Install backend/requirements-ml.txt to run abacusai/Smaug-AI-Image-Detector."
            ),
        )


# Module-level singletons (lazy initialization for model weights)
smaug_detector = SmaugImageDetectorAdapter()
simulated_detector = SimulatedPreviewDetector()
