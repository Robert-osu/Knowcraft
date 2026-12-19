import re
import zipfile

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"
ARCHIVE_PREFIX = "ru_emph_q_public/"
KEYWORDS = (
    "AccentorNgram",
    "stress_token",
    "exceptions",
    "homodict",
    "yohomodict",
    "put_stress",
    "put_yo",
)

with zipfile.ZipFile(MODEL_PATH) as archive:
    candidates = [
        name for name in archive.namelist()
        if name.startswith(ARCHIVE_PREFIX)
        and name.endswith(".py")
    ]

    print(f"TorchScript/Python source files: {len(candidates)}")
    matches = []

    for name in candidates:
        try:
            source = archive.read(name).decode("utf-8")
        except (UnicodeDecodeError, KeyError):
            continue

        lines = source.splitlines()
        hit_lines = [
            index for index, line in enumerate(lines)
            if any(keyword.lower() in line.lower() for keyword in KEYWORDS)
        ]
        if not hit_lines:
            continue

        matches.append((name, lines, hit_lines))

    if not matches:
        print("No Accentor-related source found in archive.")
    else:
        for name, lines, hit_lines in matches:
            print(f"\n=== {name} ===")
            shown = set()
            for index in hit_lines:
                start = max(0, index - 3)
                end = min(len(lines), index + 5)
                if any(i in shown for i in range(start, end)):
                    continue
                for i in range(start, end):
                    print(f"{i + 1}: {lines[i]}")
                    shown.add(i)
                print("---")
