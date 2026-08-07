import { useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { setAuth } from '../api';
import { ensureShellStyles } from '../components/ui/AppShell';
import OfflineBanner from '../components/ui/OfflineBanner';

const MOBILE_BREAKPOINT = 700;

// Supervisor is a field tool — permit-open/exit requires camera + GPS, both
// of which are unreliable-to-absent on a desktop browser, and the gated
// step flow is designed around a phone screen. Rather than let it render
// (badly) on desktop, gate the whole surface behind a real width check.
function useIsMobileViewport() {
  const [isMobile, setIsMobile] = useState(
    typeof window !== 'undefined' ? window.innerWidth <= MOBILE_BREAKPOINT : true
  );

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= MOBILE_BREAKPOINT);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return isMobile;
}

// Same "which screen am I on" derivation AppShell's breadcrumb uses, just
// keyed off this layout's own three routes (Today / Open / Exit) instead of
// a navItems prop — Supervisor has no side nav to derive it from. Purely a
// display label; the routes themselves are unchanged.
function useSupervisorScreenLabel() {
  const { pathname } = useLocation();
  if (pathname.includes('/open/')) return 'Open Permit';
  if (pathname.includes('/exit/')) return 'Exit Permit';
  return "Today's Work Orders";
}

export default function SupervisorLayout() {
  const navigate = useNavigate();
  const isMobile = useIsMobileViewport();
  const screenLabel = useSupervisorScreenLabel();
  ensureShellStyles();

  function logout() {
    setAuth(null);
    navigate('/login');
  }

  if (!isMobile) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: 'var(--surface-0)',
          color: 'var(--ink-primary)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 40,
          textAlign: 'center',
        }}
      >
        <div style={{ maxWidth: 380 }}>
          <div style={{ fontSize: 40, marginBottom: 16 }}>📱</div>
          <div className="display" style={{ fontSize: 22, fontWeight: 700, marginBottom: 10 }}>
            Supervisor view is mobile-only
          </div>
          <p style={{ fontSize: 'var(--text-sm, 14px)', color: 'var(--ink-secondary)', lineHeight: 'var(--leading-relaxed, 1.6)', marginBottom: 20 }}>
            Opening and closing permits requires a phone's camera and GPS. Open this page on your phone,
            or narrow this window to continue anyway.
          </p>
          <button
            onClick={logout}
            style={{
              background: 'transparent',
              border: '1px solid var(--border-strong)',
              color: 'var(--ink-primary)',
              borderRadius: 'var(--radius-sm)',
              padding: '8px 16px',
              fontSize: 'var(--text-sm, 13px)',
            }}
          >
            Log out
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--surface-0)', color: 'var(--ink-primary)' }}>
      <div style={{ width: '100%', minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
        <div
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 10,
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--surface-1)',
            borderBottom: '1px solid var(--border-hairline)',
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          <OfflineBanner />
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '14px var(--space-4, 16px)',
              gap: 'var(--space-2)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <span className="ms-shell-wordmark-dot" aria-hidden="true" />
              <span className="display" style={{ fontWeight: 700, fontSize: 'var(--text-md, 16px)' }}>
                MANHOLESAFE
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <button type="button" className="ms-shell-icon-btn" title="Notifications" aria-label="Notifications">
                <span aria-hidden="true">🔔</span>
                <span className="ms-shell-dot" aria-hidden="true" />
              </button>
              <button
                onClick={logout}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--ink-muted)',
                  fontSize: 'var(--text-sm, 13px)',
                  minHeight: 44,
                  padding: '0 6px',
                }}
              >
                Log out
              </button>
            </div>
          </div>
          <div
            className="mono"
            style={{
              padding: '0 var(--space-4, 16px) var(--space-2, 8px)',
              fontSize: 'var(--text-xs, 12px)',
              color: 'var(--ink-muted)',
            }}
          >
            Supervisor <span aria-hidden="true" style={{ margin: '0 6px' }}>›</span>
            <span style={{ color: 'var(--ink-secondary)', fontWeight: 600 }}>{screenLabel}</span>
          </div>
        </div>
        <div style={{ flex: 1, padding: 'var(--space-4, 16px)', display: 'flex', flexDirection: 'column' }}>
          <Outlet />
        </div>
      </div>
    </div>
  );
}
