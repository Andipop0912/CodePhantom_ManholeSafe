const crypto = require('crypto');
const prisma = require('../src/config/db');
const permitService = require('../src/services/permitService');
const ppeDetectionService = require('../src/services/ppeDetectionService');

// Entry and exit PPE checks share the same detectPpe() call but write to
// separate columns (ppe_* vs exit_ppe_*) specifically so a weak exit result
// can never clobber a strong entry result, or vice versa. Stubbing
// detectPpe (rather than the underlying fetch) keeps this test focused on
// that storage contract instead of re-testing detectPpe's own HTTP
// handling, which ppeDetectionService.test.js already covers.
describe('PPE detection: entry and exit scores stored independently', () => {
  let contractor;
  let supervisor;
  let manhole;
  let workOrder;
  let detectPpeSpy;

  beforeAll(async () => {
    const suffix = Date.now();

    contractor = await prisma.contractor.create({
      data: { name: `PPE Independence Contractor ${suffix}` },
    });

    supervisor = await prisma.supervisor.create({
      data: {
        name: 'PPE Independence Supervisor',
        phone: `+919000${String(suffix).slice(-6)}`,
        password: 'hashed-password',
        contractor: { connect: { id: contractor.id } },
      },
    });

    manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-PPE-IND-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward P',
        lat: 19.05,
        lng: 72.85,
      },
    });

    workOrder = await prisma.workOrder.create({
      data: {
        manhole_id: manhole.id,
        contractor_id: contractor.id,
        supervisor_id: supervisor.id,
        scheduled_time: new Date(),
        status: 'pending',
      },
    });
  });

  afterAll(async () => {
    await prisma.smsLog.deleteMany({});
    await prisma.permitEntry.deleteMany({});
    await prisma.workOrder.deleteMany({});
    await prisma.supervisor.deleteMany({});
    await prisma.contractor.deleteMany({});
    await prisma.manhole.deleteMany({});
    await prisma.$disconnect();
  });

  afterEach(() => {
    detectPpeSpy?.mockRestore();
  });

  test('a strong entry detection is not overwritten by a weak exit detection', async () => {
    detectPpeSpy = jest.spyOn(ppeDetectionService, 'detectPpe').mockResolvedValueOnce({
      ppe_verified: true,
      ppe_max_confidence: 0.63,
      ppe_detection_result: { predictions: [{ class: 'reflective vest', confidence: 0.63 }], model: 'test', checked_at: new Date().toISOString() },
      skipped: false,
    });

    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919999999901', lat: 19.05, lng: 72.85 },
      { filename: 'entry.jpg', path: 'entry.jpg' }
    );

    expect(openResult.ppe_max_confidence).toBeCloseTo(0.63);

    detectPpeSpy.mockRestore();
    detectPpeSpy = jest.spyOn(ppeDetectionService, 'detectPpe').mockResolvedValueOnce({
      ppe_verified: false,
      ppe_max_confidence: 0.16,
      ppe_detection_result: { predictions: [{ class: 'helmet', confidence: 0.16 }], model: 'test', checked_at: new Date().toISOString() },
      skipped: false,
    });

    await permitService.exitPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.05, lng: 72.85 },
      { filename: 'exit.jpg', path: 'exit.jpg' }
    );

    const permit = await permitService.getPermitByWorkOrder(workOrder.id);

    // Entry result must survive the exit write untouched.
    expect(permit.ppe_verified).toBe(true);
    expect(permit.ppe_max_confidence).toBeCloseTo(0.63);
    // Exit result is recorded separately, not merged into the entry columns.
    expect(permit.exit_ppe_verified).toBe(false);
    expect(permit.exit_ppe_max_confidence).toBeCloseTo(0.16);
  });

  test('a failed entry PPE check (null confidence) does not block permit opening, and a later successful exit check is still recorded independently', async () => {
    const suffix = Date.now();
    const wo2Manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-PPE-IND2-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward P',
        lat: 19.05,
        lng: 72.85,
      },
    });
    const wo2 = await prisma.workOrder.create({
      data: {
        manhole_id: wo2Manhole.id,
        contractor_id: contractor.id,
        supervisor_id: supervisor.id,
        scheduled_time: new Date(),
        status: 'pending',
      },
    });

    detectPpeSpy = jest.spyOn(ppeDetectionService, 'detectPpe').mockResolvedValueOnce({
      ppe_verified: false,
      ppe_max_confidence: null,
      ppe_detection_result: { error: 'service unreachable', checked_at: new Date().toISOString() },
      skipped: false,
    });

    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: wo2.id, qr_token: wo2Manhole.qr_token, worker_phone: '+919999999902', lat: 19.05, lng: 72.85 },
      { filename: 'entry2.jpg', path: 'entry2.jpg' }
    );

    expect(openResult.success).toBe(true);
    expect(openResult.ppe_max_confidence).toBeNull();

    detectPpeSpy.mockRestore();
    detectPpeSpy = jest.spyOn(ppeDetectionService, 'detectPpe').mockResolvedValueOnce({
      ppe_verified: true,
      ppe_max_confidence: 0.52,
      ppe_detection_result: { predictions: [{ class: 'vest', confidence: 0.52 }], model: 'test', checked_at: new Date().toISOString() },
      skipped: false,
    });

    await permitService.exitPermit(
      supervisor.id,
      { work_order_id: wo2.id, qr_token: wo2Manhole.qr_token, lat: 19.05, lng: 72.85 },
      { filename: 'exit2.jpg', path: 'exit2.jpg' }
    );

    const permit = await permitService.getPermitByWorkOrder(wo2.id);

    expect(permit.ppe_max_confidence).toBeNull();
    expect(permit.exit_ppe_max_confidence).toBeCloseTo(0.52);
  });
});
