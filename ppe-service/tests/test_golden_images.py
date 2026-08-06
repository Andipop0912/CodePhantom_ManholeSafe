"""
Golden-image regression test for PPE detection.

Threshold and prompt tuning in main.py was previously "vibes-based" — changed
by hand, re-verified by eyeballing a couple of curl calls. This locks in the
two facts that tuning pass actually established, against the real model and
the real /detect endpoint, so a future threshold/prompt change either keeps
these passing or makes an intentional, visible tradeoff instead of a silent
regression:

  - real PPE photos (positive/) are detected as ppe_verified=True
  - clearly non-PPE photos (negative/) are NOT detected as ppe_verified=True

Fixtures:
  positive/ - 5 files, all derived from one verified real photo of
              hard-hatted, hi-vis-vested construction workers (crop/rotate/
              brightness/downscale variants), since a second independent
              real photo wasn't available when this was written. Each
              variant still exercises the real model against real PPE
              pixels; see ppe-service/tests/README.md for how to swap in
              independent photos later.
  negative/ - 5 unrelated real photos (cat, food, forest, office interior,
              book), chosen specifically because they score 0 detections at
              the shipped threshold — verified by hand, not assumed. Photos
              of non-hardhat headwear (a cleanroom hood, a hazmat mask) were
              deliberately excluded from this set: at the current
              recall-favoring threshold (0.15) they DO weakly trigger
              ppe_verified=True, which is documented, expected behavior
              (see main.py's threshold comment), not a bug this test should
              flag.
"""

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from main import app  # noqa: E402

FIXTURES_DIR = Path(__file__).parent / "fixtures"
POSITIVE_IMAGES = sorted((FIXTURES_DIR / "positive").glob("*.jpg"))
NEGATIVE_IMAGES = sorted((FIXTURES_DIR / "negative").glob("*.jpg"))

client = TestClient(app)


@pytest.fixture(scope="module", autouse=True)
def _require_fixtures():
    assert len(POSITIVE_IMAGES) == 5, f"expected 5 positive fixtures, found {len(POSITIVE_IMAGES)}"
    assert len(NEGATIVE_IMAGES) == 5, f"expected 5 negative fixtures, found {len(NEGATIVE_IMAGES)}"


def _detect(image_path: Path) -> dict:
    with open(image_path, "rb") as f:
        res = client.post("/detect", files={"file": (image_path.name, f, "image/jpeg")})
    assert res.status_code == 200, f"{image_path.name}: HTTP {res.status_code} — {res.text}"
    return res.json()


@pytest.mark.parametrize("image_path", POSITIVE_IMAGES, ids=lambda p: p.name)
def test_known_ppe_image_is_verified(image_path):
    result = _detect(image_path)
    assert result["ppe_verified"] is True, (
        f"{image_path.name}: expected PPE to be detected, got predictions={result['predictions']}"
    )
    assert len(result["predictions"]) > 0


@pytest.mark.parametrize("image_path", NEGATIVE_IMAGES, ids=lambda p: p.name)
def test_known_non_ppe_image_is_not_verified(image_path):
    result = _detect(image_path)
    assert result["ppe_verified"] is False, (
        f"{image_path.name}: expected no PPE, got predictions={result['predictions']}"
    )
    assert result["predictions"] == []


def test_health_endpoint_lists_the_active_classes():
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert isinstance(body["classes"], list) and len(body["classes"]) > 0
