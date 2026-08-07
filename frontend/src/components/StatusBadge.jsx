// Status is state, not identity — always the fixed status palette (never a
// categorical series color), always icon + label so it never leans on hue
// alone. `progress` (0-1) drives the ring fill on the admin ledger's small
// ring-badge: how far through its own lifecycle a status is, e.g. an
// escalated row show a fully filled ring (nothing more can happen without
// intervention) while in_progress reads as partial/ongoing.
const STATUS_META = {
  pending: { label: 'Not started', tone: 'neutral', icon: '○', progress: 0 },
  in_progress: { label: 'In progress', tone: 'good', icon: '●', progress: 0.5 },
  pending_confirmation: { label: 'Awaiting confirmation', tone: 'warning', icon: '◐', progress: 0.75 },
  unconfirmed: { label: 'Unconfirmed', tone: 'serious', icon: '!', progress: 1 },
  escalated: { label: 'Escalated', tone: 'critical', icon: '▲', progress: 1 },
  closed: { label: 'Closed', tone: 'good', icon: '✓', progress: 1 },
  completed: { label: 'Closed', tone: 'good', icon: '✓', progress: 1 },
};

const TONE_COLOR = {
  neutral: 'var(--ink-muted)',
  good: 'var(--status-good)',
  warning: 'var(--status-warning)',
  serious: 'var(--status-serious)',
  critical: 'var(--status-critical)',
};

// Small ring, same motif as the supervisor's countdown TimerRing, so status
// reads as "progress toward/through a state" rather than an arbitrary pill
// color — scannable across a dense table without opening a row. Ring alone
// is never the only signal: icon + text label always ride alongside it.
function RingGlyph({ color, progress, size = 18 }) {
  const r = (size - 4) / 2;
  const circumference = 2 * Math.PI * r;
  const offset = circumference * (1 - progress);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-3)" strokeWidth="2.5" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

export default function StatusBadge({ status }) {
  const meta = STATUS_META[status] || { label: status || 'Unknown', tone: 'neutral', icon: '?', progress: 0 };
  const color = TONE_COLOR[meta.tone];
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontSize: 11.5,
        fontWeight: 600,
        color,
        whiteSpace: 'nowrap',
      }}
    >
      <RingGlyph color={color} progress={meta.progress} />
      <span aria-hidden="true">{meta.icon}</span>
      {meta.label}
    </span>
  );
}
