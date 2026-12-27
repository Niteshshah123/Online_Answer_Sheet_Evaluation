import { useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';

function fmt(y, m, d) {
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const REMINDER_OPTIONS = [
  { value: '1440', label: 'Remind: 1 day before' },
  { value: '2880', label: 'Remind: 2 days before' },
  { value: '60', label: 'Remind: 1 hour before' },
  { value: '0', label: 'Remind: At due time' },
  { value: '', label: 'No reminder' }
];

export default function CalendarPanel({ tokenKey = 'facultyToken', role = 'FACULTY', onClose }) {
  const today = new Date();
  const [view, setView] = useState({ y: today.getFullYear(), m: today.getMonth() });
  const [selected, setSelected] = useState(fmt(today.getFullYear(), today.getMonth(), today.getDate()));
  const [tasks, setTasks] = useState([]);
  const [exams, setExams] = useState([]);
  const [faculties, setFaculties] = useState([]);
  const [smtpConfigured, setSmtpConfigured] = useState(false);

  const [input, setInput] = useState('');
  const [dueTime, setDueTime] = useState('17:00');
  const [reminderMins, setReminderMins] = useState('1440');
  const [examId, setExamId] = useState('');
  const [assignTarget, setAssignTarget] = useState(''); // '' | 'ALL_EXAM_FACULTY' | facultyId

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const inputRef = useRef(null);

  const todayKey = fmt(today.getFullYear(), today.getMonth(), today.getDate());

  const getHeaders = useCallback(() => ({
    Authorization: `Bearer ${localStorage.getItem(tokenKey)}`
  }), [tokenKey]);

  const loadTasks = useCallback(async () => {
    try {
      setLoading(true);
      const res = await axios.get('/api/calendar/tasks', { headers: getHeaders() });
      const d = res.data?.data || {};
      setTasks(d.tasks || []);
      setExams(d.exams || []);
      setFaculties(d.faculties || []);
      setSmtpConfigured(Boolean(d.smtpConfigured));
    } catch (err) {
      console.error('Failed to load calendar tasks:', err);
      setFeedback('Could not load calendar tasks.');
    } finally {
      setLoading(false);
    }
  }, [getHeaders]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    setInput('');
    setFeedback('');
    setTimeout(() => inputRef.current?.focus(), 50);
  }, [selected]);

  function daysInMonth(y, m) { return new Date(y, m + 1, 0).getDate(); }
  function firstDay(y, m) { return new Date(y, m, 1).getDay(); }

  function prevMonth() {
    setView(v => v.m === 0 ? { y: v.y - 1, m: 11 } : { y: v.y, m: v.m - 1 });
  }
  function nextMonth() {
    setView(v => v.m === 11 ? { y: v.y + 1, m: 0 } : { y: v.y, m: v.m + 1 });
  }

  async function addTask() {
    const title = input.trim();
    if (!title || saving) return;

    try {
      setSaving(true);
      setFeedback('');
      const targetFacultyIds =
        role === 'ADMIN' && assignTarget ? [assignTarget] : [];

      const res = await axios.post(
        '/api/calendar/tasks',
        {
          title,
          dateKey: selected,
          dueTime,
          examId: examId || null,
          targetFacultyIds,
          reminderMinutesBefore: reminderMins === '' ? null : Number(reminderMins),
          isDeadline: true
        },
        { headers: getHeaders() }
      );

      const createdCount = res.data?.data?.assignedCount || 1;
      setInput('');
      if (role === 'ADMIN' && assignTarget) {
        setFeedback(`Deadline scheduled & notified (${createdCount} faculty).`);
      } else {
        setFeedback(
          reminderMins !== ''
            ? `Deadline saved. Reminder scheduled${smtpConfigured ? ' (bell + email)' : ' (bell notification)'}.`
            : 'Task saved.'
        );
      }
      await loadTasks();
    } catch (err) {
      setFeedback(err.response?.data?.message || 'Failed to save deadline.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleTask(id) {
    try {
      await axios.patch(`/api/calendar/tasks/${id}/toggle`, {}, { headers: getHeaders() });
      setTasks(prev => prev.map(t => (t._id === id ? { ...t, done: !t.done } : t)));
    } catch (err) {
      setFeedback(err.response?.data?.message || 'Failed to update task.');
    }
  }

  async function deleteTask(id) {
    try {
      await axios.delete(`/api/calendar/tasks/${id}`, { headers: getHeaders() });
      setTasks(prev => prev.filter(t => t._id !== id));
    } catch (err) {
      setFeedback(err.response?.data?.message || 'Failed to delete task.');
    }
  }

  async function remindNow(id) {
    try {
      setFeedback('');
      const res = await axios.post(`/api/calendar/tasks/${id}/remind`, {}, { headers: getHeaders() });
      const d = res.data?.data || {};
      setTasks(prev =>
        prev.map(t => (t._id === id ? { ...t, reminderSent: true, emailSent: Boolean(d.emailSent) } : t))
      );
      if (d.emailSent) {
        setFeedback('Reminder sent via notification bell and email.');
      } else {
        setFeedback('Reminder sent to notification bell (configure SMTP in .env for email).');
      }
    } catch (err) {
      setFeedback(err.response?.data?.message || 'Failed to send reminder.');
    }
  }

  // Group tasks by dateKey
  const tasksByDate = tasks.reduce((acc, task) => {
    if (!acc[task.dateKey]) acc[task.dateKey] = [];
    acc[task.dateKey].push(task);
    return acc;
  }, {});

  const total = daysInMonth(view.y, view.m);
  const start = firstDay(view.y, view.m);
  const cells = Array.from({ length: Math.ceil((start + total) / 7) * 7 }, (_, i) => {
    const d = i - start + 1;
    return (d >= 1 && d <= total) ? d : null;
  });

  const selectedTasks = tasksByDate[selected] || [];
  const selDate = new Date(selected + 'T00:00:00');
  const selLabel = selDate.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="cal-panel" onClick={e => e.stopPropagation()}>
      {/* Header */}
      <div className="cal-header">
        <span className="cal-header-title">Deadlines &amp; Reminders</span>
        <button className="cal-close" onClick={onClose} title="Close">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>

      {/* Month nav */}
      <div className="cal-nav">
        <button className="cal-nav-btn" onClick={prevMonth}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <span className="cal-month-label">{MONTHS[view.m]} {view.y}</span>
        <button className="cal-nav-btn" onClick={nextMonth}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>

      {/* Day grid */}
      <div className="cal-grid">
        {DAYS.map(d => <div key={d} className="cal-day-label">{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} />;
          const key = fmt(view.y, view.m, d);
          const isToday = key === todayKey;
          const isSel = key === selected;
          const dayTasks = tasksByDate[key] || [];
          const hasTasks = dayTasks.length > 0;
          const allDone = hasTasks && dayTasks.every(t => t.done);
          return (
            <button
              key={i}
              className={`cal-day${isToday ? ' cal-today' : ''}${isSel ? ' cal-selected' : ''}`}
              onClick={() => setSelected(key)}
            >
              {d}
              {hasTasks && <span className={`cal-dot${allDone ? ' cal-dot-done' : ''}`} />}
            </button>
          );
        })}
      </div>

      {/* Selected day deadlines */}
      <div className="cal-todos">
        <div className="cal-todos-header">
          <span className="cal-todos-date">{selLabel}</span>
          {selected === todayKey && <span className="cal-today-badge">Today</span>}
        </div>

        <div className="cal-todo-input-row">
          <input
            ref={inputRef}
            className="cal-todo-input"
            placeholder="Set task or deadline..."
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addTask()}
          />
          <button
            className="cal-todo-add"
            onClick={addTask}
            disabled={!input.trim() || saving}
            title="Add deadline"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
        </div>

        <div className="cal-options-row">
          <input
            type="time"
            className="cal-select"
            value={dueTime}
            onChange={e => setDueTime(e.target.value)}
            title="Due time"
            style={{ width: '92px', flexShrink: 0 }}
          />
          <select
            className="cal-select"
            value={reminderMins}
            onChange={e => setReminderMins(e.target.value)}
            title="Reminder timing"
          >
            {REMINDER_OPTIONS.map(opt => (
              <option key={opt.label} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>

        {(exams.length > 0 || (role === 'ADMIN' && faculties.length > 0)) && (
          <div className="cal-options-row">
            {exams.length > 0 && (
              <select
                className="cal-select"
                value={examId}
                onChange={e => setExamId(e.target.value)}
                title="Link to exam (optional)"
              >
                <option value="">Exam: None (general)</option>
                {exams.map(ex => (
                  <option key={ex._id} value={ex._id}>{ex.label}</option>
                ))}
              </select>
            )}

            {role === 'ADMIN' && (
              <select
                className="cal-select"
                value={assignTarget}
                onChange={e => setAssignTarget(e.target.value)}
                title="Assign deadline to faculty"
              >
                <option value="">Assign: Just me</option>
                {examId && <option value="ALL_EXAM_FACULTY">All exam faculty</option>}
                {faculties.map(f => (
                  <option key={f._id} value={f._id}>Faculty: {f.name}</option>
                ))}
              </select>
            )}
          </div>
        )}

        {feedback && <div className="cal-status-msg">{feedback}</div>}
        {!smtpConfigured && (
          <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', marginBottom: '8px' }}>
            Bell reminders active · Configure <code>SMTP_USER</code>/<code>SMTP_PASS</code> in <code>.env</code> for email
          </div>
        )}

        {loading && tasks.length === 0 ? (
          <p className="cal-empty">Loading deadlines...</p>
        ) : selectedTasks.length === 0 ? (
          <p className="cal-empty">No deadlines for this day.</p>
        ) : (
          <ul className="cal-todo-list">
            {selectedTasks.map(t => (
              <li key={t._id} className={`cal-todo-item${t.done ? ' done' : ''}`}>
                <button className="cal-todo-check" onClick={() => toggleTask(t._id)} title={t.done ? 'Mark pending' : 'Mark done'}>
                  {t.done
                    ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                    : <span className="cal-todo-circle" />
                  }
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="cal-todo-text">{t.title}</div>
                  <div className="cal-meta">
                    <span>Due {t.dueTime || '17:00'}</span>
                    {t.examId?.subject && (
                      <span>· {t.examId.subject} ({t.examId.section})</span>
                    )}
                    {t.reminderSent && (
                      <span title={t.emailSent ? 'In-app & Email sent' : 'In-app notification sent'}>
                        · {t.emailSent ? 'Emailed' : 'Reminded'}
                      </span>
                    )}
                  </div>
                </div>
                {!t.done && (
                  <button
                    className="cal-remind-btn"
                    onClick={() => remindNow(t._id)}
                    title="Send reminder now"
                  >
                    Remind
                  </button>
                )}
                <button className="cal-todo-del" onClick={() => deleteTask(t._id)} title="Delete">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
