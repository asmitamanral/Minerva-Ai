FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

RUN pip install --no-cache-dir \
    fastapi uvicorn python-multipart pillow opencv-python-headless \
    torch torchvision --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir \
    sentence-transformers transformers huggingface_hub safetensors

COPY cloud_worker.py /app/cloud_worker.py

EXPOSE 7860
CMD ["uvicorn", "cloud_worker:app", "--host", "0.0.0.0", "--port", "7860"]
