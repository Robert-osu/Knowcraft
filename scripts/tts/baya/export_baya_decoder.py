import torch
import torch.nn as nn
import onnxruntime as ort
import numpy as np

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"


class FFTBlock(nn.Module):
    def __init__(self):
        super().__init__()
        self.self_attn = nn.MultiheadAttention(
            128, 2, dropout=0.5, batch_first=True
        )
        self.dropout1 = nn.Dropout(0.5)
        self.norm1 = nn.LayerNorm(128)
        self.conv1 = nn.Conv1d(128, 512, 9, padding=4)
        self.conv2 = nn.Conv1d(512, 128, 1)
        self.dropout2 = nn.Dropout(0.5)
        self.norm2 = nn.LayerNorm(128)

    def forward(self, x):
        b, t, c = x.shape

        qkv = nn.functional.linear(
            x,
            self.self_attn.in_proj_weight,
            self.self_attn.in_proj_bias
        )
        q, k, v = qkv.chunk(3, dim=-1)

        q = q.reshape(b, t, 2, 64).transpose(1, 2)
        k = k.reshape(b, t, 2, 64).transpose(1, 2)
        v = v.reshape(b, t, 2, 64).transpose(1, 2)

        scores = torch.matmul(q, k.transpose(-2, -1)) / (64 ** 0.5)
        weights = torch.softmax(scores, dim=-1)
        attn = torch.matmul(weights, v)
        attn = attn.transpose(1, 2).reshape(b, t, 128)

        attn = nn.functional.linear(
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


class PositionalEncoding(nn.Module):
    def __init__(self):
        super().__init__()
        self.register_buffer("scale", torch.ones(1))
        self.register_buffer("pe", torch.zeros(5000, 1, 128))

    def forward(self, x):
        return x + self.pe[:x.size(0)] * self.scale


class Decoder(nn.Module):
    def __init__(self):
        super().__init__()
        self.pos_encoder = PositionalEncoding()
        self.pre_vanilla_layers = nn.ModuleList([FFTBlock()])
        self.shorten_layers = nn.ModuleList([FFTBlock(), FFTBlock()])
        self.post_vanilla_layers = nn.ModuleList([FFTBlock()])
        self.upsample = nn.Module()
        self.upsample.proj = nn.Linear(128, 384)
        self.norm = nn.LayerNorm(128)

    def forward(self, x):
        original_length = x.shape[1]
        x = self.pos_encoder(x.transpose(0, 1)).transpose(0, 1)
        x = self.pre_vanilla_layers[0](x)

        remainder = x.shape[1] % 3
        pad_length = (3 - remainder) % 3
        x = nn.functional.pad(x, (0, 0, 0, pad_length))

        residual = x
        downsampled = nn.functional.avg_pool1d(
            x.transpose(1, 2),
            kernel_size=3,
            stride=3,
            padding=0,
            count_include_pad=True
        ).transpose(1, 2)

        short0 = self.shorten_layers[0](downsampled)
        short1 = self.shorten_layers[1](downsampled)

        x = self.upsample.proj(short1).reshape(x.shape[0], -1, 128)
        x = x + residual
        x = x[:, :original_length]
        x = self.post_vanilla_layers[0](x)

        return self.norm(x)


class DecoderONNX(nn.Module):
    def __init__(self, original):
        super().__init__()
        self.decoder = Decoder()
        self.lin = nn.Linear(128, 192)

        self.decoder.load_state_dict(original.decoder.state_dict())
        self.lin.load_state_dict(original.lin.state_dict())

    def forward(self, expanded):
        decoded = self.decoder(expanded)
        mel = self.lin(decoded)
        return mel.transpose(1, 2)


def main():
    torch.set_grad_enabled(False)

    importer = torch.package.PackageImporter(MODEL_PATH)
    model = importer.load_pickle("tts_models", "model")
    model.unpack_q_model()

    original = model.packages[0].models[0].tacotron.eval()

    rebuilt = DecoderONNX(original).eval()

    expanded = torch.randn(1, 97, 128)

    expected = original.lin(original.decoder(expanded)).transpose(1, 2)
    actual = rebuilt(expanded)

    print("Original:", tuple(expected.shape))
    print("Rebuilt:", tuple(actual.shape))
    print("PyTorch max error:", (expected - actual).abs().max().item())
    print("PyTorch mean error:", (expected - actual).abs().mean().item())
    print("All close:", torch.allclose(
        expected, actual, atol=1e-5, rtol=1e-5
    ))

    path = "app/static/models/baya/onnx/baya_decoder.onnx"

    torch.onnx.export(
        rebuilt,
        (expanded,),
        path,
        input_names=["expanded"],
        output_names=["mel"],
        dynamic_axes={
            "expanded": {1: "frames"},
            "mel": {2: "mel_frames"}
        },
        opset_version=17,
        dynamo=False
    )

    print("Exported:", path)

    session = ort.InferenceSession(
        path, providers=["CPUExecutionProvider"]
    )

    result = session.run(None, {
        "expanded": expanded.numpy()
    })[0]

    print("ONNX shape:", result.shape)
    print("ONNX max error:", np.max(np.abs(expected.numpy() - result)))
    print("ONNX mean error:", np.mean(np.abs(expected.numpy() - result)))


if __name__ == "__main__":
    main()