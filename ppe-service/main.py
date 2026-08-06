"""
Local PPE detection service — runs YOLO-World entirely on this machine, no
external API calls at inference time. Swapped in for Roboflow's hosted API
specifically to remove per-call credit risk and internet dependency during
a live demo: this process, once started and the model weights are cached
locally, never talks to the network again.

YOLO-World is zero-shot / open-vocabulary: instead of fixed trained classes,
it takes text prompts at inference time (set via PPE_CLASSES below) and
detects anything matching those phrases in the image.
"""

import io
import os

from fastapi import FastAPI, File, UploadFile
from PIL import Image
from ultralytics import YOLO

# Small variant — good balance of speed/accuracy for CPU-only laptop
# inference. Downloaded once on first run and cached under ~/.cache; no
# network calls after that.
MODEL_WEIGHTS = os.environ.get("YOLO_WORLD_WEIGHTS", "yolov8s-worldv2.pt")

# The open-vocabulary prompts checked for on every photo. YOLO-World matches
# against its training-time phrase distribution, which skews toward short,
# common wording — verbose/compound safety terms ("high visibility vest")
# score much lower than plain ones ("vest", "reflective vest") for the same
# object. Measured on a real construction photo: "safety vest"/"high
# visibility vest" topped out around 5% confidence; "vest"/"reflective vest"/
# "orange vest" scored 40-63% on the same pixels. Edit this list to tune what
# counts as "PPE" for your demo without retraining anything, but prefer
# short, plain phrasing over formal safety terminology.
PPE_CLASSES = [
    "hard hat",
    "helmet",
    "vest",
    "reflective vest",
    "orange vest",
    "gloves",
    "boots",
]

# 0.25 was tuned against nothing in particular and dropped real detections:
# on a photo of 7 clearly hard-hatted workers it kept only 2 of the 7 hits.
# 0.15 keeps recall reasonable on real photos while staying quiet on images
# with no PPE-like content at all (see ppe-service/README.md for the method
# used to pick this).
CONFIDENCE_THRESHOLD = float(os.environ.get("PPE_CONFIDENCE_THRESHOLD", "0.15"))

app = FastAPI(title="ManholeSafe PPE Detection (local)")

model = YOLO(MODEL_WEIGHTS)
model.set_classes(PPE_CLASSES)


@app.get("/health")
def health():
    return {"status": "ok", "classes": PPE_CLASSES}


@app.post("/detect")
async def detect(file: UploadFile = File(...)):
    image_bytes = await file.read()
    image = Image.open(io.BytesIO(image_bytes)).convert("RGB")

    results = model.predict(image, conf=CONFIDENCE_THRESHOLD, verbose=False)
    result = results[0]

    predictions = []
    for box in result.boxes:
        class_id = int(box.cls[0])
        predictions.append(
            {
                "class": PPE_CLASSES[class_id],
                "confidence": float(box.conf[0]),
            }
        )

    return {
        "ppe_verified": len(predictions) > 0,
        "predictions": predictions,
        "model": MODEL_WEIGHTS,
    }
