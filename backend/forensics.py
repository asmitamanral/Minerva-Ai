"""Real, lightweight, strictly in-memory image forensics operations.

Provides:
  - inspect_image_metadata(): SHA-256/MD5 hashes, EXIF/PNG tags, GPS risk flag, software hints
  - compute_ela(): Real JPEG Error Level Analysis difference heatmap (in-memory PNG data URI)
  - scrub_metadata(): Re-encodes pixel data only, stripping EXIF/GPS/XMP/text chunks
"""

from __future__ import annotations

import base64
import hashlib
import io
import math
from typing import Any, Dict, List

from PIL import ExifTags, Image, ImageChops, ImageEnhance, ImageOps, ImageStat

from backend.validation import ValidatedImage, validate_image_bytes

# Honest keyword scan on embedded metadata strings only (NOT proof of AI/editing).
SOFTWARE_HINTS = (
    "midjourney",
    "dall-e",
    "dalle",
    "stable diffusion",
    "comfyui",
    "automatic1111",
    "firefly",
    "photoshop",
    "lightroom",
    "gimp",
    "canva",
    "snapseed",
    "generative",
    "novelai",
    "flux",
)


def _safe_str(value: Any, limit: int = 180) -> str:
    """Convert EXIF / metadata values safely into readable bounded strings."""
    if value is None:
        return ""
    if isinstance(value, bytes):
        try:
            text = value.decode("utf-8", errors="ignore")
        except Exception:
            text = repr(value)
    else:
        text = str(value)
    cleaned = "".join(ch if ch.isprintable() else " " for ch in text).strip()
    return cleaned[:limit]


def inspect_image_metadata(raw_bytes: bytes, filename: str | None = None) -> Dict[str, Any]:
    """Validate image strictly and extract hashes, structural metadata, and EXIF/PNG tags."""
    validated: ValidatedImage = validate_image_bytes(raw_bytes, filename=filename)

    sha256_hash = hashlib.sha256(raw_bytes).hexdigest()
    md5_hash = hashlib.md5(raw_bytes).hexdigest()

    exif_entries: List[Dict[str, str]] = []
    gps_present = False
    text_blobs: List[str] = []
    color_mode = ""
    has_icc_profile = False

    with Image.open(io.BytesIO(raw_bytes)) as img:
        color_mode = img.mode
        has_icc_profile = bool(img.info.get("icc_profile"))

        # Check EXIF safely (JPEG, WEBP, some PNGs)
        try:
            exif = img.getexif()
            if exif:
                for tag_id, val in exif.items():
                    tag_name = ExifTags.TAGS.get(tag_id, f"Tag_{tag_id}")
                    if tag_name == "GPSInfo" or tag_id == 34853:
                        gps_present = True
                        # Do not echo raw GPS coordinates into metadata output by default.
                        exif_entries.append({"tag": "GPSInfo", "value": "[Present — redacted for privacy]"})
                        continue
                    # Skip huge binary MakerNote blobs
                    if tag_name in {"MakerNote", "UserComment"} and isinstance(val, (bytes, bytearray)) and len(val) > 128:
                        exif_entries.append({"tag": tag_name, "value": f"[Binary data, {len(val)} bytes]"})
                        continue
                    s = _safe_str(val)
                    if s:
                        exif_entries.append({"tag": tag_name, "value": s})
                        if tag_name in {"Software", "ImageDescription", "Artist", "ProcessingSoftware"}:
                            text_blobs.append(s)
        except Exception:
            pass

        # Check PNG/text metadata chunks (where generators often embed prompts or software tags)
        for key, val in (img.info or {}).items():
            if key in {"icc_profile", "exif", "dpi", "jfif", "jfif_version", "jfif_unit", "jfif_density"}:
                continue
            s = _safe_str(val, limit=240)
            if s:
                exif_entries.append({"tag": f"Info:{key}", "value": s})
                text_blobs.append(f"{key}: {s}")

    # Honest keyword hints scan
    combined_lower = " | ".join(text_blobs).lower()
    detected_hints = sorted({kw for kw in SOFTWARE_HINTS if kw in combined_lower})

    gcd = math.gcd(validated.width, validated.height) or 1
    aspect_ratio = f"{validated.width // gcd}:{validated.height // gcd}"

    return {
        "status": "completed",
        "filename": validated.original_filename,
        "hashes": {
            "sha256": sha256_hash,
            "md5": md5_hash,
        },
        "file_info": {
            "format": validated.detected_format,
            "mime_type": validated.mime_type,
            "width": validated.width,
            "height": validated.height,
            "megapixels": validated.megapixels,
            "aspect_ratio": aspect_ratio,
            "size_bytes": validated.size_bytes,
            "color_mode": color_mode,
            "has_icc_profile": has_icc_profile,
        },
        "privacy": {
            "gps_present": gps_present,
            "exif_count": len(exif_entries),
            "metadata_stripped_hint": len(exif_entries) == 0,
            "retained_on_server": False,
        },
        "software_hints": detected_hints,
        "metadata": exif_entries[:40],
        "disclaimer": (
            "Embedded metadata can be easily edited, forged, or stripped by social platforms. "
            "Missing metadata or software keywords are contextual clues — never proof of authenticity or forgery."
        ),
    }


def compute_ela(raw_bytes: bytes, filename: str | None = None, quality: int = 90) -> Dict[str, Any]:
    """Compute a genuine in-memory Error Level Analysis (ELA) difference heatmap."""
    validated: ValidatedImage = validate_image_bytes(raw_bytes, filename=filename)
    q = max(50, min(98, int(quality)))

    # Downscale very large images slightly for responsive heatmap rendering & low RAM usage.
    work_img = validated.image.copy()
    max_side = 1024
    if max(work_img.size) > max_side:
        work_img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)

    # Re-encode to JPEG in memory at known quality level
    re_buf = io.BytesIO()
    work_img.save(re_buf, format="JPEG", quality=q)
    re_buf.seek(0)
    with Image.open(re_buf) as resaved:
        resaved_rgb = resaved.convert("RGB")
        diff = ImageChops.difference(work_img, resaved_rgb)

    # Real pixel difference statistics before brightness amplification
    stat = ImageStat.Stat(diff)
    mean_diff = sum(stat.mean) / 3.0
    std_diff = sum(stat.stddev) / 3.0
    max_diff = max(ext[1] for ext in stat.extrema)

    # Compute fraction of pixels with notable difference (> 15 out of 255 on grayscale diff)
    gray_diff = diff.convert("L")
    hist = gray_diff.histogram()
    total_px = max(1, sum(hist))
    high_px = sum(hist[16:])
    high_diff_pct = (high_px / total_px) * 100.0

    # Amplify difference map visually for human inspection
    scale = 15.0 if max_diff < 18 else max(4.0, min(18.0, 220.0 / max(1, max_diff)))
    ela_enhanced = ImageEnhance.Brightness(diff).enhance(scale)

    orig_out = io.BytesIO()
    work_img.save(orig_out, format="PNG")
    ela_out = io.BytesIO()
    ela_enhanced.save(ela_out, format="PNG")

    orig_b64 = base64.b64encode(orig_out.getvalue()).decode("ascii")
    ela_b64 = base64.b64encode(ela_out.getvalue()).decode("ascii")

    return {
        "status": "completed",
        "filename": validated.original_filename,
        "quality": q,
        "scale_factor": round(scale, 2),
        "dimensions": {"width": work_img.width, "height": work_img.height},
        "stats": {
            "mean_diff": round(mean_diff, 2),
            "std_diff": round(std_diff, 2),
            "max_diff": int(max_diff),
            "high_diff_pct": round(high_diff_pct, 2),
        },
        "original_data_uri": f"data:image/png;base64,{orig_b64}",
        "ela_data_uri": f"data:image/png;base64,{ela_b64}",
        "note": (
            "Error Level Analysis highlights differences in JPEG compression levels. "
            "Bright edges, text, or high-contrast areas naturally show higher ELA values. "
            "Uniformity does not guarantee authenticity, and PNG/WEBP images will show different patterns than JPEG."
        ),
    }


def scrub_metadata(raw_bytes: bytes, filename: str | None = None) -> tuple[bytes, str, str]:
    """Strip all EXIF, GPS, XMP, ICC, and text metadata by re-encoding raw RGB pixels."""
    validated: ValidatedImage = validate_image_bytes(raw_bytes, filename=filename)
    fmt = validated.detected_format
    out_buf = io.BytesIO()

    # Build a fresh clean image strictly from decoded pixel values (zero metadata attached).
    clean = Image.new("RGB", validated.image.size)
    clean.paste(validated.image)

    if fmt == "JPEG":
        clean.save(out_buf, format="JPEG", quality=92, optimize=True)
        mime = "image/jpeg"
        ext = "jpg"
    elif fmt == "WEBP":
        clean.save(out_buf, format="WEBP", quality=92)
        mime = "image/webp"
        ext = "webp"
    else:
        clean.save(out_buf, format="PNG", optimize=True)
        mime = "image/png"
        ext = "png"

    stem = validated.original_filename.rsplit(".", 1)[0] or "image"
    clean_name = f"clean-{stem}.{ext}"
    return out_buf.getvalue(), mime, clean_name
