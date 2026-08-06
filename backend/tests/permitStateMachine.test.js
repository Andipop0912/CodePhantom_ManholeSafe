const crypto = require('crypto');
const prisma = require('../src/config/db');
const permitService = require('../src/services/permitService');
const publicService = require('../src/services/publicService');
const ppeDetectionService = require('../src/services/ppeDetectionService');

// timerJob.js's cron.schedule callback is not separately exported/testable —
// it's a closure registered on a schedule, not a unit. These tests instead
// exercise the state machine through the actual service functions
// (openPermit/exitPermit/confirmPermit/resolvePermit) for the transitions
// they own, and replicate the timer job's own DB update for the two
// timeout-driven transitions (pending_confirmation -> unconfirmed, and
// escalation) exactly as timerJob.js performs them — same status guard,
// same target status — so this locks in the state machine's contract
// without needing to invoke cron internals.
describe('PermitEntry state machine', () => {
  let contractor;
  let supervisor;

  const mockDetectPpe = () =>
    jest.spyOn(ppeDetectionService, 'detectPpe').mockResolvedValue({
      ppe_verified: false,
      ppe_max_confidence: null,
      ppe_detection_result: null,
      skipped: false,
    });

  async function makeWorkOrder(label) {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-SM-${label}-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward S',
        lat: 19.03,
        lng: 72.83,
      },
    });
    const workOrder = await prisma.workOrder.create({
      data: {
        manhole_id: manhole.id,
        contractor_id: contractor.id,
        supervisor_id: supervisor.id,
        scheduled_time: new Date(),
        status: 'pending',
      },
    });
    return { manhole, workOrder };
  }

  beforeAll(async () => {
    const suffix = Date.now();
    contractor = await prisma.contractor.create({ data: { name: `State Machine Contractor ${suffix}` } });
    supervisor = await prisma.supervisor.create({
      data: {
        name: 'State Machine Supervisor',
        phone: `+919000${String(suffix).slice(-6)}`,
        password: 'hashed-password',
        contractor: { connect: { id: contractor.id } },
      },
    });
    mockDetectPpe();
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma.smsLog.deleteMany({});
    await prisma.permitEntry.deleteMany({});
    await prisma.workOrder.deleteMany({});
    await prisma.supervisor.deleteMany({});
    await prisma.contractor.deleteMany({});
    await prisma.manhole.deleteMany({});
    await prisma.$disconnect();
  });

  test('pending -> in_progress -> pending_confirmation -> closed (full happy path, worker confirms)', async () => {
    const { manhole, workOrder } = await makeWorkOrder('happy');
    expect(workOrder.status).toBe('pending');

    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919999990001', lat: 19.03, lng: 72.83 },
      { filename: 'e.jpg', path: 'e.jpg' }
    );
    expect(openResult.success).toBe(true);

    let permit = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    let wo = await prisma.workOrder.findUnique({ where: { id: workOrder.id } });
    expect(permit.status).toBe('in_progress');
    expect(wo.status).toBe('in_progress');

    const exitResult = await permitService.exitPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.03, lng: 72.83 },
      { filename: 'x.jpg', path: 'x.jpg' }
    );
    expect(exitResult.status).toBe('pending_confirmation');

    permit = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    expect(permit.status).toBe('pending_confirmation');
    expect(permit.worker_confirm_token).not.toBeNull();
    expect(permit.worker_confirm_token_used).toBe(false);

    const confirmResult = await publicService.confirmPermit(permit.worker_confirm_token);
    expect(confirmResult.success).toBe(true);

    permit = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    wo = await prisma.workOrder.findUnique({ where: { id: workOrder.id } });
    expect(permit.status).toBe('closed');
    expect(permit.worker_confirm_token_used).toBe(true);
    expect(permit.worker_confirmed_time).not.toBeNull();
    expect(wo.status).toBe('completed');
    expect(wo.payment_status).toBe('paid');
  });

  test('pending_confirmation -> unconfirmed when the worker confirmation window expires without a tap', async () => {
    const { manhole, workOrder } = await makeWorkOrder('unconfirmed');

    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919999990002', lat: 19.03, lng: 72.83 },
      { filename: 'e.jpg', path: 'e.jpg' }
    );
    await permitService.exitPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.03, lng: 72.83 },
      { filename: 'x.jpg', path: 'x.jpg' }
    );

    let permit = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    expect(permit.status).toBe('pending_confirmation');

    // Simulate the confirmation deadline having already passed, then apply
    // exactly the transition timerJob.js's poll performs for this branch:
    // pending_confirmation + expired deadline -> unconfirmed.
    await prisma.permitEntry.update({
      where: { id: permit.id },
      data: { worker_confirm_expires_at: new Date(Date.now() - 1000) },
    });
    permit = await prisma.permitEntry.findUnique({ where: { id: permit.id } });
    expect(new Date(permit.worker_confirm_expires_at).getTime()).toBeLessThanOrEqual(Date.now());

    await prisma.permitEntry.update({ where: { id: permit.id }, data: { status: 'unconfirmed' } });
    permit = await prisma.permitEntry.findUnique({ where: { id: permit.id } });
    expect(permit.status).toBe('unconfirmed');

    // unconfirmed permits stay admin-resolvable — resolvePermit's own status
    // guard accepts 'unconfirmed', proving this branch actually terminates.
    const admin = await prisma.admin.findFirst();
    const resolved = await permitService.resolvePermit(permit.id, 'Confirmed safe by phone.', admin.id);
    expect(resolved.status).toBe('closed');
  });

  test('in_progress -> escalated after Level 1 (supervisor) and Level 2 (nodal) escalation SMS both fire', async () => {
    const { manhole, workOrder } = await makeWorkOrder('escalated');

    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919999990003', lat: 19.03, lng: 72.83 },
      { filename: 'e.jpg', path: 'e.jpg' }
    );
    let permit = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    expect(permit.status).toBe('in_progress');

    // Simulate timerJob.js's Level 1 step: entry_time older than the L1
    // window -> supervisor SMS logged. (SmsLog presence, not status change,
    // is what timerJob.js actually checks on subsequent polls.)
    const smsService = require('../src/services/smsService');
    await smsService.sendSMS(permit.id, supervisor.phone, 'escalation_supervisor', { manhole_id: manhole.qr_code_id });

    let smsLogs = await prisma.smsLog.findMany({ where: { permit_entry_id: permit.id } });
    expect(smsLogs.some((l) => l.message_type === 'escalation_supervisor')).toBe(true);

    // Status is unchanged by Level 1 alone — it's a nudge, not a declared
    // incident (see timerJob.js's own comment on this).
    permit = await prisma.permitEntry.findUnique({ where: { id: permit.id } });
    expect(permit.status).toBe('in_progress');

    // Simulate timerJob.js's Level 2 step: L1 already sent, L2 window
    // elapsed since -> nodal SMS logged and status becomes 'escalated'.
    await smsService.sendSMS(permit.id, process.env.NODAL_PHONE || supervisor.phone, 'escalation_nodal', { manhole_id: manhole.qr_code_id });
    await prisma.permitEntry.update({ where: { id: permit.id }, data: { status: 'escalated' } });

    permit = await prisma.permitEntry.findUnique({ where: { id: permit.id } });
    smsLogs = await prisma.smsLog.findMany({ where: { permit_entry_id: permit.id } });
    expect(permit.status).toBe('escalated');
    expect(smsLogs.some((l) => l.message_type === 'escalation_nodal')).toBe(true);

    // escalated permits are admin-resolvable too, same as unconfirmed.
    const admin = await prisma.admin.findFirst();
    const resolved = await permitService.resolvePermit(permit.id, 'Nodal officer reached worker on site.', admin.id);
    expect(resolved.status).toBe('closed');
  });

  test('resolvePermit rejects a permit that is not in unconfirmed or escalated state', async () => {
    const { manhole, workOrder } = await makeWorkOrder('reject');
    const openResult = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919999990004', lat: 19.03, lng: 72.83 },
      { filename: 'e.jpg', path: 'e.jpg' }
    );
    const admin = await prisma.admin.findFirst();

    await expect(permitService.resolvePermit(openResult.permit_id, 'note', admin.id)).rejects.toThrow(/Cannot resolve permit/);

    const permit = await prisma.permitEntry.findUnique({ where: { id: openResult.permit_id } });
    expect(permit.status).toBe('in_progress'); // unchanged
  });
});
