import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';

// How many rows render per ward group (or per flat list) before an admin has
// to click "Show more". Keeps the DOM small even if a single ward or search
// result runs into the hundreds — this is the actual fix for "thousands of
// manholes are hard to browse", not just the ward filter itself.
const PAGE_SIZE = 30;

// Manhole ids are human labels like "MH-2", "MH-10", "MH-102" — a plain
// string sort puts "MH-10" before "MH-2". Pulling out the trailing number and
// comparing numerically first (falling back to a string compare only if two
// ids share the same number) gives the order an admin actually expects.
function compareManholeId(a, b) {
  const numA = parseInt(a.match(/(\d+)\s*$/)?.[1] ?? '', 10);
  const numB = parseInt(b.match(/(\d+)\s*$/)?.[1] ?? '', 10);
  if (!Number.isNaN(numA) && !Number.isNaN(numB) && numA !== numB) return numA - numB;
  return a.localeCompare(b);
}

export default function AdminQrCodes() {
  const [manholes, setManholes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [wardFilter, setWardFilter] = useState('');
  const [search, setSearch] = useState('');

  async function load() {
    try {
      const rows = await api.getReferenceManholes();
      setManholes(rows);
    } catch (err) {
      setError(err.message || 'Unable to load manholes.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const wards = useMemo(() => [...new Set(manholes.map((m) => m.ward))].sort(), [manholes]);

  const hasFilters = Boolean(wardFilter || search.trim());

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return manholes.filter((m) => {
      const wardMatch = wardFilter ? m.ward === wardFilter : true;
      const searchMatch = query ? m.qr_code_id.toLowerCase().includes(query) : true;
      return wardMatch && searchMatch;
    });
  }, [manholes, wardFilter, search]);

  // Grouped-by-ward view only makes sense with no active filter — once an
  // admin has narrowed to one ward or a search term, a single flat
  // (paginated) list of the matches is more useful than nested headers.
  const groups = useMemo(() => {
    if (hasFilters) return null;
    const byWard = {};
    manholes.forEach((m) => {
      if (!byWard[m.ward]) byWard[m.ward] = [];
      byWard[m.ward].push(m);
    });
    return Object.entries(byWard)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ward, rows]) => [ward, [...rows].sort((a, b) => compareManholeId(a.qr_code_id, b.qr_code_id))]);
  }, [manholes, hasFilters]);

  const flatSorted = useMemo(
    () => [...filtered].sort((a, b) => compareManholeId(a.qr_code_id, b.qr_code_id)),
    [filtered]
  );

  async function handleSingle(manhole) {
    setBusyId(manhole.id);
    setError('');
    try {
      await api.downloadQrLabel(manhole.id, `${manhole.qr_code_id}-qr-label.svg`);
    } catch (err) {
      setError(err.message || 'Unable to generate the QR label.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleBulk() {
    setBulkBusy(true);
    setError('');
    try {
      // Respects the ward filter — exporting "just this ward's labels for
      // printing" is the common case, not all-or-nothing. Deliberately does
      // not factor in the manhole-ID search box: a search is for finding one
      // manhole to act on individually, not for scoping a bulk print run.
      await api.downloadQrBulk(wardFilter || undefined);
    } catch (err) {
      setError(err.message || 'Unable to generate QR labels.');
    } finally {
      setBulkBusy(false);
    }
  }

  function clearFilters() {
    setWardFilter('');
    setSearch('');
  }

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div className="mono" style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-muted)' }}>Manhole tags</div>
          <div className="display" style={{ fontSize: 32, fontWeight: 700 }}>QR codes</div>
          <p style={{ fontSize: 13.5, color: 'var(--ink-secondary)', marginTop: 6, maxWidth: 560, lineHeight: 1.5 }}>
            Each label encodes a scan link tied to the manhole's private token — never the manhole id itself — so a
            photographed or reused sticker can only identify a manhole, not open a permit against it.
          </p>
          <p style={{ fontSize: 13, color: 'var(--status-warning)', marginTop: 8, maxWidth: 560, lineHeight: 1.5 }}>
            GPS coordinates below come from seed data and never change on their own — set each manhole's real
            coordinates here, or every scan there will show as a large distance mismatch.
          </p>
        </div>
        <Button onClick={handleBulk} disabled={bulkBusy || loading}>
          {bulkBusy
            ? 'Preparing…'
            : wardFilter
            ? `Download ${wardFilter} labels (.zip)`
            : 'Download all labels (.zip)'}
        </Button>
      </div>

      <Card padding={16}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'block' }}>
            <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Ward</div>
            <select value={wardFilter} onChange={(e) => setWardFilter(e.target.value)} style={selectStyle}>
              <option value="">All wards</option>
              {wards.map((ward) => (
                <option key={ward} value={ward}>{ward}</option>
              ))}
            </select>
          </label>
          <label style={{ display: 'block', flex: '1 1 220px' }}>
            <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Search manhole ID</div>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="e.g. MH-1102"
              style={{ ...selectStyle, width: '100%' }}
            />
          </label>
          {hasFilters && (
            <Button variant="secondary" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      </Card>

      {error && <div style={{ color: 'var(--status-critical)', fontSize: 13.5 }}>{error}</div>}

      {loading && (
        <Card padding={18}>
          <div style={{ color: 'var(--ink-secondary)' }}>Loading manholes…</div>
        </Card>
      )}

      {!loading && hasFilters && (
        <Card padding={18}>
          {flatSorted.length === 0 ? (
            <div style={{ color: 'var(--ink-muted)', fontSize: 14 }}>No manholes match this filter.</div>
          ) : (
            <ManholeList
              title={wardFilter ? `${wardFilter} (${flatSorted.length})` : `Search results (${flatSorted.length})`}
              rows={flatSorted}
              busyId={busyId}
              editingId={editingId}
              onDownload={handleSingle}
              onToggleEdit={(id) => setEditingId(editingId === id ? null : id)}
              onSaved={() => {
                setEditingId(null);
                load();
              }}
            />
          )}
        </Card>
      )}

      {!loading && !hasFilters && groups && (
        <div style={{ display: 'grid', gap: 18 }}>
          {groups.map(([ward, rows]) => (
            <Card key={ward} padding={18}>
              <ManholeList
                title={`${ward} (${rows.length})`}
                rows={rows}
                busyId={busyId}
                editingId={editingId}
                onDownload={handleSingle}
                onToggleEdit={(id) => setEditingId(editingId === id ? null : id)}
                onSaved={() => {
                  setEditingId(null);
                  load();
                }}
              />
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// Shared list body for both the grouped-by-ward view and the filtered flat
// view — same header, same windowed "Show more" pagination, same row markup.
// `rows` is assumed already sorted by the caller.
function ManholeList({ title, rows, busyId, editingId, onDownload, onToggleEdit, onSaved }) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  // Reset the window whenever the underlying row set changes (new ward group
  // rendered, filter narrowed) — otherwise a "Show more" click on one group
  // could leave a stale, too-large window applied to a different, smaller set.
  useEffect(() => setVisibleCount(PAGE_SIZE), [rows]);

  const visible = rows.slice(0, visibleCount);
  const remaining = rows.length - visible.length;

  return (
    <div>
      <div className="display" style={{ fontSize: 15, fontWeight: 700, marginBottom: 12, color: 'var(--ink-secondary)' }}>
        {title}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: 'var(--ink-muted)', fontSize: 12, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
              <th style={thStyle}>Manhole</th>
              <th style={thStyle}>Ward</th>
              <th style={thStyle}>GPS location</th>
              <th style={thStyle}>Action</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((manhole) => (
              <RowWithEditor
                key={manhole.id}
                manhole={manhole}
                busy={busyId === manhole.id}
                editing={editingId === manhole.id}
                onDownload={() => onDownload(manhole)}
                onToggleEdit={() => onToggleEdit(manhole.id)}
                onSaved={onSaved}
              />
            ))}
          </tbody>
        </table>
      </div>
      {remaining > 0 && (
        <div style={{ marginTop: 14, textAlign: 'center' }}>
          <Button variant="secondary" size="sm" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}>
            Show {Math.min(remaining, PAGE_SIZE)} more ({remaining} left)
          </Button>
        </div>
      )}
    </div>
  );
}

function RowWithEditor({ manhole, busy, editing, onDownload, onToggleEdit, onSaved }) {
  return (
    <>
      <tr style={{ borderTop: '1px solid var(--border-hairline)', fontSize: 14 }}>
        <td style={tdStyle}>{manhole.qr_code_id}</td>
        <td style={tdStyle}>{manhole.ward}</td>
        <td style={tdStyle} className="mono">
          {manhole.lat != null && manhole.lng != null ? `${manhole.lat.toFixed(4)}, ${manhole.lng.toFixed(4)}` : '—'}
        </td>
        <td style={{ ...tdStyle, display: 'flex', gap: 8 }}>
          <Button size="sm" disabled={busy} onClick={onDownload}>
            {busy ? 'Preparing…' : 'Download label'}
          </Button>
          <Button size="sm" variant="secondary" onClick={onToggleEdit}>
            {editing ? 'Cancel' : 'Set location'}
          </Button>
        </td>
      </tr>
      {editing && (
        <tr>
          <td colSpan={4} style={{ padding: '4px 12px 16px' }}>
            <LocationEditor manhole={manhole} onSaved={onSaved} />
          </td>
        </tr>
      )}
    </>
  );
}

function LocationEditor({ manhole, onSaved }) {
  const [lat, setLat] = useState(manhole.lat ?? '');
  const [lng, setLng] = useState(manhole.lng ?? '');
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');

  async function handleSave() {
    setSaving(true);
    setError('');
    try {
      await api.updateManholeLocation(manhole.id, lat, lng);
      onSaved();
    } catch (err) {
      setError(err.message || 'Unable to save location.');
    } finally {
      setSaving(false);
    }
  }

  function useCurrentLocation() {
    setError('');
    if (!navigator.geolocation) {
      setError('Location is not supported in this browser.');
      return;
    }
    // Browsers only expose geolocation on a "secure context": HTTPS, or the
    // literal host `localhost`/`127.0.0.1`. Visiting the dev server by its
    // LAN IP (e.g. http://192.168.x.x:3000, common when testing from a
    // phone on the same network) is neither — getCurrentPosition then fails
    // immediately with a PERMISSION_DENIED-shaped error that has nothing to
    // do with the site's actual permission setting, and the old generic
    // "permission was denied, check your browser's site settings" message
    // sent someone looking in exactly the wrong place. Checked explicitly so
    // that case gets its own, actionable message instead.
    if (!window.isSecureContext) {
      setError(
        `Location requires HTTPS (or "localhost") — this page is open at ${window.location.origin}, which the browser won't grant location access to. Use https://, or open this via localhost.`
      );
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude);
        setLng(pos.coords.longitude);
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        // The native err.message (e.g. "User denied Geolocation",
        // "Timeout expired") is appended so a failure that doesn't match one
        // of the three known codes still tells you something concrete
        // instead of just "could not read your current location" — that
        // catch-all previously gave no way to tell what actually went wrong.
        if (err.code === err.PERMISSION_DENIED) {
          setError('Location permission was denied. Check your browser\'s site settings and allow location for this page, then try again.');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setError(`Your device could not determine a location right now.${err.message ? ` (${err.message})` : ''}`);
        } else if (err.code === err.TIMEOUT) {
          setError('Location request timed out. Try again.');
        } else {
          setError(`Could not read your current location.${err.message ? ` (${err.message})` : ''}`);
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }

  return (
    <Card padding={14} style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
      <label style={{ display: 'block' }}>
        <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 4 }}>Latitude</div>
        <input
          type="number"
          step="any"
          value={lat}
          onChange={(e) => setLat(e.target.value)}
          style={{ width: 140, padding: '8px 10px', border: '1px solid var(--border-hairline)', borderRadius: 6, background: 'var(--surface-2)', color: 'var(--ink-primary)', fontSize: 13 }}
        />
      </label>
      <label style={{ display: 'block' }}>
        <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 4 }}>Longitude</div>
        <input
          type="number"
          step="any"
          value={lng}
          onChange={(e) => setLng(e.target.value)}
          style={{ width: 140, padding: '8px 10px', border: '1px solid var(--border-hairline)', borderRadius: 6, background: 'var(--surface-2)', color: 'var(--ink-primary)', fontSize: 13 }}
        />
      </label>
      <Button size="sm" variant="secondary" disabled={locating} onClick={useCurrentLocation}>
        {locating ? 'Locating…' : 'Use my current location'}
      </Button>
      <Button size="sm" disabled={saving || lat === '' || lng === ''} onClick={handleSave}>
        {saving ? 'Saving…' : 'Save location'}
      </Button>
      {error && <div style={{ fontSize: 12, color: 'var(--status-critical)', width: '100%' }}>{error}</div>}
    </Card>
  );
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

const selectStyle = {
  background: 'var(--surface-2)',
  color: 'var(--ink-primary)',
  border: '1px solid var(--border-hairline)',
  borderRadius: 8,
  padding: '9px 10px',
  fontSize: 13.5,
  minHeight: 40,
};
