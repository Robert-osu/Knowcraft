import torch
import torch.nn as nn
import onnxruntime as ort
import numpy as np


class LengthRegulator(nn.Module):
    def forward(self, x, dur):
        dur = dur.clone()
        dur[dur < 0] = 0

        repeats = (dur[0] + 0.5).long()
        expanded = torch.repeat_interleave(x[0], repeats, dim=0)

        return expanded.unsqueeze(0)

def main():
    importer = torch.package.PackageImporter(
        "app/static/models/м5_6/v5_6_ru.pt"
    )
    model = importer.load_pickle("tts_models", "model")
    model.unpack_q_model()

    original = model.packages[0].models[0].tacotron.len_reg

    rebuilt = LengthRegulator().eval()

    x = torch.randn(1, 16, 128)
    dur = torch.tensor([[
        1.2, 2.4, 0.0, 1.8, 3.1, 0.5, 2.2, 1.0,
        0.8, 1.5, 2.7, 0.2, 1.9, 3.4, -0.5, 1.1
    ]])

    expected = original(x.clone(), dur.clone())
    actual = rebuilt(x.clone(), dur.clone())

    print("PyTorch max error:", (expected - actual).abs().max().item())

    path = "app/static/models/baya/onnx/baya_length.onnx"

    torch.onnx.export(
        rebuilt,
        (x, dur),
        path,
        input_names=["encoder_output", "durations"],
        output_names=["expanded"],
        dynamic_axes={
            "encoder_output": {0: "batch", 1: "tokens"},
            "durations": {0: "batch", 1: "tokens"},
            "expanded": {0: "batch", 1: "frames"}
        },
        opset_version=17,
        dynamo=False
    )

    session = ort.InferenceSession(path)

    result = session.run(
        None,
        {
            "encoder_output": x.numpy(),
            "durations": dur.numpy()
        }
    )[0]

    print("ONNX shape:", result.shape)
    print("ONNX max error:", np.max(np.abs(expected.numpy() - result)))
    print("ONNX Runtime:", session.get_providers())
    print("Exported:", path)


if __name__ == "__main__":
    main()