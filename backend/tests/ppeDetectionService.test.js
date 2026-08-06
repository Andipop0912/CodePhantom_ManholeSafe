const fs = require('fs');
const path = require('path');
const ppeDetectionService = require('../src/services/ppeDetectionService');

// detectPpe reads the photo straight off disk (fs.readFileSync), so these
// tests need a real file to point it at — not a fixture of the image bytes
// themselves, since the PPE service (mocked here via global.fetch) is what
// actually interprets pixel content.
const fixturePath = path.join(__dirname, '_fixtures', 'ppe-detection-dummy.jpg');

beforeAll(() => {
  fs.mkdirSync(path.dirname(fixturePath), { recursive: true });
  fs.writeFileSync(fixturePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); // minimal JPEG-ish bytes; content is irrelevant, fetch is mocked
});

afterAll(() => {
  fs.rmSync(fixturePath, { force: true });
});

afterEach(() => {
  jest.restoreAllMocks();
});

function mockFetchOnce(jsonBody, ok = true) {
  jest.spyOn(global, 'fetch').mockResolvedValueOnce({
    ok,
    status: ok ? 200 : 500,
    json: async () => jsonBody,
  });
}

describe('ppeDetectionService.detectPpe', () => {
  test('ppe_max_confidence is null (not 0) when the service finds no detections', async () => {
    mockFetchOnce({ ppe_verified: false, predictions: [], model: 'yolov8s-worldv2.pt' });

    const result = await ppeDetectionService.detectPpe(fixturePath);

    expect(result.ppe_verified).toBe(false);
    expect(result.ppe_max_confidence).toBeNull();
    expect(result.ppe_detection_result.predictions).toEqual([]);
  });

  test('ppe_max_confidence is null (not 0) when the HTTP call itself fails', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('fetch failed'));

    const result = await ppeDetectionService.detectPpe(fixturePath);

    expect(result.ppe_verified).toBe(false);
    expect(result.ppe_max_confidence).toBeNull();
    expect(result.ppe_detection_result.error).toMatch(/fetch failed/);
  });

  test('ppe_max_confidence is null (not 0) when the service responds with a non-OK status', async () => {
    mockFetchOnce({ message: 'internal error' }, false);

    const result = await ppeDetectionService.detectPpe(fixturePath);

    expect(result.ppe_verified).toBe(false);
    expect(result.ppe_max_confidence).toBeNull();
    expect(result.ppe_detection_result.error).toMatch(/HTTP 500/);
  });

  test('ppe_max_confidence is the highest of multiple detection confidences, not the first or last', async () => {
    mockFetchOnce({
      ppe_verified: true,
      predictions: [
        { class: 'helmet', confidence: 0.31 },
        { class: 'reflective vest', confidence: 0.63 },
        { class: 'gloves', confidence: 0.17 },
      ],
      model: 'yolov8s-worldv2.pt',
    });

    const result = await ppeDetectionService.detectPpe(fixturePath);

    expect(result.ppe_verified).toBe(true);
    expect(result.ppe_max_confidence).toBeCloseTo(0.63);
  });

  test('a single low-confidence detection below 0.3 is still recorded, not clamped to null', async () => {
    mockFetchOnce({
      ppe_verified: true,
      predictions: [{ class: 'helmet', confidence: 0.16 }],
      model: 'yolov8s-worldv2.pt',
    });

    const result = await ppeDetectionService.detectPpe(fixturePath);

    expect(result.ppe_max_confidence).toBeCloseTo(0.16);
    expect(result.ppe_max_confidence).toBeLessThan(0.3);
  });
});
