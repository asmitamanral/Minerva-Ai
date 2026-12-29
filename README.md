# MinervaAI — Digital Trust & Identity Protection

**Author:** Asmita Manral

A privacy-first, cyberpunk-themed web application for analyzing AI-generated media, inspecting digital forensics, assessing phishing & financial scams, learning cyber-hygiene, and organizing identity-protection evidence.

## Key Features
- **AI Image Detection Lab** — live CPU inference via pinned `abacusai/Smaug-AI-Image-Detector` (in-memory, zero server retention) + **3×3 Region Sensitivity Heatmap** + **Unified Multi-Signal Report** (unblended signals).
- **AI-Generated Text / Essay Detector** — lazy-loaded pinned `openai-community/roberta-base-openai-detector` (CPU-safe, in-memory).
- **Image Forensics Lab** — SHA-256 / MD5 hashing, EXIF/PNG/GPS inspection, JPEG Error Level Analysis (ELA) heatmap with split curtain, in-memory metadata scrubber, and on-device **Side-by-Side Multi-Image & SHA-256 Compare**.
- **Financial Safety Centre (7 Tabs)** — Phishing & Message heuristics, Static Phishing URL Checker (zero outbound requests), Transaction Risk Pre-Payment Checklist, Voice Scam Lab (local Web Audio waveform + lazy-loaded `MelodyMachine/Deepfake-audio-detection-V2`), Scam Intelligence Centre, Offline Email Header (`SPF`/`DKIM`/`DMARC`) Analyzer, and Safe QR Code Decoder (`zxing-cpp`).
- **Cyber Awareness Academy** — verified 2024 FBI IC3 / FTC / CERT-In statistics, Canvas charts, 6 deep-dive lessons with quizzes, and Interactive Narrated Briefing Player (portraits + waveform + captions + optional Web Speech narration).
- **Legal Rights & Action Playbook** — 4-step response timeline, official reporting portals (`cybercrime.gov.in` / `1930`, `ic3.gov`, `reportfraud.ftc.gov`, `stopncii.org`, `takeitdown.ncmec.org`), and offline **English / Hindi (`EN / हिंदी`)** toggle.
- **Identity Vault** — readiness checklist, incident CRUD, Platform Takedown Draft Generator, and printable **PDF Evidence Case Bundle Export** (`fpdf2`).
- **Local Authentication** — SQLite + `hashlib.scrypt` salted password hashing + `HttpOnly; SameSite=Lax` hashed session cookies.
- **Cloud GPU Offload Worker** (`cloud_gpu/`) — ready-to-run Google Colab T4 / Modal scripts for frame-by-frame video deepfake detection, threshold calibration, and multilingual scam-classifier fine-tuning.

## Local Quick Start (Windows PowerShell)

```powershell
python -m venv .venv
.\.venv\Scripts\pip install -r backend\requirements.txt
# Optional CPU ML stack:
# .\.venv\Scripts\pip install -r backend\requirements-ml.txt

$env:MINERVAAI_ENV = "development"
.\.venv\Scripts\uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000`.

## Deployment Note (Vercel + Firebase)
- **Vercel** is great for hosting the frontend (`frontend/`) and lightweight API routes, while **Firebase Auth + Firestore** can replace the local SQLite auth (`backend/auth.py`) and browser `localStorage` vault for multi-device sync.
- Heavy PyTorch ML models (`Smaug`, `RoBERTa`, `wav2vec2`) exceed standard serverless bundle limits — run those on a dedicated backend / Cloud GPU worker (`cloud_gpu/cloud_worker.py`) and connect via `MINERVAAI_CLOUD_GPU_URL` and `MINERVAAI_CLOUD_GPU_TOKEN`.
