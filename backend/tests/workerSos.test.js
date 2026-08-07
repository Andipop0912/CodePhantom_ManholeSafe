const crypto = require('crypto');
const prisma = require('../src/config/db');
const permitService = require('../src/services/permitService');
const publicService = require('../src/services/publicService');
const ppeDetectionService = require('../src/services/ppeDetectionService');
const { getL1TimerMs } = require('../src/config/timers');

// Scoped cleanup only — never a blanket deleteMany({}), which previously blew
// up on an unrelated FK constraint the first time a test file in this suite
// tried it (see tests/neverEntered.test.js).
describe('worker SOS', () => {
  let contractor;
  let supervisor;
  const createdManholeIds = [];
  const createdWorkOrderIds = [];
  const createdPermitIds = [];

  const mockDetectPpe = () =>
    jest.spyOn(ppeDetectionService, 'detectPpe').mockResolvedValue({
      ppe_verified: false,
      ppe_max_confidence: null,
      ppe_detection_result: null,
      skipped: false,
    });

  beforeAll(async () => {
    const suffix = Date.now();
    contractor = await prisma.contractor.create({ data: { name: `SOS Test Contractor ${suffix}` } });
    supervisor = await prisma.supervisor.create({
      data: {
        name: 'SOS Test Supervisor',
        phone: `+91720000${String(suffix % 10000).padStart(4, '0')}`,
        password: 'hashed-password',
        contractor: { connect: { id: contractor.id } },
      },
    });
  });

  afterAll(async () => {
    await prisma.smsLog.deleteMany({ where: { permit_entry_id: { in: createdPermitIds } } });
    await prisma.permitEntry.deleteMany({ where: { id: { in: createdPermitIds } } });
    await prisma.workOrder.deleteMany({ where: { id: { in: createdWorkOrderIds } } });
    await prisma.manhole.deleteMany({ where: { id: { in: createdManholeIds } } });
    await prisma.supervisor.deleteMany({ where: { id: supervisor.id } });
    await prisma.contractor.deleteMany({ where: { id: contractor.id } });
    await prisma.$disconnect();
  });

  test('tapping the SOS link immediately escalates and sends the L1 supervisor SMS, bypassing the normal timer window entirely', async () => {
    mockDetectPpe();

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-SOS-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward SOS',
        lat: 19.05,
        lng: 72.85,
      },
    });
    createdManholeIds.push(manhole.id);

    const workOrder = await prisma.workOrder.create({
      data: {
        manhole_id: manhole.id,
        contractor_id: contractor.id,
        scheduled_time: new Date(),
        status: 'pending',
      },
    });
    createdWorkOrderIds.push(workOrder.id);

    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812340001', lat: 19.05, lng: 72.85 },
      { filename: 'sos-test.jpg', path: 'sos-test.jpg' }
    );
    createdPermitIds.push(openResult.permit_id);

    const permitBeforeSos = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    expect(permitBeforeSos.status).toBe('in_progress');
    expect(permitBeforeSos.sos_token).toEqual(expect.any(String));
    expect(permitBeforeSos.worker_flagged).toBe(false);

    // Proves the bypass claim directly: the permit has barely existed at
    // all (openPermit just ran), nowhere close to the L1 timer window —
    // if SOS escalation still fires below, it cannot be the timer's doing.
    const msSinceEntry = Date.now() - new Date(permitBeforeSos.entry_time).getTime();
    expect(msSinceEntry).toBeLessThan(getL1TimerMs());

    const smsLogsBefore = await prisma.smsLog.findMany({ where: { permit_entry_id: openResult.permit_id } });
    expect(smsLogsBefore.some((l) => l.message_type === 'escalation_supervisor')).toBe(false);

    const sosResult = await publicService.triggerSos(permitBeforeSos.sos_token);
    expect(sosResult.success).toBe(true);

    const permitAfterSos = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    expect(permitAfterSos.status).toBe('escalated');
    expect(permitAfterSos.worker_flagged).toBe(true);
    expect(permitAfterSos.worker_flagged_at).not.toBeNull();
    expect(permitAfterSos.l1_ack_token).toEqual(expect.any(String)); // sendL1EscalationSms ran, not just the status flip

    const smsLogsAfter = await prisma.smsLog.findMany({ where: { permit_entry_id: openResult.permit_id } });
    expect(smsLogsAfter.filter((l) => l.message_type === 'escalation_supervisor')).toHaveLength(1);

    // A second tap re-flags (updates the timestamp) but does not re-fire the
    // supervisor SMS a second time — matching the "reusable, not single-use,
    // but the notification itself only happens once" contract.
    const firstFlaggedAt = permitAfterSos.worker_flagged_at.getTime();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const secondSosResult = await publicService.triggerSos(permitBeforeSos.sos_token);
    expect(secondSosResult.success).toBe(true);

    const permitAfterSecondTap = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    expect(permitAfterSecondTap.worker_flagged_at.getTime()).toBeGreaterThan(firstFlaggedAt);

    const smsLogsFinal = await prisma.smsLog.findMany({ where: { permit_entry_id: openResult.permit_id } });
    expect(smsLogsFinal.filter((l) => l.message_type === 'escalation_supervisor')).toHaveLength(1); // still exactly one
  });
});
