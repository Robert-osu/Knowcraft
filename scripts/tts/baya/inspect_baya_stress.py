import inspect
import torch

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"

torch.set_num_threads(1)
importer = torch.package.PackageImporter(MODEL_PATH)
model = importer.load_pickle("tts_models", "model")
model.unpack_q_model()
accentor = model.packages[0].accentor.accentor
embedding = accentor.model.embedding

module = importer.import_module("models.modules")
function = getattr(module, "word_ngrams", None)
if function is None:
    print("word_ngrams not found in models.modules")
else:
    print(inspect.getsource(function))

print("\nN-gram sample:")
for word in ("привет", "мир", "замок"):
    print(word, function(word, 1, len(word) + 3))
