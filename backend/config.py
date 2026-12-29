"""Central configuration for MinervaAI v1.0 backend."""

from __future__ import annotations

import os
from dataclasses import dataclass

# File and image validation limits (aligned with MinervaAI Product Blueprint v1.0)
MAX_FILE_SIZE_BYTES = int(os.getenv("MINERVAAI_MAX_FILE_SIZE_BYTES", str(5 * 1024 * 1024)))  # 5 MB
MAX_IMAGE_PIXELS = int(os.getenv("MINERVAAI_MAX_IMAGE_PIXELS", str(20_000_000)))  # 20 megapixels
MIN_IMAGE_DIMENSION = 16

ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}
ALLOWED_MIME_TYPES = {
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
}

# Environment mode ("development" or "production"; defaults to safe production posture)
APP_ENV = os.getenv("MINERVAAI_ENV", "production").strip().lower()
IS_DEVELOPMENT = APP_ENV == "development"

# Model configuration
DEFAULT_MODEL_ID = os.getenv("MINERVAAI_MODEL_ID", "abacusai/Smaug-AI-Image-Detector")
DEFAULT_MODEL_VERSION = os.getenv("MINERVAAI_MODEL_VERSION", "native-wrapper (0.4B / 439M params)")
# Verified, audited immutable Hugging Face commit SHA for smaug_image_detect.py.
VERIFIED_DEFAULT_REVISION = "c7c95951e04a87b884a4ad479401b1128c3903bd"
MODEL_REVISION = os.getenv("MINERVAAI_MODEL_REVISION", VERIFIED_DEFAULT_REVISION).strip() or None
ALLOW_UNPINNED_MODEL = os.getenv("MINERVAAI_ALLOW_UNPINNED_MODEL", "false").strip().lower() in {
    "1",
    "true",
    "yes",
}
DECISION_THRESHOLD = float(os.getenv("MINERVAAI_DECISION_THRESHOLD", "0.5"))

# Detector mode:
# - "auto": use real Smaug detector if dependencies are available; otherwise report unavailable (503)
# - "smaug": require real Smaug detector
# - "simulated": development preview mode (clearly labelled in every response)
DETECTOR_MODE = os.getenv("MINERVAAI_DETECTOR_MODE", "auto").strip().lower()

# Whether a client may opt into clearly labelled simulated preview when real model is unavailable.
# Secure by default: false in production unless explicitly overridden.
_sim_env = os.getenv("MINERVAAI_ALLOW_SIMULATED_PREVIEW")
if _sim_env is None:
    ALLOW_SIMULATED_PREVIEW = IS_DEVELOPMENT
else:
    ALLOW_SIMULATED_PREVIEW = _sim_env.strip().lower() in {"1", "true", "yes"}

# Rate limiting & concurrency safeguards
RATE_LIMIT_REQUESTS = int(os.getenv("MINERVAAI_RATE_LIMIT_REQUESTS", "30"))
RATE_LIMIT_WINDOW_SECONDS = int(os.getenv("MINERVAAI_RATE_LIMIT_WINDOW_SECONDS", "60"))
RATE_LIMIT_MAX_CLIENTS = int(os.getenv("MINERVAAI_RATE_LIMIT_MAX_CLIENTS", "1024"))
MAX_CONCURRENT_ANALYSES = int(os.getenv("MINERVAAI_MAX_CONCURRENT_ANALYSES", "2"))

# Application metadata
APP_NAME = "MinervaAI"
APP_VERSION = "1.0.0"
RETENTION_POLICY = (
    "No persistent server storage. Uploaded images are validated in RAM and discarded "
    "immediately after analysis (never saved to a gallery, logged, or used for training). "
    "If the real native model wrapper requires a file path, it uses a private ephemeral "
    "temp file deleted immediately in a finally block."
)


@dataclass(frozen=True)
class LimitsSummary:
    max_file_size_bytes: int = MAX_FILE_SIZE_BYTES
    max_file_size_mb: float = round(MAX_FILE_SIZE_BYTES / (1024 * 1024), 2)
    max_image_pixels: int = MAX_IMAGE_PIXELS
    max_megapixels: float = round(MAX_IMAGE_PIXELS / 1_000_000, 2)
    min_dimension_px: int = MIN_IMAGE_DIMENSION
    allowed_formats: tuple[str, ...] = ("JPEG", "PNG", "WEBP")
    allowed_mime_types: tuple[str, ...] = ("image/jpeg", "image/png", "image/webp")
