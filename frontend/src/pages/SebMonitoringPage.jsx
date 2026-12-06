import { Fragment, useEffect, useMemo, useState } from 'react';
import axios from 'axios';

function formatSeconds(totalSec = 0) {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${rem}s`;
  if (mins > 0) return `${mins}m ${rem}s`;
  return `${rem}s`;
}

function formatDateTime(dt) {
  if (!dt) return '—';
  return new Date(dt).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

const SESSION_STATUS_BADGE = {
  COMPLETED: 'badge-green',
  ACTIVE: 'badge-blue',
  DRAFT_SAVED: 'badge-gray',
  INTERRUPTED: 'badge-red',
  EXPIRED: 'badge-amber'
};

export default function SebMonitoringPage() {
  const [data, setData] = useState({ totals: {}, facultySummary: [], sessions: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [facultyFilter, setFacultyFilter] = useState('ALL');
  const [expandedSessionId, setExpandedSessionId] = useState(null);

  const loadMonitoring = async () => {
    try {
      setLoading(true);
      setError('');
      const res = await axios.get('/api/seb/admin/monitoring', {
        headers: { Authorization: `Bearer ${localStorage.getItem('adminToken')}` }
      });
      setData(res.data?.data || { totals: {}, facultySummary: [], sessions: [] });
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load SEB monitoring data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMonitoring();
  }, []);

  const filteredSessions = useMemo(() => {
    return (data.sessions || []).filter((s) => {
      if (statusFilter === 'INCOMPLETE') {
        if (s.status === 'COMPLETED') return false;
      } else if (statusFilter !== 'ALL' && s.status !== statusFilter) {
        return false;
      }
      if (facultyFilter !== 'ALL' && s.facultyId !== facultyFilter) return false;
      return true;
    });
  }, [data.sessions, statusFilter, facultyFilter]);

  const totals = data.totals || {};

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1>SEB Session &amp; Time Monitoring</h1>
          <p>Server-tracked paper-wise checking time, interruptions, focus-loss telemetry, and SEB verification logs.</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={loadMonitoring} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh Telemetry'}
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {/* Top KPI Summary Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '14px' }}>
        <div className="stat-card stat-card-maroon">
          <div className="stat-card-label">Total Checking Time</div>
          <div className="stat-card-value" style={{ fontSize: '1.45rem' }}>{formatSeconds(totals.totalCheckingSeconds || 0)}</div>
        </div>
        <div className="stat-card stat-card-green">
          <div className="stat-card-label">Completed Sessions</div>
          <div className="stat-card-value">{totals.completedSessions ?? 0}</div>
        </div>
        <div className="stat-card stat-card-amber">
          <div className="stat-card-label">Incomplete Sessions</div>
          <div className="stat-card-value">{totals.incompleteSessions ?? 0}</div>
        </div>
        <div className="stat-card" style={{ borderLeft: '4px solid #dc2626' }}>
          <div className="stat-card-label">Interrupted Sessions</div>
          <div className="stat-card-value">{totals.interruptedSessions ?? 0}</div>
        </div>
        <div className="stat-card" style={{ borderLeft: '4px solid #2563eb' }}>
          <div className="stat-card-label">Focus-Loss Events</div>
          <div className="stat-card-value">{totals.totalFocusLossEvents ?? 0}</div>
        </div>
      </div>

      {/* Faculty-Wise Summary Table */}
      <div className="card">
        <div className="card-header">
          <h2>Faculty-Wise Checking Time &amp; Compliance</h2>
          <span className="badge badge-gray">{(data.facultySummary || []).length} faculty</span>
        </div>
        {loading ? (
          <div className="empty-state"><p>Loading faculty summary...</p></div>
        ) : (data.facultySummary || []).length === 0 ? (
          <div className="empty-state"><p>No SEB evaluation sessions recorded yet.</p></div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Faculty Member</th>
                  <th>Papers Checked</th>
                  <th>Completed / Incomplete</th>
                  <th>Total Active Time</th>
                  <th>Total Elapsed Time</th>
                  <th>Interruptions</th>
                  <th>Focus Losses</th>
                </tr>
              </thead>
              <tbody>
                {data.facultySummary.map((f) => (
                  <tr key={f.facultyId}>
                    <td>
                      <strong>{f.facultyName}</strong>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{f.facultyEmail}</div>
                    </td>
                    <td><strong>{f.papersCheckedCount}</strong></td>
                    <td>
                      <span className="badge badge-green" style={{ marginRight: '6px' }}>{f.completedSessions} done</span>
                      <span className="badge badge-amber">{f.incompleteSessions} incomplete</span>
                    </td>
                    <td><strong>{formatSeconds(f.totalCheckingSeconds)}</strong></td>
                    <td style={{ color: 'var(--text-muted)' }}>{formatSeconds(f.totalElapsedSeconds)}</td>
                    <td>
                      <span className={`badge ${f.interruptedSessions > 0 ? 'badge-red' : 'badge-gray'}`}>
                        {f.totalInterruptions} events ({f.interruptedSessions} sess)
                      </span>
                    </td>
                    <td>
                      <span className={`badge ${f.totalFocusLossEvents > 0 ? 'badge-amber' : 'badge-gray'}`}>
                        {f.totalFocusLossEvents}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Paper-Wise Session Log */}
      <div className="card">
        <div className="card-header" style={{ flexWrap: 'wrap', gap: '10px' }}>
          <h2>Paper-Wise Evaluation Sessions</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <select
              className="form-input"
              style={{ width: 'auto', padding: '5px 10px', fontSize: '0.78rem' }}
              value={facultyFilter}
              onChange={(e) => setFacultyFilter(e.target.value)}
            >
              <option value="ALL">All Faculty</option>
              {(data.facultySummary || []).map((f) => (
                <option key={f.facultyId} value={f.facultyId}>{f.facultyName}</option>
              ))}
            </select>

            <select
              className="form-input"
              style={{ width: 'auto', padding: '5px 10px', fontSize: '0.78rem' }}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="ALL">All Statuses</option>
              <option value="COMPLETED">Completed Only</option>
              <option value="INCOMPLETE">Incomplete (All Non-Completed)</option>
              <option value="ACTIVE">Active</option>
              <option value="DRAFT_SAVED">Draft Saved</option>
              <option value="INTERRUPTED">Interrupted</option>
            </select>

            <span className="badge badge-gray">{filteredSessions.length} sessions</span>
          </div>
        </div>

        {loading ? (
          <div className="empty-state"><p>Loading paper sessions...</p></div>
        ) : filteredSessions.length === 0 ? (
          <div className="empty-state"><p>No matching evaluation sessions found.</p></div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Faculty</th>
                  <th>Paper / Student</th>
                  <th>Start &amp; End Time</th>
                  <th>Submission Time</th>
                  <th>Active Duration</th>
                  <th>SEB Verification</th>
                  <th>Status</th>
                  <th>Events</th>
                </tr>
              </thead>
              <tbody>
                {filteredSessions.map((s) => {
                  const isExpanded = expandedSessionId === s.sessionId;
                  return (
                    <Fragment key={s.sessionId}>
                      <tr>
                        <td>
                          <strong>{s.facultyName}</strong>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{s.facultyEmail}</div>
                        </td>
                        <td>
                          <strong>{s.studentName}</strong>{' '}
                          <span style={{ fontSize: '0.72rem', fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                            ({s.registrationNumber})
                          </span>
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{s.examLabel}</div>
                        </td>
                        <td style={{ fontSize: '0.74rem', whiteSpace: 'nowrap' }}>
                          <div><strong>Start:</strong> {formatDateTime(s.startedAt)}</div>
                          <div style={{ color: 'var(--text-muted)' }}><strong>End:</strong> {formatDateTime(s.endedAt)}</div>
                        </td>
                        <td style={{ fontSize: '0.74rem', whiteSpace: 'nowrap' }}>
                          {formatDateTime(s.submissionTime)}
                        </td>
                        <td>
                          <strong>{formatSeconds(s.totalActiveSeconds)}</strong>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                            Wall: {formatSeconds(s.totalDurationSeconds)}
                          </div>
                        </td>
                        <td>
                          <span className={`badge ${s.sebVerified ? 'badge-green' : 'badge-amber'}`} style={{ fontSize: '0.68rem' }}>
                            {s.sebVerified ? `Verified (${s.verificationMethod})` : s.verificationMethod}
                          </span>
                        </td>
                        <td>
                          <span className={`badge ${SESSION_STATUS_BADGE[s.status] || 'badge-gray'}`}>
                            {s.status}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                              {s.interruptionCount} int · {s.focusLossCount} focus
                            </span>
                            {(s.interruptionEvents.length > 0 || s.focusLossEvents.length > 0) && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                style={{ fontSize: '0.7rem', padding: '2px 7px' }}
                                onClick={() => setExpandedSessionId(isExpanded ? null : s.sessionId)}
                              >
                                {isExpanded ? 'Hide' : 'Details'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr key={`${s.sessionId}-details`}>
                          <td colSpan={8} style={{ background: 'var(--bg-subtle)', padding: '12px 18px' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', fontSize: '0.76rem' }}>
                              <div>
                                <strong>Interruption Events ({s.interruptionEvents.length})</strong>
                                {s.interruptionEvents.length === 0 ? (
                                  <div style={{ color: 'var(--text-muted)', marginTop: '4px' }}>None</div>
                                ) : (
                                  <ul style={{ margin: '6px 0 0 0', paddingLeft: '18px' }}>
                                    {s.interruptionEvents.map((ev, idx) => (
                                      <li key={idx}>
                                        <strong>{ev.type}</strong> at {formatDateTime(ev.timestamp)}
                                        {ev.durationGapSeconds ? ` (${ev.durationGapSeconds}s gap)` : ''}
                                        {ev.details ? ` — ${ev.details}` : ''}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                              <div>
                                <strong>Focus-Loss &amp; Visibility Events ({s.focusLossEvents.length})</strong>
                                {s.focusLossEvents.length === 0 ? (
                                  <div style={{ color: 'var(--text-muted)', marginTop: '4px' }}>None</div>
                                ) : (
                                  <ul style={{ margin: '6px 0 0 0', paddingLeft: '18px', maxHeight: '160px', overflowY: 'auto' }}>
                                    {s.focusLossEvents.map((ev, idx) => (
                                      <li key={idx}>
                                        <strong>{ev.type}</strong> at {formatDateTime(ev.timestamp)}
                                        {ev.details ? ` — ${ev.details}` : ''}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
