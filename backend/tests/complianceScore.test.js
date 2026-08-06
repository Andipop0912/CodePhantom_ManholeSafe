const crypto = require('crypto');
const prisma = require('../src/config/db');
const { getContractorComplianceScore } = require('../src/services/complianceScoreService');

// Scoped cleanup only — never a blanket deleteMany({}), which previously blew
// up on an unrelated FK constraint (SmsLog -> PermitEntry) the first time a
// test file in this suite tried it (see tests/neverEntered.test.js). Only
// ever remove exactly the rows this suite creates.
describe('contractor compliance score', () => {
  let contractor;
  const createdManholeIds = [];
  const createdWorkOrderIds = [];
  const createdPermitIds = [];

  async function makeManhole(label) {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-SCORE-${label}-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward Compliance Score',
        lat: 19.05,
        lng: 72.85,
      },
    });
    createdManholeIds.push(manhole.id);
    return manhole;
  }

  async function makeWorkOrder(data) {
    const workOrder = await prisma.workOrder.create({ data: { contractor_id: contractor.id, ...data } });
    createdWorkOrderIds.push(workOrder.id);
    return workOrder;
  }

  async function makePermit(workOrderId, data) {
    const permit = await prisma.permitEntry.create({
      data: {
        work_order_id: workOrderId,
        worker_phone: `+9198123${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`,
        ...data,
      },
    });
    createdPermitIds.push(permit.id);
    return permit;
  }

  beforeAll(async () => {
    contractor = await prisma.contractor.create({ data: { name: `Compliance Score Contractor ${Date.now()}` } });
  });

  afterAll(async () => {
    await prisma.smsLog.deleteMany({ where: { permit_entry_id: { in: createdPermitIds } } });
    await prisma.permitEntry.deleteMany({ where: { id: { in: createdPermitIds } } });
    await prisma.workOrder.deleteMany({ where: { id: { in: createdWorkOrderIds } } });
    await prisma.manhole.deleteMany({ where: { id: { in: createdManholeIds } } });
    await prisma.contractor.deleteMany({ where: { id: contractor.id } });
    await prisma.$disconnect();
  });

  test('score = clean / (clean + escalated + unconfirmed + never_entered), each bucket classified correctly', async () => {
    // 1. Clean: closed, no escalation SMS ever sent.
    const cleanManhole = await makeManhole('CLEAN');
    const cleanWorkOrder = await makeWorkOrder({ manhole_id: cleanManhole.id, scheduled_time: new Date(), status: 'completed' });
    await makePermit(cleanWorkOrder.id, { status: 'closed' });

    // 2. Escalated: an L1 SMS was sent, even though the permit was *later*
    // manually closed by an admin — this must still count as escalated, not
    // clean, which is the whole reason the bucket check is smsLogs-based
    // rather than a snapshot of current status.
    const escalatedManhole = await makeManhole('ESCALATED');
    const escalatedWorkOrder = await makeWorkOrder({ manhole_id: escalatedManhole.id, scheduled_time: new Date(), status: 'completed' });
    const escalatedPermit = await makePermit(escalatedWorkOrder.id, { status: 'closed', resolved_at: new Date() });
    await prisma.smsLog.create({
      data: { permit_entry_id: escalatedPermit.id, message_type: 'escalation_supervisor', delivery_status: 'sent' },
    });

    // 3. Unconfirmed: worker never confirmed, never escalated.
    const unconfirmedManhole = await makeManhole('UNCONFIRMED');
    const unconfirmedWorkOrder = await makeWorkOrder({ manhole_id: unconfirmedManhole.id, scheduled_time: new Date(), status: 'in_progress' });
    await makePermit(unconfirmedWorkOrder.id, { status: 'unconfirmed' });

    // 4. Never entered: flagged by the timer job, no permit exists at all.
    const neverEnteredManhole = await makeManhole('NEVER-ENTERED');
    await makeWorkOrder({
      manhole_id: neverEnteredManhole.id,
      scheduled_time: new Date(Date.now() - 3 * 60 * 60 * 1000),
      status: 'pending',
      never_entered: true,
    });

    // Control: still in progress — must be excluded from every bucket, not
    // counted as clean and not counted as anything else either.
    const inProgressManhole = await makeManhole('IN-PROGRESS');
    const inProgressWorkOrder = await makeWorkOrder({ manhole_id: inProgressManhole.id, scheduled_time: new Date(), status: 'in_progress' });
    await makePermit(inProgressWorkOrder.id, { status: 'in_progress' });

    const result = await getContractorComplianceScore(contractor.id);

    expect(result.counts).toEqual({
      clean: 1,
      escalated: 1,
      unconfirmed: 1,
      never_entered: 1,
      total: 4, // the in-progress control is correctly excluded from this sum
    });
    // 1 clean / (1 + 1 + 1 + 1) = 0.25 -> 25
    expect(result.score).toBe(25);
  });
});
