const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  sha256HexLower,
  sha256HexUpper,
  serializeSebCanonicalJson,
  computeConfigKey,
  generateSebPlistXml,
  verifyUrlKeyHash
} = require('../src/utils/sebConfigBuilder');

const sebService = require('../src/services/SebService');
const FacultyRepository = require('../src/repositories/FacultyRepository');
const AnswerSheetRepository = require('../src/repositories/AnswerSheetRepository');
const AuditLogRepository = require('../src/repositories/AuditLogRepository');
const EvaluationSessionRepository = require('../src/repositories/EvaluationSessionRepository');

test('canonicalize SEB JSON strips originatorVersion, sorts keys, and produces compact JSON', () => {
  const canonical = serializeSebCanonicalJson({
    startURL: 'http://localhost:5173/faculty/assignments',
    originatorVersion: 'SEB_Win_3.7',
    emptyDict: {},
    allowQuit: true
  });
  assert.equal(
    canonical,
    '{"allowQuit":true,"startURL":"http://localhost:5173/faculty/assignments"}'
  );
  const ck = computeConfigKey({
    startURL: 'http://localhost:5173/faculty/assignments',
    originatorVersion: 'SEB_Win_3.7',
    allowQuit: true
  });
  assert.equal(ck, sha256HexLower(canonical));
});

test('generateSebPlistXml hashes quit/admin passwords and includes lockdown settings', () => {
  const { xml, settings, configKey } = generateSebPlistXml({
    portalBaseUrl: 'http://localhost:5173',
    apiBaseUrl: 'http://localhost:3000',
    quitPassword: 'TestQuitPassword',
    adminPassword: 'TestAdminPassword'
  });

  assert.ok(xml.includes('<!DOCTYPE plist'));
  assert.ok(xml.includes('<key>createNewDesktop</key>'));
  assert.ok(xml.includes(sha256HexUpper('TestQuitPassword')));
  assert.ok(xml.includes(sha256HexUpper('TestAdminPassword')));
  assert.ok(!xml.includes('TestQuitPassword'));
  assert.ok(!xml.includes('TestAdminPassword'));
  assert.equal(settings.allowSwitchToApplications, false);
  assert.equal(settings.createNewDesktop, true);
  assert.equal(settings.URLFilterEnable, true);
  assert.equal(settings.allowPDFReaderToolbar, true);
  assert.ok(
    settings.URLFilterRules.some(
      (r) => r.active && r.action === 1 && r.expression === 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/*'
    )
  );
  assert.ok(settings.prohibitedProcesses.some((p) => p.executable === 'chrome.exe'));
  assert.equal(configKey.length, 64);

  const relaxed = generateSebPlistXml({
    allowRemotingHost: true,
    allowChrome: true,
    allowEdge: true,
    allowTeamViewerService: true
  });
  const remotingEntry = relaxed.settings.prohibitedProcesses.find((p) => p.executable === 'remoting_host.exe');
  assert.ok(remotingEntry, 'Expected remoting_host.exe override entry when allowRemotingHost=true');
  assert.equal(remotingEntry.active, false);
  assert.equal(remotingEntry.originalName, 'remoting_host.exe');

  const chromeEntries = relaxed.settings.prohibitedProcesses.filter((p) => p.executable === 'chrome.exe');
  assert.equal(chromeEntries.length, 1);
  assert.equal(chromeEntries[0].active, false);

  const edgeEntries = relaxed.settings.prohibitedProcesses.filter((p) => p.executable === 'msedge.exe');
  assert.equal(edgeEntries.length, 1);
  assert.equal(edgeEntries[0].active, false);

  const tvServiceEntry = relaxed.settings.prohibitedProcesses.find((p) => p.executable === 'TeamViewer_Service.exe');
  assert.ok(tvServiceEntry);
  assert.equal(tvServiceEntry.active, false);

  const lan = generateSebPlistXml({
    portalBaseUrl: 'http://11.12.78.142:5173',
    apiBaseUrl: 'http://11.12.78.142:3000'
  });
  const blobRule = lan.settings.URLFilterRules.find((r) => r.regex && r.expression.startsWith('^blob:'));
  assert.ok(blobRule);
  assert.ok(new RegExp(blobRule.expression).test('blob:http://11.12.78.142:5173/abc-123'));
});

test('verifyUrlKeyHash validates exact URL + hex key hash and strips fragments', () => {
  const key = sha256HexLower('sample-config');
  const pageUrl = 'http://localhost:5173/faculty/evaluate/sheet123';
  const expectedHash = sha256HexLower(`${pageUrl}${key}`);

  assert.equal(verifyUrlKeyHash(`${pageUrl}#section`, key, expectedHash.toUpperCase()), true);
  assert.equal(verifyUrlKeyHash('http://localhost:5173/faculty/evaluate/other', key, expectedHash), false);
});

test('SebService rejects spoofed User-Agent without cryptographic CK/BEK proof', () => {
  const fakeReq = {
    headers: { 'user-agent': 'Mozilla/5.0 SEB/3.7.0' },
    originalUrl: '/api/seb/verify',
    protocol: 'http',
    get: () => 'localhost:5173'
  };
  const check = sebService.verifySebRequest({ req: fakeReq, pageUrl: 'http://localhost:5173/faculty/evaluate/1' });
  assert.equal(check.verified, false);
});

test('SebService verifies valid JS API ConfigKeyHash and secondary password, and rejects ordinary browsers', async () => {
  const prevEnforce = process.env.SEB_ENFORCE;
  const prevSecPass = process.env.SEB_SECONDARY_PASSWORD;
  const prevMasterPass = process.env.SEB_MASTER_PASSWORD;
  const prevQuitPass = process.env.SEB_QUIT_PASSWORD;
  const prevAdminPass = process.env.SEB_ADMIN_PASSWORD;
  process.env.SEB_ENFORCE = 'true';
  process.env.SEB_SECONDARY_PASSWORD = 'TempEvalPass!99';
  process.env.SEB_MASTER_PASSWORD = 'MasterFallback!77';
  process.env.SEB_QUIT_PASSWORD = '';
  process.env.SEB_ADMIN_PASSWORD = '';

  const origFindFaculty = FacultyRepository.findOne;
  const origAuditCreate = AuditLogRepository.create;
  FacultyRepository.findOne = async () => ({ _id: 'fac_1', email: 'dr.a@amrita.edu', name: 'Dr. A' });
  AuditLogRepository.create = async () => ({});

  try {
    const pageUrl = 'http://localhost:5173/faculty/evaluate/sheet_1';
    const { configKey } = sebService.getConfigPackage();
    const jsConfigKeyHash = sha256HexLower(`${pageUrl}${configKey}`);

    // 1. Ordinary browser blocked (no cryptographic proof)
    await assert.rejects(
      () =>
        sebService.verifyAndIssueSessionToken({
          req: { headers: { 'user-agent': 'Chrome/120' }, originalUrl: '/api/seb/verify', get: () => 'localhost:5173' },
          facultyEmail: 'dr.a@amrita.edu',
          secondaryPassword: 'TempEvalPass!99',
          pageUrl
        }),
      (err) => err.status === 403
    );

    // 2. Valid SEB client + wrong secondary password blocked
    await assert.rejects(
      () =>
        sebService.verifyAndIssueSessionToken({
          req: { headers: {}, originalUrl: '/api/seb/verify', get: () => 'localhost:5173' },
          facultyEmail: 'dr.a@amrita.edu',
          secondaryPassword: 'WrongPassword',
          pageUrl,
          jsConfigKeyHash
        }),
      (err) => err.status === 403
    );

    // 3. Valid SEB client + valid secondary password succeeds
    const issued = await sebService.verifyAndIssueSessionToken({
      req: { headers: {}, originalUrl: '/api/seb/verify', get: () => 'localhost:5173' },
      facultyEmail: 'dr.a@amrita.edu',
      secondaryPassword: 'TempEvalPass!99',
      pageUrl,
      jsConfigKeyHash,
      sebVersion: 'SEB_Win_3.7.0'
    });

    assert.ok(issued.sebSessionToken);
    assert.equal(issued.sebVerified, true);
    assert.equal(issued.verificationMethod, 'JS_API_CK');

    const decoded = sebService.verifySebSessionToken(issued.sebSessionToken, 'dr.a@amrita.edu');
    assert.equal(decoded.facultyId, 'fac_1');
    assert.equal(decoded.sebVerified, true);

    // 4. Master password works everywhere: plist quit/admin hashes AND web secondary gate
    const { settings } = sebService.getConfigPackage();
    assert.equal(settings.hashedQuitPassword, sha256HexUpper('MasterFallback!77'));
    assert.equal(settings.hashedAdminPassword, sha256HexUpper('MasterFallback!77'));

    const issuedWithMaster = await sebService.verifyAndIssueSessionToken({
      req: { headers: {}, originalUrl: '/api/seb/verify', get: () => 'localhost:5173' },
      facultyEmail: 'dr.a@amrita.edu',
      secondaryPassword: 'MasterFallback!77',
      pageUrl,
      jsConfigKeyHash
    });
    const decodedMaster = sebService.verifySebSessionToken(issuedWithMaster.sebSessionToken, 'dr.a@amrita.edu');
    assert.equal(decodedMaster.usedMasterPassword, true);

    // SPA pushState navigation: initial frame URL hashed at load matches even after React Router changes route
    const initialSpaUrl = 'http://localhost:5173/faculty/login';
    const initialCkHash = sha256HexLower(`${initialSpaUrl}${configKey}`);
    const spaCheck = sebService.verifySebRequest({
      req: { headers: {}, originalUrl: '/api/seb/status', get: () => '127.0.0.1:3000' },
      pageUrl: 'http://localhost:5173/faculty/evaluate/sheet_1',
      initialPageUrl: initialSpaUrl,
      jsConfigKeyHash: initialCkHash
    });
    assert.equal(spaCheck.verified, true);
    assert.equal(spaCheck.method, 'JS_API_CK');

    const crossOriginSpaCheck = sebService.verifySebRequest({
      req: { headers: {}, originalUrl: '/api/seb/status', get: () => '127.0.0.1:3000' },
      pageUrl: 'http://localhost:5173/faculty/evaluate/sheet_1',
      initialPageUrl: 'https://evil.example/faculty/login',
      jsConfigKeyHash: sha256HexLower(`https://evil.example/faculty/login${configKey}`)
    });
    assert.equal(crossOriginSpaCheck.verified, false);
  } finally {
    FacultyRepository.findOne = origFindFaculty;
    AuditLogRepository.create = origAuditCreate;
    process.env.SEB_ENFORCE = prevEnforce;
    process.env.SEB_SECONDARY_PASSWORD = prevSecPass;
    process.env.SEB_MASTER_PASSWORD = prevMasterPass;
    process.env.SEB_QUIT_PASSWORD = prevQuitPass;
    process.env.SEB_ADMIN_PASSWORD = prevAdminPass;
  }
});

test('SebService tracks heartbeat duration, detects disconnect gaps, logs focus loss, and closes on submission', async () => {
  const origFindFaculty = FacultyRepository.findOne;
  const origFindSheet = AnswerSheetRepository.findById;
  const origAuditCreate = AuditLogRepository.create;
  const origFindAllSessions = EvaluationSessionRepository.findAll;
  const origFindLatest = EvaluationSessionRepository.findLatestActiveSession;
  const origCreateSession = EvaluationSessionRepository.create;
  const origFindSessionById = EvaluationSessionRepository.findById;

  const t0 = new Date(Date.now() - 10000);
  const store = {
    _id: 'sess_1',
    facultyId: 'fac_1',
    sheetId: 'sheet_1',
    examId: 'exam_1',
    status: 'ACTIVE',
    startedAt: t0,
    lastHeartbeatAt: t0,
    endedAt: null,
    submissionTime: null,
    totalActiveSeconds: 0,
    totalDurationSeconds: 0,
    interruptionEvents: [],
    focusLossEvents: [],
    interruptionCount: 0,
    focusLossCount: 0,
    async save() {
      return this;
    }
  };

  FacultyRepository.findOne = async () => ({ _id: 'fac_1', email: 'dr.a@amrita.edu' });
  AnswerSheetRepository.findById = async () => ({ _id: 'sheet_1', examId: 'exam_1' });
  AuditLogRepository.create = async () => ({});
  EvaluationSessionRepository.findAll = async () => [];
  EvaluationSessionRepository.findLatestActiveSession = async () => null;
  EvaluationSessionRepository.create = async (doc) => Object.assign(store, doc);
  EvaluationSessionRepository.findById = async () => store;

  try {
    const started = await sebService.startSession({
      facultyEmail: 'dr.a@amrita.edu',
      sheetId: 'sheet_1',
      sebTokenPayload: { sebVerified: true, verificationMethod: 'JS_API_CK' },
      req: { ip: '127.0.0.1', headers: {} }
    });
    assert.equal(started.status, 'ACTIVE');

    // Simulate normal 20s heartbeat
    store.lastHeartbeatAt = new Date(Date.now() - 20000);
    await sebService.recordHeartbeat({ facultyEmail: 'dr.a@amrita.edu', sessionId: 'sess_1' });
    assert.ok(store.totalActiveSeconds >= 19 && store.totalActiveSeconds <= 22);
    assert.equal(store.interruptionCount, 0);

    // Simulate 90s disconnect gap (> 45s threshold)
    const activeBeforeGap = store.totalActiveSeconds;
    store.lastHeartbeatAt = new Date(Date.now() - 90000);
    await sebService.recordHeartbeat({ facultyEmail: 'dr.a@amrita.edu', sessionId: 'sess_1' });
    assert.equal(store.totalActiveSeconds, activeBeforeGap, 'Disconnect gap must not inflate active checking time');
    assert.equal(store.interruptionCount, 1);
    assert.equal(store.interruptionEvents[0].type, 'HEARTBEAT_GAP');

    // Focus loss logging
    await sebService.recordEvent({
      facultyEmail: 'dr.a@amrita.edu',
      sessionId: 'sess_1',
      eventType: 'WINDOW_BLUR',
      details: 'Alt+Tab attempt'
    });
    assert.equal(store.focusLossCount, 1);

    // Final submission closes session with submissionTime
    await sebService.endSession({
      facultyEmail: 'dr.a@amrita.edu',
      sessionId: 'sess_1',
      finalStatus: 'COMPLETED',
      isSubmission: true
    });
    assert.equal(store.status, 'COMPLETED');
    assert.ok(store.endedAt instanceof Date);
    assert.ok(store.submissionTime instanceof Date);
  } finally {
    FacultyRepository.findOne = origFindFaculty;
    AnswerSheetRepository.findById = origFindSheet;
    AuditLogRepository.create = origAuditCreate;
    EvaluationSessionRepository.findAll = origFindAllSessions;
    EvaluationSessionRepository.findLatestActiveSession = origFindLatest;
    EvaluationSessionRepository.create = origCreateSession;
    EvaluationSessionRepository.findById = origFindSessionById;
  }
});
