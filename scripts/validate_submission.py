#!/usr/bin/env python3
"""
Standalone QA Validator for Community Hebrew RTL Submissions (anti-troll + tag guard).
Supports both COMPLETE and PARTIAL submissions.
"""

from __future__ import annotations

import csv
import re
import sys
from collections import Counter
from pathlib import Path

TOKEN_RE = re.compile(r"(~[^~]{1,64}~|</?b>)")
HEBREW_RE = re.compile(r"[\u0590-\u05FF]")


def validate_tags(en_text: str, he_text: str) -> tuple[bool, str]:
    src = Counter(TOKEN_RE.findall(en_text))
    dst = Counter(TOKEN_RE.findall(he_text))
    if src != dst:
        return False, f"tag mismatch src={dict(src)} dst={dict(dst)}"
    alpha_cnt = sum(1 for c in en_text if ("A" <= c <= "Z") or ("a" <= c <= "z"))
    if alpha_cnt >= 4 and not HEBREW_RE.search(he_text):
        return False, "no Hebrew letters found"
    if len(en_text) >= 12 and len(he_text) > max(120, len(en_text) * 4):
        return False, "suspiciously long output"
    return True, "ok"


def validate_submission(repo_root: Path, sub_path: Path) -> int:
    sid = sub_path.stem.split("_")[0].upper()
    master_path = repo_root / "shards_master" / f"{sid}.tsv"
    if not master_path.exists():
        print(f"FAIL: unknown shard {sid} for {sub_path.name}")
        return 1

    master: dict[str, str] = {}
    for idx, ln in enumerate(master_path.read_text(encoding="utf-8", errors="replace").splitlines()):
        if idx == 0 or not ln:
            continue
        parts = ln.split("\t", 2)
        if len(parts) >= 3:
            h = parts[0].strip().lower()
            if h:
                master[h] = parts[2]

    meta: dict[str, str] = {}
    data_lines = []
    for ln in sub_path.read_text(encoding="utf-8", errors="replace").splitlines():
        if ln.startswith("#"):
            kv = ln[1:].strip()
            if "=" in kv:
                k, v = kv.split("=", 1)
                meta[k.strip().lower()] = v.strip()
        elif ln.strip():
            data_lines.append(ln)

    valid = 0
    invalid = 0
    unknown = 0
    for idx, ln in enumerate(data_lines):
        if "\t" not in ln:
            continue
        h, he = ln.split("\t", 1)
        h = h.strip().lower()
        he = he.strip()
        if idx == 0 and h in ("hash", "h"):
            continue
        if not h or not he:
            continue
        if h not in master:
            unknown += 1
            continue
        ok, reason = validate_tags(master[h], he)
        if ok:
            valid += 1
        else:
            invalid += 1
            if invalid <= 10:
                print(f"  [QA FAIL] {h}: {reason}")

    status = "COMPLETE" if valid >= len(master) else f"PARTIAL ({valid}/{len(master)})"
    print(
        f"QA {sub_path.name}: {status} | valid={valid}/{len(master)} | "
        f"invalid={invalid} | unknown={unknown} | contributor={meta.get('contributor', 'anonymous')}"
    )
    return 0 if (valid > 0 and invalid == 0 and unknown == 0) else 2


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python scripts/validate_submission.py submissions/S001_he.tsv [...]")
        raise SystemExit(1)
    root = Path(__file__).resolve().parent.parent
    rc = 0
    for arg in sys.argv[1:]:
        r = validate_submission(root, Path(arg))
        if r != 0:
            rc = r
    raise SystemExit(rc)
