// A pulse keyframe used only by this component isn't worth adding to the
// shared tokens.css, so it's declared here and injected into <head> once
// (module-level flag) the first time any Skeleton mounts, rather than on
// every instance.
let pulseInjected = false;
function ensurePulseKeyframes() {
  if (pulseInjected || typeof document === 'undefined') return;
  const styleTag = document.createElement('style');
  styleTag.textContent =
    '@keyframes manholesafe-skeleton-pulse { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }';
  document.head.appendChild(styleTag);
  pulseInjected = true;
}

// Generic placeholder for content that hasn't loaded yet. Purely decorative
// (aria-hidden) — the loading state itself should be announced by whatever
// live region wraps the section using it, same pattern as LoadingSpinner.
//
// variant: 'block' (default, a rectangular placeholder — card/photo/chart),
// 'text' (one or more line placeholders, last line narrower), or 'circle'
// (avatar/icon placeholder).
export default function Skeleton({ variant = 'block', width, height, radius, lines = 1, style }) {
  ensurePulseKeyframes();

  const base = {
    background: 'var(--surface-2)',
    animation: 'manholesafe-skeleton-pulse 1.4s ease-in-out infinite',
  };

  if (variant === 'circle') {
    const diameter = width || height || 40;
    return (
      <span
        aria-hidden="true"
        style={{ ...base, display: 'inline-block', width: diameter, height: diameter, borderRadius: '50%', ...style }}
      />
    );
  }

  if (variant === 'text') {
    return (
      <span
        aria-hidden="true"
        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', width: width || '100%', ...style }}
      >
        {Array.from({ length: Math.max(1, lines) }).map((_, i) => (
          <span
            key={i}
            style={{
              ...base,
              display: 'block',
              height: height || 12,
              borderRadius: radius || 'var(--radius-sm)',
              width: i === lines - 1 && lines > 1 ? '70%' : '100%',
            }}
          />
        ))}
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      style={{
        ...base,
        display: 'block',
        width: width || '100%',
        height: height || 80,
        borderRadius: radius || 'var(--radius-md)',
        ...style,
      }}
    />
  );
}
