const crypto = require('crypto');
const prisma = require('../src/config/db');
const permitService = require('../src/services/permitService');
const ppeDetectionService = require('../src/services/ppeDetectionService');
const { getEffectiveL1Deadline, getL1TimerMs, getL1BufferMs, getL1MaxMs } = require('../src/config/timers');

// getEffectiveL1Deadline is the single function both timerJob.js (deciding
// whether to escalate) and permitService.getPermitByWorkOrder (exposing the
// deadline to the UI) call — testing it directly locks in "escalates at the
// derived time" without needing to invoke node-cron internals, matching the
// same approach permitStateMachine.test.js uses for the rest of the state
// machine.
describe('per-work-order L1 escalation timer', () => {
  test('derives the L1 deadline from estimated_end_time + buffer when the work order has one, within the cap', () => {
    const entryTime = new Date('2026-01-01T10:00:00.000Z');
    const estimatedEndTime = new Date('2026-01-01T10:20:00.000Z'); // 20min job, buffer keeps it under the cap

    const deadline = getEffectiveL1Deadline(entryTime, estimatedEndTime);

    expect(deadline.getTime()).toBe(estimatedEndTime.getTime() + getL1BufferMs());
    // Not the global default — a 20min job's deadline must not collapse onto
    // entry_time + the fixed default window.
    expect(deadline.getTime()).not.toBe(entryTime.getTime() + getL1TimerMs());
  });

  test('caps the derived deadline at entry + getL1MaxMs(), no matter how far out estimated_end_time is', () => {
    const entryTime = new Date('2026-01-01T10:00:00.000Z');
    const estimatedEndTime = new Date('2026-01-08T10:00:00.000Z'); // a week out — mistyped or genuinely long

    const deadline = getEffectiveL1Deadline(entryTime, estimatedEndTime);

    expect(deadline.getTime()).toBe(entryTime.getTime() + getL1MaxMs());
  });

  test('falls back to the global default when the work order has no estimated_end_time', () => {
    const entryTime = new Date('2026-01-01T10:00:00.000Z');

    const deadline = getEffectiveL1Deadline(entryTime, null);

    expect(deadline.getTime()).toBe(entryTime.getTime() + getL1TimerMs());
  });

  test('falls back to the global default when estimated_end_time would derive a deadline at or before entry', () => {
    const entryTime = new Date('2026-01-01T10:00:00.000Z');
    // Mistyped/stale estimate — earlier than entry itself.
    const estimatedEndTime = new Date('2026-01-01T09:00:00.000Z');

    const deadline = getEffectiveL1Deadline(entryTime, estimatedEndTime);

    expect(deadline.getTime()).toBe(entryTime.getTime() + getL1TimerMs());
  });

  test('returns null when there is no entry_time yet', () => {
    expect(getEffectiveL1Deadline(null, new Date())).toBeNull();
  });
});

// Integration-level: confirms the schema field, the work-order creation path,
// and permitService.getPermitByWorkOrder are actually wired together end to
// end, not just that the pure timer function is correct in isolation.
describe('per-work-order timer — end to end via openPermit/getPermitByWorkOrder', () => {
  let contractor;
  let supervisor;

  const mockDetectPpe = () =>
    jest.spyOn(ppeDetectionService, 'detectPpe').mockResolvedValue({
      ppe_verified: false,
      ppe_max_confidence: null,
      ppe_detection_result: null,
      skipped: false,
    });

  async function makeManhole(label) {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    return prisma.manhole.create({
      data: {
        qr_code_id: `MH-TIMER-${label}-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward Timer',
        lat: 19.05,
        lng: 72.85,
      },
    });
  }

  beforeAll(async () => {
    const suffix = Date.now();
    contractor = await prisma.contractor.create({ data: { name: `Timer Test Contractor ${suffix}` } });
    supervisor = await prisma.supervisor.create({
      data: {
        name: 'Timer Test Supervisor',
        phone: `+91700000${String(suffix % 10000).padStart(4, '0')}`,
        password: 'hashed-password',
        contractor: { connect: { id: contractor.id } },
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

  test('a work order with estimated_end_time set exposes an entry_deadline derived from it, not the global default', async () => {
    mockDetectPpe();
    const manhole = await makeManhole('WITH-EST');
    // 90 minutes out — deliberately far from both demo and prod global L1
    // defaults, so this test can't pass by accident if the derivation were
    // silently ignored and the global default used instead.
    const estimatedEndTime = new Date(Date.now() + 90 * 60 * 1000);
    const workOrder = await prisma.workOrder.create({
      data: {
        manhole_id: manhole.id,
        contractor_id: contractor.id,
        supervisor_id: supervisor.id,
        scheduled_time: new Date(),
        estimated_end_time: estimatedEndTime,
        status: 'pending',
      },
    });

    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812399001', lat: 19.05, lng: 72.85 },
      { filename: 'timer-with-est.jpg', path: 'timer-with-est.jpg' }
    );

    const permit = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    const detail = await permitService.getPermitByWorkOrder(workOrder.id);

    const expectedDeadline = getEffectiveL1Deadline(permit.entry_time, estimatedEndTime);
    expect(new Date(detail.entry_deadline).getTime()).toBe(expectedDeadline.getTime());
    expect(new Date(detail.entry_deadline).getTime()).not.toBe(
      new Date(permit.entry_time).getTime() + getL1TimerMs()
    );
  });

  test('a work order with no estimated_end_time exposes an entry_deadline at the existing global default', async () => {
    mockDetectPpe();
    const manhole = await makeManhole('NO-EST');
    const workOrder = await prisma.workOrder.create({
      data: {
        manhole_id: manhole.id,
        contractor_id: contractor.id,
        supervisor_id: supervisor.id,
        scheduled_time: new Date(),
        // estimated_end_time intentionally omitted — must not be required.
        status: 'pending',
      },
    });

    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812399002', lat: 19.05, lng: 72.85 },
      { filename: 'timer-no-est.jpg', path: 'timer-no-est.jpg' }
    );

    const permit = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    const detail = await permitService.getPermitByWorkOrder(workOrder.id);

    const expectedDeadline = new Date(new Date(permit.entry_time).getTime() + getL1TimerMs());
    expect(new Date(detail.entry_deadline).getTime()).toBe(expectedDeadline.getTime());
  });
});
