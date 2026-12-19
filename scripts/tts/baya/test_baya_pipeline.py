import torch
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
encoder_onnx = session("app/static/models/baya/onnx/baya_encoder.onnx")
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

print(
    "Duration predictor max error:",
    np.max(np.abs(
        original_duration.numpy() - onnx_duration
    )),
)

# Apply original duration postprocessing
with torch.no_grad():
    dur_hat = torch.clamp(
        torch.round(torch.exp(torch.from_numpy(onnx_duration)) - 1),
        min=0,
    )

    dur_hat = dur_hat.squeeze(-1)

    dur_hat = model_data.fx_durs(dur_hat, 5, False)
    dur_hat = torch.round(dur_hat / duration_rate)
    dur_hat = model_data.fx_durs(dur_hat, 5, False)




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
    type_ids.squeeze(1),
)

onnx_pitch = np.transpose(onnx_pitch, (0, 2, 1))

print(
    "Pitch predictor max error:",
    np.max(np.abs(
        original_pitch.numpy() - onnx_pitch
    )),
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
# Embedding + Encoder ONNX
# --------------------------------------------------

with torch.no_grad():
    embedded = tacotron.embedding(tokens)

encoded_onnx = run_onnx(
    encoder_onnx,
    embedded,
)

encoded = torch.from_numpy(encoded_onnx)

print("Encoder output:", tuple(encoded.shape))

# --------------------------------------------------
# Speaker + Pitch conditioning
# Original order: AFTER encoder
# --------------------------------------------------

with torch.no_grad():
    seq_len = encoded.shape[1]

    speakers = tacotron.speaker_embedding(speaker)
    speakers = speakers.unsqueeze(1).repeat(1, seq_len, 1)

    pitch = tacotron.pitch_proj(pitch_hat).transpose(1, 2)

    conditioned = encoded + speakers + pitch

print("Conditioned:", tuple(conditioned.shape))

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