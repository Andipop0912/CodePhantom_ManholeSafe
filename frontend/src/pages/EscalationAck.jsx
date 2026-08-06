import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api';

// Opened from an escalation SMS on an unknown device — same "no login,
// light surface, one-shot page" treatment as WorkerConfirm.jsx. Unlike
// worker confirmation, there's no preceding fact-block preview: the only
// action here is "acknowledge," which doesn't change permit status or
// unlock anything, so there's nothing sensitive enough to gate behind a
// second tap. Acknowledging fires immediately on load.
export default function EscalationAck() {
  const { level, token } = useParams();
  const [state, setState] = useState('loading'); // loading | done | already | invalid
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const res = await api.acknowledgeEscalation(level, token);
        setResult(res.data);
        setState('done');
      } catch (err) {
        if (err.status === 409) {
          setState('already');
          setMessage('This alert was already acknowledged.');
        } else {
          setState('invalid');
          setMessage('This acknowledgement link is not valid.');
        }
      }
    })();
  }, [level, token]);

  const levelLabel = level === 'l2' ? 'Level 2 (Nodal)' : 'Level 1 (Supervisor)';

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
        {state === 'loading' && <div style={{ fontSize: 14, color: 'var(--ink-muted)' }}>Recording acknowledgement…</div>}

        {(state === 'done' || state === 'already') && (
          <>
            <div style={{ fontSize: 44, color: 'var(--status-good)', marginBottom: 14 }}>✓</div>
            <div className="display" style={{ fontSize: 20, fontWeight: 700, color: 'var(--status-good)', marginBottom: 8 }}>
              {state === 'done' ? 'Acknowledged' : 'Already acknowledged'}
            </div>
            <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--ink-secondary)', marginBottom: 4 }}>
              {levelLabel} escalation — this does not close the permit.
              {' '}Please continue to resolve the underlying issue.
            </p>
            {result?.acked_at && (
              <div className="mono" style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 10 }}>
                {result.acked_by} · {new Date(result.acked_at).toLocaleString()}
              </div>
            )}
          </>
        )}

        {state === 'invalid' && (
          <>
            <div style={{ fontSize: 40, color: 'var(--status-critical)', marginBottom: 14 }}>⚠</div>
            <p style={{ fontSize: 15, lineHeight: 1.6, color: 'var(--ink-primary)' }}>{message}</p>
          </>
        )}
      </div>
    </div>
  );
}
