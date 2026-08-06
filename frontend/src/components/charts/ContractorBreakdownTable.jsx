import { useState } from 'react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import { api } from '../../api';

// >7 classes that all carry meaning -> table, not more colors. Contractor
// count is unbounded in principle, so this stays a table rather than a bar
// chart that would need an ever-growing categorical palette.
export default function ContractorBreakdownTable({ rows }) {
  const sorted = [...rows].sort((a, b) => b.total - a.total);

  return (
    <Card>
      <div className="display" style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>
        By contractor
      </div>
      <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 16 }}>Work orders and escalations</div>
      {sorted.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>No work orders yet.</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--ink-muted)', fontSize: 11, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                <th style={{ padding: '6px 10px 6px 0', fontWeight: 600 }}>Contractor</th>
                <th style={{ padding: '6px 10px', fontWeight: 600, textAlign: 'right' }}>Work orders</th>
                <th style={{ padding: '6px 10px', fontWeight: 600, textAlign: 'right' }}>Escalated / unconfirmed</th>
                <th style={{ padding: '6px 0 6px 10px', fontWeight: 600, textAlign: 'right' }}>Compliance</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={row.name} style={{ borderTop: '1px solid var(--border-hairline)' }}>
                  <td style={{ padding: '9px 10px 9px 0', color: 'var(--ink-primary)' }}>{row.name}</td>
                  <td className="mono" style={{ padding: '9px 10px', textAlign: 'right', color: 'var(--ink-secondary)' }}>{row.total}</td>
                  <td
                    className="mono"
                    style={{
                      padding: '9px 10px',
                      textAlign: 'right',
                      fontWeight: row.risky > 0 ? 700 : 400,
                      color: row.risky > 0 ? 'var(--status-critical)' : 'var(--ink-muted)',
                    }}
                  >
                    {row.risky}
                  </td>
                  <td style={{ padding: '9px 0 9px 10px', textAlign: 'right' }}>
                    {row.id != null && <CertificateButton contractorId={row.id} contractorName={row.name} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// Same Button component + loading-state pattern PermitDetail.jsx already
// uses for its per-permit "Export PDF" button (local `exporting` state,
// disabled + relabeled while the request is in flight) — not a new button
// design, just that same one applied at the contractor level instead of the
// permit level.
function CertificateButton({ contractorId, contractorName }) {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  async function handleExport() {
    setExporting(true);
    setError('');
    try {
      await api.exportComplianceCertificate(contractorId, `compliance-certificate-${contractorName}.pdf`);
    } catch (err) {
      setError(err.message || 'Unable to generate the certificate.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div>
      <Button size="sm" variant="secondary" onClick={handleExport} disabled={exporting}>
        {exporting ? 'Generating…' : '⬇ Certificate'}
      </Button>
      {error && <div style={{ fontSize: 11, color: 'var(--status-critical)', marginTop: 4 }}>{error}</div>}
    </div>
  );
}
