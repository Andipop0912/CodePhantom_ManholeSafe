const crypto = require('crypto');
const prisma = require('../src/config/db');
const permitService = require('../src/services/permitService');

// resolvePermit accepts adminId but historically dropped it on the floor —
// the note was persisted, the acting admin was not. This locks in that the
// audit trail (who + when, alongside the existing note) actually survives a
// write and reads back through the same path the admin ledger UI uses.
describe('resolvePermit: admin audit trail', () => {
  let contractor;
  let supervisor;
  let manhole;
  let workOrder;
  let admin;

  beforeAll(async () => {
    const suffix = Date.now();

    admin = await prisma.admin.findFirst();
    if (!admin) {
      admin = await prisma.admin.create({
        data: { username: `resolve-audit-admin-${suffix}`, password: 'hashed-password' },
      });
    }

    contractor = await prisma.contractor.create({
      data: { name: `Resolve Audit Contractor ${suffix}` },
    });

    supervisor = await prisma.supervisor.create({
      data: {
        name: 'Resolve Audit Supervisor',
        phone: `+919000${String(suffix).slice(-6)}`,
        password: 'hashed-password',
        contractor: { connect: { id: contractor.id } },
      },
    });

    manhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-RESOLVE-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward R',
        lat: 19.02,
        lng: 72.82,
      },
    });

    workOrder = await prisma.workOrder.create({
      data: {
        manhole_id: manhole.id,
        contractor_id: contractor.id,
        supervisor_id: supervisor.id,
        scheduled_time: new Date(),
        status: 'in_progress',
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

  test('resolving a stuck permit persists resolved_by_admin_id and resolved_at, readable via the relation', async () => {
    const permit = await prisma.permitEntry.create({
      data: {
        work_order_id: workOrder.id,
        worker_phone: '+919999999903',
        status: 'escalated',
      },
    });

    const before = Date.now();
    const result = await permitService.resolvePermit(permit.id, 'Worker reached by phone, confirmed safe.', admin.id);
    const after = Date.now();

    expect(result.success).toBe(true);
    expect(result.status).toBe('closed');

    const raw = await prisma.permitEntry.findUnique({ where: { id: permit.id } });
    expect(raw.resolved_by_admin_id).toBe(admin.id);
    expect(raw.resolved_at).not.toBeNull();
    expect(new Date(raw.resolved_at).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(raw.resolved_at).getTime()).toBeLessThanOrEqual(after);

    // Same shape the admin ledger detail view actually reads.
    const readBack = await permitService.getPermitByWorkOrder(workOrder.id);
    expect(readBack.resolved_at).not.toBeNull();
    expect(readBack.resolved_by_admin).toEqual({ id: admin.id, username: admin.username });
    expect(readBack.admin_resolution_note).toBe('Worker reached by phone, confirmed safe.');
  });

  test('a permit resolved via one admin does not report resolved_by_admin for a permit that was never resolved', async () => {
    const untouchedManhole = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-RESOLVE-UNTOUCHED-${Date.now()}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward R',
        lat: 19.02,
        lng: 72.82,
      },
    });
    const untouchedWo = await prisma.workOrder.create({
      data: {
        manhole_id: untouchedManhole.id,
        contractor_id: contractor.id,
        supervisor_id: supervisor.id,
        scheduled_time: new Date(),
        status: 'in_progress',
      },
    });
    await prisma.permitEntry.create({
      data: { work_order_id: untouchedWo.id, worker_phone: '+919999999904', status: 'in_progress' },
    });

    const readBack = await permitService.getPermitByWorkOrder(untouchedWo.id);
    expect(readBack.resolved_by_admin).toBeNull();
    expect(readBack.resolved_at).toBeNull();
  });
});
