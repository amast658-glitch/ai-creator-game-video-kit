"""ffmpeg helpers: probe, frame extraction, concatenation, audio policy."""
from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any


class MediaError(RuntimeError):
    pass


@dataclass
class MediaInfo:
    duration: float
    width: int
    height: int
    fps: float
    nb_frames: int | None
    has_audio: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "duration": round(self.duration, 3),
            "width": self.width,
            "height": self.height,
            "fps": self.fps,
            "nb_frames": self.nb_frames,
            "has_audio": self.has_audio,
        }


class FFmpeg:
    def __init__(self, ffmpeg: Path | str, ffprobe: Path | str | None = None):
        self.ffmpeg = Path(ffmpeg)
        self.ffprobe = Path(ffprobe) if ffprobe else None
        if not self.ffmpeg.exists():
            raise MediaError(f"ffmpeg not found: {self.ffmpeg}")

    # ---------------------------------------------------------------- helpers
    def _run(self, args: list[str], timeout: float = 900) -> subprocess.CompletedProcess:
        proc = subprocess.run(
            [str(self.ffmpeg), "-hide_banner", "-loglevel", "error", "-y", *args],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
        )
        if proc.returncode != 0:
            raise MediaError(f"ffmpeg failed ({proc.returncode}): {proc.stderr[-1200:]}")
        return proc

    def probe(self, path: Path) -> MediaInfo:
        path = Path(path)
        if not path.is_file():
            raise MediaError(f"missing media file: {path}")
        if self.ffprobe and self.ffprobe.exists():
            proc = subprocess.run(
                [str(self.ffprobe), "-v", "error", "-print_format", "json",
                 "-show_format", "-show_streams", str(path)],
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
            )
            if proc.returncode != 0:
                raise MediaError(f"ffprobe failed: {proc.stderr[-800:]}")
            data = json.loads(proc.stdout or "{}")
            streams = data.get("streams") or []
            video = next((s for s in streams if s.get("codec_type") == "video"), {})
            audio = any(s.get("codec_type") == "audio" for s in streams)
            duration = float((data.get("format") or {}).get("duration") or video.get("duration") or 0.0)
            fps = _fraction(video.get("r_frame_rate") or video.get("avg_frame_rate") or "0/1")
            frames = video.get("nb_frames")
            return MediaInfo(
                duration=duration,
                width=int(video.get("width") or 0),
                height=int(video.get("height") or 0),
                fps=fps,
                nb_frames=int(frames) if frames and str(frames).isdigit() else None,
                has_audio=audio,
            )
        # fallback: parse ffmpeg -i
        proc = subprocess.run(
            [str(self.ffmpeg), "-hide_banner", "-i", str(path)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
        )
        text = proc.stderr
        duration = _regex_float(r"Duration: (\d+):(\d+):([\d.]+)", text)
        size = _regex_pair(r"Video: .*?(\d{2,5})x(\d{2,5})", text)
        fps = float(_match_group(r"([\d.]+) fps", text) or 0)
        return MediaInfo(duration, size[0], size[1], fps, None, "Audio:" in text)

    def last_frame(self, video: Path, dest: Path) -> Path:
        dest.parent.mkdir(parents=True, exist_ok=True)
        self._run(["-sseof", "-0.1", "-i", str(video), "-frames:v", "1", "-update", "1", str(dest)])
        if not dest.is_file():
            raise MediaError(f"last frame extraction produced nothing for {video}")
        return dest

    def first_frame(self, video: Path, dest: Path) -> Path:
        dest.parent.mkdir(parents=True, exist_ok=True)
        self._run(["-i", str(video), "-frames:v", "1", "-update", "1", str(dest)])
        return dest

    def concat(self, segments: list[Path], dest: Path, audio_mode: str = "keep", fps: int = 24) -> Path:
        """Concatenate segments; falls back to re-encoding when stream copy drifts."""
        segments = [Path(s) for s in segments]
        if not segments:
            raise MediaError("no segments to concatenate")
        dest.parent.mkdir(parents=True, exist_ok=True)
        list_file = dest.parent / ".concat_list.txt"
        list_file.write_text(
            "\n".join(f"file '{_escape(str(path.resolve()))}'" for path in segments) + "\n",
            encoding="utf-8",
        )
        target_audio = audio_mode in ("keep", "mix")
        if audio_mode == "first":
            target_audio = True

        # Fast path: identical encoder settings from the same pipeline.
        copy_args = ["-f", "concat", "-safe", "0", "-i", str(list_file), "-c", "copy", "-movflags", "+faststart"]
        if not target_audio:
            copy_args.append("-an")
        tmp = dest.with_suffix(".copy.mp4")
        try:
            self._run(copy_args + [str(tmp)])
            expected = sum(self.probe(path).duration for path in segments)
            actual = self.probe(tmp).duration
            if abs(expected - actual) <= max(0.5, expected * 0.01) and actual > 0:
                if audio_mode == "first":
                    self._apply_first_audio(tmp, segments[0], dest)
                else:
                    shutil.move(str(tmp), str(dest))
                return dest
        except MediaError:
            pass
        finally:
            tmp.unlink(missing_ok=True)

        # Re-encode path: normalise fps / pixel format and concatenate the audio too.
        args = ["-f", "concat", "-safe", "0", "-i", str(list_file),
                "-vf", f"fps={fps},format=yuv420p",
                "-c:v", "libx264", "-preset", "medium", "-crf", "18",
                "-movflags", "+faststart"]
        if target_audio:
            args += ["-c:a", "aac", "-b:a", "192k"]
        else:
            args += ["-an"]
        args.append(str(dest))
        self._run(args)
        if audio_mode == "first":
            self._apply_first_audio(dest, segments[0], dest)
        return dest

    def _apply_first_audio(self, video: Path, audio_source: Path, dest: Path) -> None:
        tmp = dest.with_suffix(".audio.mp4")
        self._run([
            "-i", str(video), "-i", str(audio_source),
            "-map", "0:v:0", "-map", "1:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
            "-shortest", str(tmp),
        ])
        shutil.move(str(tmp), str(dest))

    def remux_without_audio(self, source: Path, dest: Path) -> Path:
        self._run(["-i", str(source), "-c", "copy", "-an", str(dest)])
        return dest


def _escape(path: str) -> str:
    return path.replace("'", "'\\''")


def _fraction(value: str) -> float:
    if not value or value == "0/0":
        return 0.0
    if "/" in value:
        num, den = value.split("/", 1)
        try:
            return float(num) / float(den) if float(den) else 0.0
        except ValueError:
            return 0.0
    try:
        return float(value)
    except ValueError:
        return 0.0


def _regex_float(pattern: str, text: str) -> float:
    import re

    match = re.search(pattern, text)
    if not match:
        return 0.0
    if len(match.groups()) == 3:
        return int(match.group(1)) * 3600 + int(match.group(2)) * 60 + float(match.group(3))
    return float(match.group(1))


def _regex_pair(pattern: str, text: str) -> tuple[int, int]:
    import re

    match = re.search(pattern, text)
    if not match:
        return 0, 0
    return int(match.group(1)), int(match.group(2))


def _match_group(pattern: str, text: str) -> str | None:
    import re

    match = re.search(pattern, text)
    return match.group(1) if match else None
