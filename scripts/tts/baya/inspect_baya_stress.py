import re
import zipfile

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"

with zipfile.ZipFile(MODEL_PATH) as archive:
    matches = []
    for name in archive.namelist():
        if not name.endswith(".py"):
            continue
        try:
            source = archive.read(name).decode("utf-8")
        except (UnicodeDecodeError, KeyError):
            continue
        match = re.search(
            r"(?ms)^def word_ngrams\\b.*?(?=^def |^class |\\Z)",
            source,
        )
        if match:
            matches.append((name, match.group(0).rstrip()))
            break

if not matches:
    print("word_ngrams source not found in package archive")
else:
    name, source = matches[0]
    print("Source:", name)
    print(source)
