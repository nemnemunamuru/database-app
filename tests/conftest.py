"""Shared pytest fixtures: isolate every test run in its own temp data dir
so tests never touch the real db/experiment.db (and don't leave artifacts
behind)."""
import os
import tempfile
import shutil

import pytest


@pytest.fixture()
def client():
    tmp_dir = tempfile.mkdtemp(prefix="laser_exp_db_test_")
    os.environ["LASER_EXPERIMENT_DATA_DIR"] = tmp_dir
    try:
        # Import after setting the env var so backend.database picks up tmp_dir.
        from backend.main import app
        from fastapi.testclient import TestClient
        with TestClient(app) as test_client:
            yield test_client
    finally:
        os.environ.pop("LASER_EXPERIMENT_DATA_DIR", None)
        shutil.rmtree(tmp_dir, ignore_errors=True)
        _reset_backend_modules()


def _reset_backend_modules():
    """Drop cached backend modules so the next test's `client` fixture re-imports
    them against its own fresh LASER_EXPERIMENT_DATA_DIR instead of reusing the
    previous test's module-level engine/SessionLocal."""
    import sys
    for name in list(sys.modules):
        if name == "backend" or name.startswith("backend."):
            del sys.modules[name]
