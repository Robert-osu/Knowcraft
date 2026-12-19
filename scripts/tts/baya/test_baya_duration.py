import torch
from torch import nn


class FFTBlock(nn.Module):
    def __init__(self):
        super().__init__()
        self.self_attn = nn.MultiheadAttention(
            64, 2, dropout=0.5, batch_first=True
        )
        self.dropout1 = nn.Dropout(0.5)
        self.norm1 = nn.LayerNorm(64)
        self.conv1 = nn.Conv1d(64, 64, 9, padding=4)
        self.conv2 = nn.Conv1d(64, 64, 1)
        self.dropout2 = nn.Dropout(0.5)
        self.norm2 = nn.LayerNorm(64)

    def forward(self, x):
        b, t, c = x.shape

        qkv = torch.nn.functional.linear(
            x,
            self.self_attn.in_proj_weight,
            self.self_attn.in_proj_bias
        )

        q, k, v = qkv.chunk(3, dim=-1)

        q = q.reshape(b, t, 2, 32).transpose(1, 2)
        k = k.reshape(b, t, 2, 32).transpose(1, 2)
        v = v.reshape(b, t, 2, 32).transpose(1, 2)

        scores = torch.matmul(q, k.transpose(-2, -1)) / (32 ** 0.5)
        weights = torch.softmax(scores, dim=-1)
        attn = torch.matmul(weights, v)

        attn = attn.transpose(1, 2).reshape(b, t, 64)
        attn = torch.nn.functional.linear(
            attn,
            self.self_attn.out_proj.weight,
            self.self_attn.out_proj.bias
        )

        x1 = self.norm1(x + self.dropout1(attn))

        z = self.conv1(x1.transpose(1, 2))
        z = torch.relu(z)
        z = self.conv2(z)

        z = x1.transpose(1, 2) + self.dropout2(z)
        return self.norm2(z.transpose(1, 2))

class Duration(nn.Module):
    def __init__(self):
        super().__init__()
        self.embedding = nn.Embedding(47, 64)
        self.speaker_embedding = nn.Embedding(5, 64)
        self.type_embedding = nn.Embedding(12, 64)
        self.pos_scale = nn.Parameter(torch.zeros(1))
        self.register_buffer("pe", torch.zeros(5000, 1, 64))

        self.blocks = nn.ModuleList([
            FFTBlock() for _ in range(4)
        ])

        self.norm = nn.LayerNorm(64)
        self.lin = nn.Linear(64, 1)

    def forward(self, tokens, speaker, type_ids):
        x = self.embedding(tokens)
        x = x + self.speaker_embedding(speaker).unsqueeze(1)
        x = x + self.type_embedding(type_ids)

        x = x.transpose(0, 1)
        x = x + self.pos_scale * self.pe[:x.size(0)]
        x = x.transpose(0, 1)

        for block in self.blocks:
            x = block(x)

        return self.lin(self.norm(x))

class Pitch(nn.Module):
    def __init__(self):
        super().__init__()
        self.embedding = nn.Embedding(47, 64)
        self.speaker_embedding = nn.Embedding(5, 64)
        self.type_embedding = nn.Embedding(12, 64)
        self.pos_scale = nn.Parameter(torch.zeros(1))
        self.register_buffer("pe", torch.zeros(5000, 1, 64))

        self.blocks = nn.ModuleList([
            FFTBlock() for _ in range(4)
        ])

        self.norm = nn.LayerNorm(64)
        self.lin = nn.Linear(64, 1)

    def forward(self, tokens, speaker, type_ids):
        x = self.embedding(tokens)
        x = x + self.speaker_embedding(speaker).unsqueeze(1)
        x = x + self.type_embedding(type_ids)

        x = x.transpose(0, 1)
        x = x + self.pos_scale * self.pe[:x.size(0)]
        x = x.transpose(0, 1)

        for block in self.blocks:
            x = block(x)

        return self.lin(self.norm(x))

# Загружаем оригинальную модель
i = torch.package.PackageImporter(
    'app/static/models/м5_6/v5_6_ru.pt'
)
m = i.load_pickle('tts_models', 'model')
m.unpack_q_model()

p = m.packages[0]
sp, mid = p.get_speakers('baya')

r = p.prepare_tts_model_input(
    'Привет, мир.',
    ssml=False,
    speaker_ids=sp,
    lang='ru'
)

a = p.merge_batch_model(r[0], r[2], r[3], r[4])

# Проверяем Duration Predictor
original_duration = p.models[0].dur_predictor.dur_pred
duration_source = original_duration.state_dict()

duration_model = Duration()

for name, target in duration_model.state_dict().items():
    if name == 'pos_scale':
        key = 'transformer.pos_encoder.scale'
    elif name == 'pe':
        key = 'transformer.pos_encoder.pe'
    elif name.startswith('blocks.'):
        parts = name.split('.')
        key = (
            f"transformer.layers.{parts[1]}."
            + '.'.join(parts[2:])
        )
    elif name.startswith('norm.'):
        key = 'transformer.norm.' + name[5:]
    else:
        key = name

    target.copy_(duration_source[key])

duration_model.eval()

speaker_ids = torch.tensor(sp, dtype=torch.long)
type_ids = r[5].reshape(1, 1).long()

with torch.no_grad():
    duration_reference = original_duration(
        a[0],
        speaker_ids,
        type_ids=type_ids
    )

    duration_result = duration_model(
        a[0],
        speaker_ids,
        type_ids
    )

print('\nDuration original:', duration_reference.flatten())
print('Duration rebuilt: ', duration_result.flatten())
print(
    'Duration max error:',
    (duration_reference - duration_result).abs().max().item()
)

# Экспорт Duration Predictor в ONNX
duration_onnx_path = 'app/static/models/baya/onnx/baya_duration.onnx'

torch.onnx.export(
    duration_model,
    (a[0], speaker_ids, type_ids),
    duration_onnx_path,
    input_names=['tokens', 'speaker', 'type_ids'],
    output_names=['duration'],
    dynamic_axes={
        'tokens': {1: 'sequence_length'},
        'duration': {1: 'sequence_length'}
    },
    opset_version=17,
    dynamo=False
)

print('\nDuration ONNX exported:', duration_onnx_path)

import onnxruntime as ort
import numpy as np

duration_session = ort.InferenceSession(
    duration_onnx_path,
    providers=['CPUExecutionProvider']
)

duration_onnx_result = duration_session.run(
    ['duration'],
    {
        'tokens': a[0].cpu().numpy().astype(np.int64),
        'speaker': speaker_ids.cpu().numpy().astype(np.int64),
        'type_ids': type_ids.cpu().numpy().astype(np.int64)
    }
)[0]

print(
    'Duration ONNX max error:',
    np.max(np.abs(
        duration_reference.cpu().numpy() - duration_onnx_result
    ))
)

# Получаем оригинальный Pitch Predictor
original = p.models[0].pitch_predictor.pitch_pred
source = original.state_dict()

speaker_ids = torch.tensor(sp, dtype=torch.long)
type_ids = r[5].reshape(1, 1).long()
original_wrapper = p.models[0].pitch_predictor
orig_mask = a[0] == 0

with torch.no_grad():
    reference = original_wrapper(
        a[0], speaker_ids, orig_mask, type_ids, None, None
    ).transpose(1, 2)

model = Pitch()

for name, target in model.state_dict().items():
    if name == 'pos_scale':
        key = 'transformer.pos_encoder.scale'
    elif name == 'pe':
        key = 'transformer.pos_encoder.pe'
    elif name.startswith('blocks.'):
        parts = name.split('.')
        key = (
            f"transformer.layers.{parts[1]}."
            + '.'.join(parts[2:])
        )
    elif name.startswith('norm.'):
        key = 'transformer.norm.' + name[5:]
    else:
        key = name

    target.copy_(source[key])

model.eval()

with torch.no_grad():
    result = model(a[0], speaker_ids, type_ids)

print('\nOriginal:', reference.flatten())
print('Rebuilt: ', result.flatten())
print(
    '\nMax error:',
    (reference - result).abs().max().item()
)

# Экспорт Pitch Predictor в ONNX
onnx_path = 'app/static/models/baya/onnx/baya_pitch.onnx'

torch.onnx.export(
    model,
    (a[0], speaker_ids, type_ids),
    onnx_path,
    input_names=['tokens', 'speaker', 'type_ids'],
    output_names=['pitch'],
    dynamic_axes={
        'tokens': {1: 'sequence_length'},
        'pitch': {1: 'sequence_length'}
    },
    opset_version=17,
    dynamo=False
)

print('\nONNX exported:', onnx_path)

import onnxruntime as ort
import numpy as np

session = ort.InferenceSession(
    onnx_path,
    providers=['CPUExecutionProvider']
)

onnx_result = session.run(
    ['pitch'],
    {
        'tokens': a[0].cpu().numpy().astype(np.int64),
        'speaker': speaker_ids.cpu().numpy().astype(np.int64),
        'type_ids': type_ids.cpu().numpy().astype(np.int64)
    }
)[0]

print('ONNX:', onnx_result.flatten())
print(
    'ONNX max error:',
    np.max(np.abs(reference.cpu().numpy() - onnx_result))
)