const request = require('supertest');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
let adminToken;
let testManhole;
let testContractor;
let testSupervisor;
let existingWorkOrder;

beforeAll(async () => {
  const suffix = Date.now();

  // This suite is the only one in the project that authenticates via a real
  // login call — every other fixture here (contractor/supervisor/manhole,
  // below) is self-created in this same beforeAll, but this admin row
  // previously wasn't; it silently depended on dev.db already having a
  // seeded admin. Against an isolated, freshly-migrated test database (see
  // tests/jest.setup.js) there is no admin row until something creates one,
  // so this upserts the exact admin/password123 credentials the login call
  // below expects — same bcrypt+upsert pattern prisma/seed.js uses.
  await prisma.admin.upsert({
    where: { username: 'admin' },
    update: {},
    create: { username: 'admin', password: await bcrypt.hash('password123', 10) },
  });

  const res = await request(app)
    .post('/api/auth/admin/login')
    .send({ username: 'admin', password: 'password123' });

  adminToken = res.body.token;

  testContractor = await prisma.contractor.create({
    data: { name: `WO Contractor ${suffix}` },
  });

  testSupervisor = await prisma.supervisor.create({
    data: {
      name: `WO Supervisor ${suffix}`,
      phone: `+919000${String(suffix).slice(-6)}`,
      password: 'hashed-password',
      contractor: {
        connect: { id: testContractor.id },
      },
    },
  });

  testManhole = await prisma.manhole.create({
    data: {
      qr_code_id: `WO-${suffix}`,
      qr_token: crypto.randomBytes(24).toString('hex'),
      ward: 'Ward Z',
      lat: 19.1,
      lng: 72.9,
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

describe('Work Order APIs', () => {
  it('should create a new work order', async () => {
    const res = await request(app)
      .post('/api/work-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        manhole_id: testManhole.id,
        contractor_id: testContractor.id,
        scheduled_time: new Date().toISOString(),
      });

    if (res.statusCode === 409) {
      expect(res.body.message).toMatch(/active work order already exists/i);
      return;
    }

    expect(res.statusCode).toEqual(201);
    expect(res.body).toHaveProperty('id');
    expect(res.body.status).toEqual('pending');
    // Claim model: nothing is named at creation — the job goes out unclaimed
    // until a supervisor scans it (see permitService.authorizeManholeForWorkOrder).
    expect(res.body.claimed_by_supervisor_id).toBeNull();
    expect(res.body.claimed_at).toBeNull();
    existingWorkOrder = res.body;
  });

  it('should reject a supervisor_id in the create payload — assignment is no longer accepted at creation', async () => {
    const res = await request(app)
      .post('/api/work-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        manhole_id: testManhole.id,
        contractor_id: testContractor.id,
        supervisor_id: testSupervisor.id,
        scheduled_time: new Date().toISOString(),
      });

    // Joi rejects the unrecognized key rather than silently ignoring it —
    // a stale client sending the old shape should get a clear error, not a
    // work order that looks assigned when it silently isn't.
    expect(res.statusCode).toEqual(400);
  });

  it('should prevent duplicate active work orders on the same manhole', async () => {
    const res = await request(app)
      .post('/api/work-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        manhole_id: testManhole.id, // Same manhole
        contractor_id: testContractor.id,
        scheduled_time: new Date().toISOString(),
      });

    expect(res.statusCode).toEqual(409);
    expect(res.body.message).toMatch(/active work order already exists/i);
  });

  it('should get a list of work orders', async () => {
    const res = await request(app)
      .get('/api/work-orders')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toEqual(200);
    expect(Array.isArray(res.body)).toBeTruthy();
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('should get a work order by id', async () => {
    const res = await request(app)
      .get(`/api/work-orders/${existingWorkOrder.id}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toEqual(200);
    expect(res.body.id).toEqual(existingWorkOrder.id);
  });

  it('should update a work order', async () => {
    const res = await request(app)
      .patch(`/api/work-orders/${existingWorkOrder.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'completed' });

    expect(res.statusCode).toEqual(200);
    expect(res.body.status).toEqual('completed');
  });

  it('should allow creating a new work order after previous is completed', async () => {
    const res = await request(app)
      .post('/api/work-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        manhole_id: testManhole.id, // Same manhole, but previous is completed
        contractor_id: testContractor.id,
        scheduled_time: new Date().toISOString(),
      });

    expect(res.statusCode).toEqual(201);
    expect(res.body).toHaveProperty('id');
  });

  it('should delete a work order', async () => {
    const res = await request(app)
      .delete(`/api/work-orders/${existingWorkOrder.id}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toEqual(204);

    const getRes = await request(app)
      .get(`/api/work-orders/${existingWorkOrder.id}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(getRes.statusCode).toEqual(404);
  });
});
