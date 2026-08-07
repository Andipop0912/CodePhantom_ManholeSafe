const SIZE_PX = { sm: 16, md: 24, lg: 40 };

// Reuses the @keyframes spin already defined once in tokens.css (the PPE/QR
// loading states used it directly) rather than declaring a second spinner
// animation. role="status" + a visually-hidden label so screen readers get
// "Loading" instead of silence; the ring itself is aria-hidden.
export default function LoadingSpinner({ size = 'md', label = 'Loading', color, style }) {
  const px = SIZE_PX[size] || SIZE_PX.md;
  const thickness = Math.max(2, Math.round(px / 8));

  return (
    <span
      role="status"
      aria-live="polite"
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', ...style }}
    >
      <span
        aria-hidden="true"
        style={{
          display: 'inline-block',
          width: px,
          height: px,
          borderRadius: '50%',
          border: `${thickness}px solid var(--surface-3)`,
          borderTopColor: color || 'var(--accent)',
          animation: 'spin 0.8s linear infinite',
        }}
      />
      <span className="visually-hidden">{label}</span>
    </span>
  );
}
