"""Bake deterministic little-endian DICOM pixel planes. Run from the project root."""
from pathlib import Path
import numpy as np
from brain_phantom import brain
from chest_phantom import chest
from ct_phantom import ct

out = Path(__file__).resolve().parents[1] / 'data' / 'pixels'


def write(name, planes):
    print(name, flush=True)
    with (out / (name + '.raw')).open('wb') as f:
        for plane in planes:
            assert plane.min() >= 0 and plane.max() <= 4095
            f.write(plane.astype('<u2').tobytes())


if __name__ == '__main__':
    out.mkdir(exist_ok=True)
    # 1 mm sampling for reformats, axial series every ninth plane.
    volume = np.stack([ct(380, h / 150, 'nodule') + 1024 for h in range(-150, 151)])
    write('lung', volume[15:286:9])
    write('coronal', (np.pad(volume[::-1, y, :], ((39, 40), (0, 0))) for y in range(140, 241, 10)))
    for seq in ['T1', 'T2']:
        write(seq, (brain(320, z/80, seq) for z in range(-70,71,7)))
    for case in ['normal', 'effusion']:
        write(case, [chest(1024, case)])
