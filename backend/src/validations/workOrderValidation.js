const Joi = require('joi');

// No supervisor_id here — work orders are created unclaimed under the claim
// model (see prisma/schema.prisma's WorkOrder.claimed_by_supervisor_id).
// Any supervisor employed by `contractor_id` becomes eligible to claim this
// job by being first to scan its QR; the admin no longer names one up front.
const createWorkOrder = {
  body: Joi.object().keys({
    manhole_id: Joi.number().integer().required(),
    contractor_id: Joi.number().integer().required(),
    scheduled_time: Joi.date().iso().required(),
    estimated_end_time: Joi.date().iso().allow(null),
  }),
};

const getWorkOrders = {
  query: Joi.object().keys({
    status: Joi.string().valid('pending', 'in_progress', 'completed'),
    limit: Joi.number().integer(),
    page: Joi.number().integer(),
  }),
};

const getWorkOrder = {
  params: Joi.object().keys({
    id: Joi.number().integer().required(),
  }),
};

const updateWorkOrder = {
  params: Joi.object().keys({
    id: Joi.number().integer().required(),
  }),
  // supervisor_id/claim fields are deliberately not editable here — claiming
  // happens only via the atomic scan-time flow in permitService, and
  // re-claiming/transferring a claimed work order is explicitly out of scope
  // for this pass (see WorkOrder.claimed_by_supervisor_id).
  body: Joi.object()
    .keys({
      manhole_id: Joi.number().integer(),
      contractor_id: Joi.number().integer(),
      scheduled_time: Joi.date().iso(),
      estimated_end_time: Joi.date().iso().allow(null),
      status: Joi.string().valid('pending', 'in_progress', 'completed'),
      payment_status: Joi.string().valid('pending', 'paid'),
    })
    .min(1),
};

const deleteWorkOrder = {
  params: Joi.object().keys({
    id: Joi.number().integer().required(),
  }),
};

module.exports = {
  createWorkOrder,
  getWorkOrders,
  getWorkOrder,
  updateWorkOrder,
  deleteWorkOrder,
};
