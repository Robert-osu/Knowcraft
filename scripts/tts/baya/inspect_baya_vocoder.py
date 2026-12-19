import torch
import inspect

i = torch.package.PackageImporter('app/static/models/м5_6/v5_6_ru.pt')
m = i.load_pickle('tts_models', 'model')
m.unpack_q_model()

v = m.packages[0].models[0].vocoder

for name, module in [
    ('VOCODER', v),
    ('BACKBONE', v.backbone),
    ('HEAD', v.head),
    ('ISTFT', v.head.istft),
    ('PQMF 6', v.pqmf_6),
    ('PQMF 2', v.pqmf_2),
]:
    print('\n\n==========', name, '==========')
    print(module.code if hasattr(module, 'code') else module)