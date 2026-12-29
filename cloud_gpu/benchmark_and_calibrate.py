"""MinervaAI Image Detector Stress-Test & Threshold Calibration Script.

Run on Google Colab T4 GPU (recommended) or locally on CPU with a small folder.
Folder structure:
    dataset/
      real/   (genuine camera/phone photos)
      ai/     (AI-generated images from Midjourney, SDXL, Flux, Gemini, etc.)

What it measures (honestly, no inflated metrics):
  - Clean images vs JPEG-recompressed stress tests (Q=75, Q=50)
  - False Positive Rate (real photos wrongly flagged)
  - True Positive Rate / Recall (AI images caught)
  - Best balanced decision threshold for MINERVAAI_DECISION_THRESHOLD

Usage:
    python benchmark_and_calibrate.py --data ./dataset
"""

from __future__ import annotations

import argparse
import io
import json
import sys
from pathlib import Path
from typing import List, Tuple

import torch
from huggingface_hub import snapshot_download
from PIL import Image

MODEL_ID = "abacusai/Smaug-AI-Image-Detector"
MODEL_REV = "c7c95951e04a87b884a4ad79401b1128c3903bd"
EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def load_detector(device: str):
    repo_path = snapshot_download(MODEL_ID, revision=MODEL_REV)
    if repo_path not in sys.path:
        sys.path.insert(0, repo_path)
    from smaug_image_detect import SmaugImageDetect  # type: ignore

    return SmaugImageDetect.from_pretrained(repo_path, device=device)


def recompress_jpeg(img: Image.Image, quality: int) -> Image.Image:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=quality)
    buf.seek(0)
    return Image.open(buf).convert("RGB")


def evaluate_threshold(pairs: List[Tuple[int, float]], thr: float) -> dict:
    tp = sum(1 for y, s in pairs if y == 1 and s >= thr)
    tn = sum(1 for y, s in pairs if y == 0 and s < thr)
    fp = sum(1 for y, s in pairs if y == 0 and s >= thr)
    fn = sum(1 for y, s in pairs if y == 1 and s < thr)
    tpr = tp / max(1, tp + fn)
    fpr = fp / max(1, fp + tn)
    acc = (tp + tn) / max(1, len(pairs))
    bal_acc = (tpr + (1.0 - fpr)) / 2.0
    return {
        "threshold": round(thr, 3),
        "accuracy": round(acc, 4),
        "balanced_accuracy": round(bal_acc, 4),
        "tpr_recall": round(tpr, 4),
        "fpr_false_alarms": round(fpr, 4),
        "tp": tp, "tn": tn, "fp": fp, "fn": fn,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="Folder containing real/ and ai/ subfolders")
    ap.add_argument("--jpeg-quality", type=int, default=0, help="Optional stress test: 0=clean, e.g. 70 or 50")
    ap.add_argument("--out", default="calibration_report.json")
    args = ap.parse_args()

    root = Path(args.data)
    items: List[Tuple[int, Path]] = []
    for label, folder in ((0, root / "real"), (1, root / "ai")):
        if folder.exists():
            for p in sorted(folder.rglob("*")):
                if p.suffix.lower() in EXTS:
                    items.append((label, p))
    if not items:
        raise SystemExit("No images found in dataset/real/ or dataset/ai/.")

    device = "cuda" if torch.cuda.is_available() else "cpu"
    crops = 3 if device == "cuda" else 1
    print(f"Loading Smaug on {device} (crops={crops}) for {len(items)} images…")
    detector = load_detector(device)

    pairs: List[Tuple[int, float]] = []
    for idx, (label, path) in enumerate(items, 1):
        img = Image.open(path).convert("RGB")
        if args.jpeg_quality > 0:
            img = recompress_jpeg(img, args.jpeg_quality)
        score = float(max(0.0, min(1.0, float(detector(img, crops=crops)))))
        pairs.append((label, score))
        print(f"[{idx}/{len(items)}] y={label} score={score:.4f} {path.name}")

    grid = [evaluate_threshold(pairs, t / 100.0) for t in range(10, 95, 5)]
    best = max(grid, key=lambda r: r["balanced_accuracy"])

    report = {
        "model": MODEL_ID,
        "revision": MODEL_REV,
        "device": device,
        "jpeg_quality_stress": args.jpeg_quality or "clean",
        "total_images": len(pairs),
        "recommended_threshold": best["threshold"],
        "best_metrics": best,
        "sweep": grid,
    }
    Path(args.out).write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nRecommended threshold: {best['threshold']} (balanced acc={best['balanced_accuracy']}, FPR={best['fpr_false_alarms']})")
    print(f"Saved report -> {args.out}")


if __name__ == "__main__":
    main()
