"""Checks an exported network against the floating-point network bullet trained.

    python -m kestrel_training.check_nnue CHECKPOINT_DIR NET.nnue FENS.txt [--engine KESTREL]

``CHECKPOINT_DIR`` is a bullet checkpoint (``raw.bin`` holds the float weights in the same
order as ``quantised.bin``). Each line of ``FENS.txt`` starts with a FEN (training text lines
``<FEN> | <score> | <result>`` work). For every position the float network is computed with
PyTorch and compared with the integer evaluation of ``kestrel_training.nnue`` (the engine's
reference); with ``--engine`` the engine's own ``eval`` output is compared too and must
match the reference exactly. A layout or indexing bug shows up as differences far larger
than the quantisation error of a few centipawns (more than 50 on any position fails).
"""

from __future__ import annotations

import struct
import subprocess
import sys

import torch

from .nnue import HIDDEN, INPUTS, SCALE, Network, active_features


def load_float(raw_bin: str, hidden: int = HIDDEN) -> dict[str, torch.Tensor]:
    with open(raw_bin, "rb") as f:
        data = f.read()
    n = INPUTS * hidden + 3 * hidden + 1
    if len(data) != 4 * n:
        raise ValueError(f"{raw_bin}: expected {4 * n} bytes, got {len(data)}")
    v = torch.tensor(struct.unpack(f"<{n}f", data), dtype=torch.float64)
    n0 = INPUTS * hidden
    return {
        "w0": v[:n0].reshape(INPUTS, hidden),
        "b0": v[n0 : n0 + hidden],
        "w1": v[n0 + hidden : n0 + 3 * hidden],
        "b1": v[n0 + 3 * hidden],
    }


def float_eval(net: dict[str, torch.Tensor], fen: str) -> float:
    white, black, stm = active_features(fen)
    accs = [net["b0"] + net["w0"][idx].sum(0) for idx in (white, black)]
    h = len(net["b0"])
    screlu = [a.clamp(0, 1) ** 2 for a in (accs[stm], accs[1 - stm])]
    out = net["w1"][:h] @ screlu[0] + net["w1"][h:] @ screlu[1] + net["b1"]
    return float(out) * SCALE


def engine_evals(engine: str, fens: list[str]) -> list[int]:
    """Runs ``position fen ...`` and ``eval`` for each FEN through the UCI binary."""
    script = "".join(f"position fen {fen}\neval\n" for fen in fens) + "quit\n"
    out = subprocess.run([engine], input=script, capture_output=True, text=True, check=True)
    return [int(line.split()[1]) for line in out.stdout.splitlines() if line.startswith("eval ")]


def main(argv: list[str]) -> int:
    engine = None
    if "--engine" in argv:
        i = argv.index("--engine")
        engine = argv[i + 1]
        del argv[i : i + 2]
    if len(argv) != 3:
        print(__doc__)
        return 1
    checkpoint, nnue_path, fens_path = argv
    with open(nnue_path, "rb") as f:
        quant = Network.from_nnue(f.read())
    flt = load_float(f"{checkpoint}/raw.bin", quant.hidden)
    with open(fens_path, encoding="utf-8") as f:
        fens = [line.split("|")[0].strip() for line in f if line.strip()]

    diffs = []
    ints = []
    for fen in fens:
        q = quant.evaluate(fen)
        ints.append(q)
        diffs.append(abs(q - float_eval(flt, fen)))
    diffs.sort()
    print(f"{len(fens)} positions: |int - float| mean {sum(diffs) / len(diffs):.2f} cp, "
          f"median {diffs[len(diffs) // 2]:.2f}, max {diffs[-1]:.2f}")
    ok = diffs[-1] <= 50

    if engine:
        got = engine_evals(engine, fens)
        mismatches = sum(1 for a, b in zip(got, ints) if a != b) + abs(len(got) - len(ints))
        print(f"engine: {mismatches} of {len(fens)} differ from the reference")
        ok = ok and mismatches == 0
    print("ok" if ok else "FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
