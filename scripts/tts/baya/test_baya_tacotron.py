import torch
import torch.nn as nn
import torch.nn.functional as F

i = torch.package.PackageImporter(
    'app/static/models/м5_6/v5_6_ru.pt'
)
m = i.load_pickle('tts_models', 'model')
m.unpack_q_model()

p = m.packages[0]
model = p.models[0].eval()
t = model.tacotron.eval()

sequence = p.merge_batch_model(
    *(
        lambda r: (r[0], r[2], r[3], r[4])
    )(
        p.prepare_tts_model_input(
            'Привет, мир.',
            ssml=False,
            speaker_ids=torch.tensor([1]),
            lang='ru'
        )
    )
)[0]

prepared = p.prepare_tts_model_input(
    'Привет, мир.',
    ssml=False,
    speaker_ids=torch.tensor([1]),
    lang='ru'
)
merged = p.merge_batch_model(
    prepared[0], prepared[2], prepared[3], prepared[4]
)

sequence = merged[0]
symb_durs = merged[1]
durs_rate = merged[2]
pitch_coefs = merged[3]
speaker_ids = torch.tensor([1])
device = 'cpu'

with torch.no_grad():
    orig_mask = (sequence == 0)

    print('orig_mask:', orig_mask)
    print('mask dtype:', orig_mask.dtype)
    print('mask shape:', orig_mask.shape)

    pred_log_dur = model.dur_predictor(
        sequence, speaker_ids, orig_mask,
        1., None, prepared[5].reshape(1, 1), None, None
    )

    dur_hat = torch.clamp(torch.round(torch.exp(pred_log_dur) - 1), min=0)

    print('pred_log_dur:', pred_log_dur)
    print('finite pred:', torch.isfinite(pred_log_dur).all().item())
    print('dur_hat:', dur_hat)

    dur_hat = model.fx_durs(dur_hat, 5, False)
    dur_hat = torch.round(dur_hat / durs_rate)

    pitch_hat = model.pitch_predictor(
        sequence, speaker_ids, orig_mask,
        prepared[5].reshape(1, 1), None, None
    )

    pitch_hat = model.update_pitch_coef(
        pitch_hat, pitch_coefs, speaker_ids
    )

    print('pitch finite:', torch.isfinite(pitch_hat).all().item())

    for idx, token in enumerate(sequence[0]):
        if int(token) in model.punkt_symbols:
            a = int(dur_hat[0, :idx].sum())
            b = int(dur_hat[0, :idx + 1].sum())
            pitch_hat[0, a:b] = 0

    original = t(
        sequence, speaker_ids, orig_mask,
        dur_hat, pitch_hat, None
    )

print('Sequence:', sequence.shape)
print('Durations:', dur_hat)
print('Pitch:', pitch_hat.shape)
print('Original mel:', original.shape)
print('Mel range:', original.min().item(), original.max().item())

torch.onnx.export(
    t,
    (
        sequence,
        speaker_ids,
        orig_mask,
        dur_hat,
        pitch_hat,
        torch.zeros_like(pitch_hat)
    ),
    'app/static/models/baya/onnx/baya_tacotron.onnx',
    input_names=[
        'sequence',
        'speaker_ids',
        'orig_mask',
        'dur_hat',
        'pitch_hat'
    ],
    output_names=['mel'],
    opset_version=17,
    dynamo=False
)

print('Export complete')

export_model = TacotronONNX(t).eval()

torch.onnx.export(
    export_model,
    (sequence, speaker_ids, dur_hat, pitch_hat),
    'app/static/models/baya/onnx/baya_tacotron.onnx',
    input_names=[
        'sequence',
        'speaker_ids',
        'dur_hat',
        'pitch_hat'
    ],
    output_names=['mel'],
    opset_version=17,
    dynamo=False
)

print('ONNX exported: app/static/models/baya/onnx/baya_tacotron.onnx')

import onnxruntime as ort

session = ort.InferenceSession(
    'app/static/models/baya/onnx/baya_tacotron.onnx',
    providers=['CPUExecutionProvider']
)

result = session.run(None, {
    'sequence': sequence.numpy(),
    'speaker_ids': speaker_ids.numpy(),
    'dur_hat': dur_hat.numpy(),
    'pitch_hat': pitch_hat.numpy()
})[0]

print('ONNX mel shape:', result.shape)
print('Max error:', abs(original.numpy() - result).max())
print('Mean error:', abs(original.numpy() - result).mean())