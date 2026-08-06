# PPE service tests

```bash
cd ppe-service
venv\Scripts\pip install -r requirements.txt   # adds pytest + httpx
venv\Scripts\python -m pytest tests/ -v
```

## `test_golden_images.py`

Regression test against the real model and the real `/detect` endpoint, so a
future threshold or prompt change in `main.py` either keeps this passing or
makes an intentional, visible tradeoff instead of a silent regression —
replacing the manual "run curl a couple of times and eyeball it" tuning
process this project started with.

**Known limitation:** `fixtures/positive/` is 5 files, but they're
crop/rotate/brightness/downscale variants of **one** verified real PPE
photo, not 5 independently-sourced scenes — a second confidently-PPE stock
photo wasn't available when this was written. Each variant still exercises
the real model against real pixels and genuinely differs at the pixel
level, so it's a real (if correlated) regression signal, not a fake one. To
strengthen it: drop additional real, independent PPE photos (hard hats /
hi-vis vests clearly visible) into `fixtures/positive/` — the test
auto-discovers every `.jpg` in that directory, no code change needed.

`fixtures/negative/` are 5 independent real photos, hand-verified to score
zero detections at the shipped threshold (0.15). Note that not every
non-PPE photo qualifies as a negative fixture here: photos of *other*
protective headwear (a cleanroom hood, a hazmat mask) were tried and
excluded, because at this threshold they weakly trigger `ppe_verified=True`
— a known, deliberate tradeoff (see the threshold comment in `main.py`),
not something this test should fail on. If you add a new negative fixture,
run it through `/detect` by hand first to confirm it actually scores zero
before committing it — otherwise you'll bake a flaky assertion in.
