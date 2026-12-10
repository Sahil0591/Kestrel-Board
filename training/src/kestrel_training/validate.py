"""Validation loss of bullet checkpoints on a bulletformat file (bullet itself ignores its
test set).

    python -m kestrel_training.validate VALID.bin CHECKPOINT_DIR [CHECKPOINT_DIR ...]

For each checkpoint, loads the float weights from ``raw.bin`` and computes the training loss,
``(sigmoid(output) - sigmoid(score / 400))^2`` averaged over every position (``wdl = 0``, as
network 1 is trained), on the GPU when one is available. Records are stored from the side to
move's view, so the features come straight from them (``docs/ML_PIPELINE.md``, section 2).
"""

from __future__ import annotations

import sys

import torch

from .check_nnue import load_float
from .nnue import SCALE

RECORD = 32


def load_records(path: str, device: torch.device):
    """Feature indices (side to move, other side), offsets and scores of every record."""
    raw = torch.frombuffer(bytearray(open(path, "rb").read()), dtype=torch.uint8)
    rec = raw.view(-1, RECORD)
    n = rec.shape[0]
    occ = rec[:, :8].clone().view(torch.int64).view(-1)
    nibbles = rec[:, 8:24].to(torch.int64)
    pieces = torch.stack([nibbles & 15, nibbles >> 4], dim=2).view(n, 32)
    score = rec[:, 24:26].clone().view(torch.int16).view(-1).to(torch.float32)

    bits = ((occ.unsqueeze(1) >> torch.arange(64).unsqueeze(0)) & 1).bool()
    counts = bits.sum(1)
    squares = torch.nonzero(bits)[:, 1]
    # Pieces are stored in ascending square order, one nibble each.
    slot = torch.arange(32).unsqueeze(0) < counts.unsqueeze(1)
    piece = pieces[slot]
    theirs = (piece & 8) > 0
    kind = piece & 7
    stm = torch.where(theirs, 384, 0) + 64 * kind + squares
    ntm = torch.where(theirs, 0, 384) + 64 * kind + (squares ^ 56)
    offsets = torch.cat([torch.zeros(1, dtype=torch.int64), counts.cumsum(0)[:-1]])
    return stm.to(device), ntm.to(device), offsets.to(device), score.to(device)


def loss(net: dict[str, torch.Tensor], data, batch: int = 1 << 18) -> float:
    stm, ntm, offsets, score = data
    device = stm.device
    w0 = net["w0"].to(device, torch.float32)
    b0 = net["b0"].to(device, torch.float32)
    w1 = net["w1"].to(device, torch.float32)
    b1 = net["b1"].to(device, torch.float32)
    h = b0.numel()
    us = torch.nn.functional.embedding_bag(stm, w0, offsets, mode="sum") + b0
    them = torch.nn.functional.embedding_bag(ntm, w0, offsets, mode="sum") + b0
    out = (us.clamp(0, 1) ** 2) @ w1[:h] + (them.clamp(0, 1) ** 2) @ w1[h:] + b1
    target = torch.sigmoid(score / SCALE)
    return float(((torch.sigmoid(out) - target) ** 2).mean())


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 1
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    data = load_records(argv[0], device)
    print(f"{data[3].numel()} positions on {device}")
    for ckpt in argv[1:]:
        print(f"{ckpt}: validation loss {loss(load_float(f'{ckpt}/raw.bin'), data):.6f}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
