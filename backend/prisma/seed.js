const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const pdfExportService = require('../src/services/pdfExportService');

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding database with admin, contractor, ward, manhole, and supervisor data...');

  const passwordHash = await bcrypt.hash('password123', 10);

  await prisma.admin.upsert({
    where: { username: 'admin' },
    update: {},
    create: {
      username: 'admin',
      password: passwordHash,
    },
  });

  // Single city, scoped to Mumbai for now — every Manhole/Ward row below
  // hangs off this one City id. Upserted on the unique `code`, not created
  // blindly: the migration that added this table already inserted this
  // exact row (Manhole.city_id needed a real row to default against at
  // migration time — see that migration's comment), so this is normally an
  // update-in-place, not a create.
  const mumbai = await prisma.city.upsert({
    where: { code: 'MMC' },
    update: { name: 'Mumbai' },
    create: { name: 'Mumbai', code: 'MMC' },
  });

  const contractorSeed = [
    {
      username: 'contractor_alpha',
      name: 'Alpha Construction Ltd',
      sub_contractor_name: 'Beta Services',
    },
    {
      username: 'contractor_omega',
      name: 'Omega Infrastructure',
      sub_contractor_name: 'Northline Contracting',
    },
    {
      username: 'contractor_metro',
      name: 'Metro Safety Works',
      sub_contractor_name: 'Urban Utilities Group',
    },
    {
      username: 'contractor_nova',
      name: 'Nova Public Works',
      sub_contractor_name: 'Civic Link Partners',
    },
  ];

  const contractors = {};
  for (const contractor of contractorSeed) {
    const record = await prisma.contractor.upsert({
      where: { username: contractor.username },
      update: {
        name: contractor.name,
        sub_contractor_name: contractor.sub_contractor_name,
        password: passwordHash,
      },
      create: {
        username: contractor.username,
        password: passwordHash,
        name: contractor.name,
        sub_contractor_name: contractor.sub_contractor_name,
      },
    });
    contractors[contractor.username] = record;
  }

  // John Doe is the supervisor this project's test/demo flows actually log
  // in as and open permits under — his phone is the one Fast2SMS-verified
  // recipient number, so escalation SMS (which goes to the supervisor's own
  // phone) lands somewhere real during testing. The other seeded supervisors
  // keep distinct placeholder numbers: Supervisor.phone is @unique in the
  // schema and doubles as the login identifier, so they can't all share one
  // number without breaking phone-based login.
  const TEST_VERIFIED_PHONE = '+919321814739';
  const supervisors = [
    { name: 'John Doe', phone: TEST_VERIFIED_PHONE, contractorUsername: 'contractor_alpha' },
    { name: 'Jane Smith', phone: '+919876543211', contractorUsername: 'contractor_omega' },
    { name: 'Rahul Mehta', phone: '+919876543212', contractorUsername: 'contractor_metro' },
    { name: 'Aditi Patil', phone: '+919876543213', contractorUsername: 'contractor_alpha' },
    { name: 'Vikram Shah', phone: '+919876543214', contractorUsername: 'contractor_omega' },
    { name: 'Nilesh Rao', phone: '+919876543215', contractorUsername: 'contractor_nova' },
  ];

  for (const sup of supervisors) {
    // Looked up by name first, not upserted by phone: phone is the field
    // most likely to change between seed runs (e.g. pointing a supervisor
    // at a verified test number), and upserting on a value that's about to
    // change creates a duplicate row instead of updating the existing one —
    // the old phone stops matching, so Prisma can't find the row to update.
    const existing = await prisma.supervisor.findFirst({ where: { name: sup.name } });
    if (existing) {
      await prisma.supervisor.update({
        where: { id: existing.id },
        data: {
          phone: sup.phone,
          password: passwordHash,
          contractor_id: contractors[sup.contractorUsername].id,
          is_active: true,
        },
      });
    } else {
      await prisma.supervisor.create({
        data: {
          name: sup.name,
          phone: sup.phone,
          password: passwordHash,
          contractor_id: contractors[sup.contractorUsername].id,
          is_active: true,
        },
      });
    }
  }

  // Ward rows are new (see Ward's schema comment — this table didn't exist
  // before) and, for now, purely a reference list of "these wards belong to
  // Mumbai" — Manhole.ward stays the free-text label it always was, not a
  // relation to these rows. wardNames is kept as the loop source so the
  // final console.log below (and everything that read wardNames before)
  // still lines up with what actually got seeded.
  const wardNames = ['Ward A', 'Ward B', 'Ward C', 'Ward D', 'Ward E', 'Ward F'];
  for (const name of wardNames) {
    await prisma.ward.upsert({
      where: { city_id_name: { city_id: mumbai.id, name } },
      update: {},
      create: { name, city_id: mumbai.id },
    });
  }

  const manholes = [
    { qr_code_id: 'MH-7782', ward: 'Ward A', lat: 19.076, lng: 72.8777 },
    { qr_code_id: 'MH-9921', ward: 'Ward B', lat: 19.08, lng: 72.88 },
    { qr_code_id: 'MH-1102', ward: 'Ward A', lat: 19.0712, lng: 72.8728 },
    { qr_code_id: 'MH-1103', ward: 'Ward A', lat: 19.0738, lng: 72.8759 },
    { qr_code_id: 'MH-1104', ward: 'Ward C', lat: 19.0782, lng: 72.8794 },
    { qr_code_id: 'MH-1105', ward: 'Ward B', lat: 19.0821, lng: 72.8852 },
    { qr_code_id: 'MH-1106', ward: 'Ward D', lat: 19.0842, lng: 72.8885 },
    { qr_code_id: 'MH-1107', ward: 'Ward E', lat: 19.0868, lng: 72.8921 },
    { qr_code_id: 'MH-1108', ward: 'Ward C', lat: 19.0905, lng: 72.8963 },
    { qr_code_id: 'MH-1109', ward: 'Ward F', lat: 19.0937, lng: 72.8998 },
    { qr_code_id: 'MH-1110', ward: 'Ward D', lat: 19.0959, lng: 72.9016 },
    { qr_code_id: 'MH-1111', ward: 'Ward E', lat: 19.0983, lng: 72.9048 },
    { qr_code_id: 'MH-1112', ward: 'Ward F', lat: 19.1011, lng: 72.9072 },
    { qr_code_id: 'MH-2211', ward: 'Ward A', lat: 19.0688, lng: 72.8705 },
    { qr_code_id: 'MH-3019', ward: 'Ward B', lat: 19.0854, lng: 72.8829 },
    { qr_code_id: 'MH-4055', ward: 'Ward C', lat: 19.0917, lng: 72.8966 },
    { qr_code_id: 'MH-5090', ward: 'Ward D', lat: 19.1002, lng: 72.9034 },
  ];

  const manholeRecords = {};
  for (const mh of manholes) {
    // qr_token is the unguessable value actually encoded in the printed QR
    // (qr_code_id stays the human-readable label). Only set on create, never
    // on update, so re-running the seed can't invalidate tokens already
    // printed onto physical tags.
    const record = await prisma.manhole.upsert({
      where: { qr_code_id: mh.qr_code_id },
      update: { ward: mh.ward, lat: mh.lat, lng: mh.lng, city_id: mumbai.id },
      create: {
        qr_code_id: mh.qr_code_id,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: mh.ward,
        city_id: mumbai.id,
        lat: mh.lat,
        lng: mh.lng,
      },
    });
    manholeRecords[mh.qr_code_id] = record;
  }

  const contractorIds = Object.values(contractors).map((contractor) => contractor.id);
  const allSupervisorRows = await prisma.supervisor.findMany({
    orderBy: { id: 'asc' },
  });

  const workOrders = [
    {
      manholeQr: 'MH-1102',
      contractorUsername: 'contractor_alpha',
      supervisorPhone: TEST_VERIFIED_PHONE,
      status: 'pending',
      payment_status: 'pending',
    },
    {
      manholeQr: 'MH-1105',
      contractorUsername: 'contractor_omega',
      supervisorPhone: '+919876543211',
      status: 'in_progress',
      payment_status: 'pending',
    },
    {
      manholeQr: 'MH-1108',
      contractorUsername: 'contractor_metro',
      supervisorPhone: '+919876543212',
      status: 'completed',
      payment_status: 'paid',
    },
    {
      manholeQr: 'MH-1111',
      contractorUsername: 'contractor_nova',
      supervisorPhone: '+919876543215',
      status: 'pending',
      payment_status: 'pending',
    },
  ];

  for (const job of workOrders) {
    const supervisor = allSupervisorRows.find((row) => row.phone === job.supervisorPhone);
    const contractor = contractors[job.contractorUsername];
    if (!supervisor || !contractor || !manholeRecords[job.manholeQr]) continue;

    // Claim model: a 'pending' seeded job is left genuinely unclaimed (that's
    // the real starting state — useful in a demo to show "available to
    // claim"). But 'in_progress'/'completed' jobs are, by the app's own
    // invariant, only reachable by having been claimed first (claiming
    // happens atomically with opening the permit — see
    // permitService.authorizeManholeForWorkOrder) — so seeding them as
    // unclaimed would show an inconsistent "in progress, but unclaimed" state
    // in the demo UI. supervisor_id is still set too, purely for the legacy
    // column's historical-value backfill — nothing reads it anymore.
    const isClaimed = job.status !== 'pending';

    await prisma.workOrder.upsert({
      where: {
        id: ((await prisma.workOrder.findFirst({
          where: { manhole_id: manholeRecords[job.manholeQr].id, contractor_id: contractor.id, supervisor_id: supervisor.id },
          select: { id: true },
        })) || { id: -1 }).id,
      },
      update: {
        status: job.status,
        payment_status: job.payment_status,
        scheduled_time: new Date(Date.now() - 3600000),
        estimated_end_time: new Date(Date.now() + 3600000),
        claimed_by_supervisor_id: isClaimed ? supervisor.id : null,
        claimed_at: isClaimed ? new Date(Date.now() - 3000000) : null,
      },
      create: {
        manhole_id: manholeRecords[job.manholeQr].id,
        contractor_id: contractor.id,
        supervisor_id: supervisor.id,
        claimed_by_supervisor_id: isClaimed ? supervisor.id : null,
        claimed_at: isClaimed ? new Date(Date.now() - 3000000) : null,
        scheduled_time: new Date(Date.now() - 3600000),
        estimated_end_time: new Date(Date.now() + 3600000),
        status: job.status,
        payment_status: job.payment_status,
      },
    });
  }

  // ==========================================================================
  // Demo scenario data — PermitEntry / SmsLog / Digital Evidence Package
  //
  // Everything above this point is the original seed (checked against every
  // prisma/seed.*, seed.*, demo.*, fixtures, *.sql, and git history match in
  // the project — this is the only one that has ever existed). It has only
  // ever seeded reference/master data plus 4 skeletal work orders — no
  // PermitEntry ever came from a seed script; those are normally created by
  // a supervisor actually scanning/opening/exiting a permit through the real
  // app. Since no prior dataset for that layer exists anywhere to restore,
  // this block creates one (per the task's explicit fallback instruction),
  // reusing only the manholes/supervisors/contractors already seeded above —
  // not randomly generated.
  //
  // Every row below is written directly via Prisma (the same pattern the
  // WorkOrder loop above already uses), never through smsService.sendSMS or
  // the live escalation cron — seeding this data can never send a real SMS,
  // regardless of which SMS_PROVIDER is configured. The L1/L2 scenarios
  // write their PermitEntry together with the SmsLog row(s) that make them
  // idempotent to the timer job's own checks inside one $transaction, so a
  // live cron tick running concurrently with this script can never observe
  // a half-written permit and re-send/re-escalate it for real.
  // ==========================================================================

  const supervisorByName = (name) => allSupervisorRows.find((s) => s.name === name);

  // Mirrors the original workOrders loop's own find-then-update-or-create
  // pattern for scenarios not covered by it. estimatedEndOffsetMs of `null`
  // leaves WorkOrder.estimated_end_time unset, which matters specifically for
  // the L1/L2 scenarios below: with no estimate, getEffectiveL1Deadline falls
  // back to the simple global "entry_time + L1 timer" formula, so an
  // already-old entry_time reliably reads as already-overdue regardless of
  // when this script last ran. Every other scenario gets a generous future
  // estimate (same reasoning the original 4 work orders already use their
  // own +1h refresh-on-every-run for) so it stays stably "not escalated" for
  // as long as a demo session runs.
  async function upsertScenarioWorkOrder({
    manholeQr,
    contractorUsername,
    supervisorName,
    status,
    claimed,
    scheduledOffsetMs = -3600000,
    estimatedEndOffsetMs = 7200000,
    neverEntered = false,
  }) {
    const manhole = manholeRecords[manholeQr];
    const contractor = contractors[contractorUsername];
    const supervisor = supervisorByName(supervisorName);
    if (!manhole || !contractor || !supervisor) return null;

    const existing = await prisma.workOrder.findFirst({
      where: { manhole_id: manhole.id, contractor_id: contractor.id, supervisor_id: supervisor.id },
    });

    const data = {
      manhole_id: manhole.id,
      contractor_id: contractor.id,
      supervisor_id: supervisor.id,
      claimed_by_supervisor_id: claimed ? supervisor.id : null,
      claimed_at: claimed ? new Date(Date.now() - 2000000) : null,
      scheduled_time: new Date(Date.now() + scheduledOffsetMs),
      estimated_end_time: estimatedEndOffsetMs != null ? new Date(Date.now() + estimatedEndOffsetMs) : null,
      status,
      never_entered: neverEntered,
    };

    return existing
      ? prisma.workOrder.update({ where: { id: existing.id }, data })
      : prisma.workOrder.create({ data });
  }

  // Writes an SmsLog row only if one of that type doesn't already exist for
  // this permit — plain create() would duplicate it on every re-run of this
  // script, unlike everywhere else here which upserts.
  async function ensureSmsLog(tx, permit_entry_id, message_type, delivery_status, sent_at) {
    const existingLog = await tx.smsLog.findFirst({ where: { permit_entry_id, message_type } });
    if (existingLog) return existingLog;
    return tx.smsLog.create({ data: { permit_entry_id, message_type, delivery_status, sent_at } });
  }

  // --- A. Claimed, not yet opened (no PermitEntry) ---
  await upsertScenarioWorkOrder({
    manholeQr: 'MH-1103',
    contractorUsername: 'contractor_alpha',
    supervisorName: 'Aditi Patil',
    status: 'pending',
    claimed: true,
  });

  // --- B. Active permit, completing the original MH-1105 in_progress work
  // order with the PermitEntry it never had ---
  const activeWo = await upsertScenarioWorkOrder({
    manholeQr: 'MH-1105',
    contractorUsername: 'contractor_omega',
    supervisorName: 'Jane Smith',
    status: 'in_progress',
    claimed: true,
  });
  if (activeWo) {
    await prisma.permitEntry.upsert({
      where: { work_order_id: activeWo.id },
      update: { entry_time: new Date(Date.now() - 15 * 60 * 1000), status: 'in_progress' },
      create: {
        work_order_id: activeWo.id,
        worker_phone: '+919812345601',
        emergency_contact_phone: '+919812345602',
        entry_time: new Date(Date.now() - 15 * 60 * 1000),
        entry_lat: 19.0821,
        entry_lng: 72.8852,
        status: 'in_progress',
        ppe_verified: true,
        ppe_max_confidence: 0.74,
      },
    });
  }

  // --- C. Closed permit, completing the original MH-1108 completed work
  // order with the PermitEntry it never had ---
  const closedWo = await upsertScenarioWorkOrder({
    manholeQr: 'MH-1108',
    contractorUsername: 'contractor_metro',
    supervisorName: 'Rahul Mehta',
    status: 'completed',
    claimed: true,
  });
  if (closedWo) {
    const closedEntry = new Date(Date.now() - 3 * 3600000);
    const closedExit = new Date(Date.now() - 2 * 3600000);
    const closedConfirm = new Date(Date.now() - 2 * 3600000 + 5 * 60000);
    await prisma.permitEntry.upsert({
      where: { work_order_id: closedWo.id },
      update: {},
      create: {
        work_order_id: closedWo.id,
        worker_phone: '+919812345603',
        emergency_contact_phone: '+919812345604',
        entry_time: closedEntry,
        exit_time: closedExit,
        worker_confirmed_time: closedConfirm,
        entry_lat: 19.0905,
        entry_lng: 72.8963,
        exit_lat: 19.0905,
        exit_lng: 72.8963,
        status: 'closed',
        ppe_verified: true,
        ppe_max_confidence: 0.91,
        exit_ppe_verified: true,
        exit_ppe_max_confidence: 0.88,
      },
    });
  }

  // --- D. L1 escalation only (not yet L2) ---
  const l1Wo = await upsertScenarioWorkOrder({
    manholeQr: 'MH-1104',
    contractorUsername: 'contractor_metro',
    supervisorName: 'Rahul Mehta',
    status: 'in_progress',
    claimed: true,
    estimatedEndOffsetMs: null, // global L1 fallback timer, not a per-job estimate
  });
  if (l1Wo) {
    await prisma.$transaction(async (tx) => {
      const permit = await tx.permitEntry.upsert({
        where: { work_order_id: l1Wo.id },
        update: { entry_time: new Date(Date.now() - 10 * 60 * 1000), status: 'in_progress' },
        create: {
          work_order_id: l1Wo.id,
          worker_phone: '+919812345605',
          emergency_contact_phone: '+919812345606',
          entry_time: new Date(Date.now() - 10 * 60 * 1000),
          entry_lat: 19.0782,
          entry_lng: 72.8794,
          status: 'in_progress',
          ppe_verified: false,
        },
      });
      // sent_at kept recent (not backdated to entry_time) so the timer job's
      // own L2 gate — which measures elapsed time from *this* row's sent_at,
      // not from entry_time — doesn't read as already-overdue for L2 too.
      await ensureSmsLog(tx, permit.id, 'escalation_supervisor', 'delivered', new Date());
    });
  }

  // --- E. L2 escalation + Digital Evidence Package ---
  const l2Wo = await upsertScenarioWorkOrder({
    manholeQr: 'MH-1106',
    contractorUsername: 'contractor_nova',
    supervisorName: 'Nilesh Rao',
    status: 'in_progress',
    claimed: true,
    estimatedEndOffsetMs: null,
  });
  if (l2Wo) {
    const l2NodalTime = new Date(Date.now() - 2 * 60 * 1000);
    const l2Permit = await prisma.$transaction(async (tx) => {
      const permit = await tx.permitEntry.upsert({
        where: { work_order_id: l2Wo.id },
        update: { entry_time: new Date(Date.now() - 15 * 60 * 1000), status: 'escalated' },
        create: {
          work_order_id: l2Wo.id,
          worker_phone: '+919812345607',
          emergency_contact_phone: '+919812345608',
          entry_time: new Date(Date.now() - 15 * 60 * 1000),
          entry_lat: 19.0842,
          entry_lng: 72.8885,
          status: 'escalated',
          ppe_verified: false,
          l1_ack_token: crypto.randomBytes(32).toString('hex'),
          l2_ack_token: crypto.randomBytes(32).toString('hex'),
        },
      });
      await ensureSmsLog(tx, permit.id, 'escalation_supervisor', 'delivered', new Date(Date.now() - 8 * 60 * 1000));
      await ensureSmsLog(tx, permit.id, 'escalation_nodal', 'delivered', l2NodalTime);
      await ensureSmsLog(tx, permit.id, 'escalation_family', 'delivered', l2NodalTime);
      return permit;
    });

    // Idempotent by construction (see pdfExportService.generateEvidencePackage)
    // — re-running this script never regenerates or overwrites the PDF once
    // it exists.
    try {
      await pdfExportService.generateEvidencePackage(l2Permit.id, { escalationTime: l2NodalTime });
    } catch (evidenceError) {
      console.error('Evidence package generation failed for demo L2 scenario:', evidenceError.message);
    }
  }

  // --- F. GPS mismatch example ---
  const gpsWo = await upsertScenarioWorkOrder({
    manholeQr: 'MH-1107',
    contractorUsername: 'contractor_metro',
    supervisorName: 'Rahul Mehta',
    status: 'in_progress',
    claimed: true,
  });
  if (gpsWo) {
    // ~2.2km north of the manhole's registered coordinates — comfortably
    // past LOCATION_THRESHOLD_METERS (default 40m).
    await prisma.permitEntry.upsert({
      where: { work_order_id: gpsWo.id },
      update: { entry_time: new Date(Date.now() - 5 * 60 * 1000) },
      create: {
        work_order_id: gpsWo.id,
        worker_phone: '+919812345609',
        entry_time: new Date(Date.now() - 5 * 60 * 1000),
        entry_lat: 19.1068,
        entry_lng: 72.8921,
        entry_location_mismatch: true,
        status: 'in_progress',
        ppe_verified: true,
        ppe_max_confidence: 0.68,
      },
    });
  }

  // --- G. PPE verified example (with a real photo) ---
  const ppeWo = await upsertScenarioWorkOrder({
    manholeQr: 'MH-1109',
    contractorUsername: 'contractor_nova',
    supervisorName: 'Nilesh Rao',
    status: 'in_progress',
    claimed: true,
  });
  if (ppeWo) {
    await prisma.permitEntry.upsert({
      where: { work_order_id: ppeWo.id },
      update: { entry_time: new Date(Date.now() - 6 * 60 * 1000) },
      create: {
        work_order_id: ppeWo.id,
        worker_phone: '+919812345610',
        entry_time: new Date(Date.now() - 6 * 60 * 1000),
        entry_lat: 19.0937,
        entry_lng: 72.8998,
        // Reuses an existing real uploaded photo already on disk in
        // backend/uploads (not copied in from elsewhere in the repo) rather
        // than inventing a new asset.
        entry_photo_path: '/uploads/047225a3-c3cd-4680-9afc-127c74de5961.jpg',
        status: 'in_progress',
        ppe_verified: true,
        ppe_max_confidence: 0.87,
        ppe_detection_result: JSON.stringify({
          predictions: [
            { class: 'hard hat', confidence: 0.87 },
            { class: 'vest', confidence: 0.81 },
          ],
        }),
      },
    });
  }

  // --- H. Awaiting confirmation example ---
  const awaitingWo = await upsertScenarioWorkOrder({
    manholeQr: 'MH-1110',
    contractorUsername: 'contractor_alpha',
    supervisorName: 'John Doe',
    status: 'in_progress',
    claimed: true,
  });
  if (awaitingWo) {
    await prisma.permitEntry.upsert({
      where: { work_order_id: awaitingWo.id },
      update: {},
      create: {
        work_order_id: awaitingWo.id,
        worker_phone: '+919812345611',
        entry_time: new Date(Date.now() - 40 * 60 * 1000),
        exit_time: new Date(Date.now() - 2 * 60 * 1000),
        entry_lat: 19.0959,
        entry_lng: 72.9016,
        exit_lat: 19.0959,
        exit_lng: 72.9016,
        status: 'pending_confirmation',
        worker_confirm_token: crypto.randomBytes(32).toString('hex'),
        // Well beyond DEMO_CONFIRM_WINDOW_SECONDS (180s) from now, on
        // purpose — this scenario is meant to sit in "awaiting" for the
        // whole length of a demo session, not flip to "unconfirmed" a few
        // minutes in.
        worker_confirm_expires_at: new Date(Date.now() + 6 * 3600000),
        ppe_verified: true,
        ppe_max_confidence: 0.79,
      },
    });
  }

  // --- I. Unconfirmed example (confirmation window already expired) ---
  const unconfirmedWo = await upsertScenarioWorkOrder({
    manholeQr: 'MH-1112',
    contractorUsername: 'contractor_omega',
    supervisorName: 'Vikram Shah',
    status: 'in_progress',
    claimed: true,
  });
  if (unconfirmedWo) {
    await prisma.permitEntry.upsert({
      where: { work_order_id: unconfirmedWo.id },
      update: {},
      create: {
        work_order_id: unconfirmedWo.id,
        worker_phone: '+919812345612',
        entry_time: new Date(Date.now() - 90 * 60 * 1000),
        exit_time: new Date(Date.now() - 30 * 60 * 1000),
        entry_lat: 19.1011,
        entry_lng: 72.9072,
        status: 'unconfirmed',
        worker_confirm_token: crypto.randomBytes(32).toString('hex'),
        worker_confirm_expires_at: new Date(Date.now() - 27 * 60 * 1000),
        ppe_verified: true,
        ppe_max_confidence: 0.72,
      },
    });
  }

  // --- J. Never-entered example (scheduled, unclaimed, nobody scanned in) ---
  await upsertScenarioWorkOrder({
    manholeQr: 'MH-2211',
    contractorUsername: 'contractor_alpha',
    supervisorName: 'John Doe',
    status: 'pending',
    claimed: false,
    scheduledOffsetMs: -10 * 60 * 1000,
    neverEntered: true,
  });

  const totalWorkOrders = await prisma.workOrder.count();
  const totalPermits = await prisma.permitEntry.count();
  const totalSmsLogs = await prisma.smsLog.count();

  console.log('Seeding finished.');
  console.log('City:', `${mumbai.name} (${mumbai.code})`);
  console.log('Ward data:', wardNames.join(', '));
  console.log('Contractors seeded:', Object.keys(contractors).join(', '));
  console.log('Supervisors seeded:', supervisors.map((s) => s.phone).join(', '));
  console.log('Manholes seeded:', manholes.length);
  console.log('Work orders (total):', totalWorkOrders);
  console.log('Permit entries (total):', totalPermits);
  console.log('SMS logs (total):', totalSmsLogs);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
