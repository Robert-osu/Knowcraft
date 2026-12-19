import inspect
import torch

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"

torch.set_num_threads(1)
importer = torch.package.PackageImporter(MODEL_PATH)
model = importer.load_pickle("tts_models", "model")
model.unpack_q_model()
accentor = model.packages[0].accentor.accentor
embedding = accentor.model.embedding

print("N-gram entries:", len(embedding.ngram_dict))
print("Exception entries:", len(accentor.exceptions))

module = importer.import_module("models.accentor")
for name in ("word_ngrams", "validate_ngrams"):
    function = getattr(module, name, None)
    if function is not None:
        print(f"\n--- {name} ---")
        print(inspect.getsource(function))

for name in ("_tokenize", "_get_model_preds", "_get_positions", "_accentuate_exception"):
    method = getattr(type(accentor), name, None)
    if method is None:
        continue
    print(f"\n--- AccentorNgram.{name} ---")
    try:
        print(inspect.getsource(method))
    except (OSError, TypeError):
        print("Source unavailable")

print("\n--- Embedding forward ---")
print(embedding.code[:1800])
