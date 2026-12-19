import re
import zipfile

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"
TARGET = ".data/ts_code/code/__torch__/models/modules.py"

with zipfile.ZipFile(MODEL_PATH) as archive:
    source = archive.read("ru_emph_q_public/" + TARGET).decode("utf-8")

match = re.search(r"(?ms)^def word_ngrams\\b.*?(?=^def |^class |\\Z)", source)
if match:
    print(match.group(0).rstrip())
else:
    print("word_ngrams not found; available functions:")
    print("\\n".join(re.findall(r"^def \\w+", source, re.M)))
