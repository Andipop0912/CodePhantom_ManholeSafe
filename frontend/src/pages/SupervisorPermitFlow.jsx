import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, getUser } from '../api';
import QrScanStep from '../components/QrScanStep';
import ScannerErrorBoundary from '../components/ScannerErrorBoundary';
import CameraCapture from '../components/CameraCapture';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { toPlainErrorMessage } from '../utils/errorMessages';

// Named steps an admin/supervisor actually experiences, in order, per mode.
// 'resolving' is a sub-state of Scan (still step 1), and 'done' isn't counted
// — it's the destination, not a step to complete. Exit has no worker-details
// step (the phone number was already captured at entry) and its photo step is
// optional, so it isn't numbered on that path either — see nextStepAfterGps.
const OPEN_STEPS = ['scan', 'gps', 'photo', 'phone', 'submit'];
const EXIT_STEPS = ['scan', 'gps', 'submit'];

function stepProgress(mode, step) {
  const sequence = mode === 'open' ? OPEN_STEPS : EXIT_STEPS;
  const normalized = step === 'resolving' ? 'scan' : step;
  const index = sequence.indexOf(normalized);
  if (index === -1) return null;
  return { current: index + 1, total: sequence.length };
}

// Purely visual (fade-in on step change, the step-dot fill/scale states) —
// injected once so multiple mounts of this flow (open, then later exit on
// the same job) don't duplicate the stylesheet. No behavior here, only
// styling: nothing in this block reads or writes any of the flow's state.
let permitFlowStylesInjected = false;
function ensurePermitFlowStyles() {
  if (permitFlowStylesInjected || typeof document === 'undefined') return;
  const styleTag = document.createElement('style');
  styleTag.textContent = `
    @keyframes ms-step-fade-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
    .ms-step-screen { animation: ms-step-fade-in 220ms ease; }
    .ms-step-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--surface-3);
      transition: background 180ms ease, transform 180ms ease;
    }
    .ms-step-dot[data-state='done'] { background: var(--status-good); }
    .ms-step-dot[data-state='current'] { background: var(--accent); transform: scale(1.35); }
  `;
  document.head.appendChild(styleTag);
  permitFlowStylesInjected = true;
}

// Always-visible "Step X of Y" plus a dot-per-step progress strip, so a
// supervisor mid-flow, one-handed and under time pressure, never has to
// guess how much is left or scan back through text to find their place.
function StepIndicator({ mode, step }) {
  ensurePermitFlowStyles();
  const progress = stepProgress(mode, step);
  if (!progress) return null;
  return (
    <div style={{ marginBottom: 10 }}>
      <div
        className="mono"
        style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)', letterSpacing: '0.04em', marginBottom: 6 }}
      >
        Step {progress.current} of {progress.total}
      </div>
      <div style={{ display: 'flex', gap: 6 }} aria-hidden="true">
        {Array.from({ length: progress.total }).map((_, i) => (
          <span
            key={i}
            className="ms-step-dot"
            data-state={i + 1 < progress.current ? 'done' : i + 1 === progress.current ? 'current' : 'upcoming'}
          />
        ))}
      </div>
    </div>
  );
}

// Mirrors backend/src/utils/phone.js: compare the last 10 significant digits,
// so "+919876543210", "09876543210" and "9876543210" are recognised as the
// same number. This is a duplicate of the server rule on purpose — the server
// is the enforcement point, this only moves the failure earlier so a supervisor
// finds out while typing rather than after capturing a photo and submitting.
function sameLast10(a, b) {
  const norm = (v) => {
    const digits = String(v ?? '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : null;
  };
  const na = norm(a);
  const nb = norm(b);
  return na !== null && na === nb;
}

export default function SupervisorPermitFlow({ mode }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [step, setStep] = useState(mode === 'open' ? 'scan' : 'active_screen');
  const [qrToken, setQrToken] = useState('');
  const [scannedManhole, setScannedManhole] = useState(null);
  const [scanMethod, setScanMethod] = useState('camera');
  const [coords, setCoords] = useState(null);
  const [gpsStatus, setGpsStatus] = useState('');
  const [gpsBlocked, setGpsBlocked] = useState(false);
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState('');
  const [workerPhone, setWorkerPhone] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [permitEntry, setPermitEntry] = useState(null);
  const [loadingPermit, setLoadingPermit] = useState(mode === 'exit');
  const [secondsLeft, setSecondsLeft] = useState(null);
  const isOnline = useOnlineStatus();

  // Warn before an accidental tab close/refresh/back-navigation loses
  // in-progress work — a scanned QR, captured GPS, or a taken photo that
  // hasn't been submitted yet. Only armed once the supervisor has actually
  // started (past 'scan') and only until the flow reaches a real endpoint
  // ('done', or the exit flow's own starting 'active_screen' before Log
  // Exit is even tapped) — never fires after a successful submit, and never
  // touches navigation itself, only the browser's native "are you sure"
  // prompt on beforeunload.
  useEffect(() => {
    const inProgress = step !== 'scan' && step !== 'active_screen' && step !== 'done';
    if (!inProgress) return undefined;

    const handler = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [step]);

  // Fetch permit entry if we are in exit mode to get entry time and show active status
  useEffect(() => {
    if (mode === 'exit') {
      async function fetchPermit() {
        try {
          const res = await api.getPermitByWorkOrder(id);
          setPermitEntry(res);
        } catch (err) {
          setError('Could not retrieve active permit details.');
        } finally {
          setLoadingPermit(false);
        }
      }
      fetchPermit();
    }
  }, [id, mode]);

  // Live countdown pulled from the server-computed deadline
  // (permitEntry.entry_deadline = entry_time + the L1 escalation timer the
  // backend job actually polls against). Not a client-side guess, and not
  // reset by a page refresh — the deadline is a fixed instant fetched fresh
  // from the server on every mount.
  useEffect(() => {
    if (!permitEntry?.entry_deadline || step !== 'active_screen') return;

    const deadline = new Date(permitEntry.entry_deadline).getTime();

    const tick = () => {
      const remaining = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
      setSecondsLeft(remaining);
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [permitEntry, step]);

  // The printed QR encodes a full URL (https://<domain>/scan/<qr_token>), not
  // the raw manhole id — extract the token whether the scanner returns the
  // full URL or (via the manual-entry fallback) just the bare token.
  function extractQrToken(scanned) {
    const trimmed = scanned.trim();
    const match = trimmed.match(/\/scan\/([^/?#]+)/);
    return match ? match[1] : trimmed;
  }

  async function handleScan(scanned, method) {
    const token = extractQrToken(scanned);
    setError('');
    setScanMethod(method);
    setStep('resolving');
    try {
      // Pure identity lookup — confirms which manhole this code points to and
      // lets us show it to the supervisor. It carries no authorization: the
      // real checks (does this supervisor's work order match this manhole)
      // run server-side on the actual open/exit submission below.
      const manhole = await api.resolveScan(token);
      setQrToken(token);
      setScannedManhole(manhole);
      setStep('gps');
      // GPS capture starts immediately on either path, camera scan or
      // manual entry — same trigger point, no delay either way.
      captureGpsAuto(method);
    } catch (err) {
      setScannedManhole(null);
      setError(
        err.status === 404
          ? "Unrecognized code. Rescan the manhole QR tag, or if entering manually, paste the full scan link — the printed manhole ID under the QR (e.g. \"MH-1102\") isn't the code the system checks."
          : toPlainErrorMessage(err.message)
      );
      setStep('scan');
    }
  }

  // Manual code entry has no camera-proximity signal at all — the supervisor
  // typed a code instead of physically pointing a camera at the tag. GPS is
  // the only remaining physical-presence signal for that path, so it can't
  // be allowed to silently degrade to location_missing=true the way the
  // camera-scan path can. Camera scan keeps the tolerant fallback.
  // The entry photo is mandatory (it's the only PPE evidence for the whole
  // permit), so the open flow always routes through the photo step. At exit the
  // photo is optional — the safety-critical evidence there is the worker's own
  // "I'm safe" confirmation, not a second photo — so the exit flow goes
  // straight to review, where the photo is offered as an explicit extra.
  const nextStepAfterGps = () => (mode === 'open' ? 'photo' : 'submit');

  function captureGpsAuto(method) {
    setGpsBlocked(false);
    setGpsStatus('Capturing GPS location...');
    if (!navigator.geolocation) {
      if (method === 'manual') {
        setGpsStatus('');
        setGpsBlocked(true);
        return;
      }
      setGpsStatus('Location is not supported on this device. Proceeding with missing GPS status.');
      setTimeout(() => setStep(nextStepAfterGps()), 1500);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setGpsStatus('Location captured successfully!');
        setTimeout(() => setStep(nextStepAfterGps()), 800);
      },
      (err) => {
        setCoords(null);
        if (method === 'manual') {
          setGpsStatus('');
          setGpsBlocked(true);
          return;
        }
        setGpsStatus('GPS acquisition failed or denied. Proceeding with missing GPS status.');
        setTimeout(() => setStep(nextStepAfterGps()), 2000);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  function handleCapture(file, previewUrl) {
    setPhotoFile(file);
    setPhotoPreview(previewUrl);
  }

  async function handleSubmit() {
    setSubmitting(true);
    setError('');
    try {
      const formData = new FormData();
      formData.append('work_order_id', id);
      formData.append('qr_token', qrToken);
      if (coords) {
        formData.append('lat', coords.lat);
        formData.append('lng', coords.lng);
      }
      // Optional at exit (see nextStepAfterGps): the multipart field is simply
      // omitted when no photo was taken, and the server skips the exit PPE
      // check rather than recording a failed one.
      if (photoFile) formData.append('photo', photoFile);

      if (mode === 'open') {
        // Validation of worker phone format
        const phoneRegex = /^\+?[1-9]\d{9,14}$/;
        if (!phoneRegex.test(workerPhone)) {
          throw new Error('Worker phone must be a valid format (e.g. +919876543210).');
        }
        formData.append('worker_phone', workerPhone);

        if (emergencyPhone) {
          if (!phoneRegex.test(emergencyPhone)) {
            throw new Error('Emergency phone must be a valid format.');
          }
          formData.append('emergency_contact_phone', emergencyPhone);
        }
      }

      const res = mode === 'open' ? await api.openPermit(formData) : await api.exitPermit(formData);
      setResult(res);
      setStep('done');
    } catch (err) {
      setError(toPlainErrorMessage(err.message));
    } finally {
      setSubmitting(false);
    }
  }

  function formatTime(sec) {
    if (sec === null) return 'Calculating...';
    if (sec <= 0) return '00:00 (Overdue - Escalating)';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  if (loadingPermit) {
    return <Spinner label="Loading permit details…" />;
  }

  if (step === 'active_screen') {
    return (
      <Screen title="Active permit" onBack={() => navigate('/supervisor')}>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <Card padding={18} style={{ marginBottom: 20 }}>
          <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>
            {permitEntry?.workOrder?.manhole?.qr_code_id}
          </div>
          <div style={{ fontSize: 14, color: 'var(--ink-secondary)', display: 'grid', gap: 6, marginBottom: 14 }}>
            <div><strong style={{ color: 'var(--status-good)' }}>Status:</strong> In progress</div>
            <div><strong>Entry time:</strong> {new Date(permitEntry?.entry_time).toLocaleTimeString()}</div>
            <div><strong>Worker phone:</strong> {permitEntry?.worker_phone}</div>
          </div>
          <div style={{ borderTop: '1px dashed var(--border-hairline)', paddingTop: 12 }}>
            <div style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ink-muted)', marginBottom: 4 }}>
              Time remaining before escalation
              {/* permitEntry.entry_deadline is already the per-job deadline
                  (derived from this work order's own estimated_end_time when
                  it has one, else the global default) — this label just makes
                  that visible instead of leaving the countdown looking like a
                  generic, one-size-fits-all timer. */}
              {permitEntry?.workOrder?.estimated_end_time && (
                <span style={{ textTransform: 'none', letterSpacing: 'normal' }}> · job-specific timer</span>
              )}
            </div>
            <div className="mono" style={{ fontSize: 26, fontWeight: 700, color: secondsLeft <= 30 ? 'var(--status-critical)' : 'var(--ink-primary)' }}>
              {formatTime(secondsLeft)}
            </div>
          </div>
        </Card>

        <Button fullWidth size="lg" onClick={() => setStep('scan')} style={primaryActionStyle}>
          Log exit
        </Button>
      </Screen>
    );
  }

  if (step === 'scan') {
    return (
      <div>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <ScannerErrorBoundary
          fallback={
            <div>
              <ErrorBanner>The camera scanner hit an error and was stopped. You can still continue below.</ErrorBanner>
              <QrScanStep key="fallback" onScan={handleScan} onCancel={() => navigate('/supervisor')} cameraDisabled />
            </div>
          }
        >
          <QrScanStep onScan={handleScan} onCancel={() => navigate('/supervisor')} />
        </ScannerErrorBoundary>
      </div>
    );
  }

  if (step === 'resolving') {
    return (
      <Screen title="Identifying manhole" onBack={() => setStep('scan')} mode={mode} step={step}>
        <Spinner label="Looking up scanned code…" />
      </Screen>
    );
  }

  if (step === 'gps') {
    if (gpsBlocked) {
      return (
        <Screen title="Location required" onBack={() => setStep('scan')} mode={mode} step={step}>
          <div style={{ textAlign: 'center', padding: '12px 0' }}>
            <div style={{ fontSize: 32, marginBottom: 12 }}>⚠</div>
            <p style={{ fontSize: 14, color: 'var(--status-critical)', lineHeight: 1.6, marginBottom: 8, fontWeight: 600 }}>
              Location is required for a manually entered code.
            </p>
            <p style={{ fontSize: 13.5, color: 'var(--ink-secondary)', lineHeight: 1.5, marginBottom: 24 }}>
              A typed code has no camera-proximity signal, so GPS is the only remaining check that you're
              physically at the manhole. Allow location access and try again, or scan the QR code with the
              camera instead.
            </p>
            <div style={{ display: 'grid', gap: 10 }}>
              <Button fullWidth size="lg" onClick={() => captureGpsAuto('manual')}>
                Try location again
              </Button>
              <Button variant="secondary" fullWidth size="lg" onClick={() => setStep('scan')}>
                Scan QR code instead
              </Button>
            </div>
          </div>
        </Screen>
      );
    }
    return (
      <Screen title="Capturing GPS" onBack={() => setStep('scan')} mode={mode} step={step}>
        <Spinner label={gpsStatus} />
      </Screen>
    );
  }

  if (step === 'photo') {
    return (
      <Screen title="Evidence photo" onBack={() => setStep(mode === 'open' ? 'scan' : 'submit')} mode={mode} step={step}>
        {photoPreview ? (
          <>
            <img src={photoPreview} alt="Captured" style={{ width: '100%', borderRadius: 8, marginBottom: 14, border: '1px solid var(--border-hairline)' }} />
            <div style={{ display: 'flex', gap: 10 }}>
              <Button
                variant="secondary"
                fullWidth
                size="lg"
                onClick={() => {
                  setPhotoFile(null);
                  setPhotoPreview('');
                }}
              >
                Retake
              </Button>
              <Button fullWidth size="lg" onClick={() => setStep(mode === 'open' ? 'phone' : 'submit')}>
                Use photo
              </Button>
            </div>
          </>
        ) : (
          <>
            <p style={{ fontSize: 14, marginBottom: 16, color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
              Take a live photo of the {mode === 'open' ? 'worker entering' : 'worker exiting'} the manhole. The camera
              opens directly — there is no option to choose an existing photo.
              {mode === 'exit' && ' This photo is optional at exit — you can go back and log the exit without it.'}
            </p>
            <CameraCapture
              onCapture={handleCapture}
              onCancel={() => setStep(mode === 'open' ? 'scan' : 'submit')}
              label={mode === 'open' ? 'entry' : 'exit'}
            />
          </>
        )}
      </Screen>
    );
  }

  if (step === 'phone') {
    const isOwnNumber = sameLast10(workerPhone, getUser()?.phone);
    return (
      <Screen title="Worker details" onBack={() => setStep('photo')} mode={mode} step={step}>
        <p style={{ fontSize: 14, marginBottom: 16, color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
          Enter the worker's phone number. They will receive the safety confirmation SMS upon exit.
        </p>
        <div style={{ display: 'grid', gap: 14, marginBottom: 20 }}>
          <Field label="Worker phone *">
            <input
              type="tel"
              required
              placeholder="+919999999999"
              value={workerPhone}
              onChange={(e) => setWorkerPhone(e.target.value)}
              style={isOwnNumber ? { ...inputStyle, borderColor: 'var(--status-critical)' } : inputStyle}
            />
            {isOwnNumber && (
              <div style={{ fontSize: 12.5, color: 'var(--status-critical)', marginTop: 6, lineHeight: 1.5 }}>
                This is your own number. The worker's safety confirmation and the escalation alert must
                reach two different phones — enter the worker's number.
              </div>
            )}
          </Field>
          <Field label="Emergency contact phone (optional)">
            <input
              type="tel"
              placeholder="+918888888888"
              value={emergencyPhone}
              onChange={(e) => setEmergencyPhone(e.target.value)}
              style={inputStyle}
            />
          </Field>
        </div>
        <Button fullWidth size="lg" disabled={!workerPhone || isOwnNumber} onClick={() => setStep('submit')}>
          Continue
        </Button>
      </Screen>
    );
  }

  if (step === 'submit') {
    return (
      <Screen title={mode === 'open' ? 'Open permit' : 'Log exit'} onBack={() => setStep(mode === 'open' ? 'phone' : 'scan')} mode={mode} step={step}>
        <Card padding={16} style={{ marginBottom: 16, fontSize: 14, display: 'grid', gap: 6 }}>
          <div><strong>Manhole:</strong> {scannedManhole?.qr_code_id || '—'} {scannedManhole?.ward ? `· ${scannedManhole.ward}` : ''}</div>
          {coords ? (
            <div><strong>GPS location:</strong> Captured ({coords.lat.toFixed(4)}, {coords.lng.toFixed(4)})</div>
          ) : (
            <div style={{ color: 'var(--status-critical)' }}><strong>GPS location:</strong> Not captured (missing GPS)</div>
          )}
          {mode === 'open' && <div><strong>Worker phone:</strong> {workerPhone}</div>}
          {mode === 'exit' && (
            <div style={{ color: photoFile ? 'var(--ink-secondary)' : 'var(--ink-muted)' }}>
              <strong>Exit photo:</strong> {photoFile ? 'Attached' : 'Not attached (optional)'}
            </div>
          )}
        </Card>
        {/* Offered rather than required: the exit PPE check is advisory, and
            blocking an exit log on a camera that won't cooperate is a worse
            outcome than losing that one data point. */}
        {mode === 'exit' && (
          <Button variant="secondary" fullWidth size="lg" style={{ marginBottom: 12 }} onClick={() => setStep('photo')}>
            {photoFile ? 'Replace exit photo' : 'Add exit photo (optional)'}
          </Button>
        )}
        {error && <ErrorBanner>{error}</ErrorBanner>}
        {!isOnline && (
          <ErrorBanner>
            You're offline right now — this can't be submitted until your connection is back. Nothing has
            been lost; try again once you have signal.
          </ErrorBanner>
        )}
        {/* Primary action for the entire flow, so it gets the largest tap
            target on the page (not just size="lg") and a visible spinner —
            on a slow connection a plain disabled button with unchanged text
            reads as frozen, not "working". Also disabled while offline
            (rather than letting the request fail after a tap) since
            `submitting` already exists precisely to block a second tap from
            firing a duplicate request while the first is in flight. */}
        <Button fullWidth size="lg" disabled={submitting || !isOnline} onClick={handleSubmit} style={primaryActionStyle}>
          {submitting ? (
            <SpinnerInline label="Submitting…" />
          ) : !isOnline ? (
            'Waiting for connection…'
          ) : mode === 'open' ? (
            'Open permit'
          ) : (
            'Log exit'
          )}
        </Button>
      </Screen>
    );
  }

  if (step === 'done') {
    return (
      <div style={{ textAlign: 'center', paddingTop: 40 }}>
        <div style={{ fontSize: 40, color: 'var(--status-good)', marginBottom: 12 }}>✓</div>
        <div className="display" style={{ fontSize: 20, fontWeight: 700, marginBottom: 10 }}>
          {mode === 'open' ? 'Permit opened' : 'Exit logged — waiting for worker confirmation'}
        </div>
        <p style={{ fontSize: 14, color: 'var(--ink-secondary)', marginBottom: 24, lineHeight: 1.5 }}>
          {mode === 'open'
            ? 'Worker has been notified by SMS.'
            : 'The worker has been sent a confirmation link by SMS. The permit is not closed until they confirm — this is not the final step.'}
        </p>
        {!coords && (
          <div style={{ background: 'var(--surface-1)', border: '1px solid var(--status-critical)', padding: 12, borderRadius: 'var(--radius-md)', color: 'var(--status-critical)', fontSize: 13, marginBottom: 16, textAlign: 'left', lineHeight: 1.4 }}>
            Notice: No GPS coordinates were captured. The permit is allowed to proceed, but has been flagged with missing location.
          </div>
        )}
        {result?.location_warning && coords && (
          <p style={{ color: 'var(--status-warning)', fontSize: 13, marginBottom: 16 }}>
            ⚠ Recorded location was {result.distance_meters}m from the manhole — flagged for admin review.
          </p>
        )}
        <Button fullWidth size="lg" onClick={() => navigate('/supervisor')}>
          Back to today
        </Button>
      </div>
    );
  }

  return null;
}

// Simple rotating-ring spinner paired with a label, for use inside a Button
// while a submit is in flight — a disabled button whose text doesn't change
// still looks frozen on a slow connection without this.
function SpinnerInline({ label }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <span
        aria-hidden="true"
        style={{
          width: 16,
          height: 16,
          border: '2px solid currentColor',
          borderTopColor: 'transparent',
          borderRadius: '50%',
          opacity: 0.85,
          animation: 'spin 0.8s linear infinite',
        }}
      />
      {label}
    </span>
  );
}

// The four primary actions this flow exists to drive (Scan QR / Take Photo /
// Open Permit / Log Exit) get a larger tap target than the app's default —
// this is used one-handed, on-site, often in poor light or with gloves, where
// the standard 48px touch target leaves less margin for a mis-tap than the
// stakes justify.
const primaryActionStyle = { minHeight: 60, fontSize: 17 };

function Screen({ title, onBack, children, mode, step }) {
  return (
    <div className="ms-step-screen">
      <button onClick={onBack} style={backLink}>
        ← Back
      </button>
      {mode && step && <StepIndicator mode={mode} step={step} />}
      <div className="display" style={{ fontSize: 18, fontWeight: 700, margin: '10px 0 18px' }}>
        {title}
      </div>
      {children}
    </div>
  );
}

function Spinner({ label }) {
  return (
    <div style={{ textAlign: 'center', padding: '20px 0' }}>
      <div style={{ fontSize: 15, marginBottom: 16, lineHeight: 1.5, color: 'var(--ink-secondary)' }}>{label}</div>
      <div style={{ width: 28, height: 28, border: '3px solid var(--surface-3)', borderTopColor: 'var(--accent)', borderRadius: '50%', animation: 'spin 1s infinite linear', margin: '0 auto' }} />
    </div>
  );
}

function ErrorBanner({ children }) {
  return (
    <div style={{ background: 'var(--surface-1)', border: '1px solid var(--status-critical)', padding: 12, borderRadius: 'var(--radius-md)', color: 'var(--status-critical)', fontSize: 13, marginBottom: 14, lineHeight: 1.4 }}>
      {children}
    </div>
  );
}

function Field({ label, children }) {
  return (
    <label style={{ display: 'block' }}>
      <div style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ink-muted)', marginBottom: 6 }}>{label}</div>
      {children}
    </label>
  );
}

const backLink = {
  background: 'transparent',
  border: 'none',
  fontSize: 14,
  padding: '10px 0',
  minHeight: 44,
  color: 'var(--ink-secondary)',
  cursor: 'pointer',
};

const inputStyle = {
  width: '100%',
  padding: '13px 14px',
  border: '1px solid var(--border-hairline)',
  borderRadius: 8,
  fontSize: 15,
  background: 'var(--surface-2)',
  color: 'var(--ink-primary)',
  outline: 'none',
  minHeight: 'var(--touch-target)',
};
