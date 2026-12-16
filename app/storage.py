"""Persistent data paths for Railway Volume and local development."""
import os
import shutil
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_VOLUME_ROOT = Path("/app/storage")

# Railway mounts the persistent volume at /app/storage. Outside Railway,
# keep the existing development data layout unless explicitly overridden.
if os.getenv("KNOWCRAFT_STORAGE_DIR"):
    STORAGE_ROOT = Path(os.environ["KNOWCRAFT_STORAGE_DIR"]).expanduser()
elif DEFAULT_VOLUME_ROOT.is_dir():
    STORAGE_ROOT = DEFAULT_VOLUME_ROOT
else:
    STORAGE_ROOT = PROJECT_ROOT / "data"

DATABASE_PATH = STORAGE_ROOT / "devroadmap.db"
ANKI_MEDIA_DIR = STORAGE_ROOT / "anki_media"
SUBJECTS_DIR = STORAGE_ROOT / "subjects"


def _copy_missing_tree(source: Path, destination: Path) -> None:
    if not source.is_dir():
        return
    destination.mkdir(parents=True, exist_ok=True)
    for source_file in source.rglob("*"):
        if not source_file.is_file():
            continue
        relative = source_file.relative_to(source)
        target_file = destination / relative
        if not target_file.exists():
            target_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source_file, target_file)


def initialize_storage() -> None:
    """One-time, non-destructive migration from the old container paths."""
    STORAGE_ROOT.mkdir(parents=True, exist_ok=True)
    # The previous SQLite database lived in the application root.
    legacy_database = PROJECT_ROOT / "devroadmap.db"
    if not DATABASE_PATH.exists() and legacy_database.is_file():
        shutil.copy2(legacy_database, DATABASE_PATH)

    # Preserve existing files already on the volume; only fill in missing files.
    _copy_missing_tree(PROJECT_ROOT / "data" / "anki_media", ANKI_MEDIA_DIR)
    _copy_missing_tree(PROJECT_ROOT / "data" / "subjects", SUBJECTS_DIR)


initialize_storage()
