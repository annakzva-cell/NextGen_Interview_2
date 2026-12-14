#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Нарезка нескольких кадров из видео для разбора поведения ИИ."""
from __future__ import annotations

import json
import re
import subprocess
import sys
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


def probe(src: Path) -> tuple[float, bool]:
    proc = subprocess.run(
        [ffmpeg_exe(), "-hide_banner", "-i", str(src)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    info = proc.stderr or ""
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", info)
    duration = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else 0.0
    has_video = bool(re.search(r"Stream #.*Video:", info)) and "attached pic" not in info
    return duration, has_video


def main() -> None:
    if len(sys.argv) < 3:
        fail("usage: extract_frames.py <media_path> <out_dir> [count]")
    src = Path(sys.argv[1])
    out_dir = Path(sys.argv[2])
    count = max(1, min(12, int(sys.argv[3]) if len(sys.argv) > 3 else 6))
    if not src.exists():
        fail(f"Файл не найден: {src}")
    duration, has_video = probe(src)
    if not has_video:
        fail("В записи нет видео (только звук) — поведение в кадре оценить нельзя.")
    if duration <= 0:
        fail("Не удалось определить длину видео.")
    out_dir.mkdir(parents=True, exist_ok=True)
    frames = []
    for i in range(count):
        t = duration * (i + 0.5) / count
        dest = out_dir / f"frame_{i + 1:02d}.jpg"
        subprocess.run(
            [ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y",
             "-ss", f"{t:.2f}", "-i", str(src), "-frames:v", "1",
             "-vf", "scale=640:-2", "-q:v", "4", str(dest)],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
        )
        if dest.exists() and dest.stat().st_size > 500:
            frames.append({"t": round(t, 1), "path": str(dest)})
    if not frames:
        fail("Не удалось вырезать кадры из видео.")
    print(json.dumps({"ok": True, "durationSec": round(duration, 1), "frames": frames}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:
        fail(str(e) or "Ошибка нарезки кадров")
