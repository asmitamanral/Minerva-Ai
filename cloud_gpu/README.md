# MinervaAI Cloud GPU Worker

Offload **heavy GPU tasks** (frame-by-frame Video Deepfake Detection & Neural Lip-Sync MP4 Avatar rendering) away from your laptop onto a free **Google Colab T4 GPU**, **Modal**, or **RunPod** instance.

## 1. Quick Start on Google Colab (Free T4 GPU)
1. Open [Google Colab](https://colab.research.google.com/) and switch runtime to **GPU (T4)**.
2. Install dependencies:
   ```bash
   !pip install fastapi uvicorn python-multipart torch torchvision sentence-transformers transformers huggingface_hub safetensors opencv-python-headless pillow pyngrok
   !apt-get -y install ffmpeg
   ```
3. Upload `cloud_worker.py` and start it behind a secure token:
   ```bash
   export WORKER_API_TOKEN="choose-a-strong-random-token"
   uvicorn cloud_worker:app --host 0.0.0.0 --port 8080
   ```
4. Expose port `8080` over HTTPS (e.g., via `ngrok` or Modal's built-in HTTPS URL).

## 2. Connect Your Local MinervaAI App
Set two environment variables before launching your local MinervaAI server:

```powershell
$env:MINERVAAI_CLOUD_GPU_URL = "https://your-worker-url.example.com"
$env:MINERVAAI_CLOUD_GPU_TOKEN = "choose-a-strong-random-token"
```

Your local MinervaAI server will automatically proxy:
- `GET  /api/v1/cloud/status`
- `POST /api/v1/cloud/video-detect`

Your laptop stays cool, quiet, and fast while video inference runs on the cloud GPU.

## 3. Neural Lip-Sync MP4 Avatar Rendering (Optional)
Once `ffmpeg` is available on the cloud GPU worker, drop pre-rendered lesson `.mp4` files directly into `frontend/assets/videos/` (or mount them into `#lr-player-stage`) using tools such as **SadTalker**, **LivePortrait**, or **Wav2Lip** with your existing `hero-identity.jpg`, `closing-profile.jpg`, and `closing-refract.jpg` portraits.
