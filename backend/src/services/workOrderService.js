const prisma = require('../config/db');

// Verify that referenced Manhole/Contractor rows actually exist so we can
// return a clean 400 instead of letting a raw Prisma FK-constraint error
// bubble up as an opaque 500. No supervisor_id check anymore — work orders
// are created/updated without one under the claim model (see
// prisma/schema.prisma's WorkOrder.claimed_by_supervisor_id).
const assertReferencesExist = async ({ manhole_id, contractor_id }) => {
  const checks = [];
  if (manhole_id !== undefined) {
    checks.push(
      prisma.manhole.findUnique({ where: { id: manhole_id } }).then((m) => {
        if (!m) throw new Error('manhole_id does not reference an existing manhole.');
      })
    );
  }
  if (contractor_id !== undefined) {
    checks.push(
      prisma.contractor.findUnique({ where: { id: contractor_id } }).then((c) => {
        if (!c) throw new Error('contractor_id does not reference an existing contractor.');
      })
    );
  }
  await Promise.all(checks);
};

const createWorkOrder = async (body) => {
  await assertReferencesExist(body);

  // Prevent duplicate active work orders on the same manhole
  const existingActive = await prisma.workOrder.findFirst({
    where: {
      manhole_id: body.manhole_id,
      status: {
        in: ['pending', 'in_progress'],
      },
    },
  });

  if (existingActive) {
    throw new Error('An active work order already exists for this manhole.');
  }

  return prisma.workOrder.create({
    data: body,
  });
};

// claimedBy (not the legacy `supervisor` relation) is the accountability
// record under the claim model — see WorkOrder.claimed_by_supervisor_id.
const WORK_ORDER_INCLUDE = {
  manhole: true,
  contractor: true,
  claimedBy: { select: { id: true, name: true, phone: true } },
};

const getWorkOrders = async (filter = {}) => {
  const { status, limit, page, ...rest } = filter;
  const where = { ...rest };
  if (status) where.status = status;

  // Pagination was accepted by validation but silently ignored before,
  // meaning every request loaded the entire table with full relations.
  const take = limit ? Math.min(limit, 100) : 50;
  const skip = page ? (page - 1) * take : 0;

  return prisma.workOrder.findMany({
    where,
    include: WORK_ORDER_INCLUDE,
    orderBy: { created_at: 'desc' },
    take,
    skip,
  });
};

// Every supervisor-facing work order list: jobs this supervisor has already
// claimed, plus unclaimed jobs belonging to their own contractor (i.e. jobs
// they're eligible to claim by being first to scan). A supervisor never sees
// another contractor's unclaimed jobs, and never sees a job someone else has
// already claimed — see permitService.authorizeManholeForWorkOrder for the
// matching server-side enforcement at scan time.
const getWorkOrdersForSupervisor = async (supervisorId, filter = {}) => {
  const { status, limit, page } = filter;

  const supervisor = await prisma.supervisor.findUnique({ where: { id: supervisorId } });
  if (!supervisor) {
    throw new Error('Supervisor not found');
  }

  const where = {
    OR: [
      { claimed_by_supervisor_id: supervisorId },
      { contractor_id: supervisor.contractor_id, claimed_by_supervisor_id: null },
    ],
  };
  // A sibling `status` key alongside `OR` is AND'd by Prisma automatically —
  // "status matches AND (claimed-by-me OR unclaimed-in-my-contractor)" is
  // exactly the intended semantics, not a filter that overrides the OR.
  if (status) where.status = status;

  const take = limit ? Math.min(limit, 100) : 50;
  const skip = page ? (page - 1) * take : 0;

  return prisma.workOrder.findMany({
    where,
    include: WORK_ORDER_INCLUDE,
    orderBy: { created_at: 'desc' },
    take,
    skip,
  });
};

const getWorkOrderById = async (id) => {
  const workOrder = await prisma.workOrder.findUnique({
    where: { id },
    include: WORK_ORDER_INCLUDE,
  });

  if (!workOrder) {
    throw new Error('Work Order not found');
  }
  return workOrder;
};

// Read-only visibility check for a supervisor viewing a single work order —
// same rule as getWorkOrdersForSupervisor's list scoping, applied to one row.
const canSupervisorAccessWorkOrder = async (workOrder, supervisorId) => {
  if (workOrder.claimed_by_supervisor_id === supervisorId) return true;
  if (workOrder.claimed_by_supervisor_id != null) return false; // claimed by someone else
  const supervisor = await prisma.supervisor.findUnique({ where: { id: supervisorId } });
  return Boolean(supervisor) && supervisor.contractor_id === workOrder.contractor_id;
};

// The one atomic, conditional claim operation the whole model depends on.
// `updateMany`'s WHERE clause (claimed_by_supervisor_id IS NULL) and the
// write happen as a single UPDATE statement evaluated by the database
// engine — there is no separate "read the current value, then decide
// whether to write" step for a second, near-simultaneous request to land in
// between. If two supervisors race to claim the same work order, exactly one
// UPDATE's WHERE clause matches (the row already has a non-null
// claimed_by_supervisor_id by the time the second one runs); the other
// matches zero rows and `count` comes back 0. This holds regardless of
// request concurrency model — it's the database statement's atomicity doing
// the work, not any assumption about single-threaded JS — so it stays
// correct even if this service is ever run as multiple processes/instances
// against the same database.
const attemptClaim = async (workOrderId, supervisorId) => {
  const result = await prisma.workOrder.updateMany({
    where: { id: workOrderId, claimed_by_supervisor_id: null },
    data: { claimed_by_supervisor_id: supervisorId, claimed_at: new Date() },
  });

  if (result.count === 0) {
    return null; // lost the race (or the work order doesn't exist)
  }

  return prisma.workOrder.findUnique({ where: { id: workOrderId } });
};

const updateWorkOrderById = async (id, updateBody) => {
  const current = await getWorkOrderById(id); // Ensure it exists (single lookup, reused below)

  await assertReferencesExist(updateBody);

  if (updateBody.manhole_id || updateBody.status) {
      // Validate conflict if manhole_id or status is changing to an active state
      // This is a simplification; a robust implementation handles partial updates carefully.
      const targetManholeId = updateBody.manhole_id || current.manhole_id;
      const targetStatus = updateBody.status || current.status;

      if (['pending', 'in_progress'].includes(targetStatus)) {
        const existingActive = await prisma.workOrder.findFirst({
          where: {
            manhole_id: targetManholeId,
            status: { in: ['pending', 'in_progress'] },
            id: { not: id },
          },
        });
        if (existingActive) {
          throw new Error('An active work order already exists for this manhole.');
        }
      }
  }

  return prisma.workOrder.update({
    where: { id },
    data: updateBody,
  });
};

const deleteWorkOrderById = async (id) => {
  await getWorkOrderById(id); // Ensure it exists
  return prisma.workOrder.delete({
    where: { id },
  });
};

module.exports = {
  createWorkOrder,
  getWorkOrders,
  getWorkOrdersForSupervisor,
  getWorkOrderById,
  canSupervisorAccessWorkOrder,
  attemptClaim,
  updateWorkOrderById,
  deleteWorkOrderById,
};
