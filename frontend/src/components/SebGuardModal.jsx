import { useEffect, useState } from 'react';
import axios from 'axios';

export async function readSebClientProof() {
  if (typeof window === 'undefined') {
    return { hasJsApi: false, pageUrl: '', jsConfigKeyHash: '', jsBrowserExamKeyHash: '', sebVersion: '' };
  }

  const seb = window.SafeExamBrowser;
  if (seb && seb.security && typeof seb.security.updateKeys === 'function') {
    await new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve();
        }
      }, 1500);
      try {
        seb.security.updateKeys(() => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        });
      } catch {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      }
    });
  }

  return {
    hasJsApi: Boolean(seb),
    pageUrl: window.location.href,
    initialPageUrl: window.__SEB_INITIAL_PAGE_URL__ || window.location.href,
    jsConfigKeyHash: seb?.security?.configKey || '',
    jsBrowserExamKeyHash: seb?.security?.browserExamKey || '',
    sebVersion: seb?.version || ''
  };
}

export function getSebUrls() {
  if (typeof window === 'undefined') {
    return { downloadUrl: '/api/seb/config.seb', launchUrl: '' };
  }
  const isHttps = window.location.protocol === 'https:';
  const scheme = isHttps ? 'sebs://' : 'seb://';
  return {
    downloadUrl: '/api/seb/config.seb',
    launchUrl: `${scheme}${window.location.host}/api/seb/config.seb`
  };
}

export default function SebGuardModal({ onUnlocked, onBack, initialError = '' }) {
  const [checking, setChecking] = useState(true);
  const [statusInfo, setStatusInfo] = useState({
    enforceSeb: true,
    sebClientVerified: false,
    verificationMethod: null,
    heartbeatIntervalSec: 20
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(initialError);

  const checkEnvironment = async () => {
    try {
      setChecking(true);
      setError(initialError || '');
      const proof = await readSebClientProof();
      const token = localStorage.getItem('facultyToken');
      const res = await axios.post(
        '/api/seb/status',
        {
          pageUrl: proof.pageUrl,
          initialPageUrl: proof.initialPageUrl,
          jsConfigKeyHash: proof.jsConfigKeyHash,
          jsBrowserExamKeyHash: proof.jsBrowserExamKeyHash,
          hasJsApi: proof.hasJsApi
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setStatusInfo(res.data?.data || {});
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to verify browser environment.');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    checkEnvironment();
  }, []);

  const handleVerifyPassword = async (e) => {
    e.preventDefault();
    if (!password.trim()) {
      setError('Please enter the secondary evaluation password.');
      return;
    }

    try {
      setSubmitting(true);
      setError('');
      const proof = await readSebClientProof();
      const token = localStorage.getItem('facultyToken');
      const res = await axios.post(
        '/api/seb/verify',
        {
          secondaryPassword: password,
          pageUrl: proof.pageUrl,
          initialPageUrl: proof.initialPageUrl,
          jsConfigKeyHash: proof.jsConfigKeyHash,
          jsBrowserExamKeyHash: proof.jsBrowserExamKeyHash,
          sebVersion: proof.sebVersion
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = res.data?.data;
      if (data?.sebSessionToken) {
        sessionStorage.setItem('sebSessionToken', data.sebSessionToken);
        onUnlocked(data);
      } else {
        setError('Failed to issue SEB verification session.');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Verification failed. Check your password and SEB status.');
    } finally {
      setSubmitting(false);
    }
  };

  const { downloadUrl, launchUrl } = getSebUrls();
  const isBlockedByNonSeb = statusInfo.enforceSeb && !statusInfo.sebClientVerified;

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      zIndex: 99998,
      background: 'rgba(15, 23, 42, 0.88)',
      backdropFilter: 'blur(6px)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '20px'
    }}>
      <div style={{
        width: '100%',
        maxWidth: '520px',
        background: 'var(--bg-white)',
        border: '1px solid var(--border)',
        borderRadius: '14px',
        boxShadow: '0 24px 64px rgba(0,0,0,0.4)',
        overflow: 'hidden'
      }}>
        <div style={{
          background: isBlockedByNonSeb ? '#7f1d1d' : '#1E3A5F',
          color: '#fff',
          padding: '18px 22px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between'
        }}>
          <div>
            <div style={{ fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', opacity: 0.85 }}>
              Secure Evaluation Gate
            </div>
            <h2 style={{ margin: '2px 0 0 0', fontSize: '1.1rem', fontWeight: 800, color: '#fff' }}>
              {checking
                ? 'Verifying Browser Security...'
                : isBlockedByNonSeb
                  ? 'Safe Exam Browser (SEB) Required'
                  : 'Secondary Evaluation Verification'}
            </h2>
          </div>
          <span style={{
            padding: '4px 10px',
            borderRadius: '999px',
            fontSize: '0.7rem',
            fontWeight: 800,
            background: isBlockedByNonSeb ? 'rgba(255,255,255,0.18)' : 'rgba(16,185,129,0.22)',
            color: '#fff'
          }}>
            {checking ? 'CHECKING' : isBlockedByNonSeb ? 'LOCKED' : (statusInfo.sebClientVerified ? 'SEB VERIFIED' : 'DEV MODE')}
          </span>
        </div>

        <div style={{ padding: '22px' }}>
          {checking ? (
            <div style={{ textAlign: 'center', padding: '24px 10px', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
              Checking Safe Exam Browser cryptographic keys...
            </div>
          ) : isBlockedByNonSeb ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{
                padding: '12px 14px',
                borderRadius: '8px',
                background: 'var(--error-bg)',
                border: '1px solid var(--error-border)',
                color: 'var(--error)',
                fontSize: '0.82rem',
                lineHeight: 1.5
              }}>
                {statusInfo.inSebClient ? (
                  <>
                    <strong>Outdated or mismatched SEB configuration:</strong> You are already inside Safe Exam Browser, but the running <code>.seb</code> configuration does not match the server&apos;s current Config Key (for example, after a server URL/config update).
                  </>
                ) : (
                  <>
                    <strong>Ordinary browser access blocked:</strong> Answer sheet evaluation can only be performed inside <strong>Safe Exam Browser (SEB)</strong> using the official exam configuration.
                  </>
                )}
              </div>

              {error && (
                <div style={{ fontSize: '0.78rem', color: 'var(--error)', fontWeight: 600 }}>
                  {error}
                </div>
              )}

              {statusInfo.inSebClient ? (
                <div style={{
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border)',
                  borderRadius: '8px',
                  padding: '12px 14px',
                  fontSize: '0.78rem',
                  color: 'var(--text-secondary)',
                  lineHeight: 1.55
                }}>
                  <strong>How to refresh your SEB session:</strong>
                  <ol style={{ margin: '6px 0 0 0', paddingLeft: '18px' }}>
                    <li>Press <strong>Ctrl + Q</strong> and enter the SEB quit password to close this SEB window.</li>
                    <li>If you previously saved <code>Amrita_Evaluation_Portal.seb</code> in Downloads, delete that old file.</li>
                    <li>Open the portal in Chrome/Edge and click <strong>Launch Safe Exam Browser</strong> (or download the fresh <code>.seb</code> file) so SEB loads the latest server configuration.</li>
                  </ol>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                    <a
                      href={launchUrl}
                      className="btn btn-primary"
                      style={{ flex: 1, textAlign: 'center', textDecoration: 'none', fontWeight: 700 }}
                    >
                      Launch Safe Exam Browser
                    </a>
                    <a
                      href={downloadUrl}
                      download="Amrita_Evaluation_Portal.seb"
                      className="btn btn-secondary"
                      style={{ flex: 1, textAlign: 'center', textDecoration: 'none', fontWeight: 600 }}
                    >
                      Download .seb Config
                    </a>
                  </div>

                  <div style={{
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border)',
                    borderRadius: '8px',
                    padding: '12px 14px',
                    fontSize: '0.78rem',
                    color: 'var(--text-secondary)',
                    lineHeight: 1.55
                  }}>
                    <strong>First time or SEB not installed?</strong>
                    <ol style={{ margin: '6px 0 0 0', paddingLeft: '18px' }}>
                      <li>Download and install <strong>Safe Exam Browser for Windows (3.x)</strong> from <code>safeexambrowser.org/download_en.html</code>.</li>
                      <li>Click <strong>Download .seb Config</strong> (download a fresh copy whenever server URL/settings change).</li>
                      <li>Double-click the downloaded <code>Amrita_Evaluation_Portal.seb</code> file to open the locked evaluation browser.</li>
                      <li>Sign in and enter your secondary evaluation password to start checking papers.</li>
                    </ol>
                  </div>
                </>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '4px' }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={checkEnvironment}>
                  Re-check Browser
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
                  Back to Assignments
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleVerifyPassword} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {statusInfo.sebClientVerified
                  ? 'Safe Exam Browser environment verified. Enter the secondary evaluation access password to unlock paper checking and start server-side time tracking.'
                  : 'SEB enforcement is disabled for development mode. Enter the secondary evaluation access password to unlock paper checking.'}
              </p>

              {error && <div className="alert alert-error" style={{ margin: 0 }}>{error}</div>}

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Secondary Evaluation Access Password</label>
                <div className="input-wrapper">
                  <input
                    className="form-input"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Enter evaluation access password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoFocus
                    required
                    style={{ paddingRight: '58px' }}
                  />
                  <button
                    type="button"
                    className="input-toggle"
                    onClick={() => setShowPassword((p) => !p)}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>

              <div style={{
                fontSize: '0.74rem',
                color: 'var(--text-muted)',
                background: 'var(--bg-subtle)',
                borderRadius: '6px',
                padding: '8px 10px'
              }}>
                During evaluation: switching apps/tabs, disconnecting, and paper-wise checking time are recorded for Examination Cell auditing.
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
                <button type="button" className="btn btn-ghost" onClick={onBack} disabled={submitting}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'Verifying...' : 'Unlock & Start Evaluation'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
