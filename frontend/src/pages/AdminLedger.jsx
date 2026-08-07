import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import PermitDetail from './PermitDetail';
import StatusBadge from '../components/StatusBadge';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import StatTile from '../components/ui/StatTile';
import Skeleton from '../components/ui/Skeleton';
import EmptyState from '../components/ui/EmptyState';
import ErrorCard from '../components/ui/ErrorCard';
import ActivityTimeline from '../components/ActivityTimeline';
import StatusBreakdownChart from '../components/charts/StatusBreakdownChart';
import GpsRiskMeter from '../components/charts/GpsRiskMeter';
import CloseTimeTrend from '../components/charts/CloseTimeTrend';
import ContractorBreakdownTable from '../components/charts/ContractorBreakdownTable';

const PAGE_SIZE = 8;
const STATUS_OPTIONS = ['pending', 'in_progress', 'pending_confirmation', 'unconfirmed', 'escalated', 'closed'];

// Same cutoff the permit detail view uses to flag a detection as weak — kept
// identical so a row reading "22% (low)" here matches what the drill-down says.
const LOW_CONFIDENCE = 0.3;

export default function AdminLedger() {
  const [workOrders, setWorkOrders] = useState([]);
  const [permits, setPermits] = useState({});
  const [status, setStatus] = useState('');
  const [contractorFilter, setContractorFilter] = useState('');
  const [manholeFilter, setManholeFilter] = useState('');
  const [wardFilter, setWardFilter] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [tick, setTick] = useState(0);
  // null = default (unsorted, server order). 'asc' surfaces weakest PPE
  // evidence first, which is the reason this column exists.
  const [ppeSort, setPpeSort] = useState(null);
  const [lastLoadedAt, setLastLoadedAt] = useState(null);

  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const res = await api.getWorkOrders(status ? { status } : {});
      setWorkOrders(res);
      const entries = await Promise.all(
        res.map(async (wo) => {
          try {
            const permit = await api.getPermitByWorkOrder(wo.id);
            return [wo.id, permit];
          } catch {
            return [wo.id, null];
          }
        })
      );
      setPermits(Object.fromEntries(entries.filter(([, permit]) => permit)));
      setPage(1);
      setLastLoadedAt(new Date());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const interval = setInterval(load, 15000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // Narrowing any client-side filter can shrink the result set below the page
  // an admin happened to be on, which would otherwise render an empty table
  // with no obvious explanation. Jump back to page 1 whenever any filter
  // (other than status, which already resets page inside load()) changes.
  useEffect(() => {
    setPage(1);
  }, [contractorFilter, manholeFilter, wardFilter]);

  const wards = useMemo(
    () => [...new Set(workOrders.map((wo) => wo.manhole?.ward).filter(Boolean))].sort(),
    [workOrders]
  );

  const hasActiveFilters = Boolean(status || contractorFilter || manholeFilter || wardFilter);

  function resetFilters() {
    setStatus('');
    setContractorFilter('');
    setManholeFilter('');
    setWardFilter('');
  }

  const filtered = useMemo(() => {
    return workOrders.filter((wo) => {
      const permit = permits[wo.id];
      const contractorMatch = contractorFilter ? (wo.contractor?.name || '').toLowerCase().includes(contractorFilter.toLowerCase()) : true;
      const manholeMatch = manholeFilter ? (wo.manhole?.qr_code_id || '').toLowerCase().includes(manholeFilter.toLowerCase()) : true;
      const wardMatch = wardFilter ? wo.manhole?.ward === wardFilter : true;
      const liveStatus = permit?.status || wo.status;
      const statusMatch = !status || liveStatus === status;
      return contractorMatch && manholeMatch && wardMatch && statusMatch;
    });
  }, [workOrders, permits, contractorFilter, manholeFilter, wardFilter, status]);

  const sorted = useMemo(() => {
    if (!ppeSort) return filtered;

    // Rank a permit by its *weakest* recorded PPE evidence: if both entry and
    // exit were checked, the lower of the two is what an admin cares about.
    // Permits with no PPE score at all (never checked, or the check failed)
    // are deliberately not treated as "weakest" — they'd otherwise crowd out
    // the genuinely-low detections this sort exists to surface — so they sort
    // to the bottom in both directions.
    const weakest = (wo) => {
      const permit = permits[wo.id];
      if (!permit) return null;
      const scores = [permit.ppe_max_confidence, permit.exit_ppe_max_confidence].filter((c) => c != null);
      return scores.length ? Math.min(...scores) : null;
    };

    return [...filtered].sort((a, b) => {
      const scoreA = weakest(a);
      const scoreB = weakest(b);
      if (scoreA == null && scoreB == null) return 0;
      if (scoreA == null) return 1;
      if (scoreB == null) return -1;
      return ppeSort === 'asc' ? scoreA - scoreB : scoreB - scoreA;
    });
  }, [filtered, permits, ppeSort]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const pageItems = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const totalOpen = workOrders.filter((wo) => ['pending', 'in_progress'].includes(wo.status)).length;
  const escalationsNow = workOrders.filter((wo) => ['escalated', 'unconfirmed'].includes(permits[wo.id]?.status || wo.status)).length;

  const closedPermits = workOrders
    .map((wo) => permits[wo.id])
    .filter(Boolean)
    .filter((permit) => permit.status === 'closed' && permit.exit_time && permit.entry_time);

  const averageCloseMinutes = closedPermits.length
    ? Math.round(
        closedPermits.reduce((sum, permit) => {
          const diffMs = new Date(permit.exit_time).getTime() - new Date(permit.entry_time).getTime();
          return sum + diffMs;
        }, 0) / closedPermits.length / 60000
      )
    : 0;

  const unconfirmed = workOrders.filter((wo) => (permits[wo.id]?.status || wo.status) === 'unconfirmed').length;

  // Distinct from "Unconfirmed" above: pending_confirmation is the window
  // still being open (worker hasn't tapped the link yet, but hasn't timed
  // out either); unconfirmed is that window having already expired. Two
  // different operational signals, kept as two separate counters rather
  // than merged.
  const awaitingConfirmation = workOrders.filter(
    (wo) => (permits[wo.id]?.status || wo.status) === 'pending_confirmation'
  ).length;

  // Workers with an entry logged today (by entry_time's calendar date),
  // regardless of whether that permit has since closed — "how many people
  // physically went into a manhole today," not "how many are in one right
  // now" (that's the separate "Permits open now" tile).
  const activeWorkersToday = useMemo(() => {
    const todayKey = new Date().toISOString().slice(0, 10);
    return Object.values(permits).filter((p) => p.entry_time && p.entry_time.slice(0, 10) === todayKey).length;
  }, [permits]);

  // Not a status bucket — never_entered is an orthogonal flag a still-`pending`
  // work order can carry (nobody ever scanned in within the grace period), not
  // a mutually-exclusive state, so it doesn't belong inside statusCounts'
  // part-to-whole breakdown below. Surfaced as its own count instead. Moved
  // above compliancePercent (which depends on it) — it was previously
  // declared after its own first use there, which throws
  // "Cannot access 'neverEnteredCount' before initialization" (const/let are
  // not hoisted the way function declarations are).
  const neverEnteredCount = useMemo(
    () => workOrders.filter((wo) => wo.never_entered).length,
    [workOrders]
  );

  // Client-side approximation of complianceScoreService.js's formula
  // (Clean / (Clean + Escalated + Unconfirmed + NeverEntered) * 100),
  // computed across every contractor currently loaded rather than one at a
  // time — the admin API only exposes that score per-contractor, and
  // fetching it per row here would mean one extra request per contractor on
  // every poll. "Ever escalated" is approximated via l1_ack_used/l2_ack_used
  // (the same proxy EscalationAckDot below already uses) since a permit's
  // escalation history isn't preserved once an admin resolves it back to
  // 'closed' — this is an honest limitation of the current schema, not a
  // rounding choice; see the L1/L2 ack flags' own comments in schema.prisma.
  const compliancePercent = useMemo(() => {
    let clean = 0;
    let escalated = 0;
    let unconfirmedCount = 0;
    workOrders.forEach((wo) => {
      const permit = permits[wo.id];
      if (wo.never_entered) return; // counted separately below
      if (!permit || permit.status !== 'closed') {
        if (permit?.status === 'unconfirmed') unconfirmedCount += 1;
        return;
      }
      const everEscalated = permit.status === 'escalated' || permit.l1_ack_used || permit.l2_ack_used;
      if (everEscalated) escalated += 1;
      else clean += 1;
    });
    const denominator = clean + escalated + unconfirmedCount + neverEnteredCount;
    return denominator > 0 ? Math.round((clean / denominator) * 100) : null;
  }, [workOrders, permits, neverEnteredCount]);

  // Chart data — derived from the same workOrders/permits already in memory,
  // no extra requests.
  const statusCounts = useMemo(() => {
    const counts = { pending: 0, in_progress: 0, pending_confirmation: 0, unconfirmed: 0, escalated: 0, closed: 0 };
    workOrders.forEach((wo) => {
      const liveStatus = permits[wo.id]?.status || wo.status;
      const key = liveStatus === 'completed' ? 'closed' : liveStatus;
      if (key in counts) counts[key] += 1;
    });
    return counts;
  }, [workOrders, permits]);

  const gpsStats = useMemo(() => {
    const withGps = Object.values(permits).filter((p) => p.entry_lat != null || p.exit_lat != null || p.location_missing);
    const mismatchCount = withGps.filter((p) => p.location_mismatch).length;
    const missingCount = withGps.filter((p) => p.location_missing).length;

    const flaggedPermits = withGps
      .filter((p) => p.location_mismatch || p.location_missing)
      .map((p) => {
        const wo = workOrders.find((w) => w.id === p.work_order_id);
        const distanceMeters = p.exit_distance_meters ?? p.entry_distance_meters;
        return {
          workOrderId: p.work_order_id,
          manholeLabel: wo?.manhole?.qr_code_id || `Work order ${p.work_order_id}`,
          reason: p.location_missing ? 'missing' : 'mismatch',
          distanceMeters,
        };
      });

    return { mismatchCount, missingCount, totalWithGps: withGps.length, flaggedPermits };
  }, [permits, workOrders]);

  const closeTimeTrendPoints = useMemo(() => {
    const byDay = {};
    closedPermits.forEach((permit) => {
      const day = new Date(permit.exit_time).toISOString().slice(0, 10);
      const minutes = (new Date(permit.exit_time).getTime() - new Date(permit.entry_time).getTime()) / 60000;
      if (!byDay[day]) byDay[day] = [];
      byDay[day].push(minutes);
    });
    return Object.entries(byDay)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, values]) => ({ date: date.slice(5), avgMinutes: values.reduce((a, b) => a + b, 0) / values.length }));
  }, [closedPermits]);

  const contractorRows = useMemo(() => {
    const map = {};
    workOrders.forEach((wo) => {
      const name = wo.contractor?.name || 'Unknown';
      if (!map[name]) map[name] = { id: wo.contractor?.id ?? null, name, total: 0, risky: 0 };
      map[name].total += 1;
      const liveStatus = permits[wo.id]?.status || wo.status;
      if (['escalated', 'unconfirmed'].includes(liveStatus)) map[name].risky += 1;
    });
    return Object.values(map);
  }, [workOrders, permits]);

  const selectByWorkOrderId = (workOrderId) => {
    const wo = workOrders.find((w) => w.id === workOrderId);
    if (wo) setSelected(wo);
  };

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div className="mono" style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-muted)' }}>Admin dashboard</div>
          <div className="display" style={{ fontSize: 32, fontWeight: 700 }}>Command Center</div>
        </div>
        {lastLoadedAt && (
          <div className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              aria-hidden="true"
              style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--status-good)' }}
            />
            Updated {formatElapsed(lastLoadedAt)}
          </div>
        )}
      </div>

      {/* Executive KPI row — the four numbers a municipal officer checks
          first: is anyone in danger right now (Emergency), is the program
          working (Compliance), is anything about to become a problem
          (Awaiting confirmation), and how much is actually happening today
          (Active workers). Operational detail tiles (open count, close time,
          unconfirmed, never-entered) stay in the secondary row below —
          nothing removed, just re-prioritized. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 }}>
        <StatTile
          label="Emergency alerts"
          value={escalationsNow}
          accentColor={escalationsNow > 0 ? 'var(--status-critical)' : 'var(--status-good)'}
          delta={escalationsNow > 0 ? { value: 'Needs attention', good: false } : undefined}
        />
        <StatTile
          label="Compliance"
          value={compliancePercent == null ? '—' : `${compliancePercent}%`}
          accentColor={
            compliancePercent == null
              ? 'var(--ink-muted)'
              : compliancePercent >= 90
              ? 'var(--status-good)'
              : compliancePercent >= 70
              ? 'var(--status-warning)'
              : 'var(--status-critical)'
          }
        />
        <StatTile label="Awaiting confirmation" value={awaitingConfirmation} accentColor="var(--status-warning)" />
        <StatTile label="Active workers today" value={activeWorkersToday} accentColor="var(--series-1)" />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16 }}>
        <StatTile label="Permits open now" value={totalOpen} accentColor="var(--series-1)" />
        <StatTile label="Avg close time" value={`${averageCloseMinutes} min`} accentColor="var(--series-4)" />
        <StatTile label="Unconfirmed" value={unconfirmed} accentColor="var(--status-warning)" />
        <StatTile label="Never entered" value={neverEnteredCount} accentColor="var(--status-serious)" />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
        <StatusBreakdownChart counts={statusCounts} />
        <GpsRiskMeter {...gpsStats} onSelectPermit={selectByWorkOrderId} />
        <CloseTimeTrend points={closeTimeTrendPoints} />
        <ContractorBreakdownTable rows={contractorRows} />
        <ActivityTimeline permits={permits} workOrders={workOrders} onSelect={selectByWorkOrderId} />
      </div>

      <Card padding={18}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
          <div className="display" style={{ fontSize: 18, fontWeight: 700 }}>Live permit table</div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <FilterSelect value={status} onChange={setStatus} options={STATUS_OPTIONS} />
            <select value={wardFilter} onChange={(e) => setWardFilter(e.target.value)} style={inputStyle}>
              <option value="">All wards</option>
              {wards.map((ward) => (
                <option key={ward} value={ward}>{ward}</option>
              ))}
            </select>
            <input
              value={contractorFilter}
              onChange={(e) => setContractorFilter(e.target.value)}
              placeholder="Filter contractor"
              style={inputStyle}
            />
            <input
              value={manholeFilter}
              onChange={(e) => setManholeFilter(e.target.value)}
              placeholder="Filter manhole"
              style={inputStyle}
            />
            {/* Only shown once something is actually filtering the table —
                an always-visible reset button next to nothing-selected filters
                is just noise. */}
            {hasActiveFilters && (
              <Button variant="secondary" size="sm" onClick={resetFilters}>
                Reset filters
              </Button>
            )}
          </div>
        </div>

        {loading && (
          <div style={{ display: 'grid', gap: 10 }}>
            <Skeleton variant="text" lines={1} height={16} width="40%" />
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} height={44} radius="var(--radius-sm)" />
            ))}
          </div>
        )}

        {!loading && error && <ErrorCard message={error} onRetry={load} />}

        {!loading && !error && sorted.length === 0 && (
          <EmptyState
            icon={hasActiveFilters ? '🔍' : '📋'}
            title={hasActiveFilters ? 'No work orders match these filters' : 'No work orders yet'}
            description={
              hasActiveFilters
                ? 'Try clearing a filter — the work order you\'re looking for may just be outside the current view.'
                : 'Work orders created by an admin will show up here once scheduled.'
            }
            action={hasActiveFilters ? <Button variant="secondary" size="sm" onClick={resetFilters}>Reset filters</Button> : undefined}
          />
        )}

        {!loading && !error && sorted.length > 0 && (
          <>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1180 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--ink-muted)', fontSize: 11, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                    <th style={thStyle}>Manhole</th>
                    <th style={thStyle}>Ward</th>
                    <th style={thStyle}>Contractor</th>
                    <th style={thStyle}>Claimed by</th>
                    <th style={thStyle}>Worker</th>
                    <th style={thStyle}>Status</th>
                    <th style={thStyle}>Live elapsed</th>
                    <th style={thStyle}>Risk</th>
                    <th style={thStyle}>
                      <PpeSortHeader
                        sort={ppeSort}
                        onToggle={(next) => {
                          setPpeSort(next);
                          // Reordering the whole set makes the current page
                          // number meaningless — jump back to the top, same as
                          // the filters do.
                          setPage(1);
                        }}
                      />
                    </th>
                    <th style={thStyle}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((wo) => {
                    const permit = permits[wo.id];
                    const liveStatus = permit?.status || wo.status;
                    const workerPhone = permit?.worker_phone ? maskPhone(permit.worker_phone) : '—';
                    const elapsed = permit?.entry_time ? formatElapsed(new Date(permit.entry_time)) : '—';
                    return (
                      <tr key={wo.id} style={{ borderTop: '1px solid var(--border-hairline)', fontSize: 14 }}>
                        <td style={tdStyle}>{wo.manhole?.qr_code_id || wo.manhole_id}</td>
                        <td style={tdStyle}>{wo.manhole?.ward || '—'}</td>
                        <td style={tdStyle}>{wo.contractor?.name || '—'}{wo.contractor?.sub_contractor_name ? ` / ${wo.contractor.sub_contractor_name}` : ''}</td>
                        <td style={tdStyle}>
                          {wo.claimedBy?.name || <span style={{ color: 'var(--ink-muted)' }}>Unclaimed</span>}
                        </td>
                        <td style={tdStyle}>{workerPhone}</td>
                        <td style={tdStyle}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <StatusBadge status={liveStatus} />
                              <EscalationAckDot permit={permit} />
                              <WorkerFlaggedIcon permit={permit} />
                            </div>
                            <StatusExplainer status={liveStatus} permit={permit} workOrder={wo} />
                          </div>
                        </td>
                        <td style={tdStyle}>{elapsed}</td>
                        <td style={tdStyle}><RiskBadge permit={permit} /></td>
                        <td style={tdStyle}><PpeConfidenceCell permit={permit} /></td>
                        <td style={tdStyle}>
                          <Button size="sm" onClick={() => setSelected(wo)}>View more</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 18, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>Showing {pageItems.length} of {sorted.length} rows</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="secondary" size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1}>Previous</Button>
                <Button variant="secondary" size="sm" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page === totalPages}>Next</Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {selected && (
        <PermitDetail
          workOrder={selected}
          onClose={() => setSelected(null)}
          onChanged={() => {
            setSelected(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function FilterSelect({ value, onChange, options }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} style={inputStyle}>
      <option value="">All statuses</option>
      {options.map((entry) => (
        <option key={entry} value={entry}>{entry.replace('_', ' ')}</option>
      ))}
    </select>
  );
}

// Cycles weakest-first → strongest-first → back to default order.
function PpeSortHeader({ sort, onToggle }) {
  const next = sort === 'asc' ? 'desc' : sort === 'desc' ? null : 'asc';
  const arrow = sort === 'asc' ? '↑' : sort === 'desc' ? '↓' : '↕';

  return (
    <button
      type="button"
      onClick={() => onToggle(next)}
      title={
        sort === 'asc'
          ? 'Sorted weakest PPE evidence first — click for strongest first'
          : sort === 'desc'
          ? 'Sorted strongest PPE evidence first — click to clear sorting'
          : 'Sort by weakest PPE evidence'
      }
      style={{
        background: 'none',
        border: 'none',
        padding: 0,
        cursor: 'pointer',
        font: 'inherit',
        letterSpacing: 'inherit',
        textTransform: 'inherit',
        color: sort ? 'var(--ink-primary)' : 'var(--ink-muted)',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
      }}
    >
      PPE conf.
      <span aria-hidden="true" style={{ opacity: sort ? 1 : 0.5 }}>{arrow}</span>
    </button>
  );
}

function PpeConfidenceCell({ permit }) {
  if (!permit) return <span style={{ color: 'var(--ink-muted)' }}>—</span>;

  // Exit is only meaningful once an exit has actually been logged; before that
  // there is no exit photo to have checked.
  const hasExit = Boolean(permit.exit_time);

  return (
    <span style={{ display: 'inline-flex', gap: 10, fontSize: 13 }}>
      <ConfidenceValue label="In" value={permit.ppe_max_confidence} />
      {hasExit && <ConfidenceValue label="Out" value={permit.exit_ppe_max_confidence} />}
    </span>
  );
}

function ConfidenceValue({ label, value }) {
  const low = value != null && value < LOW_CONFIDENCE;

  return (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 4 }}>
      <span style={{ color: 'var(--ink-muted)', fontSize: 11 }}>{label}</span>
      <span className="mono" style={{ color: value == null ? 'var(--ink-muted)' : low ? 'var(--status-warning)' : 'var(--ink-primary)', fontWeight: low ? 700 : 400 }}>
        {value == null ? '—' : `${Math.round(value * 100)}%`}
      </span>
    </span>
  );
}

// One-line plain-language reason shown directly under the status badge for
// the two states where "why is this row like this" isn't obvious from the
// label alone — an admin scanning the table shouldn't have to open the
// detail drawer just to learn that "unconfirmed" means the worker never
// tapped the SMS link, not that something failed on the backend.
function StatusExplainer({ status, permit, workOrder }) {
  if (workOrder?.never_entered) {
    return (
      <div style={explainerStyle}>
        No one ever scanned in to start this job within the expected window.
      </div>
    );
  }
  if (status === 'unconfirmed') {
    return (
      <div style={explainerStyle}>
        Exit was logged, but the worker never tapped the "I'm safe" SMS link before the window closed.
      </div>
    );
  }
  if (status === 'escalated') {
    const tier = permit?.l2_ack_used || permit?.status === 'escalated' ? 'supervisor and nodal officer' : 'supervisor';
    // Two genuinely different reasons a permit ends up 'escalated' — a
    // worker tapping SOS is not "the timer ran out", and telling those apart
    // is the whole point of tracking worker_flagged at all (see
    // WorkerFlaggedIcon below and publicService.triggerSos).
    return permit?.worker_flagged ? (
      <div style={explainerStyle}>
        The worker tapped "Get Help Now" themself — {tier} {permit?.emergency_contact_phone ? 'and the worker\'s emergency contact ' : ''}have been alerted.
      </div>
    ) : (
      <div style={explainerStyle}>
        Entry ran past the safety time limit — {tier} {permit?.emergency_contact_phone ? 'and the worker\'s emergency contact ' : ''}have been alerted.
      </div>
    );
  }
  return null;
}

const explainerStyle = {
  fontSize: 11,
  color: 'var(--ink-muted)',
  lineHeight: 1.4,
  whiteSpace: 'normal',
  maxWidth: 220,
};

// Only rendered once an escalation SMS has actually gone out (permit.status
// reaching 'escalated', or an L1 ack existing even if L2 hasn't fired yet) —
// distinguishes "alert sent, nobody's confirmed seeing it" from "someone is
// on it" at a glance, without a full acknowledgement never advancing
// `status` itself (see EscalationAck.jsx / publicService.acknowledgeEscalation).
function EscalationAckDot({ permit }) {
  if (!permit) return null;
  const escalationSent = permit.status === 'escalated' || permit.l1_ack_used || permit.l2_ack_used;
  if (!escalationSent) return null;

  const acked = permit.l2_ack_used || permit.l1_ack_used;
  const label = acked
    ? `Acknowledged by ${permit.l2_ack_used ? permit.l2_acked_by : permit.l1_acked_by}`
    : 'Escalation sent — not yet acknowledged';

  return (
    <span
      title={label}
      style={{
        display: 'inline-block',
        width: 8,
        height: 8,
        borderRadius: '50%',
        background: acked ? 'var(--status-good)' : 'var(--status-critical)',
        flexShrink: 0,
      }}
    />
  );
}

// A red flag icon, distinct from EscalationAckDot's dot — worker_flagged is
// a different fact from "an escalation SMS went out": both can be true at
// once (SOS *causes* an L1 SMS, see publicService.triggerSos), but a
// timer-driven escalation can happen with worker_flagged staying false
// forever, and this icon exists specifically so an admin scanning the table
// can tell "worker asked for help" apart from "timer expired" without
// opening the row.
function WorkerFlaggedIcon({ permit }) {
  if (!permit?.worker_flagged) return null;
  const label = permit.worker_flagged_at
    ? `Worker tapped "Get Help Now" at ${new Date(permit.worker_flagged_at).toLocaleString()}`
    : 'Worker tapped "Get Help Now"';

  return (
    <span title={label} style={{ color: 'var(--status-critical)', fontSize: 13, lineHeight: 1, flexShrink: 0 }}>
      🚩
    </span>
  );
}

function RiskBadge({ permit }) {
  if (!permit) return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
  if (permit.location_missing) {
    return (
      <span style={{ display: 'inline-block', padding: '4px 8px', borderRadius: 999, background: 'var(--surface-2)', border: '1px solid var(--status-critical)', color: 'var(--status-critical)', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
        No GPS Data
      </span>
    );
  }
  if (permit.location_mismatch) {
    return (
      <span style={{ display: 'inline-block', padding: '4px 8px', borderRadius: 999, background: 'var(--surface-2)', border: '1px solid var(--status-warning)', color: 'var(--status-warning)', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
        GPS Mismatch
      </span>
    );
  }
  return <span style={{ color: 'var(--ink-muted)' }}>No risk</span>;
}

function maskPhone(value) {
  if (!value) return '—';
  return `${value.slice(0, 2)}${'x'.repeat(Math.max(0, value.length - 4))}${value.slice(-2)}`;
}

function formatElapsed(startDate) {
  const ms = Date.now() - new Date(startDate).getTime();
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes === 0) return `${totalSeconds}s ago`;
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hr ${minutes % 60} min ago`;
}

const thStyle = {
  padding: '10px 12px',
  color: 'var(--ink-muted)',
  fontSize: 11,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
};

const tdStyle = {
  padding: '14px 12px',
  verticalAlign: 'middle',
  color: 'var(--ink-primary)',
  whiteSpace: 'nowrap',
};

const inputStyle = {
  background: 'var(--surface-2)',
  color: 'var(--ink-primary)',
  border: '1px solid var(--border-hairline)',
  borderRadius: 8,
  padding: '8px 10px',
  fontSize: 13,
};
