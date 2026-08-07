import { useOnlineStatus } from '../../hooks/useOnlineStatus';

// Renders nothing while online — mounting this is always safe, it only ever
// adds a visible strip when navigator.onLine actually goes false. Placed at
// the top of a layout so it's visible regardless of which step/screen is
// showing underneath, without any single page needing to know about it.
export default function OfflineBanner() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 'var(--space-2)',
        padding: '8px var(--space-4)',
        background: 'var(--status-warning)',
        color: 'var(--ink-on-accent, #16130a)',
        fontSize: 'var(--text-sm, 13px)',
        fontWeight: 600,
        textAlign: 'center',
      }}
    >
      <span aria-hidden="true">⚠</span>
      You're offline. Actions that need the server (submitting, loading data) won't go through until your
      connection is back.
    </div>
  );
}
