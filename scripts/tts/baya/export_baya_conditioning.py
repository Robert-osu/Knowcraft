import numpy as np
import onnxruntime as ort
import torch
import torch.nn as nn

MODEL_PATH = "app/static/models/м5_6/v5_6_ru.pt"
OUTPUT_PATH = "app/static/models/baya/onnx/baya_conditioning.onnx"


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
        batch, length, channels = x.shape
        qkv = nn.functional.linear(
            x, self.self_attn.in_proj_weight, self.self_attn.in_proj_bias
        )
        q, k, v = qkv.chunk(3, dim=-1)
        q = q.reshape(batch, length, 2, 64).transpose(1, 2)
        k = k.reshape(batch, length, 2, 64).transpose(1, 2)
        v = v.reshape(batch, length, 2, 64).transpose(1, 2)
        scores = torch.matmul(q, k.transpose(-2, -1)) / (64 ** 0.5)
        weights = torch.softmax(scores, dim=-1)
        attention = torch.matmul(weights, v)
        attention = attention.transpose(1, 2).reshape(batch, length, 128)
        attention = nn.functional.linear(
            attention,
            self.self_attn.out_proj.weight,
            self.self_attn.out_proj.bias
        )
        x1 = self.norm1(x + self.dropout1(attention))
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


class Encoder(nn.Module):
    def __init__(self):
        super().__init__()
        self.pos_encoder = PositionalEncoding()
        self.layers = nn.ModuleList([FFTBlock() for _ in range(4)])
        self.norm = nn.LayerNorm(128)

    def forward(self, x):
        x = self.pos_encoder(x.transpose(0, 1)).transpose(0, 1)
        for layer in self.layers:
            x = layer(x)
        return self.norm(x)


class ConditioningONNX(nn.Module):
    """Token embedding, encoder, speaker embedding and pitch conditioning."""

    def __init__(self, original):
        super().__init__()
        self.embedding = nn.Embedding(47, 128)
        self.speaker_embedding = nn.Embedding(5, 128)
        self.pitch_proj = nn.Conv1d(1, 128, 3, padding=1)
        self.encoder = Encoder()

        self.embedding.load_state_dict(original.embedding.state_dict())
        self.speaker_embedding.load_state_dict(original.speaker_embedding.state_dict())
        self.pitch_proj.load_state_dict(original.pitch_proj.state_dict())
        self.encoder.load_state_dict(original.encoder.state_dict())

    def forward(self, sequence, speaker_ids, pitch_hat):
        embedded = self.embedding(sequence)
        encoded = self.encoder(embedded)
        speakers = self.speaker_embedding(speaker_ids).unsqueeze(1)
        pitch = self.pitch_proj(pitch_hat).transpose(1, 2)
        return encoded + speakers + pitch


def prepare_inputs(package, original_model, speaker_ids, text):
    prepared = package.prepare_tts_model_input(
        text, ssml=False, speaker_ids=speaker_ids, lang="ru"
    )
    merged = package.merge_batch_model(
        prepared[0], prepared[2], prepared[3], prepared[4]
    )
    sequence = merged[0].long()
    orig_mask = sequence == 0
    type_ids = prepared[5].reshape(1, 1).long()
    pitch_hat = original_model.pitch_predictor(
        sequence, speaker_ids, orig_mask, type_ids, None, None
    )
    pitch_hat = original_model.update_pitch_coef(
        pitch_hat, merged[3], speaker_ids
    )
    return sequence, pitch_hat


def main():
    torch.set_grad_enabled(False)
    torch.set_num_threads(1)

    importer = torch.package.PackageImporter(MODEL_PATH)
    model = importer.load_pickle("tts_models", "model")
    model.unpack_q_model()
    package = model.packages[0]
    original_model = package.models[0].eval()
    original = original_model.tacotron.eval()
    speaker_ids = torch.tensor([1], dtype=torch.long)

    examples = [
        "Привет, мир.",
        "Сегодня отличная погода, давай прогуляемся."
    ]
    sequence, pitch_hat = prepare_inputs(
        package, original_model, speaker_ids, examples[0]
    )
    rebuilt = ConditioningONNX(original).eval()

    with torch.no_grad():
        expected = (
            original.encoder(original.embedding(sequence))
            + original.speaker_embedding(speaker_ids).unsqueeze(1)
            + original.pitch_proj(pitch_hat).transpose(1, 2)
        )
        actual = rebuilt(sequence, speaker_ids, pitch_hat)

    print("PyTorch reference:", tuple(expected.shape))
    print("Rebuilt:", tuple(actual.shape))
    print("PyTorch max error:", (expected - actual).abs().max().item())
    print("PyTorch mean error:", (expected - actual).abs().mean().item())
    print("PyTorch all close:", torch.allclose(
        expected, actual, atol=1e-5, rtol=1e-5
    ))

    torch.onnx.export(
        rebuilt,
        (sequence, speaker_ids, pitch_hat),
        OUTPUT_PATH,
        input_names=["sequence", "speaker_ids", "pitch_hat"],
        output_names=["conditioned"],
        dynamic_axes={
            "sequence": {1: "tokens"},
            "pitch_hat": {2: "tokens"},
            "conditioned": {1: "tokens"}
        },
        opset_version=17,
        dynamo=False
    )
    print("Exported:", OUTPUT_PATH)

    session = ort.InferenceSession(
        OUTPUT_PATH, providers=["CPUExecutionProvider"]
    )
    for text in examples:
        tokens, pitch = prepare_inputs(
            package, original_model, speaker_ids, text
        )
        with torch.no_grad():
            reference = (
                original.encoder(original.embedding(tokens))
                + original.speaker_embedding(speaker_ids).unsqueeze(1)
                + original.pitch_proj(pitch).transpose(1, 2)
            )
        result = session.run(None, {
            "sequence": tokens.numpy(),
            "speaker_ids": speaker_ids.numpy(),
            "pitch_hat": pitch.numpy()
        })[0]
        difference = np.abs(reference.numpy() - result)
        print(
            f"{text!r}: tokens={tokens.shape[1]}, "
            f"expected={tuple(reference.shape)}, actual={result.shape}, "
            f"max_error={difference.max():.8g}, "
            f"mean_error={difference.mean():.8g}, "
            f"close={np.allclose(reference.numpy(), result, atol=2e-4, rtol=2e-4)}"
        )


if __name__ == "__main__":
    main()
