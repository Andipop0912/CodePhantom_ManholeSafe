import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import Button from '../components/ui/Button';

// Opened from an SMS link on an unknown device — deliberately kept on the
// light surface (data-theme="light") rather than the app's default dark
// chrome, since it's a one-shot page with no navigation context to signal
// "this is ManholeSafe" the way the dark dashboards do.
export default function WorkerConfirm() {
  const { token } = useParams();
  const [preview, setPreview] = useState(null);
  const [previewState, setPreviewState] = useState('loading'); // loading | ready | already | expired | invalid
  const [state, setState] = useState('idle'); // idle | locating | loading | done | already | expired | invalid
  const [message, setMessage] = useState('');
  const [data, setData] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await api.getPermitPreview(token);
        setPreview(res);
        setPreviewState('ready');
      } catch (err) {
        if (err.status === 409) {
          setPreviewState('already');
          setMessage('This safety confirmation was already recorded.');
        } else if (err.message.includes('expired') || err.status === 401) {
          setPreviewState('expired');
          setMessage('The safety confirmation window for this entry has closed.');
        } else {
          setPreviewState('invalid');
          setMessage('This safety confirmation link is not valid.');
        }
      }
    })();
  }, [token]);

  // Best-effort location capture from the worker's own device. Always resolves,
  // never rejects: this runs on the safety-confirmation path, so a denied
  // permission or a slow fix must degrade to "confirm without coordinates"
  // rather than stall or fail the confirmation. The 8s cap matches the
  // supervisor flow's GPS timeout.
  function captureCoords() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 8000 }
      );
    });
  }

  async function handleConfirm() {
    setState('locating');
    try {
      const coords = await captureCoords();
      setState('loading');
      const res = await api.confirmPermit(token, coords);
      setData(res.data);
      setState('done');
    } catch (err) {
      if (err.status === 409) {
        setState('already');
        setMessage('This safety confirmation was already recorded.');
      } else if (err.message.includes('expired') || err.status === 401) {
        setState('expired');
        setMessage('The safety confirmation window for this entry has closed.');
      } else {
        setState('invalid');
        setMessage('This safety confirmation link is not valid.');
      }
    }
  }

  const isPending = previewState === 'ready' && state !== 'done' && state !== 'already' && state !== 'expired' && state !== 'invalid';
  const isBusy = state === 'loading' || state === 'locating';

  return (
    <div
      data-theme="light"
      style={{
        minHeight: '100vh',
        background: 'var(--surface-0)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div style={{ width: '100%', maxWidth: 380, textAlign: 'center' }}>
        {state === 'done' ? (
          <>
            <div style={{ fontSize: 44, color: 'var(--status-good)', marginBottom: 14 }}>✓</div>
            <div className="display" style={{ fontSize: 22, fontWeight: 700, color: 'var(--status-good)', marginBottom: 8 }}>
              Thank you — stay safe.
            </div>
            {data && (
              <div className="mono" style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 10 }}>
                {data.manhole_id} · confirmed {new Date(data.confirmed_at).toLocaleTimeString()}
              </div>
            )}
          </>
        ) : previewState === 'loading' ? (
          <div style={{ fontSize: 14, color: 'var(--ink-muted)' }}>Loading safety check…</div>
        ) : isPending ? (
          <>
            <div className="display" style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.4, marginBottom: 28, color: 'var(--ink-primary)' }}>
              Confirm you are safely out of Manhole {preview?.manhole_id}
            </div>
            {/* The one thing this entire page exists for — sized well past
                the app's normal "lg" button so it is unmistakably the
                largest, most obvious thing on the screen, tappable without
                scrolling on any phone. */}
            <Button
              fullWidth
              size="lg"
              disabled={isBusy}
              onClick={handleConfirm}
              style={{ minHeight: 76, fontSize: 20, borderRadius: 16 }}
            >
              {state === 'locating' ? 'Getting your location…' : state === 'loading' ? 'Confirming…' : "I'm Safe"}
            </Button>
            {/* Stated up front rather than as a silent background capture:
                the worker is the one being located, so they should know it is
                happening — and know that refusing still lets them confirm. */}
            <p style={{ fontSize: 12, color: 'var(--ink-muted)', lineHeight: 1.5, marginTop: 14 }}>
              Your location is recorded with this confirmation. If you decline location access, your
              confirmation is still accepted.
            </p>
          </>
        ) : (
          <>
            <div style={{ fontSize: 40, color: 'var(--status-critical)', marginBottom: 14 }}>⚠</div>
            <p style={{ fontSize: 15, lineHeight: 1.6, marginBottom: 20, color: 'var(--ink-primary)' }}>{message}</p>
          </>
        )}
      </div>
    </div>
  );
}
