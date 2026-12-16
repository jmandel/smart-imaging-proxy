"""Procedural chest phantom for software demonstrations. No clinical data or diagnostic use.
Distances in mm, DICOM LPS, axial images viewed from feet. Each slice samples
the same geometry, including the seeded bronchovascular branching model.
"""

from functools import lru_cache
import numpy as np
from scipy.ndimage import gaussian_filter


@lru_cache(maxsize=1)
def tree():
    rng = np.random.default_rng(173)
    lines = []

    def fork(p, direction, length, r, depth):
        q = p + direction * length
        lines.append((p, q, r))
        if depth:
            tangent = np.cross(direction, rng.normal(size=3))
            tangent /= np.linalg.norm(tangent)
            for i in (1, -1):
                d = direction + i * tangent * rng.uniform(0.36, 0.92)
                fork(
                    q,
                    d / np.linalg.norm(d),
                    length * rng.uniform(0.64, 0.89),
                    r * rng.uniform(0.59, 0.81),
                    depth - 1,
                )

    for s in (-1, 1):
        hilum = np.array([s * 34.0, 4.0, 16.0])
        for target in [
            (60, 4, 122),
            (82, -39, 93),
            (84, 30, 90),
            (69, 66, 48),
            (113, 20, 15),
            (112, -18, 33),
            (95, -58, -42),
            (63, -62, -65),
            (72, 60, -116),
            (102, 34, -103),
            (119, -9, -66),
            (66, 16, -106),
            (42, 59, -87),
            (98, 61, -42),
        ]:
            d = np.array(target) * [s, 1, 1] - hilum
            fork(
                hilum,
                d / np.linalg.norm(d),
                np.linalg.norm(d) * 0.29,
                rng.uniform(2.5, 4.5),
                6,
            )
        # Peripheral venous drainage, a smaller second tree.
        for j in range(28):
            theta = 2 * np.pi * j / 28
            direction = np.array(
                [s * rng.uniform(0.24, 0.84), np.sin(theta), 1.38 * np.cos(theta)]
            )
            fork(
                hilum + [s * 4, -10, -17],
                direction / np.linalg.norm(direction),
                29,
                2.3,
                5,
            )
    limits = np.array([(min(p[2], q[2]) - r, max(p[2], q[2]) + r) for p, q, r in lines])
    return lines, limits


def ct(n, z, case="normal"):
    """Square int16 HU slice, FOV 380 mm, z in [-1,1] spans 300 mm."""
    if case not in ("normal", "nodule"):
        raise ValueError(case)
    h = float(z) * 150
    rng = np.random.default_rng(round(55555 + h * 100))
    scale = n / 380
    axis = (np.arange(n, dtype=np.float32) + 0.5 - n / 2) / scale
    x, y = np.meshgrid(axis, axis)
    # Smooth anatomical asymmetry and irregular boundaries.
    x += 1.2 * np.cos(y * 0.072 + h * 0.025) + 0.7 * np.sin(x * 0.12 + y * 0.07)
    y += 1.1 * np.sin(x * 0.088 + h * 0.03) + 0.6 * np.cos(
        x * 0.16 + y * 0.18 + h * 0.045
    )
    a = np.abs(x)

    def ellipse(u, v, w, d, ang=0):
        c, s = np.cos(ang), np.sin(ang)
        return (((x - u) * c + (y - v) * s) / w) ** 2 + (
            ((y - v) * c - (x - u) * s) / d
        ) ** 2

    def oval(*args):
        return ellipse(*args) < 1

    def sphere(u, v, t, w, d, l, ang=0):
        return ellipse(u, v, w, d, ang) + ((h - t) / l) ** 2 < 1

    image = np.full(x.shape, -1000.0, np.float32)
    # Body, fascial layers and musculature.
    W = 157 - 12 * z * z + 8 * z
    D = 115 - 14 * z - 12 * z * z

    def envelope(w, d):
        return (a / w) ** 2.45 + (np.abs(y - 4) / d) ** 2.45

    body = envelope(W, D) < 1
    table = axis[:, None] + 0.00088 * axis[None, :] ** 2
    image[(np.abs(table - 143) < 2) & (np.abs(axis) < 165)] = -275
    image[(np.abs(table - 150) < 1.5) & (np.abs(axis) < 165)] = -465
    image[body] = -98
    image[body & (envelope(W - 2, D - 2) > 1)] = 15
    image[envelope(W - 17, D - 17) < 1] = 39
    image[envelope(W - 23, D - 23) < 1] = -72
    for s in (-1, 1):
        for u, v, w, d, t in [
            (53, 85, 47, 13, -0.08),
            (26, 78, 19, 29, -0.2),
            (88, 78, 49, 8, -0.45),
            (131, 43, 10, 40, 0.39),
            (63, -87, 66, 9, 0.16),
            (99, -71, 39, 8, 0.59),
        ]:
            image[body & oval(s * u, v - z * 12, w, d, t * s)] = 48
        # Scapular blades and glenoid.
        if h > -17:
            f = min(1, (h + 17) / 116)
            for w, val in [(3.2, 680), (1.65, 210)]:
                image[
                    oval(s * (98 + 23 * f), 79 - 20 * f, 9 + 42 * f, w, -0.46 * s)
                ] = val
            image[sphere(s * 151, 30, 112, 13, 17, 30)] = 520
            image[sphere(s * 151, 30, 112, 11, 14, 28)] = 150
        if h > 58:
            shoulder = sphere(s * 165, 8, 130, 43, 54, 72)
            image[shoulder] = 43
            image[sphere(s * 175, 16, 127, 23, 25, 36)] = 680
            image[sphere(s * 175, 16, 127, 20, 22, 34)] = 165
            image[sphere(s * 72, -64, 134, 72, 8, 12, 0.17 * s)] = 560
            image[sphere(s * 72, -64, 134, 70, 6, 10, 0.17 * s)] = 120
    # Rib cage. Oblique costal courses wrap around the posterior chest wall.
    rw = 135 - 19 * z * z - 11 * z
    rd = 90 - 10 * z - 13 * z * z
    rim = envelope(rw, rd) ** (1 / 2.45)
    angle = np.arctan2(a / rw, (y - 4) / rd)
    offset = h + 36 * (1 - np.cos(angle)) - 14 * np.sin(angle * 1.8) + np.sign(x) * 2
    phase = (offset + 12) % 25 - 12
    rib = ((rim - 1) * 115 / 5.5) ** 2 + (phase / 8.7) ** 2
    oss = (a > 23) & (angle > 0.22) & (offset > -114) & (offset < 167)
    bony = angle < 2.55 + 0.001 * h
    image[oss & (rib < 1)] = 85
    image[oss & bony & (rib < 1)] = 800
    image[oss & bony & (rib < 0.49)] = 192
    image[sphere(0, 4 - rd, -1, 14, 6, 122)] = 730
    image[sphere(0, 4 - rd, -1, 12, 4, 120)] = 190
    # Intrathoracic soft tissues and lungs.
    inside = rim < 0.935
    image[inside] = -59
    lung = (
        inside
        & (a > 12 + 10 * z * z)
        & (h < 145 - 0.006 * (a - 61) ** 2 - 0.012 * y * y)
    )
    lung &= ~oval(0, 4, 32 - 9 * z, 57)
    lung &= ~oval(0, 71, 29, 47)
    lung &= ~oval(0, -71, 10, 30)
    diaphragm = (
        -79 - 0.0062 * (a - 62) ** 2 - 0.006 * (y + 19) ** 2 + np.where(x < 0, 7, -5)
    )
    image[inside & (h < diaphragm + 3)] = 52
    lung &= h > diaphragm + 3
    stomach = sphere(56, -22, -135, 36, 39, 35)
    image[stomach & (y < -15)] = -921
    image[stomach & (y >= -15)] = 15
    image[sphere(97, 18, -139, 19, 44, 42, 0.19)] = 78
    image[sphere(-31, 16, -116, 10, 10, 60)] = 90
    heart = sphere(19, -32, -38, 70, 54, 78, 0.33)
    sac = sphere(19, -32, -38, 73, 57, 81, 0.33)
    lung &= ~sac
    lung = gaussian_filter(lung.astype(np.float32), scale * 4.2) > 0.5
    lung &= ~heart
    image[sac] = -56
    image[heart] = 56
    image[heart & sphere(43, -30, -40, 33, 33, 59, 0.3)] = 87
    image[heart & sphere(-11, -38, -35, 32, 27, 53)] = 75
    # Parenchyma, fissures and dependent density gradient.
    density = rng.normal(0, 45, x.shape)
    for frequency in [1.1, 2.7, 6]:
        density += gaussian_filter(density, frequency * scale) * 0.6
    image[lung] = (-815 + y * 0.43 + density)[lung]
    fissure = y - (h * 0.56 + 7 + a * 0.14)
    image[lung & (np.abs(fissure) < 0.67)] = -650
    image[lung & (x < 0) & (fissure < 0) & (np.abs(h + 11 - 0.14 * y) < 0.7)] = -674
    # Vertebral body and posterior elements.
    v = 45 + 6 * np.cos(h * 0.02)
    endplate = abs((h + 12) % 24 - 12)
    image[oval(0, v, 19, 15)] = 710 if endplate < 10 else 97
    if endplate < 8:
        image[oval(0, v, 17.5, 13.6)] = 191
    image[oval(0, v + 19, 11, 9)] = 32
    if endplate < 10:
        for s in (-1, 1):
            for delta, val in [(0, 645), (1.6, 166)]:
                image[oval(s * 12, v + 14, 5 - delta, 11 - delta, 0.1 * s)] = val
                image[oval(s * 19, v + 20, 16 - delta, 4 - delta, -s * 0.17)] = val
                image[oval(s * 7, v + 24, 12 - delta, 4 - delta, -s * 0.64)] = val
        image[oval(0, v + 35, 4, 13)] = 568
        image[oval(0, v + 35, 2.3, 10)] = 215
    # Great vessels and esophagus.
    if h < 79:
        image[oval(21, 31, 11.7, 12.4)] = 94
    if -33 < h < 79:
        image[oval(1, -25, 15, 15)] = 92
    image[sphere(11, 2, 76, 14, 41, 16, -0.34)] = 94
    if h > 77:
        for u in [-15, 7, 24]:
            image[oval(u, -12 + 0.67 * u, 5, 6)] = 82
    if h > -25:
        image[oval(-22, -15, 9, 12)] = 74
    image[oval(3, 24, 7, 5)] = 39
    image[oval(4, 24, 3, 1.6)] = -933
    if -22 < h < 33:
        image[oval(19, -11, 13, 15)] = 80
        image[oval(-8, -6, 29, 8)] = 80

    def tube(p, q, r, lumen=False):
        # Evaluate only the portion of each tapered branch near this plane.
        lo, hi = sorted((p[2], q[2]))
        if h < lo - r or h > hi + r:
            return
        d = q - p
        if abs(d[2]) > 0.01:
            l, k = np.clip(sorted(((h - r - p[2]) / d[2], (h + r - p[2]) / d[2])), 0, 1)
            p = p + l * d
            d = (k - l) * d
        low = np.minimum(p, p + d)[:2] - r - 3
        high = np.maximum(p, p + d)[:2] + r + 3
        i, j = np.searchsorted(axis, low)
        u, vv = np.searchsorted(axis, high)
        sl = np.s_[j:vv, i:u]
        xx = x[sl] - p[0]
        yy = y[sl] - p[1]
        zz = h - p[2]
        t = np.clip((xx * d[0] + yy * d[1] + zz * d[2]) / (d @ d + 1e-6), 0, 1)
        dist = (xx - t * d[0]) ** 2 + (yy - t * d[1]) ** 2 + (zz - t * d[2]) ** 2
        if lumen:
            image[sl][dist < r * r] = 47
            image[sl][dist < (r * 0.78) ** 2] = -987
        else:
            mask = (dist < r * r) & lung[sl]
            image[sl][mask] = 88

    lines, limits = tree()
    for i in np.flatnonzero((limits[:, 0] <= h) & (limits[:, 1] >= h)):
        tube(*lines[i])
    tube(np.array([-4, 3, 27]), np.array([0, -7, 160]), 10.6, True)
    for s in (-1, 1):
        p = np.array([s * 34, 12, 6])
        tube(np.array([-4, 3, 30]), p, 7.8, True)
        for target in [(54, 11, 69), (56, 39, -59), (74, -5, -18)]:
            q = np.array(target) * [s, 1, 1]
            tube(p, p + (q - p) * 0.5, 4.1, True)
            tube(p + (q - p) * 0.5, q, 2.35, True)
    if case == "nodule":
        image[sphere(-93, 31, 45, 8, 7, 7) | sphere(-96, 34, 47, 5, 5, 5)] = 45
    # Reconstruction blur, quantum noise and antialiasing.
    image = gaussian_filter(image, 0.68 * scale)
    image += rng.normal(0, 18, x.shape)
    return np.clip(image, -1024, 3071).astype(np.int16)
