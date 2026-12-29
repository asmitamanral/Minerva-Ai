"""MinervaAI local-only privacy-first security utilities.

Includes:
  1. analyze_email_headers() — parses SPF/DKIM/DMARC, Reply-To/Return-Path
     domain mismatches, and relay hops strictly from pasted headers (no DNS).
  2. decode_qr_image()       — decodes QR codes in memory and statically checks
     any extracted URL via analyze_url_risk() (NEVER fetches URLs).
  3. build_evidence_pdf()    — generates a printable PDF Evidence Case Bundle
     strictly in memory via fpdf2.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from email.parser import HeaderParser
from email.utils import parseaddr
from typing import Any, Dict, List, Optional

from backend.financial import analyze_url_risk
from backend.validation import validate_image_bytes

MAX_HEADER_CHARS = 50_000


def _extract_domain(addr: str) -> str:
    _, email_addr = parseaddr(addr or "")
    target = email_addr if "@" in email_addr else (addr or "")
    if "@" not in target:
        return ""
    return target.split("@", 1)[1].strip(" <>\"'").lower()


def _parse_auth_result(auth_text: str, mech: str) -> str:
    m = re.search(rf"\b{mech}\s*=\s*(pass|fail|softfail|neutral|none|temperror|permerror|bestguesspass)\b", auth_text, re.IGNORECASE)
    return m.group(1).lower() if m else "not_found"


def analyze_email_headers(raw_input: str) -> Dict[str, Any]:
    """Parse raw email headers or .eml prefix strictly in memory (zero DNS/network)."""
    text = (raw_input or "").strip()
    if len(text) < 10:
        raise ValueError("Please paste raw email headers (at least 10 characters).")
    if len(text) > MAX_HEADER_CHARS:
        raise ValueError(f"Header input exceeds maximum limit of {MAX_HEADER_CHARS} characters.")

    # Strip body if a full .eml was pasted
    header_block = re.split(r"\r?\n\r?\n", text, maxsplit=1)[0]
    msg = HeaderParser().parsestr(header_block)

    frm = str(msg.get("From", "")).strip()
    reply_to = str(msg.get("Reply-To", "")).strip()
    return_path = str(msg.get("Return-Path", "")).strip()
    to_hdr = str(msg.get("To", "")).strip()
    subject = str(msg.get("Subject", "")).strip()
    date_hdr = str(msg.get("Date", "")).strip()
    msg_id = str(msg.get("Message-ID", "")).strip()

    from_domain = _extract_domain(frm)
    reply_domain = _extract_domain(reply_to)
    return_domain = _extract_domain(return_path)

    auth_headers = " ; ".join(str(v) for v in msg.get_all("Authentication-Results", []))
    received_spf = " ; ".join(str(v) for v in msg.get_all("Received-SPF", []))

    spf = _parse_auth_result(auth_headers, "spf")
    if spf == "not_found" and received_spf:
        m = re.match(r"^\s*(pass|fail|softfail|neutral|none)\b", received_spf, re.IGNORECASE)
        if m:
            spf = m.group(1).lower()
    dkim = _parse_auth_result(auth_headers, "dkim")
    dmarc = _parse_auth_result(auth_headers, "dmarc")

    hops_raw = msg.get_all("Received", [])
    hops: List[str] = []
    for h in hops_raw[:12]:
        compact = re.sub(r"\s+", " ", str(h)).strip()
        hops.append(compact[:220] + ("…" if len(compact) > 220 else ""))

    score = 0
    indicators: List[Dict[str, str]] = []

    def add_ind(severity: str, signal: str, explanation: str) -> None:
        indicators.append({"severity": severity, "signal": signal, "explanation": explanation})

    # Auth checks
    for name, val, weight in (("SPF", spf, 24), ("DKIM", dkim, 24), ("DMARC", dmarc, 28)):
        if val in ("fail", "permerror"):
            score += weight
            add_ind("high", f"{name} check failed ({val})", f"The receiving server reported {name}={val}, which can indicate spoofing or unauthorized sending.")
        elif val in ("softfail",):
            score += 14
            add_ind("medium", f"{name} softfail", f"The sender IP was not strictly authorized ({name}=softfail).")
        elif val == "none":
            score += 6
            add_ind("low", f"No {name} policy/result", f"No {name} authentication record was present in the pasted headers.")

    # Mismatches
    if from_domain and reply_domain and from_domain != reply_domain and not reply_domain.endswith("." + from_domain):
        score += 26
        add_ind(
            "high",
            f"Reply-To domain mismatch ({from_domain} vs {reply_domain})",
            "Replies would go to a different domain than the displayed From address — a common phishing redirect.",
        )

    if from_domain and return_domain and from_domain != return_domain and not return_domain.endswith("." + from_domain):
        score += 14
        add_ind(
            "medium",
            f"Return-Path domain differs ({from_domain} vs {return_domain})",
            "Bounce address differs from From domain. Legitimate mailing lists sometimes do this, so check SPF/DKIM too.",
        )

    if not from_domain:
        add_ind("low", "No From domain parsed", "Make sure you pasted the full email headers including the 'From:' line.")

    score = min(100, score)
    if score >= 50:
        label = "Elevated spoofing indicators"
    elif score >= 20:
        label = "Caution — review header mismatches"
    else:
        label = "No strong header red flags observed"

    return {
        "status": "completed",
        "mode": "email_header_static_parse",
        "score": score,
        "assessment_label": label,
        "summary": {
            "from": frm or "Not found",
            "from_domain": from_domain or "—",
            "reply_to": reply_to or "Not present",
            "return_path": return_path or "Not present",
            "to": to_hdr or "Not found",
            "subject": subject or "Not found",
            "date": date_hdr or "Not found",
            "message_id": msg_id or "Not found",
        },
        "auth": {
            "spf": spf,
            "dkim": dkim,
            "dmarc": dmarc,
        },
        "hops": hops,
        "hop_count": len(hops_raw),
        "indicators": indicators,
        "limitations": [
            "Parsed strictly offline from pasted headers — no live DNS or server lookups are performed.",
            "Missing Authentication-Results does not automatically mean an email is fake; some mail clients omit them when copying.",
            "An attacker who controls a compromised legitimate account can still pass SPF/DKIM/DMARC.",
        ],
        "privacy": {"outbound_request_made": False, "retained_on_server": False},
    }


def decode_qr_image(raw_bytes: bytes, filename: Optional[str] = None) -> Dict[str, Any]:
    """Validate an uploaded image and decode QR/barcodes in memory with zero network access."""
    try:
        import zxingcpp
    except ImportError as exc:
        raise RuntimeError("QR decoding library (zxing-cpp) is not installed.") from exc

    validated = validate_image_bytes(raw_bytes, filename)
    barcodes = zxingcpp.read_barcodes(validated.image)

    results: List[Dict[str, Any]] = []
    for bc in barcodes[:10]:
        text = (bc.text or "").strip()
        fmt = str(bc.format)
        is_url = bool(re.match(r"^https?://", text, re.IGNORECASE) or re.match(r"^www\.", text, re.IGNORECASE))
        url_assessment = None
        if is_url:
            try:
                url_assessment = analyze_url_risk(text)
            except ValueError:
                url_assessment = None
        results.append({
            "format": fmt,
            "text": text,
            "is_url": is_url,
            "url_assessment": url_assessment,
        })

    return {
        "status": "completed",
        "mode": "qr_safe_decode",
        "filename": validated.original_filename,
        "code_count": len(results),
        "codes": results,
        "limitations": [
            "QR contents are decoded purely in memory — MinervaAI never opens or visits any decoded URL.",
            "A QR code that points to a short-looking or HTTPS link can still lead to a malicious or credential-harvesting page.",
        ],
        "privacy": {"outbound_request_made": False, "retained_on_server": False},
    }


def _safe_pdf_text(val: Any) -> str:
    """Keep printable Latin-1 text so core Helvetica PDF fonts never fail."""
    s = str(val or "").replace("\r", " ")
    s = s.replace("\u2014", "-").replace("\u2013", "-").replace("\u2022", "*")
    s = s.replace("\u2018", "'").replace("\u2019", "'").replace("\u201c", '"').replace("\u201d", '"')
    return s.encode("latin-1", "replace").decode("latin-1")


def build_evidence_pdf(payload: Dict[str, Any]) -> bytes:
    """Generate a clean printable PDF Evidence Case Bundle in memory."""
    from fpdf import FPDF

    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=16)
    pdf.add_page()

    # Header bar
    pdf.set_fill_color(10, 12, 24)
    pdf.rect(0, 0, 210, 28, style="F")
    pdf.set_xy(14, 7)
    pdf.set_text_color(0, 240, 255)
    pdf.set_font("Helvetica", "B", 16)
    pdf.cell(0, 8, "MinervaAI - Evidence Case Bundle", new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(14)
    pdf.set_text_color(200, 210, 225)
    pdf.set_font("Helvetica", "", 9)
    exported_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    pdf.cell(0, 5, _safe_pdf_text(f"Generated locally: {exported_at}  |  Zero server retention"), new_x="LMARGIN", new_y="NEXT")

    pdf.ln(14)
    pdf.set_text_color(20, 24, 30)

    def section_title(label: str) -> None:
        pdf.set_font("Helvetica", "B", 11)
        pdf.set_text_color(10, 90, 140)
        pdf.cell(0, 7, _safe_pdf_text(label), new_x="LMARGIN", new_y="NEXT")
        pdf.set_draw_color(180, 200, 215)
        pdf.line(10, pdf.get_y(), 200, pdf.get_y())
        pdf.ln(2)
        pdf.set_text_color(25, 28, 34)
        pdf.set_font("Helvetica", "", 10)

    def kv(k: str, v: Any) -> None:
        pdf.set_font("Helvetica", "B", 9.5)
        pdf.cell(42, 6, _safe_pdf_text(k + ":"), new_x="RIGHT")
        pdf.set_font("Helvetica", "", 9.5)
        pdf.multi_cell(0, 6, _safe_pdf_text(v or "-"), new_x="LMARGIN", new_y="NEXT")

    section_title("1. Incident Summary")
    kv("Case / Incident ID", payload.get("id", "N/A"))
    kv("Title", payload.get("title", "Untitled Incident"))
    kv("Category", payload.get("category", "General"))
    kv("Status", payload.get("status", "Open"))
    kv("Created / Logged", payload.get("created_at", exported_at))
    kv("Reference URL", payload.get("url", "None provided"))
    pdf.ln(3)

    section_title("2. User Notes & Preserved Context")
    pdf.multi_cell(0, 6, _safe_pdf_text(payload.get("notes") or "No additional notes recorded."), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(3)

    hashes = payload.get("hashes") or {}
    if hashes or payload.get("report_id"):
        section_title("3. Linked Forensics & Report References")
        if payload.get("report_id"):
            kv("Report ID", payload.get("report_id"))
        if payload.get("score") is not None:
            kv("Signal / Score", payload.get("score"))
        if hashes.get("sha256"):
            kv("SHA-256 Hash", hashes.get("sha256"))
        if hashes.get("md5"):
            kv("MD5 Hash", hashes.get("md5"))
        pdf.ln(3)

    section_title("4. Official Reporting Portals")
    portals = [
        "India NCRP: https://cybercrime.gov.in  (Financial Fraud Helpline: 1930)",
        "US FBI IC3: https://www.ic3.gov",
        "US FTC ReportFraud: https://reportfraud.ftc.gov",
        "Intimate Imagery Removal (Adult): https://stopncii.org",
        "Minor Imagery Removal: https://takeitdown.ncmec.org",
    ]
    for p in portals:
        pdf.multi_cell(0, 5.5, _safe_pdf_text(f"* {p}"), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(4)

    pdf.set_fill_color(242, 245, 248)
    pdf.set_font("Helvetica", "I", 8.5)
    pdf.set_text_color(70, 78, 90)
    disclaimer = (
        "DISCLAIMER: This document is a user-generated evidence organization summary prepared locally by MinervaAI. "
        "It does NOT constitute legal advice, forensic certification, or definitive proof of fraud or authenticity. "
        "Always retain original untouched files alongside their cryptographic hashes when submitting reports to law enforcement or platforms."
    )
    pdf.multi_cell(0, 5, _safe_pdf_text(disclaimer), fill=True, new_x="LMARGIN", new_y="NEXT")

    return bytes(pdf.output())
