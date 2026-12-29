"""Strict server-side image validation without persisting uploaded files."""

from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Tuple

from PIL import Image, ImageOps, UnidentifiedImageError

from backend.config import (
    ALLOWED_FORMATS,
    ALLOWED_MIME_TYPES,
    MAX_FILE_SIZE_BYTES,
    MAX_IMAGE_PIXELS,
    MIN_IMAGE_DIMENSION,
)

# Guard Pillow against decompression bombs at the library level as well.
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS


class ImageValidationError(Exception):
    """Raised when an uploaded file fails safety or format validation."""

    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


@dataclass(frozen=True)
class ValidatedImage:
    """Validated in-memory image metadata and decoded RGB Pillow image."""

    image: Image.Image
    detected_format: str
    mime_type: str
    width: int
    height: int
    megapixels: float
    size_bytes: int
    original_filename: str


def sanitize_display_filename(filename: str | None) -> str:
    """Strip directory components and control characters; never used as a storage path."""
    if not filename:
        return "uploaded-image"
    # Take basename across both POSIX and Windows separators.
    base = filename.replace("\\", "/").split("/")[-1].strip()
    cleaned = "".join(ch for ch in base if ch.isprintable() and ch not in {'<', '>', '"', "'", "\x00"})
    return (cleaned[:120] or "uploaded-image")


def validate_image_bytes(raw_bytes: bytes, filename: str | None = None) -> ValidatedImage:
    """Validate raw uploaded bytes strictly by content rather than file extension.

    Raises ImageValidationError with an appropriate HTTP status code on failure.
    """
    safe_name = sanitize_display_filename(filename)

    if not raw_bytes:
        raise ImageValidationError(
            code="EMPTY_FILE",
            message="The uploaded file is empty. Please select a JPEG, PNG, or WEBP image.",
            status_code=400,
        )

    size_bytes = len(raw_bytes)
    if size_bytes > MAX_FILE_SIZE_BYTES:
        max_mb = MAX_FILE_SIZE_BYTES / (1024 * 1024)
        actual_mb = size_bytes / (1024 * 1024)
        raise ImageValidationError(
            code="FILE_TOO_LARGE",
            message=(
                f"This file is {actual_mb:.2f} MB, which exceeds the {max_mb:.0f} MB prototype limit. "
                "Please upload a smaller image."
            ),
            status_code=413,
        )

    try:
        with Image.open(io.BytesIO(raw_bytes)) as probe:
            detected_format = (probe.format or "").upper()
            if detected_format not in ALLOWED_FORMATS:
                raise ImageValidationError(
                    code="UNSUPPORTED_FORMAT",
                    message=(
                        f"Unsupported image format ({detected_format or 'unknown'}). "
                        "MinervaAI currently accepts JPEG, PNG, and WEBP images."
                    ),
                    status_code=415,
                )
            width, height = probe.size
            if width < MIN_IMAGE_DIMENSION or height < MIN_IMAGE_DIMENSION:
                raise ImageValidationError(
                    code="IMAGE_TOO_SMALL",
                    message=(
                        f"This image ({width}x{height} px) is too small to analyze reliably. "
                        f"Please upload an image at least {MIN_IMAGE_DIMENSION}x{MIN_IMAGE_DIMENSION} pixels."
                    ),
                    status_code=422,
                )
            total_pixels = width * height
            if total_pixels > MAX_IMAGE_PIXELS:
                mp = total_pixels / 1_000_000
                max_mp = MAX_IMAGE_PIXELS / 1_000_000
                raise ImageValidationError(
                    code="IMAGE_TOO_LARGE_DIMENSIONS",
                    message=(
                        f"This image has {mp:.1f} megapixels ({width}x{height}), "
                        f"which exceeds the {max_mp:.0f}-megapixel safety limit."
                    ),
                    status_code=422,
                )
            # Force full structural verification of the image stream.
            probe.verify()
    except ImageValidationError:
        raise
    except Image.DecompressionBombError as exc:
        raise ImageValidationError(
            code="IMAGE_TOO_LARGE_DIMENSIONS",
            message="This image exceeds the maximum safe pixel limit and was rejected.",
            status_code=422,
        ) from exc
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        raise ImageValidationError(
            code="INVALID_IMAGE",
            message=(
                "The uploaded file could not be decoded as a valid image. "
                "The file may be corrupted or not actually a JPEG, PNG, or WEBP image."
            ),
            status_code=400,
        ) from exc

    # Re-open and decode into RGB safely in memory (handling EXIF orientation).
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            oriented = ImageOps.exif_transpose(img)
            try:
                rgb_image = oriented.convert("RGB")
                rgb_image.load()
                final_w, final_h = rgb_image.size
            finally:
                if oriented is not img:
                    oriented.close()
    except Exception as exc:
        raise ImageValidationError(
            code="IMAGE_DECODE_FAILED",
            message="The image passed initial checks but failed to decode safely.",
            status_code=400,
        ) from exc

    return ValidatedImage(
        image=rgb_image,
        detected_format=detected_format,
        mime_type=ALLOWED_MIME_TYPES[detected_format],
        width=final_w,
        height=final_h,
        megapixels=round((final_w * final_h) / 1_000_000, 2),
        size_bytes=size_bytes,
        original_filename=safe_name,
    )
