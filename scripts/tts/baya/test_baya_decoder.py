import torch
import torch.nn as nn
import torch.nn.functional as F

class PositionalEncoding(nn.Module):
    def __init__(self):
        super().__init__()
        self.register_buffer("scale", torch.ones(1))
        self.register_buffer("pe", torch.zeros(5000, 1, 128))

    def forward(self, x):
        return x + self.pe[:x.size(0)] * self.scale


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

        qkv = F.linear(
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
        attn = F.linear(
            attn,
            self.self_attn.out_proj.weight,
            self.self_attn.out_proj.bias
        )

        x1 = self.norm1(x + self.dropout1(attn))

        z = self.conv1(x1.transpose(1, 2))
        z = F.relu(z)
        z = self.conv2(z)
        z = x1.transpose(1, 2) + self.dropout2(z)

        return self.norm2(z.transpose(1, 2))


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
        if remainder:
            pad = 3 - remainder
            x = F.pad(x, (0, 0, 0, pad))

        residual = x

        downsampled = F.avg_pool1d(
            x.transpose(1, 2),
            kernel_size=3,
            stride=3,
            padding=0,
            count_include_pad=True
        ).transpose(1, 2)

        short0 = self.shorten_layers[0](downsampled)
        short1 = self.shorten_layers[1](downsampled)

        x = self.upsample.proj(short1).reshape(
            x.shape[0], -1, 128
        )

        x = x + residual
        x = x[:, :original_length]
        x = self.post_vanilla_layers[0](x)

        return self.norm(x)


if __name__ == "__main__":
    torch.set_grad_enabled(False)

    importer = torch.package.PackageImporter(
        "app/static/models/м5_6/v5_6_ru.pt"
    )
    model = importer.load_pickle("tts_models", "model")
    model.unpack_q_model()

    original = model.packages[0].models[0].tacotron.decoder

    rebuilt = Decoder()
    rebuilt.load_state_dict(original.state_dict(), strict=True)

    original.eval()
    rebuilt.eval()

    test_input = torch.randn(1, 24, 128)

    expected = original(test_input, None, None)
    actual = rebuilt(test_input)

    print("Original:", tuple(expected.shape))
    print("Rebuilt:", tuple(actual.shape))
    print("Max error:", (expected - actual).abs().max().item())
    print("Mean error:", (expected - actual).abs().mean().item())
    print("All close:", torch.allclose(
        expected, actual, atol=1e-5, rtol=1e-5
    ))