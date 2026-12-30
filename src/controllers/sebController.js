const express = require('express');
const sebService = require('../services/SebService');
const facultyAuthMiddleware = require('../middleware/facultyAuthMiddleware');
const authMiddleware = require('../middleware/authMiddleware');
const sebMiddleware = require('../middleware/sebMiddleware');

const router = express.Router();

// Download .seb configuration file (XML plist; contains only SHA-256 hashed quit/admin passwords)
router.get('/config.seb', (req, res, next) => {
  try {
    const { xml } = sebService.getConfigPackage();
    res.setHeader('Content-Type', 'application/seb');
    res.setHeader('Content-Disposition', 'attachment; filename="Amrita_Evaluation_Portal.seb"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(xml);
  } catch (error) {
    next(error);
  }
});

// Public non-sensitive flag so login/landing pages know whether SEB enforcement is enabled
router.get('/public-status', (req, res) => {
  res.json({
    success: true,
    data: {
      enforceSeb: sebService.isEnforcementEnabled()
    }
  });
});

// Check current client SEB header/JS state and enforcement settings (no secrets exposed)
router.post('/status', facultyAuthMiddleware, (req, res, next) => {
  try {
    const { pageUrl, initialPageUrl, jsConfigKeyHash, jsBrowserExamKeyHash, hasJsApi } = req.body || {};
    const check = sebService.verifySebRequest({
      req,
      pageUrl,
      initialPageUrl,
      jsConfigKeyHash,
      jsBrowserExamKeyHash
    });
    const inSebClient = Boolean(
      hasJsApi ||
      /SEB/i.test(req.headers['user-agent'] || '') ||
      req.headers['x-safeexambrowser-configkeyhash'] ||
      req.headers['x-safeexambrowser-requesthash']
    );
    if (inSebClient && !check.verified) {
      console.warn(
        '[SEB Status] Inside SEB client but verification failed:',
        JSON.stringify({
          pageUrl,
          initialPageUrl,
          hasJsApi: Boolean(hasJsApi),
          hasJsCk: Boolean(jsConfigKeyHash),
          hasHeaderCk: Boolean(req.headers['x-safeexambrowser-configkeyhash'])
        })
      );
    }
    res.json({
      success: true,
      data: {
        enforceSeb: sebService.isEnforcementEnabled(),
        sebClientVerified: check.verified,
        inSebClient,
        verificationMethod: check.method,
        heartbeatIntervalSec: sebService.getHeartbeatIntervalSec(),
        disconnectThresholdSec: sebService.getDisconnectThresholdSec(),
        hasBrowserExamKeyConfigured: Boolean((process.env.SEB_BROWSER_EXAM_KEY || '').trim())
      }
    });
  } catch (error) {
    next(error);
  }
});

// Verify SEB environment + secondary evaluation password and issue X-SEB-Session-Token
router.post('/verify', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const {
      secondaryPassword,
      pageUrl,
      initialPageUrl,
      jsConfigKeyHash,
      jsBrowserExamKeyHash,
      sebVersion
    } = req.body || {};

    const result = await sebService.verifyAndIssueSessionToken({
      req,
      facultyEmail: req.user.email,
      secondaryPassword,
      pageUrl,
      initialPageUrl,
      jsConfigKeyHash,
      jsBrowserExamKeyHash,
      sebVersion
    });

    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// Authoritative server-side paper-wise evaluation session lifecycle
router.post('/session/start', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const { sheetId } = req.body || {};
    const session = await sebService.startSession({
      facultyEmail: req.user.email,
      sheetId,
      sebTokenPayload: req.sebSession,
      req
    });
    res.json({
      success: true,
      data: {
        sessionId: session._id,
        status: session.status,
        startedAt: session.startedAt,
        totalActiveSeconds: session.totalActiveSeconds,
        heartbeatIntervalSec: sebService.getHeartbeatIntervalSec()
      }
    });
  } catch (error) {
    next(error);
  }
});

router.post('/session/:sessionId/heartbeat', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const session = await sebService.recordHeartbeat({
      facultyEmail: req.user.email,
      sessionId: req.params.sessionId
    });
    res.json({
      success: true,
      data: {
        sessionId: session._id,
        status: session.status,
        totalActiveSeconds: session.totalActiveSeconds,
        totalDurationSeconds: session.totalDurationSeconds,
        interruptionCount: session.interruptionCount
      }
    });
  } catch (error) {
    next(error);
  }
});

router.post('/session/:sessionId/event', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const { eventType, details } = req.body || {};
    const result = await sebService.recordEvent({
      facultyEmail: req.user.email,
      sessionId: req.params.sessionId,
      eventType,
      details
    });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/session/:sessionId/end', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const { status, isSubmission } = req.body || {};
    const session = await sebService.endSession({
      facultyEmail: req.user.email,
      sessionId: req.params.sessionId,
      finalStatus: status || 'DRAFT_SAVED',
      isSubmission: Boolean(isSubmission)
    });
    res.json({
      success: true,
      data: {
        sessionId: session._id,
        status: session.status,
        endedAt: session.endedAt,
        totalActiveSeconds: session.totalActiveSeconds,
        totalDurationSeconds: session.totalDurationSeconds
      }
    });
  } catch (error) {
    next(error);
  }
});

// Admin SEB Monitoring & Time Tracking Reports
router.get('/admin/monitoring', authMiddleware, async (req, res, next) => {
  try {
    const { facultyId, examId, status } = req.query;
    const result = await sebService.getAdminMonitoringData({ facultyId, examId, status });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
