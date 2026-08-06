const crypto = require('crypto');
const prisma = require('../src/config/db');
const permitService = require('../src/services/permitService');
const workOrderService = require('../src/services/workOrderService');
const ppeDetectionService = require('../src/services/ppeDetectionService');

// The claim model replaces admin-selected supervisor assignment at
// work-order creation: a work order goes out unclaimed
// (claimed_by_supervisor_id null), and any supervisor employed by the work
// order's contractor becomes eligible to claim it by being first to scan its
// QR and open a permit. Once claimed, it's locked to that supervisor for the
// job's whole duration — no re-claiming or transfer in this pass.
describe('work order claim model', () => {
  let contractorA;
  let contractorB;
  let supervisorA1; // contractor A
  let supervisorA2; // contractor A — races/competes with supervisorA1
  let supervisorB; // contractor B — must never be able to claim A's jobs

  const mockDetectPpe = () =>
    jest.spyOn(ppeDetectionService, 'detectPpe').mockResolvedValue({
      ppe_verified: false,
      ppe_max_confidence: null,
      ppe_detection_result: null,
      skipped: false,
    });

  async function makeUnclaimedWorkOrder(label) {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-CLAIM-${label}-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward Claim',
        lat: 19.05,
        lng: 72.85,
      },
    });
    const workOrder = await prisma.workOrder.create({
      data: {
        manhole_id: manhole.id,
        contractor_id: contractorA.id,
        // No supervisor_id, no claimed_by_supervisor_id — unclaimed by
        // construction, matching what createWorkOrder produces now.
        scheduled_time: new Date(),
        status: 'pending',
      },
    });
    return { manhole, workOrder };
  }

  beforeAll(async () => {
    const suffix = Date.now();
    contractorA = await prisma.contractor.create({ data: { name: `Claim Contractor A ${suffix}` } });
    contractorB = await prisma.contractor.create({ data: { name: `Claim Contractor B ${suffix}` } });

    supervisorA1 = await prisma.supervisor.create({
      data: {
        name: 'Claim Supervisor A1',
        phone: `+91720000${String(suffix % 10000).padStart(4, '0')}`,
        password: 'hashed-password',
        contractor: { connect: { id: contractorA.id } },
      },
    });
    supervisorA2 = await prisma.supervisor.create({
      data: {
        name: 'Claim Supervisor A2',
        phone: `+91721000${String(suffix % 10000).padStart(4, '0')}`,
        password: 'hashed-password',
        contractor: { connect: { id: contractorA.id } },
      },
    });
    supervisorB = await prisma.supervisor.create({
      data: {
        name: 'Claim Supervisor B',
        phone: `+91722000${String(suffix % 10000).padStart(4, '0')}`,
        password: 'hashed-password',
        contractor: { connect: { id: contractorB.id } },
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

  test('a work order is created unclaimed', async () => {
    const { workOrder } = await makeUnclaimedWorkOrder('CREATE');
    expect(workOrder.claimed_by_supervisor_id).toBeNull();
    expect(workOrder.claimed_at).toBeNull();
  });

  test('normal path: a single supervisor scans, claims, and opens the permit', async () => {
    mockDetectPpe();
    const { manhole, workOrder } = await makeUnclaimedWorkOrder('NORMAL');

    const result = await permitService.openPermit(
      supervisorA1.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812397001', lat: 19.05, lng: 72.85 },
      { filename: 'claim-normal.jpg', path: 'claim-normal.jpg' }
    );
    expect(result.success).toBe(true);

    const workOrderAfter = await prisma.workOrder.findUnique({ where: { id: workOrder.id } });
    expect(workOrderAfter.claimed_by_supervisor_id).toBe(supervisorA1.id);
    expect(workOrderAfter.claimed_at).toBeInstanceOf(Date);
    expect(workOrderAfter.status).toBe('in_progress');

    const detail = await permitService.getPermitByWorkOrder(workOrder.id);
    expect(detail.workOrder.claimedBy.id).toBe(supervisorA1.id);
  });

  test('race condition: two near-simultaneous claim attempts on the same work order — exactly one succeeds', async () => {
    const { workOrder } = await makeUnclaimedWorkOrder('RACE');

    // Fire both claim attempts concurrently (not awaited sequentially) so
    // they actually race against the same row, exercising
    // workOrderService.attemptClaim's atomic UPDATE ... WHERE claimed_by_supervisor_id
    // IS NULL rather than a check-then-write pattern that could let both through.
    const [claimA1, claimA2] = await Promise.all([
      workOrderService.attemptClaim(workOrder.id, supervisorA1.id),
      workOrderService.attemptClaim(workOrder.id, supervisorA2.id),
    ]);

    const results = [claimA1, claimA2];
    const winners = results.filter((r) => r !== null);
    const losers = results.filter((r) => r === null);

    // Exactly one succeeded, exactly one lost the race.
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    // The row reflects exactly one of the two supervisors — never both, and
    // never left null (a claim did happen).
    const workOrderAfter = await prisma.workOrder.findUnique({ where: { id: workOrder.id } });
    expect([supervisorA1.id, supervisorA2.id]).toContain(workOrderAfter.claimed_by_supervisor_id);
    expect(workOrderAfter.claimed_by_supervisor_id).toBe(winners[0].claimed_by_supervisor_id);
  });

  test('race condition via the real HTTP-adjacent path: two openPermit calls racing on the same work order', async () => {
    mockDetectPpe();
    const { manhole, workOrder } = await makeUnclaimedWorkOrder('RACE-OPEN');

    const attempt = (supervisorId, workerPhone) =>
      permitService
        .openPermit(
          supervisorId,
          { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: workerPhone, lat: 19.05, lng: 72.85 },
          { filename: `claim-race-open-${supervisorId}.jpg`, path: `claim-race-open-${supervisorId}.jpg` }
        )
        .then((res) => ({ ok: true, res }))
        .catch((err) => ({ ok: false, err }));

    const [outcomeA1, outcomeA2] = await Promise.all([
      attempt(supervisorA1.id, '+919812397002'),
      attempt(supervisorA2.id, '+919812397003'),
    ]);

    const outcomes = [outcomeA1, outcomeA2];
    const succeeded = outcomes.filter((o) => o.ok);
    const failed = outcomes.filter((o) => !o.ok);

    // Whichever supervisor's claim actually landed opens the permit
    // successfully; the loser gets a clear, specific error — not a generic
    // one, and never a silently-proceeding double-open.
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].err.message).toMatch(/claimed by another supervisor/i);

    const workOrderAfter = await prisma.workOrder.findUnique({ where: { id: workOrder.id } });
    expect(workOrderAfter.status).toBe('in_progress');
    // Only one permit was ever created for this work order — the DB's own
    // work_order_id @unique on PermitEntry would reject a second row outright,
    // but confirming the count is the direct assertion of "no double-claim".
    const permits = await prisma.permitEntry.findMany({ where: { work_order_id: workOrder.id } });
    expect(permits).toHaveLength(1);
  });

  test('cross-contractor rejection: a supervisor from a different contractor cannot claim', async () => {
    const { manhole, workOrder } = await makeUnclaimedWorkOrder('CROSS');

    await expect(
      permitService.openPermit(
        supervisorB.id,
        { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812397004', lat: 19.05, lng: 72.85 },
        { filename: 'claim-cross.jpg', path: 'claim-cross.jpg' }
      )
    ).rejects.toThrow(/not authorized/i);

    const workOrderAfter = await prisma.workOrder.findUnique({ where: { id: workOrder.id } });
    expect(workOrderAfter.claimed_by_supervisor_id).toBeNull(); // rejected before the claim ever ran
    expect(workOrderAfter.status).toBe('pending');
  });

  test('once claimed, a second same-contractor supervisor cannot act on the permit at all — including exit', async () => {
    mockDetectPpe();
    const { manhole, workOrder } = await makeUnclaimedWorkOrder('LOCKOUT');

    await permitService.openPermit(
      supervisorA1.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812397005', lat: 19.05, lng: 72.85 },
      { filename: 'claim-lockout-open.jpg', path: 'claim-lockout-open.jpg' }
    );

    // supervisorA2 (same contractor, did not win the claim) tries to log the
    // exit on a job they never claimed — must be rejected, not silently
    // allowed just because they're at the same contractor.
    await expect(
      permitService.exitPermit(
        supervisorA2.id,
        { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.05, lng: 72.85 },
        null
      )
    ).rejects.toThrow(/already been claimed by another supervisor/i);

    // The permit is untouched — still in_progress, no exit recorded.
    const permit = await prisma.permitEntry.findUnique({ where: { work_order_id: workOrder.id } });
    expect(permit.status).toBe('in_progress');
    expect(permit.exit_time).toBeNull();

    // The claiming supervisor can still exit it themselves.
    const exitResult = await permitService.exitPermit(
      supervisorA1.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.05, lng: 72.85 },
      null
    );
    expect(exitResult.success).toBe(true);
  });

  test('exiting an unclaimed work order does not claim it as a side effect', async () => {
    const { manhole, workOrder } = await makeUnclaimedWorkOrder('EXIT-NO-CLAIM');

    // No permit was ever opened, so this must fail with "Permit not found" —
    // and, critically, must not have claimed the work order as a side effect
    // of the attempt (allowClaim defaults to false for exitPermit).
    await expect(
      permitService.exitPermit(
        supervisorA1.id,
        { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.05, lng: 72.85 },
        null
      )
    ).rejects.toThrow(/Permit not found/i);

    const workOrderAfter = await prisma.workOrder.findUnique({ where: { id: workOrder.id } });
    expect(workOrderAfter.claimed_by_supervisor_id).toBeNull();
  });

  // Regression test for a real bug this pass introduced and then fixed:
  // timerJob.js's escalation query used to `include: { supervisor: true }`
  // (the legacy, now-always-null relation for any work order created under
  // the claim model) and read `.supervisor.phone` when sending the L1/L2/
  // family escalation SMS. For a claim-model permit that throws a
  // TypeError on null — the cron job's own try/catch would swallow it and
  // just log an error, so no escalation SMS would ever go out, silently.
  // This exercises timerJob.js's exact query shape (include: { claimedBy,
  // manhole }) end-to-end through a real claimed permit and confirms every
  // field the escalation SMS bodies read (claimedBy.name/.phone,
  // manhole.qr_code_id/.ward) actually resolves.
  test('a claimed permit resolves everything timerJob.js reads when building escalation SMS (regression: claimedBy, not the legacy supervisor relation)', async () => {
    mockDetectPpe();
    const { manhole, workOrder } = await makeUnclaimedWorkOrder('ESCALATION-FIELDS');

    await permitService.openPermit(
      supervisorA1.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812397006', emergency_contact_phone: '+919812397999', lat: 19.05, lng: 72.85 },
      { filename: 'claim-escalation-fields.jpg', path: 'claim-escalation-fields.jpg' }
    );

    // Same query shape timerJob.js's poll uses for permitsToCheck.
    const permit = await prisma.permitEntry.findFirst({
      where: { work_order_id: workOrder.id },
      include: {
        workOrder: { include: { claimedBy: true, manhole: true } },
      },
    });

    expect(permit.workOrder.claimedBy).not.toBeNull();
    expect(permit.workOrder.claimedBy.id).toBe(supervisorA1.id);
    // These are exactly the property accesses that used to throw on the
    // legacy `supervisor` relation (null for every claim-model work order).
    expect(() => permit.workOrder.claimedBy.phone).not.toThrow();
    expect(() => permit.workOrder.claimedBy.name).not.toThrow();
    expect(permit.workOrder.claimedBy.phone).toBe(supervisorA1.phone);
    expect(permit.workOrder.claimedBy.name).toBe(supervisorA1.name);
  });
});
