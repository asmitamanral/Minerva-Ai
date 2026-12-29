"""MinervaAI laptop-safe local ML extensions.

1. compute_smaug_heatmap() — Reuses the already-installed Smaug image detector
   in memory to compute a 3x3 patch-occlusion sensitivity heatmap (0 MB extra download).
2. TextDetectorAdapter     — Lazy-loaded compact RoBERTa detector for AI-generated
   text/essays (pinned commit SHA, CPU-safe, ~498 MB downloaded only on first use).
"""

from __future__ import annotations

import base64
import io
import threading
import time
from typing import Any, Dict, List, Optional

from PIL import Image, ImageDraw, ImageStat

from backend.detector import DetectorUnavailableError, smaug_detector

TEXT_MODEL_ID = "openai-community/roberta-base-openai-detector"
TEXT_MODEL_REVISION = "6cba99c003b711c7fe94f8a3aa2be35a792cb6fa"
MAX_TEXT_CHARS = 10_000


def _pil_to_data_uri(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _heat_color(norm: float) -> tuple[int, int, int, int]:
    """Map normalized importance [0..1] to cyan -> amber -> magenta RGBA overlay."""
    n = max(0.0, min(1.0, norm))
    if n < 0.5:
        t = n * 2.0
        r = int(0 + t * 255)
        g = int(240 + t * (183 - 240))
        b = int(255 + t * (3 - 255))
    else:
        t = (n - 0.5) * 2.0
        r = 255
        g = int(183 + t * (42 - 183))
        b = int(3 + t * (157 - 3))
    alpha = int(35 + n * 165)
    return (r, g, b, alpha)


def compute_smaug_heatmap(image: Image.Image, grid: int = 3) -> Dict[str, Any]:
    """Compute a real patch-occlusion sensitivity map using the loaded Smaug model.

    Masks each region of a grid (default 3x3 = 9 regions) with the image mean color
    and measures how much the AI-likelihood score drops when that patch is hidden.
    Positive drop = hiding that region lowered the AI signal (higher influence).
    """
    start = time.perf_counter()
    model = smaug_detector._ensure_loaded()
    crops = 1 if smaug_detector._device == "cpu" else 3

    # Resize working copy moderately so the visualization stays crisp & fast on CPU.
    work = image.convert("RGB")
    work.thumbnail((528, 528), Image.Resampling.LANCZOS)
    w, h = work.size

    mean_rgb = tuple(int(c) for c in ImageStat.Stat(work).mean[:3])
    base_score = float(max(0.0, min(1.0, float(model(work, crops=crops)))))

    cell_w = w / grid
    cell_h = h / grid
    raw_deltas: List[List[float]] = []
    flat_deltas: List[Dict[str, Any]] = []

    for r in range(grid):
        row_vals: List[float] = []
        for c in range(grid):
            x0, y0 = int(round(c * cell_w)), int(round(r * cell_h))
            x1, y1 = int(round((c + 1) * cell_w)), int(round((r + 1) * cell_h))
            masked = work.copy()
            draw = ImageDraw.Draw(masked)
            draw.rectangle([x0, y0, x1, y1], fill=mean_rgb)
            masked_score = float(max(0.0, min(1.0, float(model(masked, crops=crops)))))
            delta = round(base_score - masked_score, 4)
            row_vals.append(delta)
            flat_deltas.append({
                "row": r,
                "col": c,
                "masked_score": round(masked_score, 4),
                "delta": delta,
            })
        raw_deltas.append(row_vals)

    # Build smooth RGBA heatmap overlay scaled to positive contributions
    max_pos = max((max(0.0, d["delta"]) for d in flat_deltas), default=0.0)
    denom = max_pos if max_pos > 1e-4 else 1.0

    small_heat = Image.new("RGBA", (grid, grid), (0, 0, 0, 0))
    px = small_heat.load()
    for r in range(grid):
        for c in range(grid):
            norm = max(0.0, raw_deltas[r][c]) / denom if max_pos > 1e-4 else 0.0
            px[c, r] = _heat_color(norm)

    heat_layer = small_heat.resize((w, h), Image.Resampling.BICUBIC)
    overlay = Image.alpha_composite(work.convert("RGBA"), heat_layer).convert("RGB")

    elapsed_ms = int((time.perf_counter() - start) * 1000)
    top_cell = max(flat_deltas, key=lambda d: d["delta"]) if flat_deltas else None

    return {
        "status": "completed",
        "mode": "smaug_occlusion_sensitivity",
        "grid": f"{grid}x{grid}",
        "base_score": round(base_score, 4),
        "max_drop": round(max_pos, 4),
        "top_region": top_cell,
        "regions": flat_deltas,
        "original_data_uri": _pil_to_data_uri(work),
        "heatmap_data_uri": _pil_to_data_uri(heat_layer),
        "overlay_data_uri": _pil_to_data_uri(overlay),
        "inference_ms": elapsed_ms,
        "device": smaug_detector._device,
        "model_name": smaug_detector.model_id,
        "limitations": [
            "Occlusion sensitivity masks 9 coarse regions with the image mean color — it shows relative influence, not exact pixel-level attribution.",
            "Small positive drops mean no single patch alone drove the score (distributed texture signal).",
        ],
    }


class TextDetectorAdapter:
    """Lazy-loading CPU-safe AI text detector (pinned commit SHA)."""

    def __init__(
        self,
        model_id: str = TEXT_MODEL_ID,
        revision: str = TEXT_MODEL_REVISION,
    ) -> None:
        self.model_id = model_id
        self.revision = revision
        self._lock = threading.Lock()
        self._tokenizer: Any = None
        self._model: Any = None
        self._device = "cpu"
        self._load_error: Optional[str] = None

    def status(self) -> Dict[str, Any]:
        if self._model is not None:
            return {
                "model_name": self.model_id,
                "revision": self.revision,
                "state": "loaded",
                "ready": True,
                "device": self._device,
            }
        return {
            "model_name": self.model_id,
            "revision": self.revision,
            "state": "load_error" if self._load_error else "ready_to_load",
            "ready": self._load_error is None,
            "device": self._device,
            "error": self._load_error,
        }

    def _ensure_loaded(self) -> None:
        with self._lock:
            if self._model is not None:
                return
            try:
                import torch
                from transformers import AutoModelForSequenceClassification, AutoTokenizer

                self._device = "cuda" if torch.cuda.is_available() else "cpu"
                self._tokenizer = AutoTokenizer.from_pretrained(self.model_id, revision=self.revision)
                self._model = AutoModelForSequenceClassification.from_pretrained(
                    self.model_id,
                    revision=self.revision,
                )
                self._model.to(self._device)
                self._model.eval()
                self._load_error = None
            except Exception as exc:
                self._load_error = str(exc)
                raise DetectorUnavailableError(f"Unable to load text detector ({self.model_id}): {exc}") from exc

    def predict(self, text: str) -> Dict[str, Any]:
        cleaned = (text or "").strip()
        word_count = len(cleaned.split())
        if len(cleaned) < 40 or word_count < 8:
            raise ValueError("Please provide at least 40 characters (~8+ words) for meaningful text analysis.")
        if len(cleaned) > MAX_TEXT_CHARS:
            raise ValueError(f"Text exceeds maximum length of {MAX_TEXT_CHARS} characters.")

        self._ensure_loaded()
        import torch

        start = time.perf_counter()
        inputs = self._tokenizer(
            cleaned,
            return_tensors="pt",
            truncation=True,
            max_length=512,
        )
        inputs = {k: v.to(self._device) for k, v in inputs.items()}
        with torch.no_grad():
            logits = self._model(**inputs).logits
            probs = torch.softmax(logits, dim=-1)[0].tolist()

        # Verify label mapping from model config ('Fake' = AI-generated, 'Real' = Human-written)
        id2label = {int(k): str(v).lower() for k, v in (self._model.config.id2label or {}).items()}
        ai_idx = 0
        for idx, lbl in id2label.items():
            if "fake" in lbl or "ai" in lbl or "generated" in lbl:
                ai_idx = idx
                break
        ai_score = max(0.0, min(1.0, float(probs[ai_idx])))
        elapsed_ms = int((time.perf_counter() - start) * 1000)

        if ai_score >= 0.75:
            label = "Higher AI-like text signal"
            band = "elevated"
        elif ai_score >= 0.45:
            label = "Mixed / inconclusive signal"
            band = "mixed"
        else:
            label = "Lower AI-like text signal"
            band = "low"

        return {
            "status": "completed",
            "mode": "roberta_text_detector",
            "ai_score": round(ai_score, 4),
            "human_score": round(1.0 - ai_score, 4),
            "prediction_label": label,
            "band": band,
            "char_count": len(cleaned),
            "word_count": word_count,
            "model": {
                "name": self.model_id,
                "revision": self.revision[:8],
                "device": self._device,
                "inference_ms": elapsed_ms,
                "max_tokens": 512,
            },
            "limitations": [
                "AI text detectors are probabilistic indicators — NEVER proof of authorship or academic misconduct.",
                "Short texts, formal writing, non-native English, and heavily edited or paraphrased drafts frequently trigger false positives or false negatives.",
                "Only the first ~512 tokens are inspected per request on CPU for laptop safety.",
            ],
            "privacy": {"retained_on_server": False},
        }


text_detector = TextDetectorAdapter()

VOICE_MODEL_ID = "MelodyMachine/Deepfake-audio-detection-V2"
VOICE_MODEL_REVISION = "de3cde5a29c449bb5268814e421b46bf6ebdcd72"
MAX_AUDIO_BYTES = 20 * 1024 * 1024
MAX_AUDIO_SECONDS = 15.0


class VoiceDetectorAdapter:
    """Lazy-loading CPU-safe deepfake voice-clone classifier (pinned commit SHA)."""

    def __init__(
        self,
        model_id: str = VOICE_MODEL_ID,
        revision: str = VOICE_MODEL_REVISION,
    ) -> None:
        self.model_id = model_id
        self.revision = revision
        self._lock = threading.Lock()
        self._extractor: Any = None
        self._model: Any = None
        self._device = "cpu"
        self._load_error: Optional[str] = None

    def _ensure_loaded(self) -> None:
        with self._lock:
            if self._model is not None:
                return
            try:
                import torch
                from transformers import AutoFeatureExtractor, AutoModelForAudioClassification

                self._device = "cuda" if torch.cuda.is_available() else "cpu"
                self._extractor = AutoFeatureExtractor.from_pretrained(self.model_id, revision=self.revision)
                self._model = AutoModelForAudioClassification.from_pretrained(
                    self.model_id,
                    revision=self.revision,
                )
                self._model.to(self._device)
                self._model.eval()
                self._load_error = None
            except Exception as exc:
                self._load_error = str(exc)
                raise DetectorUnavailableError(f"Unable to load voice detector ({self.model_id}): {exc}") from exc

    def predict(self, raw_bytes: bytes) -> Dict[str, Any]:
        if not raw_bytes:
            raise ValueError("Uploaded audio file is empty.")
        if len(raw_bytes) > MAX_AUDIO_BYTES:
            raise ValueError("Audio file exceeds the 20 MB limit.")

        try:
            import numpy as np
            import soundfile as sf
            from scipy.signal import resample_poly
        except ImportError as exc:
            raise DetectorUnavailableError("Audio dependencies (soundfile/scipy) are not installed.") from exc

        try:
            audio, sr = sf.read(io.BytesIO(raw_bytes), dtype="float32", always_2d=True)
        except Exception as exc:
            raise ValueError("Could not decode audio file. Please upload WAV, MP3, FLAC, or OGG.") from exc

        # Convert to mono & cap at MAX_AUDIO_SECONDS for laptop CPU safety
        mono = audio.mean(axis=1)
        original_duration_s = float(len(mono) / max(1, sr))
        max_samples = int(sr * MAX_AUDIO_SECONDS)
        if len(mono) > max_samples:
            mono = mono[:max_samples]
        analyzed_duration_s = float(len(mono) / max(1, sr))

        if analyzed_duration_s < 0.5:
            raise ValueError("Audio clip is too short (minimum 0.5 seconds required).")

        target_sr = 16_000
        if sr != target_sr:
            from math import gcd

            g = gcd(int(sr), target_sr)
            mono = resample_poly(mono, target_sr // g, int(sr) // g).astype(np.float32)

        self._ensure_loaded()
        import torch

        start = time.perf_counter()
        inputs = self._extractor(mono, sampling_rate=target_sr, return_tensors="pt", padding=True)
        inputs = {k: v.to(self._device) for k, v in inputs.items()}
        with torch.no_grad():
            logits = self._model(**inputs).logits
            probs = torch.softmax(logits, dim=-1)[0].tolist()

        id2label = {int(k): str(v).lower() for k, v in (self._model.config.id2label or {}).items()}
        fake_idx = 0
        for idx, lbl in id2label.items():
            if "fake" in lbl or "spoof" in lbl or "ai" in lbl or "synth" in lbl:
                fake_idx = idx
                break
        fake_score = max(0.0, min(1.0, float(probs[fake_idx])))
        elapsed_ms = int((time.perf_counter() - start) * 1000)

        if fake_score >= 0.70:
            label = "Higher synthetic-voice signal"
            band = "elevated"
        elif fake_score >= 0.40:
            label = "Mixed / inconclusive voice signal"
            band = "mixed"
        else:
            label = "Lower synthetic-voice signal"
            band = "low"

        return {
            "status": "completed",
            "mode": "wav2vec2_voice_detector",
            "fake_score": round(fake_score, 4),
            "real_score": round(1.0 - fake_score, 4),
            "prediction_label": label,
            "band": band,
            "original_duration_s": round(original_duration_s, 2),
            "analyzed_duration_s": round(analyzed_duration_s, 2),
            "model": {
                "name": self.model_id,
                "revision": self.revision[:8],
                "device": self._device,
                "inference_ms": elapsed_ms,
                "sample_rate": target_sr,
            },
            "limitations": [
                "Audio deepfake detectors are probabilistic indicators — NEVER definitive proof a voice is real or cloned.",
                "Phone calls, WhatsApp/Telegram compression, and background noise sharply reduce accuracy.",
                "Only the first 15 seconds are analyzed on CPU for laptop safety. Always verify urgent requests via callback or safe word.",
            ],
            "privacy": {"retained_on_server": False},
        }


voice_detector = VoiceDetectorAdapter()

