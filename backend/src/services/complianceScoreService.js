const prisma = require('../config/db');

const ESCALATION_MESSAGE_TYPES = ['escalation_supervisor', 'escalation_nodal'];

// Contractor compliance score.
//
//   score = clean / (clean + escalated + unconfirmed + never_entered) * 100
//
// Every permit (and every never_entered work order, which by definition has
// no permit) under the contractor lands in exactly ONE of four buckets, in
// this priority order — so nothing is double-counted, and nothing with a
// real history silently vanishes just because its *current* status doesn't
// reflect what actually happened to it:
//
//   1. escalated     — an L1 or L2 escalation SMS was EVER sent for this
//                       permit, regardless of current status. A permit that
//                       got escalated and was later manually resolved to
//                       'closed' by an admin still needed intervention —
//                       checking smsLogs (not status) is what keeps it out
//                       of the "clean" bucket it would otherwise fall into.
//   2. unconfirmed    — currently 'unconfirmed' (the worker never tapped the
//                       confirm link) and never escalated.
//   3. clean          — currently 'closed', and never escalated. This is the
//                       formula's numerator: entered, worker confirmed safe
//                       out, nothing ever needed intervention.
//   4. never_entered  — the WorkOrder itself carries WorkOrder.never_entered
//                       (see timerJob.detectNeverEntered) — no PermitEntry
//                       exists for these at all, so they can never land in
//                       buckets 1-3 and are counted separately, at the
//                       work-order level.
//
// Permits still mid-flow ('in_progress', 'pending_confirmation') are
// excluded entirely from every bucket — their eventual outcome isn't known
// yet, so counting them either way would misrepresent a job that simply
// hasn't finished as either a success or a problem.
const getContractorComplianceScore = async (contractorId) => {
  const permits = await prisma.permitEntry.findMany({
    where: { workOrder: { contractor_id: contractorId } },
    select: {
      status: true,
      smsLogs: {
        where: { message_type: { in: ESCALATION_MESSAGE_TYPES } },
        select: { id: true },
        take: 1, // existence check only — never need more than one match
      },
    },
  });

  let clean = 0;
  let escalated = 0;
  let unconfirmed = 0;

  for (const permit of permits) {
    const wasEverEscalated = permit.smsLogs.length > 0;
    if (wasEverEscalated) {
      escalated += 1;
    } else if (permit.status === 'unconfirmed') {
      unconfirmed += 1;
    } else if (permit.status === 'closed') {
      clean += 1;
    }
    // in_progress / pending_confirmation: intentionally uncounted, see above.
  }

  const neverEntered = await prisma.workOrder.count({
    where: { contractor_id: contractorId, never_entered: true },
  });

  const denominator = clean + escalated + unconfirmed + neverEntered;
  // No finished history yet for this contractor — 0% and 100% are both
  // misleading here (neither "proven unsafe" nor "proven safe" is true of
  // an empty sample), so this returns null instead of picking one.
  const score = denominator === 0 ? null : Math.round((clean / denominator) * 100);

  return {
    score,
    counts: {
      clean,
      escalated,
      unconfirmed,
      never_entered: neverEntered,
      total: denominator,
    },
  };
};

module.exports = { getContractorComplianceScore };
