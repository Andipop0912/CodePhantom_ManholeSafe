// Generic "nothing here" placeholder — no unclaimed work orders, no permits
// matching a filter, no manholes in a ward, etc. Deliberately has no opinion
// on layout beyond centering itself in whatever container it's given, so it
// drops into a Card, a full page, or a list section unchanged.
export default function EmptyState({ icon = '—', title, description, action, style }) {
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        padding: 'var(--space-6) var(--space-4)',
        gap: 'var(--space-2)',
        color: 'var(--ink-secondary)',
        ...style,
      }}
    >
      <div aria-hidden="true" style={{ fontSize: 'var(--text-3xl)', lineHeight: 1, marginBottom: 'var(--space-2)' }}>
        {icon}
      </div>
      {title && (
        <div
          className="display"
          style={{ fontSize: 'var(--text-lg)', fontWeight: 'var(--font-weight-bold)', color: 'var(--ink-primary)' }}
        >
          {title}
        </div>
      )}
      {description && (
        <p style={{ margin: 0, fontSize: 'var(--text-sm)', lineHeight: 'var(--leading-relaxed)', maxWidth: 360 }}>
          {description}
        </p>
      )}
      {action && <div style={{ marginTop: 'var(--space-3)' }}>{action}</div>}
    </div>
  );
}
