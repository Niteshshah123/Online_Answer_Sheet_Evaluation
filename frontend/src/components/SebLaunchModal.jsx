import { useEffect, useState } from 'react';
import axios from 'axios';
import { getSebUrls } from './SebGuardModal';

export function isInSebClient() {
  return (
    typeof window !== 'undefined' &&
    (Boolean(window.SafeExamBrowser) || /SEB/i.test(navigator.userAgent || ''))
  );
}

export function useSebEnforced() {
  const [enforceSeb, setEnforceSeb] = useState(true);

  useEffect(() => {
    axios
      .get('/api/seb/public-status')
      .then((res) => {
        if (typeof res.data?.data?.enforceSeb === 'boolean') {
          setEnforceSeb(res.data.data.enforceSeb);
        }
      })
      .catch(() => {
        // Default to enforced SEB redirect if status check fails
      });
  }, []);

  return enforceSeb;
}

export default function SebLaunchModal({ isOpen, onClose, onFallbackLogin }) {
  if (!isOpen) return null;

  const { downloadUrl, launchUrl } = getSebUrls();

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        background: 'rgba(15, 23, 42, 0.78)',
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
          maxWidth: '480px',
          background: 'var(--bg-white, #ffffff)',
          color: 'var(--text-primary, #0f172a)',
          borderRadius: '14px',
          border: '1px solid var(--border, #e2e8f0)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.35)',
          overflow: 'hidden'
        }}
      >
        <div style={{ background: '#0f766e', color: '#fff', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', opacity: 0.85 }}>
              Safe Exam Browser
            </div>
            <h3 style={{ margin: '2px 0 0 0', fontSize: '1.05rem', fontWeight: 800, color: '#fff' }}>
              Opening Faculty Workspace in SEB
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer', lineHeight: 1 }}
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '0.84rem', lineHeight: 1.55 }}>
          <p style={{ margin: 0 }}>
            Your browser is launching <strong>Safe Exam Browser (SEB)</strong> so you only need to sign in once directly inside SEB.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
            <a
              href={launchUrl}
              className="btn btn-primary"
              style={{ flex: 1, textAlign: 'center', textDecoration: 'none', fontWeight: 700 }}
            >
              Launch SEB Again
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
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted, #64748b)', borderTop: '1px solid var(--border, #e2e8f0)', paddingTop: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <span>Not using SEB (Reviewer / Dashboard only)?</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onFallbackLogin}
            >
              Open Standard Login →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
