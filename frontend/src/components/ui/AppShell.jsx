import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { setAuth } from '../../api';
import OfflineBanner from './OfflineBanner';

// Rules that inline styles can't express — hover/[aria-current] pseudo-states
// and responsive breakpoints — live in one small stylesheet, injected into
// <head> once (module-level guard) rather than per mount. Every value still
// references a design token custom property from tokens.css; nothing here is
// a hardcoded color. SupervisorLayout imports ensureShellStyles too, so the
// notification icon and wordmark mark read identically on the mobile surface
// without duplicating this stylesheet.
let shellStylesInjected = false;
export function ensureShellStyles() {
  if (shellStylesInjected || typeof document === 'undefined') return;
  const styleTag = document.createElement('style');
  styleTag.textContent = `
    .ms-shell-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      flex: none;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-hairline);
      background: var(--surface-2);
      color: var(--ink-secondary);
      font-size: 15px;
      position: relative;
    }
    .ms-shell-icon-btn:hover { background: var(--surface-3); color: var(--ink-primary); opacity: 1; }
    .ms-shell-icon-btn .ms-shell-dot {
      position: absolute;
      top: 6px;
      right: 7px;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--status-critical);
      border: 1.5px solid var(--surface-1);
    }
    .ms-shell-wordmark-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--accent);
      flex: none;
    }
    .ms-shell-header {
      padding: 14px var(--space-6, 24px);
    }
    .ms-shell-crumb {
      padding: 10px var(--space-6, 24px);
    }
    .ms-shell-nav {
      width: 220px;
      flex-shrink: 0;
      border-right: 1px solid var(--border-hairline);
      padding-top: var(--space-3, 12px);
    }
    .ms-shell-nav-label {
      display: block;
      padding: 0 var(--space-4, 16px);
      margin-bottom: var(--space-2, 8px);
      font-size: var(--text-xs, 11px);
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--ink-muted);
    }
    .ms-shell-nav-link {
      display: flex;
      align-items: center;
      padding: 10px var(--space-4, 16px) 10px calc(var(--space-4, 16px) - 3px);
      margin: 2px var(--space-2, 8px);
      border-radius: var(--radius-md);
      border-left: 3px solid transparent;
      color: var(--ink-secondary);
      text-decoration: none;
      font-size: var(--text-sm, 13.5px);
      font-weight: var(--font-weight-medium, 500);
    }
    .ms-shell-nav-link:hover { background: var(--surface-2); color: var(--ink-primary); }
    .ms-shell-nav-link[aria-current='page'] {
      background: var(--surface-2);
      border-left-color: var(--accent);
      color: var(--accent);
      font-weight: var(--font-weight-bold, 700);
    }
    .ms-shell-main { padding: var(--space-6, 24px); }

    @media (max-width: 860px) {
      .ms-shell-body { flex-direction: column; }
      .ms-shell-header { flex-wrap: wrap; gap: var(--space-2, 8px); padding: 12px var(--space-4, 16px); }
      .ms-shell-crumb { padding: 8px var(--space-4, 16px); }
      .ms-shell-nav {
        width: 100%;
        display: flex;
        flex-direction: row;
        overflow-x: auto;
        border-right: none;
        border-bottom: 1px solid var(--border-hairline);
        padding: 8px var(--space-2, 8px);
      }
      .ms-shell-nav-label { display: none; }
      .ms-shell-nav-link {
        border-left: none;
        border-bottom: 3px solid transparent;
        white-space: nowrap;
        margin: 0 4px;
      }
      .ms-shell-nav-link[aria-current='page'] {
        border-left-color: transparent;
        border-bottom-color: var(--accent);
      }
      .ms-shell-main { padding: var(--space-4, 16px); }
    }
  `;
  document.head.appendChild(styleTag);
  shellStylesInjected = true;
}

// Finds which navItem "owns" the current URL (longest matching `to`,
// honoring `end` for exact-only entries) so the breadcrumb is always derived
// from real navigation state instead of a second, hand-maintained title per
// page. Pure read of the current location — no route definitions change.
function useActiveCrumb(navItems) {
  const { pathname } = useLocation();
  let match = null;
  for (const item of navItems) {
    const matches = item.end ? pathname === item.to : pathname.startsWith(item.to);
    if (matches && (!match || item.to.length > match.to.length)) match = item;
  }
  return match?.label;
}

// Shared chrome for every desktop surface (Admin, Contractor) — one header,
// one nav rail, one content frame, so the two dashboards read as the same
// product instead of two different apps bolted together.
export default function AppShell({ roleLabel, userLabel, navItems }) {
  ensureShellStyles();
  const navigate = useNavigate();
  const crumb = useActiveCrumb(navItems);

  function logout() {
    setAuth(null);
    navigate('/login');
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--surface-0)', color: 'var(--ink-primary)' }}>
      <OfflineBanner />
      <header
        className="ms-shell-header"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'var(--surface-1)',
          borderBottom: '1px solid var(--border-hairline)',
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <span className="ms-shell-wordmark-dot" aria-hidden="true" />
          <span className="display" style={{ fontSize: 'var(--text-lg, 18px)', fontWeight: 700, letterSpacing: '0.02em' }}>
            MANHOLESAFE
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          <span className="mono" style={{ fontSize: 'var(--text-sm, 13px)', color: 'var(--ink-secondary)' }}>
            {roleLabel}: {userLabel || '—'}
          </span>
          <button type="button" className="ms-shell-icon-btn" title="Notifications" aria-label="Notifications">
            <span aria-hidden="true">🔔</span>
            <span className="ms-shell-dot" aria-hidden="true" />
          </button>
          <button
            onClick={logout}
            style={{
              background: 'transparent',
              border: '1px solid var(--border-strong)',
              color: 'var(--ink-primary)',
              borderRadius: 'var(--radius-sm)',
              padding: '8px 14px',
              fontSize: 'var(--text-sm, 12.5px)',
              fontWeight: 600,
            }}
          >
            Log out
          </button>
        </div>
      </header>

      {crumb && (
        <div
          className="ms-shell-crumb"
          style={{
            fontSize: 'var(--text-xs, 12px)',
            color: 'var(--ink-muted)',
            borderBottom: '1px solid var(--border-hairline)',
            background: 'var(--surface-0)',
          }}
        >
          <span className="mono">{roleLabel}</span>
          <span aria-hidden="true" style={{ margin: '0 6px' }}>
            ›
          </span>
          <span className="mono" style={{ color: 'var(--ink-secondary)', fontWeight: 600 }}>
            {crumb}
          </span>
        </div>
      )}

      <div className="ms-shell-body" style={{ display: 'flex' }}>
        <nav className="ms-shell-nav" aria-label="Primary">
          <span className="ms-shell-nav-label">Menu</span>
          {navItems.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className="ms-shell-nav-link">
              {item.label}
            </NavLink>
          ))}
        </nav>
        <main className="ms-shell-main" style={{ flex: 1, minWidth: 0 }}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
