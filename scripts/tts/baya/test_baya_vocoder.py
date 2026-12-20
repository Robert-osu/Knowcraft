import torch
from torch import nn
import torch.nn.functional as F


class ConvNeXtBlock(nn.Module):
    def __init__(self):
        super().__init__()
        self.dwconv = nn.Conv1d(512, 512, 7, padding=3, groups=512)
        self.norm = nn.LayerNorm(512, eps=1e-6)
        self.pwconv1 = nn.Linear(512, 1536)
        self.pwconv2 = nn.Linear(1536, 512)
        self.gamma = nn.Parameter(torch.ones(512))

    def forward(self, x):
        residual = x

        a = self.dwconv(x)
        b = self.norm(a.transpose(1, 2))
        c = self.pwconv1(b)
        d = F.gelu(c)
        e = self.pwconv2(d)
        f = self.gamma * e
        result = residual + f.transpose(1, 2)

        return result

class Backbone(nn.Module):
    def __init__(self):
        super().__init__()
        self.embed = nn.Conv1d(192, 512, 7, padding=3)
        self.norm = nn.LayerNorm(512, eps=1e-6)
        self.final_layer_norm = nn.LayerNorm(512, eps=1e-6)
        self.convnext = nn.ModuleList([
            ConvNeXtBlock() for _ in range(8)
        ])

    def forward(self, x):
        x = self.embed(x)
        x = self.norm(x.transpose(1, 2)).transpose(1, 2)

        for block in self.convnext:
            x = block(x)

        return self.final_layer_norm(x.transpose(1, 2))

def overlap_add(frames):
    """Memory-efficient equivalent of grouped ConvTranspose1d OLA."""
    batch, channels, frame_count = frames.shape
    if channels != 2400:
        raise ValueError(f"Expected 2400 samples per frame, got {channels}")

    chunks = frames.reshape(batch, 4, 600, frame_count).permute(0, 2, 1, 3)
    result = None

    for offset in range(4):
        contribution = F.pad(
            chunks[:, :, offset, :],
            (offset, 3 - offset),
        )
        result = contribution if result is None else result + contribution

    return result.permute(0, 2, 1).reshape(batch, 600 * (frame_count + 3))


class ISTFTHead(nn.Module):
    def __init__(self):
        super().__init__()
        self.out = nn.Linear(512, 2402)
        self.register_buffer("window", torch.zeros(2400))


    def forward(self, x):
        x = self.out(x).transpose(1, 2)
        mag, phase = torch.chunk(x, 2, dim=1)
        mag = torch.clamp(torch.exp(mag), max=100.0)

        n = 2400

        k = torch.arange(
            0, n // 2 + 1,
            device=mag.device,
            dtype=mag.dtype
        )
        t = torch.arange(
            0, n,
            device=mag.device,
            dtype=mag.dtype
        )

        angles = (2.0 * torch.pi / n) * k[:, None] * t[None, :]

        real = mag * torch.cos(phase)
        imag = mag * torch.sin(phase)

        weights = torch.ones(
            n // 2 + 1,
            device=mag.device,
            dtype=mag.dtype
        )
        weights[1:-1] = 2.0

        frames = (
            torch.matmul(
                (real * weights.view(1, -1, 1)).transpose(1, 2),
                torch.cos(angles)
            )
            - torch.matmul(
                (imag * weights.view(1, -1, 1)).transpose(1, 2),
                torch.sin(angles)
            )
        ) / n

        frames = frames.transpose(1, 2)
        frames = frames * self.window.view(1, n, 1)

        signal = overlap_add(frames)

        pad = 900
        signal = signal[:, pad:-pad]

        window_sq = self.window.square().view(1, n, 1).expand(
            1, n, frames.shape[2]
        )

        envelope = overlap_add(window_sq)[0, pad:-pad]

        return signal / envelope

# Загружаем оригинальный Vocoder
i = torch.package.PackageImporter(
    'app/static/models/м5_6/v5_6_ru.pt'
)
m = i.load_pickle('tts_models', 'model')
m.unpack_q_model()

p = m.packages[0]
original = p.models[0].vocoder.backbone
source = original.state_dict()

# Создаём тестовую мел-спектрограмму
x = torch.randn(1, 192, 97)

model = Backbone()

# Переносим веса
with torch.no_grad():
    model.load_state_dict(source, strict=True)

model.eval()

# Сравниваем оригинал и восстановленную модель
with torch.no_grad():
    reference = original(x)
    result = model(x)

print('Original shape:', reference.shape)
print('Rebuilt shape:', result.shape)
print('Max error:', (reference - result).abs().max().item())
print('Mean error:', (reference - result).abs().mean().item())

with torch.no_grad():
    a = original.embed(x)
    b = model.embed(x)
    print("Embed:", (a - b).abs().max().item())

    a = original.norm(a.transpose(1, 2)).transpose(1, 2)
    b = model.norm(b.transpose(1, 2)).transpose(1, 2)
    print("Norm:", (a - b).abs().max().item())

    for j, block in enumerate(original.convnext.children()):
        a = block(a)
        b = model.convnext[j](b)
        print(f"Block {j}:", (a - b).abs().max().item())

    a = original.final_layer_norm(a.transpose(1, 2))
    b = model.final_layer_norm(b.transpose(1, 2))
    print("Final norm:", (a - b).abs().max().item())

print("\nORIGINAL CONVNEXT BLOCK:")
print(next(original.convnext.children()).code)

print("ORIGINAL ACTIVATION:")
first_block = next(original.convnext.children())
print(first_block.act.code)

first_original = next(original.convnext.children())
first_rebuilt = model.convnext[0]

for name in ["dwconv", "norm", "pwconv1", "pwconv2"]:
    a = getattr(first_original, name).state_dict()
    b = getattr(first_rebuilt, name).state_dict()
    print(name, {
        k: (a[k] - b[k]).abs().max().item()
        for k in a
    })

print("gamma:", (first_original.gamma - first_rebuilt.gamma).abs().max().item())

z = torch.linspace(-5, 5, 10000)

with torch.no_grad():
    a = first_original.act(z)
    b = F.gelu(z)

print("GELU max error:", (a - b).abs().max().item())
print("GELU mean error:", (a - b).abs().mean().item())

first_original = next(original.convnext.children())
first_rebuilt = model.convnext[0]

with torch.no_grad():
    a = original.embed(x)
    a = original.norm(a.transpose(1, 2)).transpose(1, 2)

    b = model.embed(x)
    b = model.norm(b.transpose(1, 2)).transpose(1, 2)

    for j in range(8):
        if j == 0:
            ref = first_original.dwconv(a)
            got = first_rebuilt.dwconv(b)
            print("DWConv:", (ref - got).abs().max().item())

            ref = first_original.norm(ref.transpose(1, 2))
            got = first_rebuilt.norm(got.transpose(1, 2))
            print("Norm:", (ref - got).abs().max().item())

            ref = first_original.pwconv1(ref)
            got = first_rebuilt.pwconv1(got)
            print("PWConv1:", (ref - got).abs().max().item())

            ref = first_original.act(ref)
            got = F.gelu(got)
            print("GELU:", (ref - got).abs().max().item())

            ref = first_original.pwconv2(ref)
            got = first_rebuilt.pwconv2(got)
            print("PWConv2:", (ref - got).abs().max().item())


z = torch.randn(1, 97, 512)

with torch.no_grad():
    ref = first_original.norm(z)
    got = first_rebuilt.norm(z)

print("LayerNorm max:", (ref - got).abs().max().item())
print("LayerNorm mean:", (ref - got).abs().mean().item())
print("Original norm eps:", first_original.norm.eps)
print("Rebuilt norm eps:", first_rebuilt.norm.eps)


v = p.models[0].vocoder
head = ISTFTHead()
head.load_state_dict({
    "out.weight": v.head.out.weight.detach(),
    "out.bias": v.head.out.bias.detach(),
    "window": v.head.istft.window.detach()
}, strict=False)
head.eval()

features = torch.randn(1, 97, 512)

with torch.no_grad():
    reference = v.head(features)
    result = head(features)

print("Original:", reference.shape)
print("Rebuilt:", result.shape)
print("Max error:", (reference - result).abs().max().item())
print("Mean error:", (reference - result).abs().mean().item())

class Vocoder48k(nn.Module):
    def __init__(self, backbone, head):
        super().__init__()
        self.backbone = backbone
        self.head = head

    def forward(self, mel):
        return self.head(self.backbone(mel))

vocoder = Vocoder48k(model, head).eval()

mel = torch.randn(1, 192, 97)

with torch.no_grad():
    reference = v(mel, 48000)
    result = vocoder(mel)

print("Original:", reference.shape)
print("Rebuilt:", result.shape)
print("Max error:", (reference - result).abs().max().item())
print("Mean error:", (reference - result).abs().mean().item())


torch.onnx.export(
    vocoder,
    (torch.randn(1, 192, 97),),
    "app/static/models/baya/onnx/baya_vocoder.onnx",
    input_names=["mel"],
    output_names=["audio"],
    dynamic_axes={
        "mel": {0: "batch", 2: "frames"},
        "audio": {0: "batch", 1: "samples"}
    },
    opset_version=18,
    dynamo=False
)

print("Exported: app/static/models/baya/onnx/baya_vocoder.onnx")

import onnxruntime as ort
import numpy as np

session = ort.InferenceSession(
    "app/static/models/baya/onnx/baya_vocoder.onnx",
    providers=["CPUExecutionProvider"]
)

with torch.no_grad():
    pytorch_audio = vocoder(mel).numpy()

onnx_audio = session.run(
    ["audio"],
    {"mel": mel.numpy()}
)[0]

print("ONNX shape:", onnx_audio.shape)
print("ONNX max error:", np.max(np.abs(pytorch_audio - onnx_audio)))
print("ONNX mean error:", np.mean(np.abs(pytorch_audio - onnx_audio)))

mel_dynamic = torch.randn(1, 192, 64)

with torch.no_grad():
    pytorch_dynamic = vocoder(mel_dynamic).numpy()

onnx_dynamic = session.run(
    ["audio"],
    {"mel": mel_dynamic.numpy()}
)[0]

print("Dynamic ONNX shape:", onnx_dynamic.shape)
print(
    "Dynamic max error:",
    np.max(np.abs(pytorch_dynamic - onnx_dynamic))
)
print(
    "Dynamic mean error:",
    np.mean(np.abs(pytorch_dynamic - onnx_dynamic))
)