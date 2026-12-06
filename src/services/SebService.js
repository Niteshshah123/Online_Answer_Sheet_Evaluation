const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const AppError = require('../exceptions/AppError');
const FacultyRepository = require('../repositories/FacultyRepository');
const AnswerSheetRepository = require('../repositories/AnswerSheetRepository');
const AuditLogRepository = require('../repositories/AuditLogRepository');
const EvaluationSessionRepository = require('../repositories/EvaluationSessionRepository');
const {
  generateSebPlistXml,
  verifyUrlKeyHash,
  stripUrlFragment
} = require('../utils/sebConfigBuilder');

const FOCUS_EVENT_TYPES = new Set(['WINDOW_BLUR', 'TAB_HIDDEN', 'WINDOW_FOCUS', 'TAB_VISIBLE']);
const FOCUS_LOSS_TYPES = new Set(['WINDOW_BLUR', 'TAB_HIDDEN']);
const INTERRUPTION_EVENT_TYPES = new Set([
  'DISCONNECTED',
  'RECONNECTED',
  'HEARTBEAT_GAP',
  'CRASH_RECOVERY',
  'UNAUTHORIZED_EXIT_ATTEMPT',
  'SEB_VALIDATION_FAILURE'
]);

class SebService {
  isEnforcementEnabled() {
    return String(process.env.SEB_ENFORCE ?? 'true').toLowerCase() !== 'false';
  }

  getHeartbeatIntervalSec() {
    return Math.max(5, Number(process.env.SEB_HEARTBEAT_INTERVAL_SEC || 20));
  }

  getDisconnectThresholdSec() {
    return Math.max(15, Number(process.env.SEB_DISCONNECT_THRESHOLD_SEC || 45));
  }

  getSebJwtSecret() {
    return process.env.SEB_SESSION_SECRET || process.env.JWT_SECRET || 'super-secret-key';
  }

  getConfigPackage() {
    const { xml, settings, configKey } = generateSebPlistXml();
    const overrideCk = (process.env.SEB_CONFIG_KEY_OVERRIDE || '').trim().toLowerCase();
    const bek = (process.env.SEB_BROWSER_EXAM_KEY || '').trim().toLowerCase();
    return {
      xml,
      settings,
      configKey,
      effectiveConfigKeys: Array.from(new Set([configKey, overrideCk].filter(Boolean))),
      browserExamKey: bek || null
    };
  }

  buildCandidateRequestUrls(req, pageUrl = '') {
    if (!req) return [];
    const urls = new Set();
    const originalUrl = req.originalUrl || req.url || '';
    const host = req.get?.('x-forwarded-host') || req.get?.('host');
    const proto = req.get?.('x-forwarded-proto') || req.protocol || 'http';

    if (host) {
      urls.add(`${proto}://${host}${originalUrl}`);
    }
    if (pageUrl) {
      try {
        const parsed = new URL(pageUrl);
        urls.add(`${parsed.origin}${originalUrl}`);
      } catch {
        // ignore invalid pageUrl
      }
    }
    const portalBase = (process.env.SEB_PORTAL_BASE_URL || 'http://localhost:5173').replace(/\/+$/, '');
    const apiBase = (process.env.SEB_API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
    urls.add(`${portalBase}${originalUrl}`);
    urls.add(`${apiBase}${originalUrl}`);
    if (portalBase.includes('localhost')) {
      urls.add(`${portalBase.replace('localhost', '127.0.0.1')}${originalUrl}`);
    }
    return Array.from(urls);
  }

  verifySebRequest({ req, pageUrl, initialPageUrl, jsConfigKeyHash, jsBrowserExamKeyHash }) {
    const pkg = this.getConfigPackage();
    const headerCk = req?.headers?.['x-safeexambrowser-configkeyhash'] || '';
    const headerBek = req?.headers?.['x-safeexambrowser-requesthash'] || '';
    const candidateUrls = this.buildCandidateRequestUrls(req, pageUrl || initialPageUrl);
    const cleanPageUrl = stripUrlFragment(pageUrl || '');
    const cleanInitialUrl = stripUrlFragment(initialPageUrl || '');

    // SEB Windows injects window.SafeExamBrowser hashes once on initial frame load, so SPA pushState changes URL
    const candidatePageUrls = [];
    if (cleanPageUrl) candidatePageUrls.push(cleanPageUrl);
    if (cleanInitialUrl && cleanInitialUrl !== cleanPageUrl) {
      if (!cleanPageUrl) {
        candidatePageUrls.push(cleanInitialUrl);
      } else {
        try {
          if (new URL(cleanInitialUrl).origin === new URL(cleanPageUrl).origin) {
            candidatePageUrls.push(cleanInitialUrl);
          }
        } catch {
          // Ignore malformed URLs during same-origin check
        }
      }
    }

    if (candidatePageUrls.length > 0 && jsConfigKeyHash) {
      for (const url of candidatePageUrls) {
        for (const ck of pkg.effectiveConfigKeys) {
          if (verifyUrlKeyHash(url, ck, jsConfigKeyHash)) {
            return { verified: true, method: 'JS_API_CK' };
          }
        }
      }
    }

    if (headerCk && candidateUrls.length > 0) {
      for (const url of candidateUrls) {
        for (const ck of pkg.effectiveConfigKeys) {
          if (verifyUrlKeyHash(url, ck, headerCk)) {
            return { verified: true, method: 'HEADER_CK' };
          }
        }
      }
    }

    if (pkg.browserExamKey) {
      if (candidatePageUrls.length > 0 && jsBrowserExamKeyHash) {
        for (const url of candidatePageUrls) {
          if (verifyUrlKeyHash(url, pkg.browserExamKey, jsBrowserExamKeyHash)) {
            return { verified: true, method: 'JS_API_BEK' };
          }
        }
      }
      if (headerBek && candidateUrls.length > 0) {
        for (const url of candidateUrls) {
          if (verifyUrlKeyHash(url, pkg.browserExamKey, headerBek)) {
            return { verified: true, method: 'HEADER_BEK' };
          }
        }
      }
    }

    return { verified: false, method: null };
  }

  safeCompareSecret(expected, actual) {
    if (!expected || !actual || typeof actual !== 'string') return false;
    const expectedBuf = Buffer.from(String(expected), 'utf8');
    const actualBuf = Buffer.from(actual, 'utf8');
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }

  validateSecondaryPassword(inputPassword) {
    const primary = (process.env.SEB_SECONDARY_PASSWORD || '').trim();
    const master = (process.env.SEB_MASTER_PASSWORD || '').trim();
    if (!primary && !master) {
      throw new AppError(
        'SEB secondary evaluation password is not configured on the server. Set SEB_SECONDARY_PASSWORD or SEB_MASTER_PASSWORD in .env.',
        500
      );
    }
    if (this.safeCompareSecret(primary, inputPassword)) {
      return { valid: true, usedMasterPassword: false };
    }
    if (this.safeCompareSecret(master, inputPassword)) {
      return { valid: true, usedMasterPassword: true };
    }
    return { valid: false, usedMasterPassword: false };
  }

  async verifyAndIssueSessionToken({
    req,
    facultyEmail,
    secondaryPassword,
    pageUrl,
    initialPageUrl,
    jsConfigKeyHash,
    jsBrowserExamKeyHash,
    sebVersion
  }) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const enforce = this.isEnforcementEnabled();
    const sebCheck = this.verifySebRequest({
      req,
      pageUrl,
      initialPageUrl,
      jsConfigKeyHash,
      jsBrowserExamKeyHash
    });

    if (enforce && !sebCheck.verified) {
      await AuditLogRepository.create({
        action: 'SEB_VALIDATION_FAILURE',
        performedBy: facultyEmail,
        details: `Blocked paper-checking verification outside verified SEB client (UA: ${req?.headers?.['user-agent'] || 'unknown'})`
      });
      throw new AppError(
        'Safe Exam Browser verification failed. Please launch the portal inside Safe Exam Browser using the official .seb configuration.',
        403
      );
    }

    const passwordCheck = this.validateSecondaryPassword(secondaryPassword);
    if (!passwordCheck.valid) {
      await AuditLogRepository.create({
        action: 'FACULTY_SEB_AUTH_FAILED',
        performedBy: facultyEmail,
        details: 'Incorrect secondary evaluation access password entered.'
      });
      throw new AppError('Invalid secondary evaluation password.', 403);
    }

    const verificationMethod = sebCheck.verified ? sebCheck.method : 'DEV_BYPASS';
    const token = jwt.sign(
      {
        scope: 'SEB_EVALUATION',
        facultyId: faculty._id.toString(),
        email: facultyEmail,
        sebVerified: sebCheck.verified,
        verificationMethod,
        usedMasterPassword: passwordCheck.usedMasterPassword,
        sebVersion: sebVersion || ''
      },
      this.getSebJwtSecret(),
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
    );

    await AuditLogRepository.create({
      action: 'FACULTY_SEB_VERIFIED',
      performedBy: facultyEmail,
      details: `SEB evaluation session verified via ${verificationMethod}${passwordCheck.usedMasterPassword ? ' (Master Password)' : ''}`
    });

    return {
      sebSessionToken: token,
      sebVerified: sebCheck.verified,
      verificationMethod,
      enforceSeb: enforce,
      heartbeatIntervalSec: this.getHeartbeatIntervalSec()
    };
  }

  verifySebSessionToken(token, facultyEmail) {
    if (!token) {
      throw new AppError('SEB secondary verification required before accessing answer sheets.', 403);
    }
    let decoded;
    try {
      decoded = jwt.verify(token, this.getSebJwtSecret());
    } catch (err) {
      throw new AppError('SEB evaluation session expired or invalid. Please re-verify.', 403);
    }

    if (decoded.scope !== 'SEB_EVALUATION' || decoded.email !== facultyEmail) {
      throw new AppError('SEB session does not match logged-in faculty.', 403);
    }

    if (this.isEnforcementEnabled() && !decoded.sebVerified) {
      throw new AppError('Paper checking requires an active Safe Exam Browser session.', 403);
    }

    return decoded;
  }

  async closeOtherActiveSessions(facultyId, exceptSheetId, now) {
    const activeOthers = await EvaluationSessionRepository.findAll({
      facultyId,
      sheetId: { $ne: exceptSheetId },
      status: 'ACTIVE'
    });
    const threshold = this.getDisconnectThresholdSec();
    for (const s of activeOthers) {
      const gap = Math.max(0, Math.round((now - new Date(s.lastHeartbeatAt)) / 1000));
      if (gap <= threshold) {
        s.totalActiveSeconds = (s.totalActiveSeconds || 0) + gap;
      }
      s.endedAt = now;
      s.totalDurationSeconds = Math.max(0, Math.round((now - new Date(s.startedAt)) / 1000));
      s.status = 'DRAFT_SAVED';
      await s.save();
    }
  }

  async startSession({ facultyEmail, sheetId, sebTokenPayload, req }) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const sheet = await AnswerSheetRepository.findById(sheetId);
    if (!sheet) throw new AppError('Answer sheet not found', 404);

    const now = new Date();
    await this.closeOtherActiveSessions(faculty._id, sheet._id, now);

    const existing = await EvaluationSessionRepository.findLatestActiveSession(faculty._id, sheet._id);
    const threshold = this.getDisconnectThresholdSec();

    if (existing) {
      const gap = Math.max(0, Math.round((now - new Date(existing.lastHeartbeatAt)) / 1000));
      if (gap > threshold || existing.status === 'INTERRUPTED') {
        existing.interruptionEvents.push({
          type: 'RECONNECTED',
          timestamp: now,
          durationGapSeconds: gap,
          details: `Session resumed after ${gap}s absence`
        });
        existing.interruptionCount = existing.interruptionEvents.length;
      } else {
        existing.totalActiveSeconds = (existing.totalActiveSeconds || 0) + gap;
      }
      existing.status = 'ACTIVE';
      existing.lastHeartbeatAt = now;
      existing.totalDurationSeconds = Math.max(0, Math.round((now - new Date(existing.startedAt)) / 1000));
      if (sebTokenPayload?.sebVersion) existing.sebVersion = sebTokenPayload.sebVersion;
      await existing.save();
      return existing;
    }

    const session = await EvaluationSessionRepository.create({
      facultyId: faculty._id,
      sheetId: sheet._id,
      examId: sheet.examId,
      status: 'ACTIVE',
      startedAt: now,
      lastHeartbeatAt: now,
      sebVerified: Boolean(sebTokenPayload?.sebVerified),
      verificationMethod: sebTokenPayload?.verificationMethod || (this.isEnforcementEnabled() ? 'JS_API_CK' : 'DEV_BYPASS'),
      sebVersion: sebTokenPayload?.sebVersion || '',
      clientIp: req?.ip || '',
      userAgent: req?.headers?.['user-agent'] || ''
    });

    await AuditLogRepository.create({
      action: 'SEB_SESSION_STARTED',
      performedBy: facultyEmail,
      details: `Started evaluation session ${session._id} for sheet ${sheetId}`
    });

    return session;
  }

  async recordHeartbeat({ facultyEmail, sessionId }) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const session = await EvaluationSessionRepository.findById(sessionId);
    if (!session) throw new AppError('Evaluation session not found', 404);
    if (String(session.facultyId) !== String(faculty._id)) {
      throw new AppError('Access denied for evaluation session', 403);
    }

    if (session.status === 'COMPLETED' || session.status === 'EXPIRED') {
      return session;
    }

    const now = new Date();
    const gap = Math.max(0, Math.round((now - new Date(session.lastHeartbeatAt)) / 1000));
    const threshold = this.getDisconnectThresholdSec();

    if (gap > threshold) {
      session.interruptionEvents.push({
        type: 'HEARTBEAT_GAP',
        timestamp: now,
        durationGapSeconds: gap,
        details: `No heartbeat received for ${gap}s (exceeded ${threshold}s threshold)`
      });
      session.interruptionCount = session.interruptionEvents.length;
    } else {
      session.totalActiveSeconds = (session.totalActiveSeconds || 0) + gap;
    }

    session.status = 'ACTIVE';
    session.lastHeartbeatAt = now;
    session.totalDurationSeconds = Math.max(0, Math.round((now - new Date(session.startedAt)) / 1000));
    await session.save();
    return session;
  }

  async recordEvent({ facultyEmail, sessionId, eventType, details = '' }) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const session = await EvaluationSessionRepository.findById(sessionId);
    if (!session) throw new AppError('Evaluation session not found', 404);
    if (String(session.facultyId) !== String(faculty._id)) {
      throw new AppError('Access denied for evaluation session', 403);
    }

    const now = new Date();
    if (FOCUS_EVENT_TYPES.has(eventType)) {
      session.focusLossEvents.push({ type: eventType, timestamp: now, details });
      if (FOCUS_LOSS_TYPES.has(eventType)) {
        session.focusLossCount = (session.focusLossCount || 0) + 1;
      }
    } else if (INTERRUPTION_EVENT_TYPES.has(eventType)) {
      session.interruptionEvents.push({ type: eventType, timestamp: now, details });
      session.interruptionCount = session.interruptionEvents.length;
      if (eventType === 'DISCONNECTED') {
        session.status = 'INTERRUPTED';
      } else if (eventType === 'RECONNECTED') {
        session.status = 'ACTIVE';
      }
    } else {
      throw new AppError(`Unsupported session event type: ${eventType}`, 400);
    }

    await session.save();
    return {
      sessionId: session._id,
      status: session.status,
      focusLossCount: session.focusLossCount,
      interruptionCount: session.interruptionCount
    };
  }

  async endSession({ facultyEmail, sessionId, finalStatus = 'DRAFT_SAVED', isSubmission = false }) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const session = await EvaluationSessionRepository.findById(sessionId);
    if (!session) throw new AppError('Evaluation session not found', 404);
    if (String(session.facultyId) !== String(faculty._id)) {
      throw new AppError('Access denied for evaluation session', 403);
    }

    return this.finalizeSessionDocument(session, finalStatus, isSubmission);
  }

  async completeActiveSessionForSheet(facultyId, sheetId, finalStatus = 'COMPLETED', isSubmission = false) {
    const session = await EvaluationSessionRepository.findLatestActiveSession(facultyId, sheetId);
    if (!session) return null;
    return this.finalizeSessionDocument(session, finalStatus, isSubmission);
  }

  async finalizeSessionDocument(session, finalStatus = 'DRAFT_SAVED', isSubmission = false) {
    const now = new Date();
    const gap = Math.max(0, Math.round((now - new Date(session.lastHeartbeatAt)) / 1000));
    const threshold = this.getDisconnectThresholdSec();
    if (gap <= threshold) {
      session.totalActiveSeconds = (session.totalActiveSeconds || 0) + gap;
    }
    session.endedAt = now;
    session.lastHeartbeatAt = now;
    session.totalDurationSeconds = Math.max(0, Math.round((now - new Date(session.startedAt)) / 1000));
    session.status = ['COMPLETED', 'DRAFT_SAVED', 'INTERRUPTED', 'EXPIRED'].includes(finalStatus)
      ? finalStatus
      : 'DRAFT_SAVED';
    if (isSubmission) {
      session.submissionTime = now;
      session.status = 'COMPLETED';
    }
    await session.save();
    return session;
  }

  async getAdminMonitoringData(filters = {}) {
    const query = {};
    if (filters.facultyId) query.facultyId = filters.facultyId;
    if (filters.examId) query.examId = filters.examId;
    if (filters.status) query.status = filters.status;

    const sessions = await EvaluationSessionRepository.findAllPopulated(query, 500);
    const thresholdMs = this.getDisconnectThresholdSec() * 1000;
    const nowMs = Date.now();

    const facultyMap = new Map();
    const enrichedSessions = sessions.map((s) => {
      const stale = s.status === 'ACTIVE' && (nowMs - new Date(s.lastHeartbeatAt).getTime()) > thresholdMs;
      const effectiveStatus = stale ? 'INTERRUPTED' : s.status;

      const fId = s.facultyId?._id ? String(s.facultyId._id) : String(s.facultyId || 'unknown');
      if (!facultyMap.has(fId)) {
        facultyMap.set(fId, {
          facultyId: fId,
          facultyName: s.facultyId?.name || 'Unknown Faculty',
          facultyEmail: s.facultyId?.email || '',
          totalCheckingSeconds: 0,
          totalElapsedSeconds: 0,
          totalSessions: 0,
          checkedSheetIds: new Set(),
          completedSessions: 0,
          incompleteSessions: 0,
          interruptedSessions: 0,
          totalFocusLossEvents: 0,
          totalInterruptions: 0
        });
      }

      const fac = facultyMap.get(fId);
      fac.totalCheckingSeconds += Number(s.totalActiveSeconds || 0);
      fac.totalElapsedSeconds += Number(s.totalDurationSeconds || 0);
      fac.totalSessions += 1;
      if (effectiveStatus === 'COMPLETED') {
        fac.completedSessions += 1;
        if (s.sheetId?._id) fac.checkedSheetIds.add(String(s.sheetId._id));
      } else {
        fac.incompleteSessions += 1;
      }
      if (effectiveStatus === 'INTERRUPTED' || (s.interruptionCount || 0) > 0) {
        fac.interruptedSessions += 1;
      }
      fac.totalFocusLossEvents += Number(s.focusLossCount || 0);
      fac.totalInterruptions += Number(s.interruptionCount || 0);

      return {
        sessionId: s._id,
        facultyId: fId,
        facultyName: s.facultyId?.name || 'Unknown',
        facultyEmail: s.facultyId?.email || '',
        sheetId: s.sheetId?._id || s.sheetId,
        studentName: s.sheetId?.studentId?.name || 'Unknown Student',
        registrationNumber: s.sheetId?.studentId?.registrationNumber || 'N/A',
        examId: s.examId?._id || s.examId,
        examLabel: s.examId
          ? `${s.examId.course} / ${s.examId.subject} (Sem ${s.examId.semester} ${s.examId.section} · ${s.examId.examType})`
          : 'Unknown Exam',
        status: effectiveStatus,
        startedAt: s.startedAt,
        lastHeartbeatAt: s.lastHeartbeatAt,
        endedAt: s.endedAt,
        submissionTime: s.submissionTime,
        totalActiveSeconds: s.totalActiveSeconds || 0,
        totalDurationSeconds: s.totalDurationSeconds || 0,
        sebVerified: Boolean(s.sebVerified),
        verificationMethod: s.verificationMethod || 'N/A',
        sebVersion: s.sebVersion || '',
        interruptionCount: s.interruptionCount || 0,
        focusLossCount: s.focusLossCount || 0,
        interruptionEvents: s.interruptionEvents || [],
        focusLossEvents: s.focusLossEvents || []
      };
    });

    const facultySummary = Array.from(facultyMap.values()).map((f) => ({
      facultyId: f.facultyId,
      facultyName: f.facultyName,
      facultyEmail: f.facultyEmail,
      totalCheckingSeconds: f.totalCheckingSeconds,
      totalElapsedSeconds: f.totalElapsedSeconds,
      totalSessions: f.totalSessions,
      papersCheckedCount: f.checkedSheetIds.size,
      completedSessions: f.completedSessions,
      incompleteSessions: f.incompleteSessions,
      interruptedSessions: f.interruptedSessions,
      totalFocusLossEvents: f.totalFocusLossEvents,
      totalInterruptions: f.totalInterruptions
    }));

    return {
      totals: {
        totalSessions: enrichedSessions.length,
        completedSessions: enrichedSessions.filter((s) => s.status === 'COMPLETED').length,
        incompleteSessions: enrichedSessions.filter((s) => s.status !== 'COMPLETED').length,
        interruptedSessions: enrichedSessions.filter((s) => s.status === 'INTERRUPTED' || s.interruptionCount > 0).length,
        totalFocusLossEvents: enrichedSessions.reduce((sum, s) => sum + s.focusLossCount, 0),
        totalCheckingSeconds: enrichedSessions.reduce((sum, s) => sum + s.totalActiveSeconds, 0)
      },
      facultySummary,
      sessions: enrichedSessions
    };
  }
}

module.exports = new SebService();
