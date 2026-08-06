const crypto = require('crypto');
const prisma = require('../src/config/db');
const permitService = require('../src/services/permitService');
const publicService = require('../src/services/publicService');

// Covers four new safety rules added on top of the existing permit flow:
//  1. A supervisor cannot sign a worker in under the supervisor's own number.
//  2. One worker cannot hold two open permits at once.
//  3. The exit photo (and its PPE check) is optional, not required.
//  4. The worker's own GPS is recorded independently at "I'm safe" time.
describe('permit safety rules', () => {
  let contractor;
  let supervisor;

  const fakeFile = () => ({ filename: `photo-${crypto.randomBytes(4).toString('hex')}.jpg` });

  async function makeWorkOrder(label) {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-SAFE-${label}-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward Safe',
        lat: 19.05,
        lng: 72.85,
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
    contractor = await prisma.contractor.create({ data: { name: `Safety Rules Contractor ${suffix}` } });
    supervisor = await prisma.supervisor.create({
      data: {
        name: 'Safety Rules Supervisor',
        phone: `+91800000${String(suffix % 10000).padStart(4, '0')}`,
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

  test('rejects opening a permit with the worker phone set to the supervisor\'s own number', async () => {
    const { manhole, workOrder } = await makeWorkOrder('SELF');

    // Same number, formatted differently (bare digits) from the supervisor's
    // stored E.164 number — must still be caught by the normalized comparison.
    const bareDigits = supervisor.phone.replace(/\D/g, '').slice(-10);

    await expect(
      permitService.openPermit(
        supervisor.id,
        {
          work_order_id: workOrder.id,
          qr_token: manhole.qr_token,
          worker_phone: bareDigits,
          lat: 19.05,
          lng: 72.85,
        },
        fakeFile()
      )
    ).rejects.toThrow(/own number/);

    const workOrderAfter = await prisma.workOrder.findUnique({ where: { id: workOrder.id } });
    expect(workOrderAfter.status).toBe('pending'); // never flipped to in_progress
  });

  test('rejects a second open permit for a worker who already has one active', async () => {
    const { manhole: manholeA, workOrder: workOrderA } = await makeWorkOrder('DUP-A');
    const { manhole: manholeB, workOrder: workOrderB } = await makeWorkOrder('DUP-B');
    const workerPhone = '+919812300001';

    const first = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrderA.id, qr_token: manholeA.qr_token, worker_phone: workerPhone, lat: 19.05, lng: 72.85 },
      fakeFile()
    );
    expect(first.success).toBe(true);

    // Same worker, differently formatted number, different manhole.
    await expect(
      permitService.openPermit(
        supervisor.id,
        {
          work_order_id: workOrderB.id,
          qr_token: manholeB.qr_token,
          worker_phone: '919812300001',
          lat: 19.05,
          lng: 72.85,
        },
        fakeFile()
      )
    ).rejects.toThrow(/already has an open permit/);

    const workOrderBAfter = await prisma.workOrder.findUnique({ where: { id: workOrderB.id } });
    expect(workOrderBAfter.status).toBe('pending');
  });

  test('allows a worker to open a new permit once their previous one is closed', async () => {
    const { manhole: manholeA, workOrder: workOrderA } = await makeWorkOrder('REOPEN-A');
    const { manhole: manholeB, workOrder: workOrderB } = await makeWorkOrder('REOPEN-B');
    const workerPhone = '+919812300099';

    await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrderA.id, qr_token: manholeA.qr_token, worker_phone: workerPhone, lat: 19.05, lng: 72.85 },
      fakeFile()
    );

    await permitService.exitPermit(
      supervisor.id,
      { work_order_id: workOrderA.id, qr_token: manholeA.qr_token, lat: 19.05, lng: 72.85 },
      null // exit photo omitted — also exercises rule 3 below
    );

    const permitA = await prisma.permitEntry.findUnique({ where: { work_order_id: workOrderA.id } });
    await publicService.confirmPermit(permitA.worker_confirm_token, {});

    const second = await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrderB.id, qr_token: manholeB.qr_token, worker_phone: workerPhone, lat: 19.05, lng: 72.85 },
      fakeFile()
    );
    expect(second.success).toBe(true);
  });

  test('exit succeeds with no photo: exit_photo_path and exit PPE columns stay null, never false', async () => {
    const { manhole, workOrder } = await makeWorkOrder('NOPHOTO');
    await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812300002', lat: 19.05, lng: 72.85 },
      fakeFile()
    );

    const result = await permitService.exitPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.05, lng: 72.85 },
      null
    );

    expect(result.success).toBe(true);
    expect(result.exit_photo_provided).toBe(false);
    expect(result.ppe_verified).toBeNull();

    const permit = await prisma.permitEntry.findUnique({ where: { work_order_id: workOrder.id } });
    expect(permit.exit_photo_path).toBeNull();
    expect(permit.exit_ppe_verified).toBeNull();
    expect(permit.exit_ppe_max_confidence).toBeNull();
    expect(permit.status).toBe('pending_confirmation'); // exit still logged successfully
  });

  test('worker confirmation records the worker\'s own GPS, independent of the exit scan coordinates', async () => {
    const { manhole, workOrder } = await makeWorkOrder('WGPS');
    await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812300003', lat: 19.05, lng: 72.85 },
      fakeFile()
    );
    // Supervisor's exit-scan coordinates — deliberately different from where
    // the worker will "confirm" from below.
    await permitService.exitPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.05, lng: 72.85 },
      fakeFile()
    );

    const permitBeforeConfirm = await prisma.permitEntry.findUnique({ where: { work_order_id: workOrder.id } });

    const workerLat = 19.9;
    const workerLng = 73.9;
    await publicService.confirmPermit(permitBeforeConfirm.worker_confirm_token, { lat: workerLat, lng: workerLng });

    const permitAfter = await prisma.permitEntry.findUnique({ where: { work_order_id: workOrder.id } });
    expect(permitAfter.worker_confirm_lat).toBeCloseTo(workerLat);
    expect(permitAfter.worker_confirm_lng).toBeCloseTo(workerLng);
    expect(permitAfter.worker_confirm_location_missing).toBe(false);
    // Exit scan coordinates (supervisor's device) must stay exactly as recorded
    // at exit time — confirming must not overwrite them.
    expect(permitAfter.exit_lat).toBeCloseTo(19.05);
  });

  test('worker confirmation with no GPS (denied/unavailable) is still accepted and flagged missing', async () => {
    const { manhole, workOrder } = await makeWorkOrder('WGPS-MISSING');
    await permitService.openPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, worker_phone: '+919812300004', lat: 19.05, lng: 72.85 },
      fakeFile()
    );
    await permitService.exitPermit(
      supervisor.id,
      { work_order_id: workOrder.id, qr_token: manhole.qr_token, lat: 19.05, lng: 72.85 },
      fakeFile()
    );
    const permitBeforeConfirm = await prisma.permitEntry.findUnique({ where: { work_order_id: workOrder.id } });

    const confirmResult = await publicService.confirmPermit(permitBeforeConfirm.worker_confirm_token, {});
    expect(confirmResult.success).toBe(true);
    expect(confirmResult.data.location_captured).toBe(false);

    const permitAfter = await prisma.permitEntry.findUnique({ where: { work_order_id: workOrder.id } });
    expect(permitAfter.worker_confirm_lat).toBeNull();
    expect(permitAfter.worker_confirm_lng).toBeNull();
    expect(permitAfter.worker_confirm_location_missing).toBe(true);
    expect(permitAfter.status).toBe('closed'); // confirmation never blocked by missing GPS
  });
});
