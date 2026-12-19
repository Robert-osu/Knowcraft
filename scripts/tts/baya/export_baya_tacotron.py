import torch
import torch.nn as nn
import torch.nn.functional as F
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


class LengthRegulator(nn.Module):
    def forward(self, x, dur):
        repeats = torch.clamp(
            torch.round(dur[0]).long(), min=0
        )

        ends = torch.cumsum(repeats, dim=0)
        positions = torch.arange(
            ends[-1], device=x.device
        )

        indices = (
            positions.unsqueeze(0) < ends.unsqueeze(1)
        ).to(torch.int64).argmax(dim=0)

        return x[:, indices, :]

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
            x = F.pad(x, (0, 0, 0, 3 - remainder))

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

        x = self.upsample.proj(short1).reshape(x.shape[0], -1, 128)
        x = x + residual
        x = x[:, :original_length]
        x = self.post_vanilla_layers[0](x)

        return self.norm(x)


class TacotronONNX(nn.Module):
    def __init__(self, original):
        super().__init__()

        self.embedding = nn.Embedding(47, 128)
        self.speaker_embedding = nn.Embedding(5, 128)
        self.pitch_proj = nn.Conv1d(1, 128, 3, padding=1)
        self.encoder = Encoder()
        self.len_reg = LengthRegulator()
        self.decoder = Decoder()
        self.lin = nn.Linear(128, 192)

        self.embedding.load_state_dict(original.embedding.state_dict())
        self.speaker_embedding.load_state_dict(
            original.speaker_embedding.state_dict()
        )
        self.pitch_proj.load_state_dict(original.pitch_proj.state_dict())
        self.encoder.load_state_dict(original.encoder.state_dict())
        self.decoder.load_state_dict(original.decoder.state_dict())
        self.lin.load_state_dict(original.lin.state_dict())

    def forward(self, sequence, speaker_ids, dur_hat, pitch_hat):
        embedded = self.embedding(sequence)
        seq_len = embedded.shape[1]

        speakers = self.speaker_embedding(speaker_ids)
        speakers = speakers.unsqueeze(1).repeat(1, seq_len, 1)

        encoded = self.encoder(embedded)
        encoded = encoded + speakers

        pitch = self.pitch_proj(pitch_hat).transpose(1, 2)
        encoded = encoded + pitch

        expanded = self.len_reg(encoded, dur_hat)
        decoded = self.decoder(expanded)
        mel = self.lin(decoded)

        return mel.transpose(1, 2)


def main():
    torch.set_grad_enabled(False)

    importer = torch.package.PackageImporter(MODEL_PATH)
    model = importer.load_pickle("tts_models", "model")
    model.unpack_q_model()

    package = model.packages[0]
    original_model = package.models[0].eval()
    original = original_model.tacotron.eval()

    speaker_ids = torch.tensor([1])

    prepared = package.prepare_tts_model_input(
        "Привет, мир.",
        ssml=False,
        speaker_ids=speaker_ids,
        lang="ru"
    )

    merged = package.merge_batch_model(
        prepared[0], prepared[2], prepared[3], prepared[4]
    )

    sequence = merged[0].long()
    durs_rate = merged[2]
    pitch_coefs = merged[3]
    orig_mask = sequence == 0
    type_ids = prepared[5].reshape(1, 1)

    pred_log_dur = original_model.dur_predictor(
        sequence, speaker_ids, orig_mask,
        1., None, type_ids, None, None
    )

    dur_hat = torch.clamp(
        torch.round(torch.exp(pred_log_dur) - 1), min=0
    )
    dur_hat = original_model.fx_durs(dur_hat, 5, False)
    dur_hat = torch.round(dur_hat / durs_rate)
    dur_hat = original_model.fx_durs(dur_hat, 5, False)

    pitch_hat = original_model.pitch_predictor(
        sequence, speaker_ids, orig_mask,
        type_ids, None, None
    )

    pitch_hat = original_model.update_pitch_coef(
        pitch_hat, pitch_coefs, speaker_ids
    )

    for idx, token in enumerate(sequence[0]):
        if int(token) in original_model.punkt_symbols:
            a = int(dur_hat[0, :idx].sum())
            b = int(dur_hat[0, :idx + 1].sum())
            pitch_hat[0, a:b] = 0

    expected = original(
        sequence, speaker_ids, orig_mask,
        dur_hat, pitch_hat, None
    )

    rebuilt = TacotronONNX(original).eval()
    actual = rebuilt(sequence, speaker_ids, dur_hat, pitch_hat)

    print("Original:", tuple(expected.shape))
    print("Rebuilt:", tuple(actual.shape))
    print("PyTorch max error:", (expected - actual).abs().max().item())
    print("PyTorch mean error:", (expected - actual).abs().mean().item())
    print("PyTorch all close:", torch.allclose(
        expected, actual, atol=1e-5, rtol=1e-5
    ))

    path = "app/static/models/baya/onnx/baya_tacotron.onnx"

    torch.onnx.export(
        rebuilt,
        (sequence, speaker_ids, dur_hat, pitch_hat),
        path,
        input_names=[
            "sequence", "speaker_ids", "dur_hat", "pitch_hat"
        ],
        output_names=["mel"],
        dynamic_axes={
            "sequence": {1: "tokens"},
            "dur_hat": {1: "tokens"},
            "pitch_hat": {2: "frames"},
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
        "sequence": sequence.numpy(),
        "speaker_ids": speaker_ids.numpy(),
        "dur_hat": dur_hat.numpy(),
        "pitch_hat": pitch_hat.numpy()
    })[0]

    print("ONNX shape:", result.shape)
    print("ONNX max error:", np.max(np.abs(expected.numpy() - result)))
    print("ONNX mean error:", np.mean(np.abs(expected.numpy() - result)))

        # Dynamic length test
    prepared2 = package.prepare_tts_model_input(
        "Сегодня отличная погода, давай прогуляемся.",
        ssml=False,
        speaker_ids=speaker_ids,
        lang="ru"
    )

    merged2 = package.merge_batch_model(
        prepared2[0], prepared2[2], prepared2[3], prepared2[4]
    )

    sequence2 = merged2[0].long()
    durs_rate2 = merged2[2]
    pitch_coefs2 = merged2[3]
    orig_mask2 = sequence2 == 0
    type_ids2 = prepared2[5].reshape(1, 1)

    pred_log_dur2 = original_model.dur_predictor(
        sequence2, speaker_ids, orig_mask2,
        1., None, type_ids2, None, None
    )

    dur_hat2 = torch.clamp(
        torch.round(torch.exp(pred_log_dur2) - 1), min=0
    )
    dur_hat2 = original_model.fx_durs(dur_hat2, 5, False)
    dur_hat2 = torch.round(dur_hat2 / durs_rate2)
    dur_hat2 = original_model.fx_durs(dur_hat2, 5, False)

    pitch_hat2 = original_model.pitch_predictor(
        sequence2, speaker_ids, orig_mask2,
        type_ids2, None, None
    )

    pitch_hat2 = original_model.update_pitch_coef(
        pitch_hat2, pitch_coefs2, speaker_ids
    )

    for idx, token in enumerate(sequence2[0]):
        if int(token) in original_model.punkt_symbols:
            a = int(dur_hat2[0, :idx].sum())
            b = int(dur_hat2[0, :idx + 1].sum())
            pitch_hat2[0, a:b] = 0

    expected2 = original(
        sequence2, speaker_ids, orig_mask2,
        dur_hat2, pitch_hat2, None
    )

    result2 = session.run(None, {
        "sequence": sequence2.numpy(),
        "speaker_ids": speaker_ids.numpy(),
        "dur_hat": dur_hat2.numpy(),
        "pitch_hat": pitch_hat2.numpy()
    })[0]

    print("Dynamic tokens:", sequence2.shape[1])
    print("Dynamic frames:", pitch_hat2.shape[2])
    print("Dynamic expected:", tuple(expected2.shape))
    print("Dynamic ONNX:", result2.shape)
    print("Dynamic max error:", np.max(
        np.abs(expected2.numpy() - result2)
    ))
    print("Dynamic mean error:", np.mean(
        np.abs(expected2.numpy() - result2)
    ))


if __name__ == "__main__":
    main()