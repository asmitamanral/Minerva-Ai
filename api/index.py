"""Vercel serverless entry point exporting the MinervaAI FastAPI app."""

from pathlib import Path
from fastapi.responses import FileResponse, JSONResponse
from backend.main import app  # noqa: F401

INDEX_FILE = Path(__file__).resolve().parent.parent / "frontend" / "index.html"


@app.get("/api/index")
@app.get("/api/index.py")
async def serve_vercel_root():
    if INDEX_FILE.exists():
        return FileResponse(str(INDEX_FILE))
    return JSONResponse(status_code=404, content={"error": f"index.html missing at {INDEX_FILE}"})
