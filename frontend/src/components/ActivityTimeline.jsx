import Card from './ui/Card';
import EmptyState from './ui/EmptyState';

// Derived entirely from data AdminLedger already has in memory (permits +
// workOrders from the existing getWorkOrders/getPermitByWorkOrder calls) —
// no new endpoint, no new request. Every field read here already exists on
// PermitEntry; this just re-sorts them into one chronological feed instead
// of six separate timestamp columns.
const EVENT_META = {
  entry: { icon: '→', label: 'Entered manhole' },
  exit: { icon: '←', label: 'Exit logged' },
  confirmed: { icon: '✓', label: 'Worker confirmed safe' },
  l1_ack: { icon: '!', label: 'Supervisor acknowledged alert' },
  l2_ack: { icon: '‼', label: 'Nodal officer acknowledged alert' },
  resolved: { icon: '●', label: 'Manually resolved by admin' },
};

function buildEvents(permits, workOrders) {
  const woById = Object.fromEntries(workOrders.map((wo) => [wo.id, wo]));
  const events = [];

  Object.values(permits).forEach((permit) => {
    const wo = woById[permit.work_order_id];
    const manholeLabel = wo?.manhole?.qr_code_id || `Work order ${permit.work_order_id}`;
    const push = (type, time) => time && events.push({ type, time, manholeLabel, permit });

    push('entry', permit.entry_time);
    push('exit', permit.exit_time);
    push('confirmed', permit.worker_confirmed_time);
    push('l1_ack', permit.l1_acked_at);
    push('l2_ack', permit.l2_acked_at);
    push('resolved', permit.resolved_at);
  });

  return events.sort((a, b) => new Date(b.time) - new Date(a.time)).slice(0, 8);
}

function formatRelative(dateStr) {
  const ms = Date.now() - new Date(dateStr).getTime();
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

// onSelect receives the work_order_id so the caller can reuse its existing
// "open PermitDetail for this work order" handler — same pattern the live
// table's "View more" button already uses.
export default function ActivityTimeline({ permits, workOrders, onSelect }) {
  const events = buildEvents(permits, workOrders);

  return (
    <Card padding={18}>
      <div className="display" style={{ fontSize: 16, fontWeight: 700, marginBottom: 14 }}>
        Recent activity
      </div>

      {events.length === 0 ? (
        <EmptyState
          icon="🕐"
          title="No activity yet"
          description="Entries, exits, and alerts will appear here as they happen."
          style={{ padding: '28px 12px' }}
        />
      ) : (
        <div style={{ display: 'grid', gap: 2 }}>
          {events.map((event, i) => {
            const meta = EVENT_META[event.type];
            return (
              <button
                key={`${event.type}-${event.permit.id}-${i}`}
                type="button"
                onClick={() => onSelect?.(event.permit.work_order_id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '9px 8px',
                  background: 'transparent',
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  textAlign: 'left',
                  cursor: 'pointer',
                  width: '100%',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 22,
                    height: 22,
                    flex: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: '50%',
                    background: 'var(--surface-2)',
                    fontSize: 11,
                  }}
                >
                  {meta.icon}
                </span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: 'var(--ink-primary)' }}>
                  {meta.label} <span style={{ color: 'var(--ink-muted)' }}>· {event.manholeLabel}</span>
                </span>
                <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)', flex: 'none' }}>
                  {formatRelative(event.time)}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </Card>
  );
}
