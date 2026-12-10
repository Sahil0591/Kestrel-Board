"""Version 1 of the network contract (docs/ML_PIPELINE.md, section 2). Do not weaken."""

import random

import pytest

from kestrel_training.nnue import (
    BLACK,
    HIDDEN,
    QA,
    QB,
    SCALE,
    WHITE,
    Network,
    active_features,
    feature_index,
    file_size,
)

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"


def random_net(seed: int, hidden: int = HIDDEN) -> Network:
    rng = random.Random(seed)
    return Network(
        hidden,
        [[rng.randint(-120, 120) for _ in range(hidden)] for _ in range(768)],
        [rng.randint(-60, 160) for _ in range(hidden)],
        [rng.randint(-127, 127) for _ in range(2 * hidden)],
        rng.randint(-4000, 4000),
    )


def mirror(fen: str) -> str:
    """Swaps the colours: ranks reversed, case swapped, other side to move."""
    fields = fen.split()
    board = "/".join(reversed(fields[0].split("/"))).swapcase()
    stm = "b" if fields[1] == "w" else "w"
    return f"{board} {stm} - - 0 1"


@pytest.mark.parametrize(
    "perspective, colour, piece, square, index",
    [
        (WHITE, WHITE, 0, 12, 12),  # white pawn e2
        (BLACK, WHITE, 0, 12, 436),
        (WHITE, WHITE, 5, 4, 324),  # white king e1
        (BLACK, WHITE, 5, 4, 764),
        (WHITE, BLACK, 5, 60, 764),  # black king e8
        (BLACK, BLACK, 5, 60, 324),
        (WHITE, BLACK, 0, 52, 436),  # black pawn e7
        (BLACK, BLACK, 0, 52, 12),
    ],
)
def test_worked_example(perspective, colour, piece, square, index):
    assert feature_index(perspective, colour, piece, square) == index


def test_startpos_features_are_symmetric():
    white, black, stm = active_features(START)
    assert stm == WHITE
    assert len(white) == len(black) == 32
    assert sorted(white) == sorted(black)
    assert all(0 <= f < 768 for f in white)


def test_file_size_and_layout():
    assert file_size(128) == 197_440
    net = random_net(1)
    data = net.to_nnue()
    assert len(data) == 197_440
    assert data[:8] == b"KSTRLNN1"
    assert int.from_bytes(data[8:12], "little") == 128
    # Input i's column starts at 16 + 256 * i.
    assert int.from_bytes(data[16 + 256 * 7 : 18 + 256 * 7], "little", signed=True) == net.w0[7][0]
    assert int.from_bytes(data[197_392:197_394], "little", signed=True) == net.b1
    assert data[197_394:] == bytes(46)
    assert Network.from_nnue(data) == net


def test_rejects_wrong_files():
    data = random_net(2).to_nnue()
    with pytest.raises(ValueError):
        Network.from_nnue(b"XXXXXXXX" + data[8:])
    with pytest.raises(ValueError):
        Network.from_nnue(data[:-64])


def test_bias_only_network():
    hidden = 4
    net = Network(hidden, [[0] * hidden for _ in range(768)], [0] * hidden, [0] * 8, 2 * QA * QB)
    assert net.evaluate(START) == 2 * SCALE


def test_integer_formula_by_hand():
    hidden = 1
    w0 = [[0] for _ in range(768)]
    w0[feature_index(WHITE, WHITE, 0, 12)] = [100]  # active for White: white pawn e2
    net = Network(hidden, w0, [0], [10, -3], -50)
    fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"
    # us = White: acc 100, them = Black: acc 0.
    total = 100 * 100 * 10
    expected = int(((total // QA) - 50) * SCALE / (QA * QB))
    assert net.evaluate(fen) == expected
    # Black to move: us = Black (acc 0), them = White (acc 100), truncation toward zero.
    total = 100 * 100 * -3
    expected = int((int(total / QA) - 50) * SCALE / (QA * QB))
    assert net.evaluate(fen.replace(" w ", " b ")) == expected


@pytest.mark.parametrize(
    "fen",
    [
        START,
        "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
        "8/5k2/3p4/1p1Pp2p/pP2Pp1P/P4P1K/8/8 b - - 0 1",
    ],
)
def test_colour_mirror_gives_the_same_score(fen):
    net = random_net(3)
    assert net.evaluate(fen) == net.evaluate(mirror(fen))
