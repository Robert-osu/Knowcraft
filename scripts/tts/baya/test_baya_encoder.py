import torch
import torch.nn as nn
import torch.nn.functional as F

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"
DEVICE = "cpu"


class FFTBlock(nn.Module):
    def __init__(self):
        super().__init__()
        self.self_attn = nn.MultiheadAttention(128, 2, dropout=0.5, batch_first=True)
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


class PositionalEncoding(nn.Module):
    def __init__(self):
        super().__init__()
        self.register_buffer("scale", torch.ones(1))
        self.register_buffer("pe", torch.zeros(5000, 1, 128))

    def forward(self, x):
        return x + self.pe[:x.size(0)] * self.scale


class Encoder(nn.Module):
    def __init__(self):
        super().__init__()
        self.pos_encoder = PositionalEncoding()
        self.layers = nn.ModuleList([FFTBlock() for _ in range(4)])
        self.norm = nn.LayerNorm(128)

    def forward(self, x):
        x = self.pos_encoder(x.transpose(0, 1))
        x = x.transpose(0, 1)

        for layer in self.layers:
            x = layer(x)

        return self.norm(x)

def main():
    torch.set_grad_enabled(False)

    importer = torch.package.PackageImporter(MODEL_PATH)
    model = importer.load_pickle("tts_models", "model")
    model.unpack_q_model()

    package = model.packages[0]
    tacotron = package.models[0].tacotron
    original = tacotron.encoder.eval()

    encoder = Encoder().eval()
    encoder.load_state_dict(original.state_dict(), strict=True)

    speakers, _ = package.get_speakers("baya")
    prepared = package.prepare_tts_model_input(
        "Привет, мир.",
        ssml=False,
        speaker_ids=speakers,
        lang="ru"
    )
    merged = package.merge_batch_model(
        prepared[0], prepared[2], prepared[3], prepared[4]
    )

    tokens = merged[0].long()
    embedded = tacotron.embedding(tokens)

    original_output = original(embedded, None, None)
    rebuilt_output = encoder(embedded)

    print("Tokens:", tuple(tokens.shape))
    print("Embedding:", tuple(embedded.shape))
    print("Original output:", tuple(original_output.shape))
    print("Rebuilt output:", tuple(rebuilt_output.shape))

    difference = (original_output - rebuilt_output).abs()

    print("Max error:", difference.max().item())
    print("Mean error:", difference.mean().item())
    print("All close:", torch.allclose(
        original_output, rebuilt_output, atol=1e-5, rtol=1e-5
    ))


    torch.onnx.export(
        encoder,
        embedded,
        "app/static/models/baya/onnx/baya_encoder.onnx",
        input_names=["embedding"],
        output_names=["encoder_output"],
        dynamic_axes={
            "embedding": {1: "sequence_length"},
            "encoder_output": {1: "sequence_length"}
        },
        opset_version=17,
        dynamo=False
    )

    print("ONNX exported: app/static/models/baya/onnx/baya_encoder.onnx")

if __name__ == "__main__":
    main()