import inspect
import os
import torch

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"

torch.set_num_threads(1)
importer = torch.package.PackageImporter(MODEL_PATH)
model = importer.load_pickle("tts_models", "model")
model.unpack_q_model()
package = model.packages[0]
stress = package.accentor
accentor = stress.accentor
homosolver = stress.homosolver


def section(title):
    print(f"\n=== {title} ===")


def describe_script_model(name, module):
    section(name)
    print("TYPE:", type(module).__module__ + "." + type(module).__name__)
    try:
        print("FORWARD:")
        print(module.code[:5000])
    except Exception as error:
        print("FORWARD SOURCE UNAVAILABLE:", type(error).__name__)
    try:
        state = module.state_dict()
        print("STATE:", [(key, tuple(value.shape), str(value.dtype)) for key, value in state.items()])
    except Exception as error:
        print("STATE UNAVAILABLE:", type(error).__name__)


section("ACCENTOR RESOURCES")
print("EXCEPTIONS:", len(accentor.exceptions))
print("EXCEPTION SAMPLE:", list(accentor.exceptions.items())[:8])
ngram = getattr(accentor.model.embedding, "ngram_dict", {})
print("NGRAM COUNT:", len(ngram))
print("NGRAM SAMPLE:", list(ngram.items())[:12])
describe_script_model("ACCENTOR MODEL", accentor.model)

section("ACCENTOR EMBEDDING")
embedding = accentor.model.embedding
print("FORWARD:")
try:
    print(embedding.code[:5000])
except Exception as error:
    print("SOURCE UNAVAILABLE:", type(error).__name__)
print("SUBMODULES:", [(name, type(module).__name__) for name, module in embedding.named_modules()])
print("ATTRIBUTES:", [(key, type(value).__name__, len(value) if isinstance(value, (dict, list, tuple)) else value if isinstance(value, (str, int, float, bool)) else None) for key, value in embedding.__dict__.items() if not key.startswith("_")])

accentor_module = inspect.getmodule(type(accentor))
for function_name in ("validate_ngrams", "init_jit_model"):
    function = getattr(accentor_module, function_name, None)
    if function is not None:
        section("ACCENTOR " + function_name.upper())
        print(inspect.getsource(function))


section("ACCENTOR IMPLEMENTATION MODULES")
print("ACCENTOR CLASS:", type(accentor).__module__, type(accentor).__name__)
print("ACCENTOR MODEL CLASS:", type(accentor.model).__module__, type(accentor.model).__name__)
for module_name in ("models.modules", "models.accentor", "models.accentor_ngram"):
    try:
        module = importer.import_module(module_name)
    except Exception as error:
        print("MODULE", module_name, "UNAVAILABLE:", type(error).__name__, str(error)[:160])
        continue
    section("MODULE " + module_name)
    for function_name in ("word_ngrams", "validate_ngrams", "init_jit_model"):
        function = getattr(module, function_name, None)
        if function is not None:
            print("FUNCTION:", function_name)
            try:
                print(inspect.getsource(function))
            except (OSError, TypeError):
                print("SOURCE UNAVAILABLE")
    print("MATCHING NAMES:", [name for name in dir(module) if "ngram" in name.lower() or "accent" in name.lower()])

for owner_name, owner in (("accentor", accentor), ("accentor_model", accentor.model), ("embedding", embedding)):
    section("OBJECT " + owner_name)
    print("MODULE:", type(owner).__module__)
    print("CLASS SOURCE:")
    try:
        print(inspect.getsource(type(owner))[:7000])
    except (OSError, TypeError):
        print("SOURCE UNAVAILABLE")

section("HOMOSOLVER RESOURCES")
print("MODEL DIR:", homosolver.model_dir)
if os.path.isdir(homosolver.model_dir):
    for filename in sorted(os.listdir(homosolver.model_dir)):
        path = os.path.join(homosolver.model_dir, filename)
        if os.path.isfile(path):
            print("FILE:", filename, "BYTES:", os.path.getsize(path))
else:
    print("MODEL DIR NOT PRESENT AS A LOCAL DIRECTORY")
print("HOMODICT SAMPLE:", list(homosolver.homodict.items())[:8])
print("PHRASES COUNT:", len(homosolver.compiled_phrases))
print("PHRASE KEYS:", list(homosolver.compiled_phrases)[:12])
describe_script_model("HOMOSOLVER MODEL", homosolver.model)

section("TOKENIZER CONFIG")
tokenizer = homosolver.tokenizer
for key in (
    "unk_token", "sep_token", "pad_token", "cls_token", "mask_token",
    "unk_token_id", "sep_token_id", "pad_token_id", "cls_token_id",
    "mask_token_id", "homo_start_id", "homo_end_id", "model_max_length",
):
    print(f"{key}:", getattr(tokenizer, key, None))
print("VOCAB SIZE:", len(tokenizer.vocab))
print("VOCAB SAMPLE:", list(tokenizer.vocab.items())[:20])
print("TOKENIZER SAMPLE:", tokenizer("Сегодня [HOMO] замок [/HOMO] на холме."))
for cls in (type(tokenizer), type(tokenizer.basic_tokenizer), type(tokenizer.wordpiece_tokenizer)):
    section("TOKENIZER SOURCE " + cls.__name__)
    try:
        print(inspect.getsource(cls)[:5000])
    except (OSError, TypeError):
        print("SOURCE UNAVAILABLE")
