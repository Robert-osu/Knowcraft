from __future__ import annotations

import hashlib
import hmac
import io
import os
import threading
import wave
from collections import OrderedDict
from contextlib import asynccontextmanager
from pathlib import Path
from xml.sax.saxutils import escape

import torch
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parents[2]
MODEL_PATH = ROOT / "app" / "static" / "models" / "м5_6" / "v5_6_ru.pt"
SAMPLE_RATE = 48_000
SPEAKER = os.getenv("TTS_SPEAKER", "baya")
THREADS = max(1, int(os.getenv("TTS_NUM_THREADS", "2")))
CACHE_LIMIT = max(0, int(os.getenv("TTS_CACHE_SIZE", "48")))

_model = None
_model_lock = threading.Lock()
_synthesis_lock = threading.Lock()
_cache: OrderedDict[str, bytes] = OrderedDict()


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4500)


def _load_model():
    global _model
    if _model is not None:
        return _model

    if not MODEL_PATH.is_file():
        raise RuntimeError(f"TTS model not found: {MODEL_PATH}")

    torch.set_num_threads(THREADS)
    importer = torch.package.PackageImporter(str(MODEL_PATH))
    model = importer.load_pickle("tts_models", "model")
    model.unpack_q_model()
    model.to(torch.device("cpu"))
    model.eval()
    _model = model
    return _model


def _to_wav(audio: torch.Tensor) -> bytes:
    samples = torch.as_tensor(audio).detach().to(device="cpu", dtype=torch.float32).flatten()
    if samples.numel() == 0 or not torch.isfinite(samples).all():
        raise RuntimeError("Baya returned empty or invalid audio.")

    pcm = (samples.clamp(-1.0, 1.0) * 32767.0).to(torch.int16).numpy().tobytes()
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes(pcm)
    return output.getvalue()


def _synthesize(text: str) -> bytes:
    normalized = " ".join(text.split())
    cache_key = hashlib.sha256((SPEAKER + "\\0" + normalized).encode("utf-8")).hexdigest()
    if CACHE_LIMIT:
        cached = _cache.get(cache_key)
        if cached is not None:
            _cache.move_to_end(cache_key)
            return cached

    # XML-escape user text; only our own SSML structure is interpreted as markup.
    ssml = f"<speak><p>{escape(normalized)}</p></speak>"
    model = _load_model()

    # One synthesis at a time keeps CPU/RAM use predictable on a desktop host.
    with _synthesis_lock, torch.inference_mode():
        audio = model.apply_tts(
            ssml_text=ssml,
            speaker=SPEAKER,
            sample_rate=SAMPLE_RATE,
            put_accent=True,
            put_yo=True,
            put_stress_homo=True,
            put_yo_homo=True,
        )
        result = _to_wav(audio)

    if CACHE_LIMIT:
        _cache[cache_key] = result
        _cache.move_to_end(cache_key)
        while len(_cache) > CACHE_LIMIT:
            _cache.popitem(last=False)
    return result


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Load once at startup so the first visitor does not pay model-load latency.
    with _model_lock:
        _load_model()
    yield


app = FastAPI(title="Knowcraft Local TTS", version="1.0.0", lifespan=lifespan)


def _authorize(authorization: str | None):
    expected = os.getenv("TTS_SERVER_TOKEN", "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="Local TTS server token is not configured.")
    supplied = (authorization or "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="Invalid TTS authorization token.")


@app.get("/health")
def health():
    return {"status": "ok", "model": "silero-v5.6-ru", "speaker": SPEAKER}


@app.post("/synthesize")
def synthesize(payload: SynthesisRequest, authorization: str | None = Header(default=None)):
    _authorize(authorization)
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Text is empty.")
    try:
        audio = _synthesize(text)
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"TTS synthesis failed: {error}") from error
    return Response(
        content=audio,
        media_type="audio/wav",
        headers={"Cache-Control": "private, max-age=86400"},
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765, workers=1)
