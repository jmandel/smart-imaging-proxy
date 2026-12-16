"""Original synthetic PA projection. Dimensions in thousandths of the field.
All values are illustrative, for software testing only.
"""

import numpy as np
from PIL import Image, ImageDraw
from scipy.interpolate import CubicSpline
from scipy.ndimage import gaussian_filter, zoom


def chest(n, case="normal"):
    """Return n by n monochrome samples. Patient's right is on the left."""
    if case not in ("normal", "effusion"):
        raise ValueError(case)
    rng = np.random.default_rng(157 if case == "normal" else 52)
    m = max(n, 1024)
    k = m / 1000
    y, x = np.ogrid[:m, :m]
    x = x.astype("f") / k
    y = y.astype("f") / k

    def curve(points, closed=False):
        p = np.array(points, float)
        if closed:
            p = np.vstack((p, p[0]))
        d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
        return CubicSpline(d, p, bc_type="periodic" if closed else "natural")(
            np.linspace(0, d[-1], int(d[-1] / 1.8) + 1)
        )

    def mask(points, blur):
        im = Image.new("L", (m, m))
        ImageDraw.Draw(im).polygon((curve(points, True) * k).ravel().tolist(), 255)
        return gaussian_filter(np.asarray(im, dtype="f") / 255, blur * k)

    def tube(points, radius, value, layer, bone=False):
        p = curve(points)
        normal = np.gradient(p, axis=0)[:, ::-1] * [-1, 1]
        normal /= np.linalg.norm(normal, axis=1, keepdims=True)
        if np.ndim(radius):
            radius = np.interp(
                np.linspace(0, 1, len(p)), np.linspace(0, 1, len(radius)), radius
            )
        r = normal * np.asarray(radius).reshape(-1, 1)
        for scale, weight in (
            [(1, 0.94), (0.77, -0.39)] if bone else [(1, 0.5), (0.68, 0.5)]
        ):
            outline = np.vstack((p + r * scale, (p - r * scale)[::-1])) * k
            a, b = np.maximum(0, outline.min(axis=0).astype(int))
            c, d = np.minimum(m, outline.max(axis=0).astype(int) + 1)
            if a >= c or b >= d:
                continue
            im = Image.new("L", (c - a, d - b))
            ImageDraw.Draw(im).polygon((outline - (a, b)).ravel().tolist(), 1)
            layer[b:d, a:c] += np.asarray(im) * (weight * value)

    def globe(cx, cy, rx, ry):
        return np.sqrt(np.maximum(0, 1 - ((x - cx) / rx) ** 2 - ((y - cy) / ry) ** 2))

    # Thorax, neck and upper arms
    field = mask(
        [
            (398, -30),
            (375, 47),
            (265, 89),
            (102, 112),
            (-29, 160),
            (-43, 671),
            (16, 438),
            (61, 345),
            (59, 572),
            (39, 1000),
            (960, 1000),
            (943, 551),
            (947, 353),
            (973, 439),
            (1040, 680),
            (1035, 158),
            (892, 94),
            (736, 79),
            (625, 38),
            (602, -30),
        ],
        5,
    )
    body = 481 + 377 * np.sqrt(np.maximum(0, 1 - ((x - 500) / 470) ** 2))
    body = body + 95 * globe(500, 50, 128, 330) + 200 * globe(500, 945, 470, 375)
    bone = np.zeros((m, m), "f")
    vessels = np.zeros_like(bone)
    for side in (-1, 1):

        def mirror(points):
            return [(500 + side * a, b) for a, b in points]

        u = (x - 500) * side
        shift = 24 if side == 1 else 0
        body += 268 * globe(500 + side * 407, 225, 126, 235)
        body += 80 * globe(500 + side * 307, 706, 153, 132)
        # projected lungs, including costophrenic recesses
        lung = mask(
            mirror(
                [
                    (76, 187),
                    (127, 137),
                    (201, 134),
                    (283, 207),
                    (335, 338),
                    (377, 498),
                    (393, 694),
                    (390, 847 + shift),
                    (362, 804 + shift),
                    (278, 754 + shift),
                    (194, 742 + shift),
                    (94, 771 + shift),
                    (42, 780 + shift),
                    (12, 682),
                    (-10, 456),
                    (21, 319),
                ]
            ),
            3,
        )
        depth = globe(500 + side * 190, 533, 214, 433)
        body -= lung * (185 + 353 * depth) * np.clip((u - 4) / 108, 0, 1)
        body += 57 * globe(500 + side * 190, 905 + shift, 235, 162)
        if case == "effusion" and side == -1:
            fluid = mask(
                mirror(
                    [
                        (405, 532),
                        (363, 600),
                        (291, 651),
                        (191, 682),
                        (53, 705),
                        (37, 811),
                        (266, 912),
                        (412, 873),
                    ]
                ),
                20,
            )
            body += fluid * lung * (173 + 330 * depth)
            lung *= 1 - fluid
        # intercostal arches: spinal origin, posterior arc, lateral turn and cartilage
        for i in range(11):
            h = 166 + i * 64 + side * (9 - 1.4 * i) + rng.uniform(-3, 3)
            w = [192, 247, 294, 332, 354, 376, 388, 397, 400, 390, 374][i]
            drop = [73, 97, 117, 125, 133, 140, 140, 142, 150, 160, 167][i]
            end = [110, 85, 80, 86, 96, 131, 177, 214, 261, 307, 330][i]
            tube(
                mirror(
                    [
                        (22, h),
                        (w * 0.37, h - 20),
                        (w * 0.67, h - 25),
                        (w * 0.89, h + 4),
                        (w, h + 49),
                    ]
                ),
                [7, 10, 13, 12, 8],
                190,
                bone,
                True,
            )
            tube(
                mirror(
                    [
                        (w, h + 49),
                        (w * 0.98, h + 78),
                        (w * 0.86, h + drop * 0.90),
                        ((w + end) / 2, h + drop + 26),
                        (end, h + drop + 36),
                    ]
                ),
                [8, 10, 9, 8, 3],
                117,
                bone,
                True,
            )
        # clavicle, scapula, humerus
        tube(
            mirror(
                [(30, 226), (73, 222), (168, 178 + side * 6), (273, 149), (351, 162)]
            ),
            [14, 18, 13, 11, 13],
            278,
            bone,
            True,
        )
        tube(mirror([(367, 169), (412, 152), (446, 163)]), [13, 15, 5], 166, bone, True)
        tube(
            mirror(
                [(356, 217), (319, 285), (321, 401), (353, 562), (386, 440), (422, 277)]
            ),
            [12, 5, 5, 3, 6, 10],
            110,
            bone,
            True,
        )
        bone += 102 * globe(500 + side * 458, 218, 54, 59)
        tube(
            mirror([(454, 244), (468, 285), (513, 450)]), [43, 30, 24], 184, bone, True
        )
        # perihilar vessels branch and taper toward the pleura
        tree = np.zeros_like(bone)

        def branch(a, b, r, level):
            delta = b - a
            tangent = delta[::-1] * [-1, 1]
            mid = (a + b) / 2 + tangent * rng.uniform(-0.15, 0.15)
            tube([a, mid, b], [r, r * 0.65, 0.45 * r], 43 + 11 * r, tree)
            if level:
                branch(
                    b,
                    b
                    + delta * rng.uniform(0.32, 0.61)
                    + tangent * rng.uniform(-0.24, 0.24),
                    0.6 * r,
                    level - 1,
                )
                for sign in (-1, 1):
                    source = mid + delta * rng.uniform(-0.23, 0.24)
                    branch(
                        source,
                        source
                        + delta * rng.uniform(0.28, 0.53)
                        + tangent * sign * rng.uniform(0.13, 0.42),
                        0.46 * r,
                        level - 1,
                    )

        for i, (dx, dy) in enumerate(
            [
                (121, 269),
                (176, 296),
                (201, 359),
                (242, 396),
                (257, 491),
                (224, 540),
                (205, 588),
                (163, 603),
                (116, 615),
            ]
        ):
            h = 461 - 25 * side
            start = np.array(
                [500 + side * rng.uniform(65, 118), h + rng.uniform(-42, 42)]
            )
            branch(start, np.array([500 + side * dx, dy]), rng.uniform(3, 7), 3)
        vessels += lung * np.minimum(tree, 225)
        tube(
            mirror([(38, 440), (91, 444), (127, 481), (144, 561)]),
            [17, 20, 13, 6],
            127,
            vessels,
        )

    # thoracic spine with vertebral bodies, discs and pedicles
    body += 74 * np.exp(-(((x - 497 - 6 * np.sin(y / 150)) / 51) ** 2))
    for i in range(17):
        h = 25 + i * 48 + i * i * 0.65
        cx = 497 + 6 * np.sin(h / 150)
        w = 25 + i * 1.1
        tube(
            [(cx, h - 19 - i * 0.5), (cx, h), (cx, h + 19 + i * 0.5)],
            [w, 0.88 * w, w],
            99,
            bone,
            True,
        )
        for sign in (-1, 1):
            tube(
                [(cx + sign * w * 0.65, h - 5), (cx + sign * (w + 17), h - 14)],
                8,
                62,
                bone,
            )
        tube([(cx, h), (cx, h + 24)], [9, 4], 48, bone)

    # mediastinal shadows, aortic knob and tracheal air column
    body += 134 * mask(
        [
            (435, 211),
            (544, 196),
            (556, 292),
            (612, 324),
            (589, 377),
            (592, 451),
            (548, 652),
            (452, 699),
            (424, 537),
            (413, 354),
        ],
        6,
    )
    body += (
        np.clip((y - 428) / 180, 0, 1)
        * 326
        * mask(
            [
                (442, 462),
                (524, 430),
                (610, 472),
                (681, 553),
                (740, 705),
                (718, 758),
                (555, 786),
                (395, 768),
                (346, 671),
                (361, 567),
            ],
            4,
        )
    )
    body += 107 * globe(543, 622, 187, 180)
    tube([(499, 28), (496, 218), (489, 394)], 18, -190, vessels)
    for sign in (-1, 1):
        tube(
            [(489, 392), (489 + sign * 38, 420), (502 + sign * 78, 454)],
            [14, 13, 7],
            -155,
            vessels,
        )
    # gastric bubble
    body -= 203 * globe(737, 848, 72, 48)
    body += 95 * globe(569, 332, 46, 49) + 108 * globe(508, 405, 86, 168)
    body -= 125 * globe(501, 617, 49, 193)
    body -= 61 * globe(499, 438, 29, 241)
    image = field * (
        body + gaussian_filter(bone, 1.8 * k) + gaussian_filter(vessels, 1.4 * k)
    )
    image = gaussian_filter(image, 1.3 * k)
    for size, weight in [(20, 25), (92, 16), (242, 12), (575, 9)]:
        image += field * weight * zoom(rng.normal(size=(size, size)), m / size, order=3)
    image += 25 + rng.normal(size=image.shape) * 11
    if m != n:
        image = zoom(image, n / m, order=1)
    return np.clip(image, 0, 2000).astype(np.uint16)
