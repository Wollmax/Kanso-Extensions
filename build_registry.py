#!/usr/bin/env python3
"""
Builds `.hifiext` plugin archives from `src/<plugin-dir>/` into `dist/<id>.hifiext`
and generates `registry.json` at the repository root for Kanso (`MornyeRegistryClient`).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
SRC_DIR = ROOT_DIR / "src"
DIST_DIR = ROOT_DIR / "dist"
REGISTRY_PATH = ROOT_DIR / "registry.json"

PLUGIN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
DEFAULT_GITHUB_REPO = "<GITHUB_OWNER>/<EXTENSIONS_REPO>"
DEFAULT_BRANCH = "main"
DEFAULT_REPO_NAME = "Kanso Community Extensions"


def is_safe_rel_path(rel_path: Path) -> bool:
    parts = rel_path.parts
    if not parts:
        return False
    for part in parts:
        if part in ("", ".", "..") or "\x00" in part or ":" in part:
            return False
    return True


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def pack_plugin(plugin_dir: Path, dist_dir: Path) -> dict:
    manifest_path = plugin_dir / "manifest.json"
    if not manifest_path.is_file():
        raise ValueError(f"Missing manifest.json in {plugin_dir}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    plugin_id = str(manifest.get("id") or manifest.get("name") or "").strip()
    if not PLUGIN_ID_RE.match(plugin_id):
        raise ValueError(f"Invalid plugin id '{plugin_id}' in {manifest_path}")

    version = str(manifest.get("version") or "").strip()
    if not version:
        raise ValueError(f"Missing version in {manifest_path}")

    entry_point = str(
        manifest.get("entryPoint")
        or manifest.get("entry")
        or manifest.get("main")
        or "index.js"
    ).strip()
    if not (plugin_dir / entry_point).is_file():
        raise ValueError(f"Missing entryPoint '{entry_point}' in {plugin_dir}")

    runtime = str(manifest.get("runtime") or "javascript").strip() or "javascript"
    if runtime.lower() not in ("javascript", "js"):
        raise ValueError(f"Unsupported runtime '{runtime}' in {manifest_path} (expected 'javascript')")

    dist_dir.mkdir(parents=True, exist_ok=True)
    archive_path = dist_dir / f"{plugin_id}.hifiext"

    files_to_pack: list[tuple[Path, str]] = []
    for file_path in sorted(plugin_dir.rglob("*")):
        if not file_path.is_file():
            continue
        rel = file_path.relative_to(plugin_dir)
        if not is_safe_rel_path(rel):
            raise ValueError(f"Unsafe relative path '{rel}' in {plugin_dir}")
        arcname = rel.as_posix()
        files_to_pack.append((file_path, arcname))

    # Write deterministic ZIP without an extra wrapper directory.
    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path, arcname in files_to_pack:
            info = zipfile.ZipInfo(filename=arcname, date_time=(2025, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, file_path.read_bytes())

    digest = sha256_file(archive_path)

    github_repo = os.environ.get("GITHUB_REPOSITORY", DEFAULT_GITHUB_REPO).strip() or DEFAULT_GITHUB_REPO
    branch = os.environ.get("EXTENSIONS_BRANCH", DEFAULT_BRANCH).strip() or DEFAULT_BRANCH
    download_url = f"https://raw.githubusercontent.com/{github_repo}/{branch}/dist/{plugin_id}.hifiext"

    display_name = str(manifest.get("displayName") or manifest.get("name") or plugin_id).strip()
    entry = {
        "id": plugin_id,
        "name": plugin_id,
        "display_name": display_name,
        "version": version,
        "description": str(manifest.get("description") or "").strip(),
        "runtime": "javascript",
        "category": str(manifest.get("category") or "music").strip(),
        "tags": [str(t).strip() for t in (manifest.get("tags") or []) if str(t).strip()],
        "download_url": download_url,
        "sha256": digest,
        "min_app_version": str(manifest.get("minAppVersion") or "1.0.0").strip(),
    }

    icon_url = str(manifest.get("iconUrl") or manifest.get("icon_url") or "").strip()
    if icon_url.startswith("https://"):
        entry["icon_url"] = icon_url

    return entry


def main() -> int:
    if not SRC_DIR.is_dir():
        print(f"Source directory not found: {SRC_DIR}", file=sys.stderr)
        return 1

    # Remove stale artifacts in dist/
    if DIST_DIR.is_dir():
        for old_file in DIST_DIR.glob("*.hifiext"):
            old_file.unlink()

    extensions: list[dict] = []
    seen_ids: set[str] = set()

    for subdir in sorted(SRC_DIR.iterdir()):
        if not subdir.is_dir() or subdir.name.startswith("."):
            continue
        item = pack_plugin(subdir, DIST_DIR)
        if item["id"] in seen_ids:
            raise ValueError(f"Duplicate plugin id '{item['id']}'")
        seen_ids.add(item["id"])
        extensions.append(item)
        print(f"Packed {item['id']} v{item['version']} -> dist/{item['id']}.hifiext (sha256={item['sha256']})")

    registry = {
        "version": 1,
        "name": os.environ.get("REGISTRY_NAME", DEFAULT_REPO_NAME).strip() or DEFAULT_REPO_NAME,
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "extensions": extensions,
    }
    REGISTRY_PATH.write_text(json.dumps(registry, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Generated {REGISTRY_PATH.name} with {len(extensions)} extension(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
