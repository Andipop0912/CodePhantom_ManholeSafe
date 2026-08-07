import { useEffect, useState } from 'react';

/**
 * Circular "pressure gauge" progress ring used for the one orchestrated
 * animated moment in the system: the escalation timer.
 * elapsedSeconds / thresholdSeconds crossing 1.0 shifts amber -> red.
 */
// label/sublabel let a caller override the default HH:MM:SS readout — used
// by the supervisor's countdown-to-escalation ring, which shows a plain
// "MM:SS" / "until supervisor alert" pair instead of an elapsed-time clock.
export default function TimerRing({ elapsedSeconds, thresholdSeconds = 3600, size = 96, label: labelOverride, sublabel }) {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const listener = (e) => setReducedMotion(e.matches);
    mq.addEventListener?.('change', listener);
    return () => mq.removeEventListener?.('change', listener);
  }, []);

  const ratio = Math.min(elapsedSeconds / thresholdSeconds, 1);
  const overdue = elapsedSeconds >= thresholdSeconds;
  const color = overdue ? 'var(--status-critical)' : 'var(--accent)';

  const h = Math.floor(elapsedSeconds / 3600);
  const m = Math.floor((elapsedSeconds % 3600) / 60);
  const s = Math.floor(elapsedSeconds % 60);
  const defaultLabel = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  const label = labelOverride ?? defaultLabel;

  if (reducedMotion) {
    return (
      <div style={{ textAlign: 'center' }}>
        <div className="mono" style={{ fontWeight: 600, color, fontSize: 15 }}>
          {label}
        </div>
        {sublabel && <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginTop: 2 }}>{sublabel}</div>}
      </div>
    );
  }

  const r = (size - 10) / 2;
  const circumference = 2 * Math.PI * r;
  const offset = circumference * (1 - ratio);

  return (
    <div style={{ position: 'relative', width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--surface-3)"
          strokeWidth="6"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: 'stroke-dashoffset 1s linear, stroke 0.6s ease' }}
        />
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          padding: 4,
        }}
      >
        <div
          className="mono"
          style={{
            // Base size scales with the ring itself; a long label (e.g. an
            // "H:MM:SS" readout on a multi-hour job-specific timer) then
            // shrinks further so it never overflows the ring's own circle.
            fontSize:
              (size < 80 ? 11 : size < 140 ? 13 : 22) * (label.length > 7 ? 7 / label.length : 1),
            fontWeight: 700,
            color,
            lineHeight: 1.1,
            maxWidth: size - 20,
            whiteSpace: 'nowrap',
          }}
        >
          {label}
        </div>
        {sublabel && (
          <div style={{ fontSize: size < 140 ? 9.5 : 11.5, color: 'var(--ink-muted)', marginTop: 3, lineHeight: 1.2, maxWidth: size - 24 }}>
            {sublabel}
          </div>
        )}
      </div>
    </div>
  );
}
