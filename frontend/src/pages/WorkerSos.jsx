import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import Button from '../components/ui/Button';

// Opened from the entry SMS on an unknown device — same "no login, light
// surface, one-shot page" treatment as WorkerConfirm.jsx. Deliberately
// tap-to-act, not fire-on-load like EscalationAck.jsx: unlike an
// acknowledgement, tapping here actively escalates and texts the
// supervisor, so an accidental page load (link preview, browser prefetch)
// must not trigger it on its own — only a real tap does.
export default function WorkerSos() {
  const { token } = useParams();
  const [state, setState] = useState('idle'); // idle | sending | done | invalid | inactive
  const [message, setMessage] = useState('');

  async function handleSos() {
    setState('sending');
    try {
      await api.triggerSos(token);
      setState('done');
    } catch (err) {
      if (err.status === 409) {
        setState('inactive');
        setMessage('This permit is no longer active — this link no longer applies.');
      } else {
        setState('invalid');
        setMessage('This link is not valid.');
      }
    }
  }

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
              Alert sent to your supervisor.
            </div>
            <p style={{ fontSize: 14, color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
              Stay where you are if it's safe to do so. If you can tap this link again, it will
              re-send the alert.
            </p>
          </>
        ) : state === 'invalid' || state === 'inactive' ? (
          <>
            <div style={{ fontSize: 40, color: 'var(--status-critical)', marginBottom: 14 }}>⚠</div>
            <p style={{ fontSize: 15, lineHeight: 1.6, marginBottom: 20, color: 'var(--ink-primary)' }}>{message}</p>
            <p style={{ fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
              If you still need help, call your supervisor directly.
            </p>
          </>
        ) : (
          <>
            <div className="display" style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.4, marginBottom: 28, color: 'var(--ink-primary)' }}>
              Having a problem down there?
            </div>
            {/* The one thing this page exists for — same oversized-button
                treatment as WorkerConfirm.jsx's "I'm Safe", since this is
                the same class of action: the single most important tap on
                the page, done one-handed, possibly under stress. */}
            <Button
              fullWidth
              size="lg"
              disabled={state === 'sending'}
              onClick={handleSos}
              style={{ minHeight: 76, fontSize: 20, borderRadius: 16, background: 'var(--status-critical)', borderColor: 'var(--status-critical)' }}
            >
              {state === 'sending' ? 'Sending alert…' : 'Get Help Now'}
            </Button>
            <p style={{ fontSize: 12, color: 'var(--ink-muted)', lineHeight: 1.5, marginTop: 14 }}>
              This immediately alerts your supervisor. Only tap if you actually need help.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
