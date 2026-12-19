import inspect
import torch

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"

torch.set_num_threads(1)
importer = torch.package.PackageImporter(MODEL_PATH)
model = importer.load_pickle("tts_models", "model")
model.unpack_q_model()
stress = model.packages[0].accentor
accentor = stress.accentor
embedding = accentor.model.embedding

print("Accentor:", type(accentor).__module__, type(accentor).__name__)
print("Embedding:", type(embedding).__module__, type(embedding).__name__)
print("N-gram entries:", len(embedding.ngram_dict))
print("Exception entries:", len(accentor.exceptions))

for module_name in ("models.modules", "models.accentor", "models.accentor_ngram"):
    try:
        module = importer.import_module(module_name)
    except Exception:
        continue
    for function_name in ("word_ngrams", "validate_ngrams"):
        function = getattr(module, function_name, None)
        if function is None:
            continue
        print(f"\\n--- {module_name}.{function_name} ---")
        try:
            print(inspect.getsource(function))
        except (OSError, TypeError):
            print("Source unavailable")

print("\\nRelevant Accentor methods:")
for owner in (accentor, embedding):
    for name in ("__call__", "forward"):
        method = getattr(type(owner), name, None)
        if method is not None:
            try:
                source = inspect.getsource(method)
            except (OSError, TypeError):
                continue
            if "ngram" in source.lower() or "stress" in source.lower():
                print(f"\\n--- {type(owner).__name__}.{name} ---")
                print(source[:2500])
