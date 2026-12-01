import importlib

import pytest

MODULES = [
    "kestrel_training",
    "kestrel_training.dataset",
    "kestrel_training.dataset.extract",
    "kestrel_training.dataset.filter",
    "kestrel_training.dataset.label",
    "kestrel_training.nnue",
    "kestrel_training.wdl",
]


@pytest.mark.parametrize("name", MODULES)
def test_imports(name):
    importlib.import_module(name)


def test_version_is_string():
    import kestrel_training

    assert isinstance(kestrel_training.__version__, str)
