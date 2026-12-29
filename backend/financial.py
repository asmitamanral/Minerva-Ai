"""MinervaAI Financial Safety Centre — static heuristic risk analyzers.

Principles (aligned with MinervaAI Responsible AI rules):
- Zero outbound network requests: URLs are NEVER fetched, pinged, or resolved.
- Zero retention: message text and URLs are processed strictly in memory.
- Honest framing: heuristic signal scores indicate *observed patterns*, NEVER
  definitive proof of fraud or guarantee of safety.
"""

from __future__ import annotations

import ipaddress
import re
from typing import Dict, List, Tuple
from urllib.parse import urlparse

MAX_MESSAGE_CHARS = 8000
MAX_URL_CHARS = 2048

URL_EXTRACT_RE = re.compile(r"(?:https?://|www\.)[^\s<>\"')\]]+", re.IGNORECASE)

# Rule format: (pattern, category, weight, severity, signal_title, explanation)
MESSAGE_RULES: List[Tuple[str, str, int, str, str, str]] = [
    # Urgency / pressure tactics
    (
        r"\b(immediate(?:ly)?|urgent(?:ly)?|right now|act now|asap|within\s+\d+\s*(?:min|minute|hour|hr)s?|last chance|final notice|expires?\s+today)\b",
        "urgency",
        18,
        "medium",
        "Urgent language detected",
        "Time-pressure phrasing is commonly used to rush decisions before you verify independently — though legitimate alerts can occasionally use urgency too.",
    ),
    (
        r"\b(account\s+(?:restrictions?|restricted|suspended|suspension|locked|frozen|blocked|deactivated)|avoid\s+account\s+(?:restrictions?|suspension)|will\s+be\s+closed|legal\s+action|arrest\s+warrant|digital\s+arrest)\b",
        "urgency",
        22,
        "high",
        "Threat or account-restriction pressure",
        "Warnings of sudden account locks, penalties, or legal/arrest threats create fear to bypass calm verification.",
    ),
    # Credential / sensitive data requests
    (
        r"\b(otp|one[- ]time\s+pass(?:word|code)|pin|cvv|passcode|password|seed\s+phrase|recovery\s+phrase|private\s+key|ssn|aadhaar|pan\s+number)\b",
        "credentials",
        28,
        "high",
        "Sensitive credential or secret requested",
        "Legitimate banks and agencies do not ask you to share OTPs, passwords, PINs, CVVs, or wallet recovery phrases via chat, SMS, or email.",
    ),
    (
        r"\b(verify\s+(?:your\s+)?(?:account|identity|kyc|card|bank)|update\s+kyc|confirm\s+your\s+details|login\s+to\s+verify)\b",
        "credentials",
        16,
        "medium",
        "Account verification prompt",
        "Requests asking you to 'verify' or 'update KYC' via an inbound message should be checked directly inside the official app or website.",
    ),
    # Payment / money transfer requests
    (
        r"\b(gift\s+card|itunes\s+card|steam\s+card|crypto(?:currency)?|bitcoin|usdt|wallet\s+address|wire\s+transfer|upi\s+collect|approve\s+payment|processing\s+fee|refundable\s+deposit|security\s+deposit|clearance\s+fee|escrow\s+account)\b",
        "payment",
        28,
        "high",
        "High-risk payment method or fee indicator",
        "Requests for gift cards, crypto, wire transfers, UPI collect approvals, or upfront 'clearance/security' fees are difficult or impossible to reverse.",
    ),
    (
        r"\b(refund|cashback|lottery|prize|winner|claim\s+your\s+reward|overdue\s+invoice|unpaid\s+bill|wrong\s+transfer)\b",
        "payment",
        15,
        "medium",
        "Financial lure or unexpected billing claim",
        "Unexpected refunds, prizes, or urgent invoice notices are frequent hooks for redirecting payments or stealing card details.",
    ),
    # Impersonation indicators
    (
        r"\b(bank\s+account|fraud\s+department|support\s+team|customer\s+care|security\s+team|irs|tax\s+office|customs|police|cyber\s+cell|cbi|fedex|dhl|parcel\s+held|hr\s+department|recruiter)\b",
        "impersonation",
        12,
        "medium",
        "Authority or organization impersonation cue",
        "The message references a trusted institution or support team. Sender identity cannot be confirmed from message text alone.",
    ),
    # Suspicious job offer patterns
    (
        r"\b(earn\s+[\$₹€£]?\s*\d{3,}|guaranteed\s+income|daily\s+payout|no\s+experience\s+(?:needed|required)|work\s+from\s+home\s+(?:part[- ]time|daily)|like\s+and\s+subscribe|rate\s+hotels|simple\s+tasks)\b",
        "job_offer",
        22,
        "high",
        "Unusually high pay / task-scam language",
        "Offers promising high daily payouts for simple tasks (liking videos, rating products) or no experience are common task-scam lures.",
    ),
    (
        r"\b(whatsapp|telegram|signal)\s*(?:only|interview|hr|manager|contact|us)|contact\s+(?:on|via)\s+(?:whatsapp|telegram)\b",
        "job_offer",
        18,
        "medium",
        "Off-platform messaging redirect",
        "Moving banking, support, or job interviews exclusively onto WhatsApp or Telegram bypasses official corporate verification.",
    ),
]

SUSPICIOUS_TLDS = {
    "xyz", "top", "click", "zip", "mov", "shop", "support", "tk", "ml", "ga",
    "cf", "gq", "work", "buzz", "rest", "loan", "icu", "monster", "quest",
}

URL_SHORTENERS = {
    "bit.ly", "tinyurl.com", "t.co", "rb.gy", "is.gd", "shorturl.at",
    "ow.ly", "buff.ly", "cutt.ly", "tiny.cc",
}

BRAND_KEYWORDS = (
    "paypal", "chase", "wellsfargo", "citibank", "bankofamerica", "hsbc",
    "barclays", "sbi", "hdfc", "icici", "axisbank", "kotak", "paytm", "phonepe",
    "gpay", "amazon", "apple", "microsoft", "google", "netflix", "fedex", "dhl",
    "binance", "coinbase", "metamask", "irs", "gov",
)

SENSITIVE_PATH_TERMS = (
    "login", "signin", "verify", "verification", "kyc", "update", "secure",
    "account", "password", "reset", "wallet", "claim", "refund", "unlock",
)

OFFICIAL_SENDER_HINT_DOMAINS = (
    "gov", "edu", "ac.in", "gov.in", "ftc.gov", "ic3.gov", "cybercrime.gov.in",
)


def _classify_score(score: int) -> Tuple[str, str]:
    if score >= 55:
        return "elevated_indicators", "Potentially suspicious"
    if score >= 25:
        return "mixed_signals", "Caution — mixed indicators"
    return "low_indicators", "Low indicators observed"


def _add_indicator(
    indicators: List[Dict[str, str]],
    category: str,
    severity: str,
    signal: str,
    explanation: str,
) -> None:
    indicators.append({
        "category": category,
        "severity": severity,
        "signal": signal,
        "explanation": explanation,
    })


def analyze_url_risk(raw_url: str) -> Dict[str, object]:
    """Perform static URL structure inspection with ZERO network requests."""
    url = (raw_url or "").strip()
    if not url:
        raise ValueError("Please enter a URL to inspect.")
    if len(url) > MAX_URL_CHARS:
        raise ValueError(f"URL exceeds maximum length of {MAX_URL_CHARS} characters.")

    candidate = url if re.match(r"^https?://", url, re.IGNORECASE) else f"http://{url}"
    had_explicit_scheme = bool(re.match(r"^https?://", url, re.IGNORECASE))
    parsed = urlparse(candidate)
    host = (parsed.hostname or "").lower()
    if not host or "." not in host and not _is_ip(host):
        raise ValueError("Could not parse a valid domain or host from the input.")

    score = 0
    indicators: List[Dict[str, str]] = []
    category_scores: Dict[str, int] = {"link": 0, "impersonation": 0, "credentials": 0}

    # Scheme check
    if had_explicit_scheme and parsed.scheme.lower() == "http":
        score += 18
        category_scores["link"] += 18
        _add_indicator(
            indicators, "link", "medium",
            "Unencrypted HTTP connection",
            "Legitimate banking and login pages use HTTPS. HTTP transmits data without encryption.",
        )

    # Userinfo '@' trick
    if "@" in (parsed.netloc or ""):
        score += 32
        category_scores["link"] += 32
        _add_indicator(
            indicators, "link", "high",
            "Embedded '@' authority trick",
            "URLs containing '@' before the real hostname can disguise the true destination domain.",
        )

    # IP address host
    if _is_ip(host):
        score += 30
        category_scores["link"] += 30
        _add_indicator(
            indicators, "link", "high",
            "Raw IP address instead of domain",
            "Direct IP links are rarely used by consumer banks or major services and are common in phishing kits.",
        )

    # Punycode / IDN homograph indicator
    if "xn--" in host:
        score += 26
        category_scores["impersonation"] += 26
        _add_indicator(
            indicators, "impersonation", "high",
            "Punycode (IDN) characters detected",
            "Internationalized domain labels ('xn--') can sometimes imitate Latin letters in well-known brands.",
        )

    # URL shortener
    if host in URL_SHORTENERS or any(host.endswith("." + s) for s in URL_SHORTENERS):
        score += 16
        category_scores["link"] += 16
        _add_indicator(
            indicators, "link", "medium",
            "Shortened URL hides final destination",
            "URL shorteners mask where a link actually redirects. Avoid entering credentials after following shortened links.",
        )

    # Suspicious TLD
    tld = host.rsplit(".", 1)[-1] if "." in host else ""
    if tld in SUSPICIOUS_TLDS:
        score += 20
        category_scores["link"] += 20
        _add_indicator(
            indicators, "link", "medium",
            f"Higher-risk top-level domain (.{tld})",
            f"The .{tld} TLD is frequently abused for short-lived phishing domains, though legitimate sites can occasionally use it.",
        )

    # Excessive subdomains
    labels = host.split(".")
    if len(labels) >= 4:
        score += 14
        category_scores["link"] += 14
        _add_indicator(
            indicators, "link", "medium",
            f"Deep subdomain chain ({len(labels)} labels)",
            "Phishing URLs often place trusted brand names inside subdomains before a completely unrelated root domain.",
        )

    # Brand lookalike / hyphenated brand pattern
    root_label = labels[-2] if len(labels) >= 2 else host
    matched_brands = [b for b in BRAND_KEYWORDS if b in host]
    if matched_brands and ("-" in root_label or len(labels) >= 3 or tld in SUSPICIOUS_TLDS):
        brand_str = ", ".join(matched_brands[:2])
        score += 26
        category_scores["impersonation"] += 26
        _add_indicator(
            indicators, "impersonation", "high",
            f"Possible brand lookalike pattern ({brand_str})",
            "A well-known brand keyword appears alongside hyphens, extra subdomains, or a non-standard domain structure. Always verify the exact root domain.",
        )

    # Sensitive path / query terms
    full_path = f"{parsed.path}?{parsed.query}".lower()
    hit_terms = [t for t in SENSITIVE_PATH_TERMS if t in full_path]
    if hit_terms:
        pts = min(20, 8 + len(hit_terms) * 4)
        score += pts
        category_scores["credentials"] += pts
        _add_indicator(
            indicators, "credentials", "medium",
            f"Sensitive action keywords in path ({', '.join(hit_terms[:3])})",
            "The URL path references login, verification, KYC, or refund actions — confirm you reached it via an official bookmark.",
        )

    # Unusual port
    if parsed.port and parsed.port not in (80, 443):
        score += 16
        category_scores["link"] += 16
        _add_indicator(
            indicators, "link", "medium",
            f"Non-standard port (:{parsed.port})",
            "Consumer financial sites rarely use custom port numbers in customer-facing links.",
        )

    # Very long URL
    if len(url) > 110:
        score += 10
        category_scores["link"] += 10
        _add_indicator(
            indicators, "link", "low",
            "Unusually long URL string",
            "Overly long URLs can obscure the real destination or carry tracking/obfuscation tokens.",
        )

    # Honest positive note if official government domain
    if any(host == d or host.endswith("." + d) for d in OFFICIAL_SENDER_HINT_DOMAINS):
        score = max(0, score - 12)

    score = min(100, score)
    risk_level, label = _classify_score(score)

    recommendations = [
        "Never visit an unfamiliar link directly from an SMS, email, or DM — open the official app or type the verified domain manually.",
        "Check the exact registered root domain (the two labels immediately before the path).",
    ]
    if score >= 25:
        recommendations.append("If you already entered credentials or approved a payment, change passwords immediately and contact your bank via its official number.")

    return {
        "status": "completed",
        "mode": "url_static_inspection",
        "input_url": url,
        "parsed_host": host,
        "scheme": parsed.scheme.lower() if had_explicit_scheme else "unspecified",
        "score": score,
        "score_label": "Heuristic URL signal score (not proof of safety or fraud)",
        "risk_level": risk_level,
        "assessment_label": label,
        "category_scores": category_scores,
        "indicators": indicators,
        "limitations": [
            "Static structure inspection only — MinervaAI never visits, fetches, or resolves submitted URLs.",
            "A low indicator score does NOT guarantee a website is safe (newly registered clean-looking phishing domains can still score low).",
            "A higher score reflects structural risk patterns, not definitive proof of malicious intent.",
        ],
        "recommendations": recommendations,
        "privacy": {"outbound_request_made": False, "retained_on_server": False},
    }


def analyze_financial_message(
    text: str,
    claimed_sender: str = "",
    context: str = "general",
) -> Dict[str, object]:
    """Analyze suspicious SMS, email, DM, or job-offer text strictly in memory."""
    message = (text or "").strip()
    if len(message) < 6:
        raise ValueError("Please paste at least a short message (6+ characters) to analyze.")
    if len(message) > MAX_MESSAGE_CHARS:
        raise ValueError(f"Message exceeds maximum length of {MAX_MESSAGE_CHARS} characters.")

    score = 0
    indicators: List[Dict[str, str]] = []
    category_scores: Dict[str, int] = {
        "urgency": 0,
        "credentials": 0,
        "payment": 0,
        "impersonation": 0,
        "job_offer": 0,
        "link": 0,
    }

    for pattern, category, weight, severity, title, explanation in MESSAGE_RULES:
        if re.search(pattern, message, re.IGNORECASE):
            score += weight
            category_scores[category] += weight
            _add_indicator(indicators, category, severity, title, explanation)

    # Check claimed sender mismatch / unverified hint
    sender = (claimed_sender or "").strip()
    if sender:
        if re.search(r"gmail\.com|yahoo\.com|outlook\.com|hotmail\.com|proton\.me", sender, re.IGNORECASE):
            if context in ("bank", "payment", "impersonation") or category_scores["impersonation"] > 0:
                score += 20
                category_scores["impersonation"] += 20
                _add_indicator(
                    indicators, "impersonation", "high",
                    "Free webmail sender claiming institutional role",
                    "Major banks, government agencies, and enterprise HR teams rarely conduct urgent account verification from personal webmail domains.",
                )
        elif re.match(r"^\+?\d[\d\s\-]{6,}$", sender):
            if category_scores["urgency"] > 0 or category_scores["credentials"] > 0:
                score += 12
                category_scores["impersonation"] += 12
                _add_indicator(
                    indicators, "impersonation", "medium",
                    "Unverified numeric phone sender",
                    "Caller IDs and SMS sender numbers can be spoofed. Do not rely on the displayed number to verify identity.",
                )
    else:
        if category_scores["impersonation"] > 0 or category_scores["credentials"] > 0:
            _add_indicator(
                indicators, "impersonation", "low",
                "Sender identity not verified",
                "MinervaAI cannot verify who truly sent this message from text alone. Confirm through an official independent channel.",
            )

    # Extract and statically inspect embedded URLs (zero network calls)
    raw_urls = URL_EXTRACT_RE.findall(message)[:5]
    extracted_urls: List[Dict[str, object]] = []
    max_url_score = 0
    for u in raw_urls:
        clean_u = u.rstrip(".,;:!?")
        try:
            u_res = analyze_url_risk(clean_u)
            extracted_urls.append({
                "url": clean_u,
                "parsed_host": u_res["parsed_host"],
                "score": u_res["score"],
                "assessment_label": u_res["assessment_label"],
                "indicator_count": len(u_res["indicators"]),
            })
            max_url_score = max(max_url_score, int(u_res["score"]))
        except ValueError:
            continue

    if extracted_urls:
        link_pts = max(10, min(28, int(max_url_score * 0.45))) if max_url_score >= 25 else 8
        score += link_pts
        category_scores["link"] += link_pts
        _add_indicator(
            indicators, "link",
            "high" if max_url_score >= 55 else "medium",
            f"Embedded link detected ({len(extracted_urls)})",
            "Inbound messages with action links carry elevated phishing risk. Inspect the exact root domain or avoid clicking altogether.",
        )

    score = min(100, score)

    # Explicitly enforce the non-false-accusation rule:
    # Urgent language alone should never label a message as definitively fraudulent.
    only_urgency = (
        category_scores["urgency"] > 0
        and category_scores["credentials"] == 0
        and category_scores["payment"] == 0
        and category_scores["link"] == 0
        and category_scores["job_offer"] == 0
    )
    if only_urgency and score >= 25:
        assessment_label = "Urgent tone — verify independently"
        risk_level = "mixed_signals"
    else:
        risk_level, assessment_label = _classify_score(score)

    recommendations = [
        "Do not share passwords, OTPs, PINs, or approve any payment based solely on this message.",
        "Contact the claimed organization using independently verified contact details (official app, card back, or bookmarked site).",
    ]
    if context == "job_offer" or category_scores["job_offer"] > 0:
        recommendations.append("Never pay upfront fees, deposit checks, or accept WhatsApp-only task offers without verifying on the company's official careers page.")
    if score >= 55:
        recommendations.append("If you suspect active impersonation or loss, preserve untouched screenshots, log this inside Identity Vault, and report via cybercrime.gov.in (1930 in India) or ic3.gov / reportfraud.ftc.gov (US).")

    return {
        "status": "completed",
        "mode": "message_heuristic_analysis",
        "context": context,
        "claimed_sender": sender or "Not provided",
        "score": score,
        "score_label": "Heuristic indicator score (not fraud probability)",
        "risk_level": risk_level,
        "assessment_label": assessment_label,
        "category_scores": category_scores,
        "indicators": indicators,
        "extracted_urls": extracted_urls,
        "limitations": [
            "Heuristic pattern analysis only — it does NOT prove a message is fraudulent or guarantee it is legitimate.",
            "Urgent language alone never proves fraud; genuine bank alerts can also sound urgent.",
            "MinervaAI does not verify sender telecom/SPF/DKIM headers or visit embedded URLs.",
        ],
        "recommendations": recommendations,
        "privacy": {"outbound_request_made": False, "retained_on_server": False},
    }


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
        return True
    except ValueError:
        return False
