#!/usr/bin/env python3
"""Restore published academy metadata and stage its already-finished media.

This reads the original archive's scripts, guide and measured film manifest.
It does not synthesize speech, render/encode video, upload, or deploy anything.

  python scripts/academy/restore_archive.py --archive /path/to/unpacked/archive

All archived narration, scene titles/IDs, references, examples and teaching
text are preserved. The archive does not contain its original level, kicker,
visual-type or secondsHint fields; those presentation fields are reconstructed
from the preserved text and measured chapter boundaries.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil


CHUNK_SIZE = 8 * 1024 * 1024
LEVELS = {1: "Foundation", 2: "Foundation", 3: "Core Skills", 4: "Core Skills",
          5: "Advanced", 6: "Advanced", 7: "Platform", 8: "Platform"}
VISUAL_TYPES = {
    "01-orientation": "candles", "01-candle": "candles", "01-timeframe": "candles",
    "01-context": "zones", "01-price-distance": "risk",
    "02-swings": "structure", "02-trend": "structure", "02-top-down": "structure",
    "02-break": "structure", "02-bias": "zones",
    "03-location": "zones", "03-draw": "zones", "03-reaction": "zones",
    "03-middle": "zones", "03-role-change": "zones",
    "04-setup": "structure", "04-break": "structure", "04-retest": "zones",
    "04-plan": "risk", "04-failure": "risk",
    "05-liquidity": "zones", "05-sweep": "structure", "05-shift": "structure",
    "05-plan": "risk", "05-failure": "structure",
    "06-fvg": "zones", "06-bearish": "zones", "06-context": "zones",
    "06-order-block": "zones", "06-limits": "risk",
    "07-symbol": "platform", "07-markup": "structure", "07-plan-tool": "platform",
    "07-paper": "platform", "07-replay": "platform",
    "08-account": "platform", "08-size": "risk", "08-risk-mode": "platform",
    "08-confirm": "platform", "08-manage": "platform",
}


def required(pattern: str, text: str, flags=0) -> re.Match:
    match = re.search(pattern, text, flags)
    if not match:
        raise ValueError(f"Archive field is missing: {pattern}")
    return match


def bullets(text: str) -> list[str]:
    lines = [line for line in text.strip().splitlines() if line.strip()]
    if not lines or any(not line.startswith("- ") for line in lines):
        raise ValueError("Expected an archived bullet list")
    return [line[2:] for line in lines]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(CHUNK_SIZE), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def restore_course(archive: Path, films: list[dict]) -> list[dict]:
    scripts = (archive / "One-Mission-Academy-Narration-Scripts.txt").read_text()
    guide = (archive / "One-Mission-Academy-Guide.txt").read_text()
    header = re.compile(r"^={10,}\nLESSON (\d{2}) — ([^\n]+)\n([^\n]+)\n={10,}\n", re.M)
    headings = list(header.finditer(scripts))
    if len(headings) != 8 or len(films) != 8:
        raise ValueError("Expected exactly eight archived lessons")
    course = []
    for index, (heading, film) in enumerate(zip(headings, films)):
        number = int(heading.group(1))
        if number != film["lesson"] or heading.group(2) != film["title"].upper():
            raise ValueError("Script and film lesson order/title mismatch")
        end = headings[index + 1].start() if index + 1 < len(headings) else len(scripts)
        block = scripts[heading.end():end]
        goals = bullets(required(r"LEARNING GOALS\n(.*?)\n\n\d{2}-", block, re.S).group(1))
        takeaways = bullets(required(r"\nTAKEAWAYS\n(.*?)\n\nPRACTICE CHECKPOINT\n", block, re.S).group(1))
        practice = required(r"PRACTICE CHECKPOINT\n(.*?)\n\nREFERENCES\n", block, re.S).group(1).strip()
        references = required(r"\nREFERENCES\n(.*?)(?:\n\n={10,}|\Z)", block, re.S).group(1).strip().splitlines()
        if len(references) % 2:
            raise ValueError(f"Incomplete source attribution in lesson {number}")
        sources = [{"title": references[i], "url": references[i + 1]}
                   for i in range(0, len(references), 2)]
        if any(not source["url"].startswith("https://") for source in sources):
            raise ValueError("Unexpected reference URL")
        guide_section = required(
            rf"^{number:02d}\. {re.escape(film['title'])}\nFile: ([^\n]+)\nDuration: [^\n]+\n(.*?)\n\nChapters:",
            guide, re.M | re.S,
        )
        if guide_section.group(1) != Path(film["file"]).name:
            raise ValueError("Guide and film filenames differ")
        description = guide_section.group(2)
        scene_pattern = re.compile(
            r"^(\d{2}-[a-z0-9-]+) \| ([^\n]+)\n\nSPOKEN NARRATION\n(.*?)"
            r"\n\nVISUAL DIRECTION — NOT SPOKEN\n(.*?)(?=^\d{2}-[a-z0-9-]+ \| |^TAKEAWAYS\n)",
            re.M | re.S,
        )
        matches = list(scene_pattern.finditer(block))
        if len(matches) != 6 or len(film["chapters"]) != 6:
            raise ValueError(f"Expected six scenes in lesson {number}")
        scenes = []
        for scene_index, (scene, chapter) in enumerate(zip(matches, film["chapters"])):
            scene_id, title, narration, directions = scene.groups()
            if title != chapter["title"] or not scene_id.startswith(f"{number:02d}-"):
                raise ValueError("Scene identity/title disagrees with measured film chapters")
            directions = directions.strip()
            labels_match = required(r"^On-screen labels: (.*)$", directions, re.M)
            visual = {
                "type": "checklist" if scene_id.endswith("-practice") else VISUAL_TYPES[scene_id],
                "description": directions[:labels_match.start()].rstrip(),
                "labels": labels_match.group(1).split("; "),
            }
            callout = required(r"^Key callout: (.*)$", directions, re.M).group(1)
            example = re.search(r"^Example data: (.*)$", directions, re.M)
            if example:
                visual["example"] = json.loads(example.group(1))
            next_start = (film["chapters"][scene_index + 1]["start"]
                          if scene_index + 1 < len(film["chapters"]) else film["duration"])
            if chapter["start"] < 0 or next_start <= chapter["start"]:
                raise ValueError("Invalid measured chapter window")
            scenes.append({
                "id": scene_id, "title": title, "kicker": title.upper(),
                "narration": narration, "visual": visual, "callout": callout,
                "secondsHint": round(next_start - chapter["start"], 6),
            })
        course.append({
            "id": film["id"], "number": number, "title": film["title"],
            "subtitle": heading.group(3), "level": LEVELS[number],
            "description": description, "objectives": goals, "takeaways": takeaways,
            "practice": practice, "sources": sources, "scenes": scenes,
        })
    expected_words = int(required(r"48 scenes \| ([\d,]+) spoken words", scripts).group(1).replace(",", ""))
    actual_words = sum(len(scene["narration"].split()) for lesson in course for scene in lesson["scenes"])
    if actual_words != expected_words:
        raise ValueError(f"Narration word count changed: {actual_words} != {expected_words}")
    return course


def stage_media(archive: Path, repo: Path, films: list[dict]):
    media_root = repo / "media/tool-guides"
    manifest_path = media_root / "manifest.json"
    original = json.loads(manifest_path.read_text())
    manifest = dict(original)
    media = []
    staged = []
    for film in films:
        number, lesson_id = film["lesson"], film["id"]
        stem = f"{number:02d}-{lesson_id}"
        asset = f"academy-{stem}-v1"
        source = archive / film["file"]
        if source.resolve().parent != (archive / "Videos").resolve():
            raise ValueError("Film path is outside the archived Videos folder")
        parts_dir = media_root / asset
        parts_dir.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256()
        names = []
        with source.open("rb") as incoming:
            index = 0
            for chunk in iter(lambda: incoming.read(CHUNK_SIZE), b""):
                name = f"{index:03d}.part"
                (parts_dir / name).write_bytes(chunk)
                names.append(name)
                digest.update(chunk)
                index += 1
        if digest.hexdigest() != film["sha256"]:
            raise ValueError(f"Archived film checksum mismatch: {source.name}")
        for stale in parts_dir.glob("[0-9][0-9][0-9].part"):
            if stale.name not in names:
                stale.unlink()
        reconstructed = hashlib.sha256()
        size = 0
        for name in names:
            data = (parts_dir / name).read_bytes()
            reconstructed.update(data)
            size += len(data)
        if reconstructed.hexdigest() != film["sha256"] or size != source.stat().st_size:
            raise ValueError("Staged parts do not reconstruct the original film")
        caption_source = archive / "Captions" / f"{stem}.vtt"
        caption_dest = media_root / f"{asset}.vtt"
        if not caption_source.read_text().startswith("WEBVTT\n"):
            raise ValueError("Invalid archived caption header")
        shutil.copyfile(caption_source, caption_dest)
        if sha256(caption_source) != sha256(caption_dest):
            raise ValueError("Caption copy failed integrity verification")
        poster_source = archive / "Posters" / f"{stem}.jpg"
        poster_dest = repo / "public/images/academy" / f"{stem}.jpg"
        poster_dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(poster_source, poster_dest)
        if sha256(poster_source) != sha256(poster_dest):
            raise ValueError("Poster copy failed integrity verification")
        manifest[f"tool-guides/{asset}.mp4"] = film["sha256"]
        manifest[f"tool-guides/{asset}.vtt"] = sha256(caption_dest)
        media.append({
            "lessonId": lesson_id, "src": f"/videos/tool-guides/{asset}.mp4",
            "poster": f"/images/academy/{stem}.jpg", "captions": f"/videos/tool-guides/{asset}.vtt",
            "duration": film["duration"], "aspectRatio": "9/16",
            "chapters": film["chapters"],
        })
        staged.append({"lessonId": lesson_id, "bytes": size, "parts": len(names),
                       "sha256": film["sha256"], "captionSha256": sha256(caption_dest)})
    # Retain every earlier catalog entry, including all six original tutorials.
    if any(manifest[key] != digest for key, digest in original.items()):
        raise ValueError("Existing media manifest entry changed")
    write_json(manifest_path, manifest)
    return media, staged, len(original), len(manifest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    archive, repo = args.archive.resolve(), args.repo.resolve()
    films = json.loads((archive / "Course-Manifest.json").read_text())
    course = restore_course(archive, films)
    media, staged, original_count, total_count = stage_media(archive, repo, films)
    write_json(repo / "src/lib/training/academy-course.json", course)
    write_json(repo / "src/lib/training/academy-media.json", media)
    report = {
        "lessons": len(course), "scenes": sum(len(lesson["scenes"]) for lesson in course),
        "narrationWords": sum(len(scene["narration"].split()) for lesson in course for scene in lesson["scenes"]),
        "totalDurationSeconds": sum(film["duration"] for film in films),
        "originalManifestEntriesPreserved": original_count, "totalManifestEntries": total_count,
        "reRenderedOrReEncoded": False, "uploadedOrDeployed": False,
        "reconstructedPresentationFields": ["level", "scene.kicker", "scene.visual.type", "scene.secondsHint"],
        "preservedVerbatim": ["lesson titles", "subtitles", "descriptions", "scene IDs", "scene titles",
                              "narration", "visual direction", "labels", "callouts", "example data",
                              "learning objectives", "takeaways", "practice", "source references"],
        "staged": staged,
    }
    if args.report:
        write_json(args.report.resolve(), report)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
