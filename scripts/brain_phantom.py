"""Original procedural 3D head phantom. Synthetic test pixels only, no patient data.

Axial LPS coordinates in mm. Image plane 240 mm square, slice centers z * 80 mm.
Values are arbitrary signal units. These are illustrations, not simulated clinical findings.
"""

from functools import lru_cache

import numpy as np
from scipy.ndimage import gaussian_filter, map_coordinates
from scipy.spatial import cKDTree


@lru_cache(maxsize=1)
def _fields():
    rng = np.random.default_rng(201509)
    # Perturbing the 3D coordinates before partitioning gives curved, continuous sulci.
    fields = [rng.normal(size=(36, 40, 40)).astype("f") for _ in range(7)]
    sites = rng.uniform([-105, -120, -90], [105, 120, 100], (1350, 3))
    sites[:, 2] *= 0.72
    return fields, cKDTree(sites)


def brain(n, z, sequence="T2"):
    """Return an n x n uint16 axial slice, inferior to superior (-1 to +1)."""
    fields, tree = _fields()
    rng = np.random.default_rng(int(round((z + 2) * 100000)))
    grid = (np.arange(n, dtype="f") + 0.5 - n / 2) * (240 / n)
    X, Y = np.meshgrid(grid, grid)
    Z = np.full_like(X, z * 80)

    def noise(i, scale):
        coords = [a / scale + 18 for a in (Z, Y, X)]
        return map_coordinates(fields[i], coords, order=1, mode="reflect")

    x = X + 0.028 * Y + 0.011 * Z + 1.5 * noise(4, 21)
    y = Y - 0.028 * X + 2 * noise(5, 23)
    h = Z + 0.035 * Y + 0.014 * X + noise(6, 17)
    a = np.abs(x)

    def oval(cx, cy, cz, rx, ry, rz, bilateral=True):
        return (
            (((a if bilateral else x) - cx) / rx) ** 2
            + ((y - cy) / ry) ** 2
            + ((h - cz) / rz) ** 2
        )

    t1 = sequence.upper() == "T1"
    if sequence.upper() not in ("T1", "T2"):
        raise ValueError("sequence must be T1 or T2")
    white, gray, csf, fat, muscle, bone, skin = (
        (1220, 905, 155, 1500, 620, 45, 820)
        if t1
        else (700, 985, 1690, 1220, 480, 45, 715)
    )
    img = np.zeros_like(X)

    def paint(mask, signal):
        np.copyto(img, signal, where=mask, casting="unsafe")

    # Skull vault, soft tissues, marrow and temporal muscles
    vault = np.sqrt(
        (x / (81 + 0.06 * y)) ** 2 + ((y - 3) / 101) ** 2 + ((h + 9) / 88) ** 2
    )
    d = (1 - vault) * 86
    jaw = oval(0, -22, -53, 71, 72, 82)
    neck = oval(0, 25, -87, 60, 61, 66)
    paint((jaw < 1) | (neck < 1), skin)
    paint((jaw < 0.94) | (neck < 0.94), fat)
    paint((jaw < 0.86) | (neck < 0.86), muscle)
    paint(d > 0, skin)
    paint(d > 1.8, fat)
    paint(d > 5, skin)
    paint(d > 6, bone)
    paint(d > 7.5, fat * (0.7 + 0.27 * noise(2, 3)))
    paint(d > 10, bone)
    # Inferior skull base and face replace the hollow calvarium below the brain.
    basal = (h < -6) & (d > 8)
    paint(basal, muscle * 0.83)
    trabecula = np.clip(0.78 + 0.37 * noise(1, 2.8) + 0.23 * noise(2, 1.7), 0, 1)
    marrow = bone + (fat * 0.86 - bone) * trabecula
    for shape in [
        oval(51, 16, -30, 23, 22, 23),
        oval(0, -14, -52, 23, 20, 29),
        oval(45, -41, -63, 13, 24, 30),
    ]:
        paint((h < -12) & (shape < 1.1), bone)
        paint((h < -12) & (shape < 0.90), marrow)
    paint((d > 11) & (y > 21) & (h < -8) & (h > -58), csf * 0.93)
    paint((neck < 0.72) & (h < -52) & (y > 28), muscle)
    paint(oval(0, -35, -64, 13, 8, 25) < 1, 8)
    paint(oval(0, -4, -72, 19, 14, 21) < 1, bone)
    paint(oval(0, -4, -72, 16, 11, 20) < 1, marrow)
    paint(oval(21, -8, -43, 3, 3, 32) < 1, 12)
    paint(oval(37, -6, -61, 5, 5, 22) < 1, 120)
    paint(oval(39, -14, -61, 3, 3, 22) < 1, 15)
    paint(oval(68, -23, -25, 11, 38, 50) < 1, muscle)
    paint(oval(81, 3, -31, 8, 15, 31) < 1, skin)
    paint(oval(84, 1, -30, 4, 11, 24) < 1, fat * 0.61)
    paint(oval(76, -2, -31, 10, 5, 6) < 1, 0)
    # Nasal cavity, turbinates, sinuses, paired globes, lenses, optic nerves
    paint(oval(0, -86, -54, 15, 28, 27) < 1, skin)
    paint(oval(0, -85, -52, 12, 24, 22) < 1, fat)
    paint(oval(0, -70, -57, 15, 32, 28) < 1, bone)
    paint((oval(0, -70, -57, 13, 30, 26) < 1) & (a > 1), 0)
    paint(
        (oval(10, -71, -57, 5, 24, 24) < 1) & (np.cos(0.58 * h + 0.45 * a) > 0.12),
        muscle,
    )
    for cx, cy, cz, rx, ry, rz in [
        (33, -65, -65, 20, 22, 24),
        (9, -85, -14, 8, 9, 12),
        (9, -39, -47, 9, 16, 12),
    ]:
        sinus = oval(cx, cy, cz, rx, ry, rz)
        paint(sinus < 1.14, bone)
        paint(sinus < 1, 15)
    orbit = oval(32, -68, -35, 21, 29, 18)
    paint(orbit < 1.12, bone)
    paint(orbit < 1, fat)
    paint((orbit < 0.94) & (np.abs(a - 32) > 12), muscle)
    paint(
        (orbit < 1) & (np.abs(a - 30 - 0.28 * (-y - 68)) < 2) & (np.abs(h + 35) < 2),
        gray,
    )
    globe = oval(33, -79, -34, 12.5, 12.5, 12.5)
    paint(globe < 1.13, bone)
    paint(globe < 1, csf)
    paint(oval(34, -89, -34, 5, 2.7, 5) < 1, muscle)

    # Differential warping on two spatial scales. Smooth interior white matter
    # extends into each gyrus, with a layer of cortical gray around each bank.
    u, v, w = [
        q + 4.7 * noise(i, 11) + 1.65 * noise(i + 3, 5.5)
        for i, q in enumerate((x, y, h))
    ]
    coords = np.stack((u, v, 0.72 * w), axis=-1)
    dist = tree.query(coords, k=2)[0]
    bank = (dist[..., 1] - dist[..., 0]) * 0.58
    # Tentorium slopes down posteriorly, with paired temporal lobes anteriorly.
    floor = (
        -19
        + 0.08 * y
        - 29 * np.exp(-(((a - 42) / 22) ** 2) - ((y + 26) / 35) ** 2)
        + 7 * np.exp(-(((y - 40) / 32) ** 2))
        - 8 * (y / 85) ** 2
    )
    fissure = np.abs(x + 1.6 * noise(0, 21))
    depth = np.minimum(d - 12.7, h - floor)
    depth = np.minimum(
        depth, fissure + np.clip((30 - h) * 0.6, 0, 30) * np.exp(-((y / 47) ** 4))
    )
    brainmask = depth > 0
    paint((d > 11.7) & (h > floor - 2), csf)
    edge = depth + noise(4, 7) * 0.95
    sulcus = bank + np.maximum(0, edge - 12 + noise(1, 18) * 4) * 0.23
    cortex = brainmask & (edge > 0.75) & (sulcus > 0.46)
    paint(cortex, gray)
    paint(cortex & (edge > 4) & (sulcus > 3.3), white)
    # Mesial structures, deep nuclei and internal capsule
    deep = (oval(0, 1, 3, 36, 47, 23) < 1) & (h < 22 + noise(4, 7))
    paint(deep, white)
    paint(oval(11, 6, -2, 10, 17, 10) < 1, gray * 0.93)
    paint(oval(27, -7, -1, 6, 18, 10) < 1, gray * 0.95)
    paint(oval(17, -19, 3, 6, 11, 10) < 1, gray)
    paint((np.abs(a - 19 - 0.3 * np.abs(y + 7)) < 2.7) & deep, white)
    # Swept horns of lateral ventricles and posterior atria
    yy = np.clip(y, -28, 34)
    midline = 6 + 0.007 * (yy + 10) ** 2 + 0.011 * np.minimum(yy + 11, 0) ** 2
    height = 10 - 0.011 * yy**2
    radius = (
        3.3
        + 2.4 * np.exp(-(((yy + 20) / 8) ** 2))
        + 2.2 * np.exp(-(((yy - 26) / 9) ** 2))
    )
    lateral = (
        ((a - midline) / radius) ** 2
        + ((h - height) / (radius * 1.45)) ** 2
        + ((y - yy) / 4) ** 2
    )
    horn = (
        ((a - 21 - 0.16 * (y - 33)) / 3.3) ** 2
        + ((h + 3 + 0.23 * (y - 33)) / 4.1) ** 2
        + ((y - 42) / 15) ** 2
    )
    paint((lateral < 1) | (horn < 1) | (oval(0, 3, -5, 1.3, 12, 8) < 1), csf)
    paint((fissure < 0.6) & (depth < 3) & (d > 12) & (h > floor), muscle * 0.42)

    # Posterior fossa, finely laminated cerebellum, fourth ventricle and pons.
    cereb = oval(19, 44, -36, 40, 42, 29)
    paint((cereb < 1.2) & (d > 11) & (h < floor), csf)
    cb = (cereb < 1) & (d > 13) & (h < floor)
    lamina = h + 0.016 * (y - 35) ** 2 + 0.009 * (a - 21) ** 2 + noise(0, 7)
    paint(cb, gray * 0.96)
    paint(cb & (np.cos(lamina * 1.98) > 0.49), 0.48 * csf + 0.52 * gray)
    paint(cb & (cereb < 0.53 + 0.15 * np.sin(2.1 * lamina)), white)
    stem = oval(0, 10, -29, 14, 16, 24)
    cord = (x / 8) ** 2 + ((y - 13 + 0.26 * (h + 35)) / 9) ** 2
    paint((cord < 2.6) & (h < -30), csf)
    paint((stem < 1) | ((cord < 1) & (h < -30)), white * 1.04)
    paint(oval(0, 24, -30, 8, 5, 9) < 1, csf)
    paint((oval(0, 15, -62, 21, 24, 29) < 1) & (cord > 2.65) & (h < -51), bone)
    # Coil shading, point spread function and magnitude noise.
    img *= 1 + 0.072 * noise(6, 31) + 0.055 * noise(1, 5) + 0.054 * noise(5, 2.1)
    img = gaussian_filter(img, max(0.45, n / 400))
    img = np.hypot(img + rng.normal(0, 21, img.shape), rng.normal(0, 21, img.shape))
    return np.clip(img, 0, 2000).astype(np.uint16)
