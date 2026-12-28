import { useEffect, useState } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import axios from 'axios';

const STATUS_BADGE = {
  REVIEW_PENDING: { label: 'Pending', bg: 'var(--bg-subtle)', color: 'var(--text-secondary)', border: 'var(--border)' },
  REVIEW_IN_PROGRESS: { label: 'Draft Saved', bg: 'var(--warning-bg)', color: 'var(--warning)', border: 'var(--warning-border)' },
  REVIEW_SUBMITTED: { label: 'Submitted', bg: 'var(--success-bg)', color: 'var(--success)', border: 'var(--success-border)' },
  RETURNED_TO_ORIGINAL_FACULTY: { label: 'Returned to Faculty', bg: 'var(--success-bg)', color: 'var(--success)', border: 'var(--success-border)' },
  PENDING: { label: 'Pending', bg: 'var(--bg-subtle)', color: 'var(--text-secondary)', border: 'var(--border)' },
  IN_PROGRESS: { label: 'In Progress', bg: 'var(--warning-bg)', color: 'var(--warning)', border: 'var(--warning-border)' },
  COMPLETED: { label: 'Completed', bg: 'var(--success-bg)', color: 'var(--success)', border: 'var(--success-border)' },
  FINALIZED: { label: 'Finalized & Returned', bg: 'var(--success-bg)', color: 'var(--success)', border: 'var(--success-border)' }
};

function formatDeadlineInfo(rawDeadline) {
  if (!rawDeadline) return null;
  const d = new Date(rawDeadline);
  if (Number.isNaN(d.getTime())) return null;
  const diffMs = d.getTime() - Date.now();
  const formatted = d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (diffMs < 0) {
    return { text: `Overdue (${formatted})`, overdue: true };
  }
  const hrs = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  return {
    text: hrs >= 24 ? `Due ${formatted} (${Math.floor(hrs / 24)}d ${hrs % 24}h left)` : `Due ${formatted} (${hrs}h ${mins}m left)`,
    overdue: false
  };
}

export default function ReviewerAssignmentPage() {
  const { assignmentId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [assignment, setAssignment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (location.state?.message) {
      setMessage(location.state.message);
      window.history.replaceState({}, document.title);
    }
  }, [location.state]);

  useEffect(() => {
    const loadDetails = async () => {
      try {
        setLoading(true);
        setError('');
        const token = localStorage.getItem('facultyToken');
        const res = await axios.get(`/api/faculty/reviews/${assignmentId}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        setAssignment(res.data?.data || null);
      } catch (err) {
        setError(err.response?.data?.message || 'Failed to load reviewer assignment.');
      } finally {
        setLoading(false);
      }
    };
    loadDetails();
  }, [assignmentId]);

  if (loading) {
    return (
      <div className="card" style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
        Loading assigned review sample...
      </div>
    );
  }

  if (error || !assignment) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ width: 'fit-content' }}
          onClick={() => navigate('/faculty/assignments?tab=reviewer')}
        >
          Back to Reviewer Assignments
        </button>
        <div className="alert alert-error">{error || 'Review assignment not found.'}</div>
      </div>
    );
  }

  const students = assignment.students || [];
  const overallBadge = STATUS_BADGE[assignment.backendStatus] || STATUS_BADGE.PENDING;
  const deadlineInfo = formatDeadlineInfo(assignment.reviewDeadline);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => navigate('/faculty/assignments?tab=reviewer')}
        >
          Back to Reviewer Assignments
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {deadlineInfo && (
            <span className={`badge ${deadlineInfo.overdue ? 'badge-red' : 'badge-amber'}`} style={{ fontSize: '0.72rem' }}>
              {deadlineInfo.text}
            </span>
          )}
          <span
            style={{
              padding: '5px 12px',
              borderRadius: '6px',
              border: `1px solid ${overallBadge.border}`,
              background: overallBadge.bg,
              color: overallBadge.color,
              fontSize: '0.75rem',
              fontWeight: 800,
              textTransform: 'uppercase'
            }}
          >
            {overallBadge.label} ({assignment.completedReviews}/{assignment.totalSelectedPapers} Reviewed)
          </span>
        </div>
      </div>

      {message && <div className="alert alert-success">{message}</div>}

      {/* Assignment Header Summary */}
      <div className="card" style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px' }}>
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--amrita-maroon)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {assignment.course} · Semester {assignment.semester} · Section {assignment.section} · {assignment.examType}
            </div>
            <h2 style={{ margin: '4px 0 6px', fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)' }}>
              {assignment.subject} — Reviewer Sample (20%)
            </h2>
            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Original Evaluator Handler: <strong>{assignment.originalFacultyName}</strong> ({assignment.originalFacultyEmail})
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(110px, 1fr))', gap: '10px' }}>
            <div style={{ padding: '10px 14px', borderRadius: '8px', background: 'var(--bg-subtle)', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>Sample Size</div>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                {assignment.totalSelectedPapers}{' '}
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                  / {assignment.eligibleStudentCount} (20%)
                </span>
              </div>
            </div>
            <div style={{ padding: '10px 14px', borderRadius: '8px', background: 'var(--success-bg)', border: '1px solid var(--success-border)' }}>
              <div style={{ fontSize: '0.68rem', color: 'var(--success)', fontWeight: 700, textTransform: 'uppercase' }}>Completed</div>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--success)' }}>{assignment.completedReviews}</div>
            </div>
            <div style={{ padding: '10px 14px', borderRadius: '8px', background: 'var(--warning-bg)', border: '1px solid var(--warning-border)' }}>
              <div style={{ fontSize: '0.68rem', color: 'var(--warning)', fontWeight: 700, textTransform: 'uppercase' }}>Pending</div>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--warning)' }}>{assignment.pendingReviews}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Randomly Selected Student Answer Sheets Table */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="card-header">
          <h3 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700 }}>
            Selected Answer Sheets for Re-Evaluation ({students.length})
          </h3>
          <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
            Showing only the locked 20% random sample assigned to you; submitted reviews return directly to {assignment.originalFacultyName}.
          </span>
        </div>

        <div className="table-wrap" style={{ margin: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Registration No.</th>
                <th>Student Name</th>
                <th>Section</th>
                <th>Faculty Marks</th>
                <th>Reviewer Marks</th>
                <th>Final Marks (MAX)</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {students.map((st, idx) => {
                const stBadge = STATUS_BADGE[st.status] || STATUS_BADGE.REVIEW_PENDING;
                const isSubmitted = ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED'].includes(st.status);
                return (
                  <tr key={st.reviewId}>
                    <td style={{ color: 'var(--text-muted)', fontWeight: 600 }}>{idx + 1}</td>
                    <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{st.registrationNumber}</td>
                    <td style={{ fontWeight: 600 }}>{st.studentName}</td>
                    <td><span className="badge badge-gray">Sec {st.section || assignment.section}</span></td>
                    <td style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                      {st.originalTotalMarks ?? '—'}
                    </td>
                    <td style={{ fontWeight: 700, color: 'var(--amrita-maroon)' }}>
                      {st.reviewerTotalMarks !== null && st.reviewerTotalMarks !== undefined ? st.reviewerTotalMarks : '—'}
                    </td>
                    <td style={{ fontWeight: 800, color: isSubmitted ? 'var(--success)' : 'var(--text-muted)' }}>
                      {st.finalTotalMarks !== null && st.finalTotalMarks !== undefined ? st.finalTotalMarks : '—'}
                    </td>
                    <td>
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: '4px',
                          border: `1px solid ${stBadge.border}`,
                          background: stBadge.bg,
                          color: stBadge.color,
                          fontSize: '0.68rem',
                          fontWeight: 700,
                          textTransform: 'uppercase'
                        }}
                      >
                        {stBadge.label}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className={`btn btn-sm ${isSubmitted ? 'btn-secondary' : 'btn-primary'}`}
                        onClick={() => navigate(`/faculty/review/sheet/${st.reviewId}`)}
                      >
                        {isSubmitted ? 'View Submitted' : st.status === 'REVIEW_IN_PROGRESS' ? 'Continue Review' : 'Start Review'}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {students.length === 0 && (
                <tr>
                  <td colSpan="9" style={{ textAlign: 'center', padding: '32px', color: 'var(--text-muted)' }}>
                    No selected papers found for this review assignment (or remaining papers were reassigned).
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
