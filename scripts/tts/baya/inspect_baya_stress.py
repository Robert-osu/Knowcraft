from pathlib import Path
import zipfile

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"
ARCHIVE_PATH = "ru_emph_q_public/models/accentor.py"
OUTPUT_PATH = Path("/tmp/baya_accentor_source.py")

with zipfile.ZipFile(MODEL_PATH) as archive:
    source = archive.read(ARCHIVE_PATH).decode("utf-8")

OUTPUT_PATH.write_text(source, encoding="utf-8")
print(f"Extracted: {ARCHIVE_PATH}")
print(f"Saved to: {OUTPUT_PATH}")
print(f"Lines: {len(source.splitlines())}")
