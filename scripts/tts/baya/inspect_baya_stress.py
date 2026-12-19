from pathlib import Path
import zipfile

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"
OUTPUT_DIR = Path("/tmp/baya_accentor_assets")
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

with zipfile.ZipFile(MODEL_PATH) as archive:
    members = archive.infolist()
    relevant = [
        item for item in members
        if any(term in item.filename.lower() for term in (
            "ngram", "exception", "accentor", "emph", "stress"
        ))
        or item.filename.lower().endswith((".gz", ".txt"))
    ]

    print(f"Archive members: {len(members)}")
    print(f"Relevant members: {len(relevant)}")
    for item in relevant:
        print(f"{item.file_size:>12}  {item.filename}")

    source_path = "ru_emph_q_public/tts_package/multi_acc_v3_package.py"
    if source_path in archive.namelist():
        source = archive.read(source_path).decode("utf-8")
        output = OUTPUT_DIR / "multi_acc_v3_package.py"
        output.write_text(source, encoding="utf-8")
        print(f"\nPackage source saved: {output}")
