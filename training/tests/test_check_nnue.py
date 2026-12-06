"""The float checker agrees with the integer reference on a network quantised from floats.

Needs PyTorch, so it is skipped where PyTorch is not installed (CI).
"""

import random
import struct

import pytest

torch = pytest.importorskip("torch")

from kestrel_training.check_nnue import float_eval, load_float  # noqa: E402
from kestrel_training.nnue import QA, QB, Network  # noqa: E402

FENS = [
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
    "8/5k2/3p4/1p1Pp2p/pP2Pp1P/P4P1K/8/8 b - - 0 1",
]


def test_float_and_integer_agree(tmp_path):
    hidden = 16
    rng = random.Random(7)
    w0 = [rng.uniform(-0.1, 0.1) for _ in range(768 * hidden)]
    b0 = [rng.uniform(0.0, 0.5) for _ in range(hidden)]
    w1 = [rng.uniform(-1.5, 1.5) for _ in range(2 * hidden)]
    b1 = rng.uniform(-0.2, 0.2)
    floats = w0 + b0 + w1 + [b1]
    (tmp_path / "raw.bin").write_bytes(struct.pack(f"<{len(floats)}f", *floats))

    q = lambda xs, s: [round(x * s) for x in xs]  # noqa: E731
    qw0 = q(w0, QA)
    net = Network(
        hidden,
        [qw0[i * hidden : (i + 1) * hidden] for i in range(768)],
        q(b0, QA),
        q(w1, QB),
        round(b1 * QA * QB),
    )
    flt = load_float(str(tmp_path / "raw.bin"), hidden)
    for fen in FENS:
        assert abs(net.evaluate(fen) - float_eval(flt, fen)) < 10, fen
