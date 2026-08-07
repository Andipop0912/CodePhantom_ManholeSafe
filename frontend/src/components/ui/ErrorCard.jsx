import Card from './Card';
import Button from './Button';

// Generic inline error surface for a failed fetch/submit — an alternative to
// EmptyState for "we tried to load this and it failed" rather than "there's
// nothing here." role="alert" so assistive tech announces it as soon as it
// mounts, without needing the caller to wire up a live region.
export default function ErrorCard({ title = 'Something went wrong', message, onRetry, retryLabel = 'Try again', style }) {
  return (
    <Card style={{ borderColor: 'var(--status-critical)', ...style }}>
      <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <span aria-hidden="true" style={{ color: 'var(--status-critical)', fontSize: 'var(--text-lg)' }}>
            ⚠
          </span>
          <span
            className="display"
            style={{ fontSize: 'var(--text-md)', fontWeight: 'var(--font-weight-bold)', color: 'var(--ink-primary)' }}
          >
            {title}
          </span>
        </div>
        {message && (
          <p
            style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--ink-secondary)', lineHeight: 'var(--leading-relaxed)' }}
          >
            {message}
          </p>
        )}
      </div>
      {onRetry && (
        <div style={{ marginTop: 'var(--space-3)' }}>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {retryLabel}
          </Button>
        </div>
      )}
    </Card>
  );
}
