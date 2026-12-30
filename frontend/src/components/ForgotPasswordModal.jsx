import { useEffect, useState } from 'react';
import axios from 'axios';

export default function ForgotPasswordModal({
  isOpen,
  role,
  initialIdentifier = '',
  onClose,
  onSuccess
}) {
  const [step, setStep] = useState(1);
  const [identifier, setIdentifier] = useState(initialIdentifier);
  const [maskedEmail, setMaskedEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPwd, setShowNewPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    if (isOpen) {
      setStep(1);
      setIdentifier(initialIdentifier || '');
      setMaskedEmail('');
      setOtp('');
      setNewPassword('');
      setConfirmPassword('');
      setShowNewPwd(false);
      setError('');
      setInfo('');
    }
  }, [isOpen, initialIdentifier]);

  if (!isOpen) return null;

  const isStudent = role === 'STUDENT';
  const roleLabel = isStudent ? 'Student' : role === 'FACULTY' ? 'Faculty' : 'Admin';

  const handleRequestOtp = async (e) => {
    e?.preventDefault?.();
    if (!identifier.trim()) {
      setError(isStudent ? 'Please enter your email or roll number.' : 'Please enter your email address.');
      return;
    }

    try {
      setLoading(true);
      setError('');
      setInfo('');
      const res = await axios.post('/api/auth/forgot-password', {
        identifier: identifier.trim(),
        role
      });
      const data = res.data?.data || {};
      setMaskedEmail(data.maskedEmail || identifier.trim());
      setInfo(`A 6-digit OTP has been sent to ${data.maskedEmail || 'your email'}. Valid for ${data.expiresInMinutes || 10} minutes.`);
      setStep(2);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to send OTP. Please verify your details and try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setError('Please enter the 6-digit OTP sent to your email.');
      return;
    }
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    try {
      setLoading(true);
      setError('');
      const res = await axios.post('/api/auth/reset-password', {
        identifier: identifier.trim(),
        role,
        otp: cleanOtp,
        newPassword
      });
      const msg = res.data?.data?.message || 'Password updated successfully. You can now sign in.';
      onSuccess?.(res.data?.data?.email || identifier.trim(), msg);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to reset password. Check your OTP and try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        background: 'rgba(15, 23, 42, 0.75)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '440px',
          background: 'var(--bg-white, #ffffff)',
          color: 'var(--text-primary, #0f172a)',
          borderRadius: '14px',
          border: '1px solid var(--border, #e2e8f0)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.35)',
          overflow: 'hidden'
        }}
      >
        <div
          style={{
            background: '#1E3A5F',
            color: '#fff',
            padding: '16px 20px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}
        >
          <div>
            <div style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', opacity: 0.85 }}>
              {roleLabel} Portal
            </div>
            <h3 style={{ margin: '2px 0 0 0', fontSize: '1.05rem', fontWeight: 800, color: '#fff' }}>
              Reset Password via Email OTP
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: '#fff', fontSize: '1.25rem', cursor: 'pointer', lineHeight: 1 }}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div style={{ padding: '20px' }}>
          {error && <div className="alert alert-error" style={{ marginBottom: '12px' }}>{error}</div>}
          {info && !error && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '8px',
                background: 'var(--success-bg, #ecfdf5)',
                border: '1px solid var(--success-border, #a7f3d0)',
                color: 'var(--success, #065f46)',
                fontSize: '0.8rem',
                marginBottom: '12px',
                lineHeight: 1.45
              }}
            >
              {info}
            </div>
          )}

          {step === 1 ? (
            <form onSubmit={handleRequestOtp}>
              <p style={{ margin: '0 0 14px 0', fontSize: '0.84rem', color: 'var(--text-secondary, #475569)', lineHeight: 1.5 }}>
                {isStudent
                  ? 'Enter your registered student email or roll number to receive a 6-digit verification OTP.'
                  : `Enter your registered ${roleLabel.toLowerCase()} email address to receive a 6-digit verification OTP.`}
              </p>
              <div className="form-group">
                <label className="form-label">{isStudent ? 'Email or Roll Number' : 'Email Address'}</label>
                <input
                  className="form-input"
                  type={isStudent ? 'text' : 'email'}
                  placeholder={isStudent ? 'e.g. ch.sc.u4cse23003@ch.students.amrita.edu' : 'you@amrita.edu'}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button type="button" className="btn btn-ghost" onClick={onClose} disabled={loading}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  {loading ? 'Sending OTP...' : 'Send 6-Digit OTP'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleResetPassword}>
              <div className="form-group">
                <label className="form-label">6-Digit OTP (sent to {maskedEmail})</label>
                <input
                  className="form-input"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="Enter 6-digit OTP"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  required
                  autoFocus
                  style={{ letterSpacing: '0.25em', fontWeight: 700 }}
                />
              </div>

              <div className="form-group">
                <label className="form-label">New Password</label>
                <div className="input-wrapper">
                  <input
                    className="form-input"
                    type={showNewPwd ? 'text' : 'password'}
                    placeholder="Minimum 6 characters"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                    style={{ paddingRight: '56px' }}
                  />
                  <button
                    type="button"
                    className="input-toggle"
                    onClick={() => setShowNewPwd((p) => !p)}
                  >
                    {showNewPwd ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">Confirm New Password</label>
                <input
                  className="form-input"
                  type={showNewPwd ? 'text' : 'password'}
                  placeholder="Re-enter new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', fontSize: '0.78rem' }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => { setStep(1); setError(''); setInfo(''); }}
                  disabled={loading}
                >
                  ← Change Email
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handleRequestOtp}
                  disabled={loading}
                >
                  Resend OTP
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" className="btn btn-ghost" onClick={onClose} disabled={loading}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  {loading ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
