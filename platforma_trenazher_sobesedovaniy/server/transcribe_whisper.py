#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Расшифровка аудио/видео через faster-whisper (локально)."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path


def fail(msg: str, code: int = 1) -> None:
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))
    sys.exit(code)


def ffmpeg_exe() -> str:
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def to_wav(src: Path, wav: Path) -> None:
    cmd = [
        ffmpeg_exe(),
        "-y",
        "-i",
        str(src),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "wav",
        str(wav),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0 or not wav.exists() or wav.stat().st_size < 100:
        err = (proc.stderr or proc.stdout or "ffmpeg error").strip().splitlines()
        fail("Не удалось вытащить звук из файла. " + (err[-1] if err else ""))


LONG_PAUSE_SEC = 2.0


def speech_metrics(words: list, duration: float) -> dict:
    if not words:
        return {}
    first = words[0].start
    last = words[-1].end
    span = max(0.1, last - first)
    pauses = []
    for prev, cur in zip(words, words[1:]):
        gap = cur.start - prev.end
        if gap >= LONG_PAUSE_SEC:
            pauses.append({"at": round(prev.end, 1), "sec": round(gap, 1)})
    pauses.sort(key=lambda p: p["sec"], reverse=True)
    return {
        "durationSec": round(float(duration or last), 1),
        "speechStartSec": round(first, 1),
        "speechSpanSec": round(span, 1),
        "words": len(words),
        "wpm": round(len(words) / (span / 60.0)),
        "longPauses": len(pauses),
        "longestPauseSec": pauses[0]["sec"] if pauses else 0,
        "topPauses": pauses[:3],
    }


def transcribe(wav: Path, model_size: str) -> tuple[str, dict]:
    from faster_whisper import WhisperModel

    model = WhisperModel(model_size, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        str(wav),
        language="ru",
        vad_filter=True,
        beam_size=5,
        best_of=5,
        temperature=0.0,
        condition_on_previous_text=True,
        word_timestamps=True,
        initial_prompt="Это устная речь на русском. Самопрезентация или тренировка к собеседованию.",
    )
    parts = []
    words = []
    for seg in segments:
        t = (seg.text or "").strip()
        if t:
            parts.append(t)
        words.extend(seg.words or [])
    text = " ".join(parts).strip()
    if not text:
        fail("Речь не распознана. Проверь, что в записи есть голос и нет сильного шума.")
    return text, speech_metrics(words, info.duration)


def main() -> None:
    if len(sys.argv) < 2:
        fail("usage: transcribe_whisper.py <media_path> [model]")
    src = Path(sys.argv[1])
    if not src.exists():
        fail(f"Файл не найден: {src}")
    model_size = (sys.argv[2] if len(sys.argv) > 2 else os.environ.get("WHISPER_MODEL", "base")).strip() or "base"

    with tempfile.TemporaryDirectory(prefix="ng_whisper_") as tmp:
        wav = Path(tmp) / "audio.wav"
        to_wav(src, wav)
        text, speech = transcribe(wav, model_size)
        print(
            json.dumps(
                {
                    "ok": True,
                    "transcript": text,
                    "speech": speech,
                    "model": model_size,
                    "source": "whisper",
                },
                ensure_ascii=False,
            )
        )


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:
        fail(str(e) or "Ошибка расшифровки")
