"""Generate all 6 MinervaAI Academy narrated MP4 video lessons with natural voiceover.

Uses free `edge-tts` (natural Microsoft neural voice) + `ffmpeg` to produce real
MP4 videos with sound and smooth subtle motion using your 3 editorial portraits.

Run on Google Colab (takes ~60 seconds total, zero GPU/signup needed):
    !pip install -q edge-tts
    !apt-get -y -qq install ffmpeg
    !python generate_academy_videos.py --assets ./assets --out ./videos
    # Then zip & download:
    # !zip -r minerva_videos.zip ./videos
"""

from __future__ import annotations

import argparse
import asyncio
import subprocess
from pathlib import Path

VOICE = "en-US-AriaNeural"  # Natural warm presenter voice

LESSONS = [
    (
        "ai-detection",
        "hero-identity.jpg",
        "Welcome to MinervaAI Academy. Today we are looking at how AI image detectors actually work, and why you should never treat a score as proof. Detectors like Smaug compare visual texture and lighting patterns against training data. A score of zero point nine two does not mean an image is legally proven fake. Heavy social media compression, beauty filters, and screenshots can all cause false alarms. Always pair an automated score with source checks, metadata inspection, and human judgment.",
    ),
    (
        "metadata",
        "closing-profile.jpg",
        "Every raw photo from your phone can carry invisible EXIF metadata, including your device model, exact timestamp, and sometimes GPS coordinates. Before sharing personal photos publicly, run them through MinervaAI Forensics Lab scrubber to strip hidden tags. On the other hand, if you receive a suspicious file as evidence, never scrub it first. Record its SHA-256 fingerprint so you can prove the original stayed untouched.",
    ),
    (
        "impersonation",
        "closing-refract.jpg",
        "Modern impersonation scams often rely on fear and urgency. In 2024 alone, imposter scams accounted for nearly three billion dollars in reported FTC losses. Remember this simple rule: real banks, police, and government agencies will never conduct a digital arrest over video call, demand secrecy, or ask for clearance transfers. If a message threatens your account, stop, hang up, and call back using an official verified number.",
    ),
    (
        "hardening",
        "hero-identity.jpg",
        "You can dramatically lower your risk of account takeover in ten minutes. Start with strong unique passwords stored in a password manager. Switch from SMS codes to an authenticator app or passkey for two-factor authentication. Turn on SIM-swap protection with your mobile carrier, and save your offline recovery keys somewhere safe.",
    ),
    (
        "deepfake-basics",
        "closing-profile.jpg",
        "Just a few seconds of public video can now be used to clone someone's voice. Because visual flaws are getting harder to spot, focus on context instead of pixels. Agree on a private family or team safe word for emergency or money requests, and always verify urgent invoice or bank changes over a second independent channel.",
    ),
    (
        "recovery",
        "closing-refract.jpg",
        "If you discover a fake profile or altered image using your identity, stay calm and follow this order. First fifteen minutes: preserve untouched screenshots, exact URLs, and SHA-256 hashes before confronting anyone. Next fifteen: lock down passwords, rotate two-factor authentication, and alert your bank if money is at risk. Final thirty: file platform takedowns using Identity Vault's draft generator and report on official portals like cybercrime.gov.in, helpline 1930, ic3.gov, or stopncii.org.",
    ),
]


async def synth(text: str, mp3_path: Path, voice: str) -> None:
    import edge_tts

    comm = edge_tts.Communicate(text, voice)
    await comm.save(str(mp3_path))


def render_mp4(img_path: Path, mp3_path: Path, mp4_path: Path) -> None:
    # Smooth subtle Ken Burns zoom + full AAC audio track, H.264 browser-compatible MP4
    cmd = [
        "ffmpeg", "-y",
        "-loop", "1", "-i", str(img_path),
        "-i", str(mp3_path),
        "-vf",
        "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,"
        "zoompan=z='min(zoom+0.0005,1.08)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1280x720:fps=25",
        "-c:v", "libx264", "-tune", "stillimage", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k",
        "-shortest", "-movflags", "+faststart",
        str(mp4_path),
    ]
    subprocess.run(cmd, check=True)


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--assets", default="./assets", help="Folder with hero-identity.jpg, closing-profile.jpg, closing-refract.jpg")
    ap.add_argument("--out", default="./videos")
    ap.add_argument("--voice", default=VOICE)
    args = ap.parse_args()

    assets = Path(args.assets)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    for lesson_id, portrait, script in LESSONS:
        img = assets / portrait
        if not img.exists():
            print(f"SKIP {lesson_id}: missing {img}")
            continue
        mp3 = out / f"{lesson_id}.mp3"
        mp4 = out / f"{lesson_id}.mp4"
        print(f"Generating {lesson_id}…")
        await synth(script, mp3, args.voice)
        render_mp4(img, mp3, mp4)
        mp3.unlink(missing_ok=True)
        print(f"  -> {mp4} ({mp4.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    asyncio.run(main())
