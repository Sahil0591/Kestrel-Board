"""Kestrel's NNUE: the network contract in Python, the exporter and an integer reference.

Everything here follows version 1 of the network contract in ``docs/ML_PIPELINE.md``
(section 2). Training itself is done by bullet (``training/trainer``); this module turns a
bullet checkpoint into a ``.nnue`` file and evaluates positions exactly as the engine must,
so the two can be compared. It needs only the standard library; ``check_nnue`` adds the
floating-point comparison with PyTorch.

Command line::

    python -m kestrel_training.nnue export CHECKPOINT/quantised.bin OUT.nnue
    python -m kestrel_training.nnue eval NET.nnue FEN
"""

from __future__ import annotations

import struct
import sys
from dataclasses import dataclass

INPUTS = 768
HIDDEN = 128
QA = 255
QB = 64
SCALE = 400
MAGIC = b"KSTRLNN1"
HEADER_SIZE = 16

WHITE, BLACK = 0, 1
PIECE_TYPES = "pnbrqk"


def feature_index(perspective: int, colour: int, piece_type: int, square: int) -> int:
    """Input index of a piece as seen from ``perspective`` (squares a1 = 0 to h8 = 63)."""
    side = 0 if colour == perspective else 384
    sq = square if perspective == WHITE else square ^ 56
    return side + 64 * piece_type + sq


def parse_fen(fen: str) -> tuple[list[tuple[int, int, int]], int]:
    """Pieces as ``(colour, piece_type, square)`` and the side to move."""
    fields = fen.split()
    pieces = []
    for i, row in enumerate(fields[0].split("/")):
        rank = 7 - i
        file = 0
        for ch in row:
            if ch.isdigit():
                file += int(ch)
                continue
            colour = WHITE if ch.isupper() else BLACK
            pieces.append((colour, PIECE_TYPES.index(ch.lower()), 8 * rank + file))
            file += 1
    stm = WHITE if len(fields) < 2 or fields[1] == "w" else BLACK
    return pieces, stm


def active_features(fen: str) -> tuple[list[int], list[int], int]:
    """Active inputs for White's and Black's perspective, and the side to move."""
    pieces, stm = parse_fen(fen)
    white = [feature_index(WHITE, c, t, s) for c, t, s in pieces]
    black = [feature_index(BLACK, c, t, s) for c, t, s in pieces]
    return white, black, stm


def _body_size(hidden: int) -> int:
    return 2 * (INPUTS * hidden + hidden + 2 * hidden + 1)


def file_size(hidden: int = HIDDEN) -> int:
    """Size of a ``.nnue`` file: header, body, padded to a multiple of 64 bytes."""
    raw = HEADER_SIZE + _body_size(hidden)
    return (raw + 63) // 64 * 64


@dataclass
class Network:
    """Quantised weights. ``w0[i]`` is input ``i``'s column of ``hidden`` values."""

    hidden: int
    w0: list[list[int]]
    b0: list[int]
    w1: list[int]
    b1: int

    @classmethod
    def from_body(cls, body: bytes, hidden: int = HIDDEN) -> Network:
        """Reads the contract's tensors in order (bullet's ``quantised.bin`` layout)."""
        need = _body_size(hidden)
        if len(body) < need:
            raise ValueError(f"need {need} bytes of weights, got {len(body)}")
        values = struct.unpack_from(f"<{need // 2}h", body)
        n0 = INPUTS * hidden
        w0 = [list(values[i * hidden : (i + 1) * hidden]) for i in range(INPUTS)]
        b0 = list(values[n0 : n0 + hidden])
        w1 = list(values[n0 + hidden : n0 + 3 * hidden])
        b1 = values[n0 + 3 * hidden]
        return cls(hidden, w0, b0, w1, b1)

    @classmethod
    def from_nnue(cls, data: bytes) -> Network:
        """Reads a ``.nnue`` file, checking the magic, hidden size and length."""
        if data[:8] != MAGIC:
            raise ValueError("not a Kestrel .nnue file (bad magic)")
        hidden, _reserved = struct.unpack_from("<II", data, 8)
        if len(data) != file_size(hidden):
            raise ValueError(f"expected {file_size(hidden)} bytes, got {len(data)}")
        return cls.from_body(data[HEADER_SIZE:], hidden)

    def to_nnue(self) -> bytes:
        """The ``.nnue`` file for these weights."""
        values = [v for col in self.w0 for v in col] + self.b0 + self.w1 + [self.b1]
        body = struct.pack(f"<{len(values)}h", *values)
        out = MAGIC + struct.pack("<II", self.hidden, 0) + body
        return out + bytes(file_size(self.hidden) - len(out))

    def accumulator(self, features: list[int]) -> list[int]:
        acc = list(self.b0)
        for f in features:
            col = self.w0[f]
            for j in range(self.hidden):
                acc[j] += col[j]
        return acc

    def evaluate(self, fen: str) -> int:
        """Score in centipawns from the side to move's view, in integers as the engine does."""
        white, black, stm = active_features(fen)
        accs = (self.accumulator(white), self.accumulator(black))
        us, them = accs[stm], accs[1 - stm]
        total = 0
        for j in range(self.hidden):
            v = min(max(us[j], 0), QA)
            total += v * v * self.w1[j]
            v = min(max(them[j], 0), QA)
            total += v * v * self.w1[self.hidden + j]
        return _div((_div(total, QA) + self.b1) * SCALE, QA * QB)


def _div(a: int, b: int) -> int:
    """Integer division truncating toward zero, like Rust's ``/``."""
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b > 0) else -q


def export(quantised_bin: str, out_path: str, hidden: int = HIDDEN) -> Network:
    """Turns bullet's ``quantised.bin`` into a ``.nnue`` file."""
    with open(quantised_bin, "rb") as f:
        body = f.read()
    expected = (_body_size(hidden) + 63) // 64 * 64
    if len(body) != expected:
        raise ValueError(f"{quantised_bin}: expected {expected} bytes, got {len(body)}")
    net = Network.from_body(body, hidden)
    with open(out_path, "wb") as f:
        f.write(net.to_nnue())
    return net


def main(argv: list[str]) -> int:
    if len(argv) == 3 and argv[0] == "export":
        export(argv[1], argv[2])
        print(f"wrote {argv[2]}")
        return 0
    if len(argv) == 3 and argv[0] == "eval":
        with open(argv[1], "rb") as f:
            net = Network.from_nnue(f.read())
        print(net.evaluate(argv[2]))
        return 0
    print(__doc__)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
