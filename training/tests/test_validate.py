"""The validation loss reads bulletformat records the same way the reference reads FENs.

Needs PyTorch, so it is skipped where PyTorch is not installed (CI).
"""

import math
import random
import struct

import pytest

torch = pytest.importorskip("torch")

from kestrel_training.check_nnue import float_eval  # noqa: E402
from kestrel_training.nnue import parse_fen  # noqa: E402
from kestrel_training.validate import load_records, loss  # noqa: E402

# White to move, so the stored record is the board as it stands.
FENS = [
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
    "8/5k2/3p4/1p1Pp2p/pP2Pp1P/P4P1K/8/8 w - - 0 1",
]


def record(fen: str, score: int) -> bytes:
    pieces, _ = parse_fen(fen)
    occ = 0
    by_square = {}
    for colour, kind, sq in pieces:
        occ |= 1 << sq
        by_square[sq] = (colour << 3) | kind
    nibbles = bytearray(16)
    for i, sq in enumerate(sorted(by_square)):
        nibbles[i // 2] |= by_square[sq] << (4 * (i & 1))
    return struct.pack("<Q", occ) + bytes(nibbles) + struct.pack("<hBBB3x", score, 1, 0, 0)


def test_loss_matches_the_reference(tmp_path):
    rng = random.Random(5)
    hidden = 128
    net = {
        "w0": torch.tensor([[rng.uniform(-0.1, 0.1) for _ in range(hidden)] for _ in range(768)], dtype=torch.float64),
        "b0": torch.tensor([rng.uniform(0, 0.3) for _ in range(hidden)], dtype=torch.float64),
        "w1": torch.tensor([rng.uniform(-1, 1) for _ in range(2 * hidden)], dtype=torch.float64),
        "b1": torch.tensor(0.05, dtype=torch.float64),
    }
    scores = [30, -120, 410]
    path = tmp_path / "v.bin"
    path.write_bytes(b"".join(record(f, s) for f, s in zip(FENS, scores)))
    data = load_records(str(path), torch.device("cpu"))
    sig = lambda x: 1 / (1 + math.exp(-x))  # noqa: E731
    expected = sum((sig(float_eval(net, f) / 400) - sig(s / 400)) ** 2 for f, s in zip(FENS, scores)) / 3
    assert loss(net, data) == pytest.approx(expected, rel=1e-4)
