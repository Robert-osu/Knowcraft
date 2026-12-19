import torch
import inspect
import numpy as np
import onnxruntime as ort

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"

torch.set_num_threads(1)

# --------------------------------------------------
# Original model
# --------------------------------------------------

imp = torch.package.PackageImporter(MODEL_PATH)
model = imp.load_pickle("tts_models", "model")
model.unpack_q_model()

package = model.packages[0]
model_data = package.models[0].eval()
tacotron = model_data.tacotron.eval()

speaker = torch.tensor([1], dtype=torch.long)
text = "Привет, мир."

prepared = package.prepare_tts_model_input(
    text,
    ssml=False,
    speaker_ids=speaker,
    lang="ru",
)

merged = package.merge_batch_model(
    prepared[0],
    prepared[2],
    prepared[3],
    prepared[4],
)

tokens = merged[0].long()
duration_rate = merged[2]
pitch_coefs = merged[3]
orig_mask = tokens == 0
type_ids = prepared[5].reshape(1, 1).long()

# Inspect the remaining text frontend: this is the only missing bridge from raw text to ONNX inputs.
print("\\nTEXT FRONTEND COMPONENTS:")
for label, value in [
    ("PROCESS_SIMPLE_TEXT", getattr(package, "process_simple_text", None)),
    ("PROCESS_SSML", getattr(package, "process_ssml", None)),
    ("PREPROCESS_TACOTRON", getattr(package, "preprocess_tacotron", None)),
    ("ACCENTOR", getattr(package, "accentor", None)),
]:
    print("\\n" + label + " OBJECT:", value)
    if value is not None:
        try:
            print(label + " SOURCE:")
            print(inspect.getsource(value))
        except Exception as error:
            print(label + " SOURCE UNAVAILABLE:", repr(error))
        code = getattr(value, "code", None)
        if code:
            print(label + " SCRIPT CODE:")
            print(code)
        graph = getattr(value, "graph", None)
        if graph is not None:
            print(label + " GRAPH:")
            print(graph)

print("\\nTEXT FRONTEND CONFIG:")
for name in ("alphabet", "symbol_to_id", "sos_token", "eos_token", "phon_sep", "phons"):
    try:
        value = getattr(package, name)
        print(name.upper() + ":", repr(value))
    except Exception as error:
        print(name.upper() + " UNAVAILABLE:", repr(error))

print("\\nPREPARE_TEXT_INPUT SOURCE:")
try:
    print(inspect.getsource(package.prepare_text_input))
except Exception as error:
    print("SOURCE UNAVAILABLE:", repr(error))

print("\\nACCENTOR DETAILS:")
accentor = getattr(package, "accentor", None)
if accentor is not None:
    print("TYPE:", type(accentor))
    for name in ("__dict__", "model", "device", "symbols", "vocab", "word_to_stress", "stress_dict"):
        try:
            value = getattr(accentor, name)
            if name == "__dict__" and isinstance(value, dict):
                value = {key: repr(item)[:500] for key, item in value.items()}
            print(name.upper() + ":", repr(value)[:5000])
        except Exception as error:
            print(name.upper() + " UNAVAILABLE:", repr(error))
    for name in ("__call__", "forward", "put_stress", "stress", "predict"):
        method = getattr(type(accentor), name, None)
        if method is not None:
            try:
                print("\\nACCENTOR " + name.upper() + " SOURCE:")
                print(inspect.getsource(method))
            except Exception as error:
                print("SOURCE UNAVAILABLE:", repr(error))
    # Inspect the two actual SileroStress components and their backing resources.
    print("\\nSTRESS COMPONENTS:")
    for component_name in ("accentor", "homosolver"):
        component = getattr(accentor, component_name, None)
        print("\\nCOMPONENT:", component_name, repr(component))
        if component is None:
            continue
        component_type = type(component)
        print("TYPE:", component_type)
        print("MODULE:", getattr(component_type, "__module__", None))
        try:
            print("SOURCE FILE:", inspect.getfile(component_type))
        except Exception as error:
            print("SOURCE FILE UNAVAILABLE:", repr(error))
        try:
            print("CLASS SOURCE:")
            print(inspect.getsource(component_type))
        except Exception as error:
            print("CLASS SOURCE UNAVAILABLE:", repr(error))
        try:
            state = vars(component)
            print("OBJECT STATE:")
            for key, value in state.items():
                rendered = repr(value)
                print(key + ":", rendered[:12000])
        except Exception as error:
            print("OBJECT STATE UNAVAILABLE:", repr(error))
for name in ("phons", "phon_sep", "symbols", "accentor", "lang"):
    try:
        value = getattr(package, name)
        print(name.upper() + ":", repr(value))
    except Exception as error:
        print(name.upper() + " UNAVAILABLE:", repr(error))

# Source needed to port Baya text preprocessing and pitch adjustment to JavaScript.
for label, method in [
    ("PREPARE_TTS_MODEL_INPUT", package.prepare_tts_model_input),
    ("MERGE_BATCH_MODEL", package.merge_batch_model),
    ("UPDATE_PITCH_COEF", model_data.update_pitch_coef),
    ("CAP_SOS", model_data.cap_sos),
]:
    print("\\n" + label + " SOURCE:")
    try:
        print(inspect.getsource(method))
    except Exception as error:
        print("SOURCE UNAVAILABLE:", repr(error))
    code = getattr(method, "code", None)
    if code:
        print(label + " SCRIPT CODE:")
        print(code)

print("Speaker IDs:", speaker)
print("Prepared[5]:", prepared[5])
print("Type IDs:", type_ids)

# Exact inputs for browser-side ONNX Runtime comparison.
print("\nBROWSER DURATION INPUTS:")
print("TOKENS:", tokens.detach().cpu().tolist())
print("SPEAKER:", speaker.detach().cpu().tolist())
print("TYPE_IDS:", type_ids.detach().cpu().tolist())

print("\nPITCH WRAPPER SOURCE:")
try:
    print(inspect.getsource(type(model_data.pitch_predictor).forward))
except Exception as error:
    print("Source unavailable:", repr(error))
print("\nPITCH PREDICTOR MODULE:")
print(model_data.pitch_predictor)

print("\nINNER PITCH PREDICTOR SCRIPT CODE:")
try:
    print(model_data.pitch_predictor.pitch_pred.code)
except Exception as error:
    print("Code unavailable:", repr(error))
print("\nINNER PITCH PREDICTOR GRAPH:")
try:
    print(model_data.pitch_predictor.pitch_pred.forward.graph)
except Exception as error:
    print("Graph unavailable:", repr(error))

print("\nPITCH PREDICTOR SCRIPT CODE:")
try:
    print(model_data.pitch_predictor.code)
except Exception as error:
    print("Code unavailable:", repr(error))
print("\nPITCH PREDICTOR FORWARD GRAPH:")
try:
    print(model_data.pitch_predictor.forward.graph)
except Exception as error:
    print("Graph unavailable:", repr(error))

print("Tokens:", tuple(tokens.shape))

# --------------------------------------------------
# ONNX sessions
# --------------------------------------------------

def session(path):
    return ort.InferenceSession(
        path,
        providers=["CPUExecutionProvider"],
    )

duration_onnx = session("app/static/models/baya/onnx/baya_duration.onnx")
pitch_onnx = session("app/static/models/baya/onnx/baya_pitch.onnx")
conditioning_onnx = session("app/static/models/baya/onnx/baya_conditioning.onnx")
length_onnx = session("app/static/models/baya/onnx/baya_length.onnx")
decoder_onnx = session("app/static/models/baya/onnx/baya_decoder.onnx")


def run_onnx(sess, *values):
    inputs = {
        item.name: value.detach().cpu().numpy()
        for item, value in zip(sess.get_inputs(), values)
    }
    return sess.run(None, inputs)[0]


# --------------------------------------------------
# Duration
# --------------------------------------------------

with torch.no_grad():
    original_duration = model_data.dur_predictor.dur_pred(
        tokens,
        speaker,
        type_ids=type_ids,
    )

onnx_duration = run_onnx(
    duration_onnx,
    tokens,
    speaker,
    type_ids,
)

print("PYTHON DURATION:", original_duration.detach().cpu().numpy().reshape(-1).tolist())
print("ONNX DURATION:", onnx_duration.reshape(-1).tolist())
print(
    "Duration predictor max error:",
    np.max(np.abs(
        original_duration.numpy() - onnx_duration
    )),
)

# Duration postprocessing diagnostics for the browser port.
print("DURATION_RATE:", duration_rate.detach().cpu().tolist())
print("FX_DURS MODULE:", model_data.fx_durs)
try:
    print("FX_DURS SOURCE:", inspect.getsource(model_data.fx_durs))
except Exception as error:
    print("FX_DURS SOURCE UNAVAILABLE:", repr(error))
try:
    print("FX_DURS SCRIPT CODE:", model_data.fx_durs.code)
except Exception as error:
    print("FX_DURS SCRIPT CODE UNAVAILABLE:", repr(error))

print("CAP_SOS MODULE:", model_data.cap_sos)
try:
    print("CAP_SOS SCRIPT CODE:", model_data.cap_sos.code)
except Exception as error:
    print("CAP_SOS SCRIPT CODE UNAVAILABLE:", repr(error))
try:
    print("CAP_SOS GRAPH:", model_data.cap_sos.forward.graph)
except Exception as error:
    print("CAP_SOS GRAPH UNAVAILABLE:", repr(error))

# Apply original duration postprocessing
with torch.no_grad():
    dur_hat = torch.clamp(
        torch.round(torch.exp(torch.from_numpy(onnx_duration)) - 1),
        min=0,
    )

    dur_hat = dur_hat.squeeze(-1)
    print("DURATION AFTER EXP/ROUND:", dur_hat.detach().cpu().tolist())

    dur_hat = model_data.fx_durs(dur_hat, 5, False)
    print("DURATION AFTER FX_DURS #1:", dur_hat.detach().cpu().tolist())

    dur_hat = torch.round(dur_hat / duration_rate)
    print("DURATION AFTER RATE:", dur_hat.detach().cpu().tolist())

    dur_hat = model_data.fx_durs(dur_hat, 5, False)
    print("DURATION AFTER FX_DURS #2:", dur_hat.detach().cpu().tolist())




print("Durations:", tuple(dur_hat.shape))
print("Total frames:", int(dur_hat.sum()))

# --------------------------------------------------
# Pitch
# --------------------------------------------------

with torch.no_grad():
    original_pitch = model_data.pitch_predictor(
        tokens,
        speaker,
        orig_mask,
        type_ids,
        None,
        None,
    )

onnx_pitch = run_onnx(
    pitch_onnx,
    tokens,
    speaker,
    type_ids,
)

onnx_pitch = np.transpose(onnx_pitch, (0, 2, 1))

print(
    "Full pitch wrapper vs ONNX max error:",
    np.max(np.abs(original_pitch.numpy() - onnx_pitch)),
)

print("Original pitch:", tuple(original_pitch.shape))
print("ONNX pitch:", onnx_pitch.shape)
print("Pitch coefficients:", tuple(pitch_coefs.shape))

pitch_hat = model_data.update_pitch_coef(
    torch.from_numpy(onnx_pitch),
    pitch_coefs,
    speaker,
)

print("Pitch after update:", tuple(pitch_hat.shape))

# --------------------------------------------------
# Combined conditioning ONNX
# Embedding + Encoder + Speaker + Pitch
# --------------------------------------------------

conditioned_onnx = run_onnx(
    conditioning_onnx,
    tokens,
    speaker,
    torch.from_numpy(onnx_pitch),
)

conditioned = torch.from_numpy(conditioned_onnx)
print("Conditioned ONNX:", tuple(conditioned.shape))

# --------------------------------------------------
# Length regulator ONNX
# --------------------------------------------------

expanded = run_onnx(
    length_onnx,
    conditioned,
    dur_hat,
)

print("Expanded:", tuple(expanded.shape))

# --------------------------------------------------
# Decoder ONNX
# --------------------------------------------------

mel_onnx = run_onnx(
    decoder_onnx,
    torch.from_numpy(expanded),
)

print("ONNX Mel:", mel_onnx.shape)

# --------------------------------------------------
# Original Tacotron comparison
# --------------------------------------------------

with torch.no_grad():
    mel_original = tacotron(
        tokens,
        speaker,
        orig_mask,
        dur_hat,
        pitch_hat,
        None,
    )

original_np = mel_original.cpu().numpy()

print("Original Mel:", original_np.shape)

if original_np.shape != mel_onnx.shape:
    print("SHAPE MISMATCH")
else:
    difference = np.abs(original_np - mel_onnx)

    print("Mel max error:", difference.max())
    print("Mel mean error:", difference.mean())
    print("Mel all close:", np.allclose(
        original_np,
        mel_onnx,
        atol=2e-4,
        rtol=2e-4,
    ))

# --------------------------------------------------
# Vocoder ONNX
# --------------------------------------------------

vocoder_onnx = session("app/static/models/baya/onnx/baya_vocoder.onnx")

audio_onnx = run_onnx(
    vocoder_onnx,
    torch.from_numpy(mel_onnx),
)

print("Audio shape:", audio_onnx.shape)
print("Audio min:", audio_onnx.min())
print("Audio max:", audio_onnx.max())
print("Audio mean:", audio_onnx.mean())
print("Audio finite:", np.isfinite(audio_onnx).all())

np.save("/tmp/baya_test_audio.npy", audio_onnx)
print("Saved: /tmp/baya_test_audio.npy")