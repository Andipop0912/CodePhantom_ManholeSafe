const crypto = require('crypto');
const prisma = require('../src/config/db');
const logger = require('../src/config/logger');
const { detectNeverEntered } = require('../src/jobs/timerJob');

// detectNeverEntered is exported specifically so it can be invoked directly
// (including twice in a row, synchronously) without waiting on node-cron's
// schedule — see the comment on it in timerJob.js.
describe('never-entered detection', () => {
  let contractor;
  // Scoped cleanup, not a blanket deleteMany({}) — this suite never creates a
  // PermitEntry, and a table-wide delete would touch rows other test files
  // (or manual testing against this same dev DB) own, which previously blew
  // up on an unrelated FK constraint (SmsLog -> PermitEntry) the very first
  // time this ran. Only ever remove exactly the rows this suite created.
  const createdWorkOrderIds = [];
  const createdManholeIds = [];

  async function makeManhole(label) {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-NE-${label}-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward Never Entered',
        lat: 19.05,
        lng: 72.85,
      },
    });
    createdManholeIds.push(manhole.id);
    return manhole;
  }

  async function makeWorkOrder(args) {
    const workOrder = await prisma.workOrder.create(args);
    createdWorkOrderIds.push(workOrder.id);
    return workOrder;
  }

  beforeAll(async () => {
    contractor = await prisma.contractor.create({ data: { name: `Never Entered Contractor ${Date.now()}` } });
  });

  afterAll(async () => {
    await prisma.workOrder.deleteMany({ where: { id: { in: createdWorkOrderIds } } });
    await prisma.manhole.deleteMany({ where: { id: { in: createdManholeIds } } });
    await prisma.contractor.deleteMany({ where: { id: contractor.id } });
    await prisma.$disconnect();
  });

  test('flags a past-scheduled, permit-less WorkOrder exactly once across two detection runs, and leaves unrelated work orders alone', async () => {
    // Comfortably past the grace period regardless of DEMO_MODE (45 min prod /
    // 2 min demo) — this must not depend on which mode happens to be active
    // when the suite runs.
    const overdueManhole = await makeManhole('OVERDUE');
    const overdueWorkOrder = await makeWorkOrder({
      data: {
        manhole_id: overdueManhole.id,
        contractor_id: contractor.id,
        scheduled_time: new Date(Date.now() - 2 * 60 * 60 * 1000), // 2h ago
        status: 'pending',
      },
    });

    // Control: scheduled recently — still well inside the grace period, must
    // not be flagged.
    const recentManhole = await makeManhole('RECENT');
    const recentWorkOrder = await makeWorkOrder({
      data: {
        manhole_id: recentManhole.id,
        contractor_id: contractor.id,
        scheduled_time: new Date(),
        status: 'pending',
      },
    });

    // Control: scheduled long ago but already claimed (status advanced past
    // 'pending') — represents a job that *was* entered, must not be flagged
    // even though its scheduled_time is old.
    const claimedManhole = await makeManhole('CLAIMED');
    const claimedWorkOrder = await makeWorkOrder({
      data: {
        manhole_id: claimedManhole.id,
        contractor_id: contractor.id,
        scheduled_time: new Date(Date.now() - 2 * 60 * 60 * 1000),
        status: 'in_progress',
      },
    });

    const logSpy = jest.spyOn(logger, 'info');

    const firstRunFlaggedCount = await detectNeverEntered();
    let overdueAfterFirst = await prisma.workOrder.findUnique({ where: { id: overdueWorkOrder.id } });
    expect(overdueAfterFirst.never_entered).toBe(true);

    const firstRunLogsForThisRow = logSpy.mock.calls.filter(([msg]) => msg.includes(`WorkOrder ${overdueWorkOrder.id} `));
    expect(firstRunLogsForThisRow).toHaveLength(1);
    expect(firstRunFlaggedCount).toBeGreaterThanOrEqual(1);

    // Run again — the detection query filters on never_entered: false, so an
    // already-flagged row can never be re-selected, re-logged, or re-written.
    await detectNeverEntered();
    const overdueAfterSecond = await prisma.workOrder.findUnique({ where: { id: overdueWorkOrder.id } });
    expect(overdueAfterSecond.never_entered).toBe(true);

    const totalLogsForThisRow = logSpy.mock.calls.filter(([msg]) => msg.includes(`WorkOrder ${overdueWorkOrder.id} `));
    expect(totalLogsForThisRow).toHaveLength(1); // still exactly one — set once, not twice

    // Controls stayed untouched throughout.
    const recentAfter = await prisma.workOrder.findUnique({ where: { id: recentWorkOrder.id } });
    expect(recentAfter.never_entered).toBe(false);

    const claimedAfter = await prisma.workOrder.findUnique({ where: { id: claimedWorkOrder.id } });
    expect(claimedAfter.never_entered).toBe(false);

    logSpy.mockRestore();
  });
});
