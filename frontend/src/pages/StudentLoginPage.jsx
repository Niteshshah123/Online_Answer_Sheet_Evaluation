import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import AuthLayout from '../components/AuthLayout';
import ForgotPasswordModal from '../components/ForgotPasswordModal';

export default function StudentLoginPage() {
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showForgotModal, setShowForgotModal] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true); setError(''); setSuccessMsg('');
    try {
      const res = await axios.post('/api/student/login', form);
      localStorage.setItem('studentToken', res.data.data.token);
      navigate('/student/dashboard');
    } catch (err) {
      setError(err.response?.data?.message || 'Invalid email or password. Please try again.');
    } finally { setLoading(false); }
  };

  return (
    <AuthLayout
      roleTag="Student Portal"
      hint="ch.sc.u4cse23003@ch.students.amrita.edu (or roll no) · std123"
      links={[
        { href: '/login', label: 'Admin Login' },
        { href: '/faculty/login', label: 'Faculty Login' },
      ]}
    >
      <h2 className="auth-form-title">Sign In</h2>
      <p className="auth-form-sub">Enter your student email or roll number and password to view your evaluations.</p>

      {error && <div className="alert alert-error">{error}</div>}
      {successMsg && (
        <div style={{ padding: '10px 12px', borderRadius: '8px', background: 'var(--success-bg, #ecfdf5)', border: '1px solid var(--success-border, #a7f3d0)', color: 'var(--success, #065f46)', fontSize: '0.82rem', marginBottom: '12px' }}>
          {successMsg}
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <div className="form-group">
          <label className="form-label">Email or Roll Number</label>
          <input className="form-input" type="text" placeholder="e.g. ch.sc.u4cse23003@ch.students.amrita.edu or CH.SC.U4CSE23003"
            value={form.email} onChange={e => setForm({ ...form, email: e.target.value })}
            required autoComplete="username" />
        </div>
        <div className="form-group">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <label className="form-label" style={{ marginBottom: 0 }}>Password</label>
            <button
              type="button"
              onClick={() => setShowForgotModal(true)}
              style={{ background: 'none', border: 'none', padding: 0, color: 'var(--accent)', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer' }}
            >
              Forgot Password?
            </button>
          </div>
          <div className="input-wrapper" style={{ marginTop: '6px' }}>
            <input className="form-input" type={showPassword ? 'text' : 'password'}
              placeholder="Enter your password" value={form.password}
              onChange={e => setForm({ ...form, password: e.target.value })}
              required autoComplete="current-password" style={{ paddingRight: '56px' }} />
            <button type="button" className="input-toggle" onClick={() => setShowPassword(p => !p)}>
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>
        <button type="submit" className="btn btn-primary btn-full" disabled={loading} style={{ marginTop: '6px' }}>
          {loading ? 'Signing in...' : 'Sign In'}
        </button>
      </form>
      <ForgotPasswordModal
        isOpen={showForgotModal}
        role="STUDENT"
        initialIdentifier={form.email}
        onClose={() => setShowForgotModal(false)}
        onSuccess={(email, msg) => {
          setShowForgotModal(false);
          setForm((prev) => ({ ...prev, email, password: '' }));
          setError('');
          setSuccessMsg(msg);
        }}
      />
    </AuthLayout>
  );
}
