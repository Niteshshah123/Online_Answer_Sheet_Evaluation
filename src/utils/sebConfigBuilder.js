const crypto = require('crypto');

const DEFAULT_PROHIBITED_PROCESSES = [
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'opera.exe',
  'vlc.exe',
  'Spotify.exe',
  'Discord.exe',
  'Teams.exe',
  'ms-teams.exe',
  'Zoom.exe',
  'obs64.exe',
  'AnyDesk.exe',
  'TeamViewer.exe',
  'winamp.exe',
  'wmplayer.exe'
];

function sha256HexLower(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex').toLowerCase();
}

function sha256HexUpper(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex').toUpperCase();
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildUrlFilterRules(portalBaseUrl, apiBaseUrl) {
  const cleanPortal = String(portalBaseUrl || 'http://localhost:5173').replace(/\/+$/, '');
  const cleanApi = String(apiBaseUrl || 'http://localhost:3000').replace(/\/+$/, '');

  const rules = [
    { action: 1, active: true, expression: `${cleanPortal}/*`, regex: false },
    { action: 1, active: true, expression: `${cleanApi}/uploads/*`, regex: false },
    { action: 1, active: true, expression: `${cleanApi}/api/*`, regex: false }
  ];

  // If localhost is configured, also permit 127.0.0.1 equivalents for local testing
  if (cleanPortal.includes('localhost')) {
    rules.push({
      action: 1,
      active: true,
      expression: `${cleanPortal.replace('localhost', '127.0.0.1')}/*`,
      regex: false
    });
  }
  if (cleanApi.includes('localhost')) {
    const api127 = cleanApi.replace('localhost', '127.0.0.1');
    rules.push({ action: 1, active: true, expression: `${api127}/uploads/*`, regex: false });
    rules.push({ action: 1, active: true, expression: `${api127}/api/*`, regex: false });
  }

  // Allow Chromium/CEF built-in PDF viewer extension & internal browser resources inside <iframe> subframes
  rules.push({
    action: 1,
    active: true,
    expression: 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/*',
    regex: false
  });
  rules.push({ action: 1, active: true, expression: '^chrome://.*$', regex: true });
  rules.push({ action: 1, active: true, expression: '^chrome-untrusted://.*$', regex: true });
  rules.push({ action: 1, active: true, expression: '^about:blank$', regex: true });
  const escapeRegexNonDot = (s) => s.replace(/[*+?^${}()|[\]\\]/g, '\\$&').replace(/\./g, '[.]');
  const blobHosts = new Set(['localhost', '127[.]0[.]0[.]1']);
  for (const base of [cleanPortal, cleanApi]) {
    try {
      const { hostname } = new URL(base);
      if (hostname && hostname !== 'localhost' && hostname !== '127.0.0.1') {
        blobHosts.add(escapeRegexNonDot(hostname));
      }
    } catch {
      // ignore invalid URL
    }
  }
  rules.push({
    action: 1,
    active: true,
    expression: `^blob:https?://(${Array.from(blobHosts).join('|')})(:[0-9]+)?/.*$`,
    regex: true
  });

  return rules;
}

function makeProhibitedProcessEntry(executable, { active = true, description } = {}) {
  return {
    active,
    currentUser: true,
    description: description || `Restricted during evaluation (${executable})`,
    executable,
    identifier: executable,
    originalName: executable,
    os: 1,
    strongKill: false,
    user: ''
  };
}

function readEnvFlag(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return String(raw).toLowerCase() === 'true';
}

function buildProhibitedProcessesConfig(options = {}) {
  const allowRemotingHost =
    options.allowRemotingHost !== undefined ? Boolean(options.allowRemotingHost) : readEnvFlag('SEB_ALLOW_REMOTING_HOST');
  const allowChrome =
    options.allowChrome !== undefined ? Boolean(options.allowChrome) : readEnvFlag('SEB_ALLOW_CHROME');
  const allowEdge =
    options.allowEdge !== undefined ? Boolean(options.allowEdge) : readEnvFlag('SEB_ALLOW_EDGE');
  const allowTeamViewerService =
    options.allowTeamViewerService !== undefined
      ? Boolean(options.allowTeamViewerService)
      : readEnvFlag('SEB_ALLOW_TEAMVIEWER_SERVICE');

  const disabledLower = new Set();
  if (allowChrome) disabledLower.add('chrome.exe');
  if (allowEdge) disabledLower.add('msedge.exe');

  const entries = DEFAULT_PROHIBITED_PROCESSES
    .filter((executable) => !disabledLower.has(executable.toLowerCase()))
    .map((executable) => makeProhibitedProcessEntry(executable, { active: true }));

  const tempAllowed = [
    [allowRemotingHost, 'remoting_host.exe', 'Temporarily allow Chrome Remote Desktop Host (remoting_host.exe)'],
    [allowChrome, 'chrome.exe', 'Temporarily allow Google Chrome in background (chrome.exe)'],
    [allowEdge, 'msedge.exe', 'Temporarily allow Microsoft Edge in background (msedge.exe)'],
    [allowTeamViewerService, 'TeamViewer_Service.exe', 'Temporarily allow TeamViewer Service (TeamViewer_Service.exe)']
  ];

  for (const [enabled, executable, description] of tempAllowed) {
    if (enabled) {
      entries.push(makeProhibitedProcessEntry(executable, { active: false, description }));
    }
  }

  return entries;
}

function buildSebSettingsObject(options = {}) {
  const portalBaseUrl = options.portalBaseUrl || process.env.SEB_PORTAL_BASE_URL || 'http://localhost:5173';
  const apiBaseUrl = options.apiBaseUrl || process.env.SEB_API_BASE_URL || 'http://localhost:3000';
  const startURL = options.startURL || process.env.SEB_START_URL || `${portalBaseUrl.replace(/\/+$/, '')}/faculty/assignments`;
  const masterPassword = (process.env.SEB_MASTER_PASSWORD || '').trim();
  const quitPassword = options.quitPassword !== undefined
    ? options.quitPassword
    : ((process.env.SEB_QUIT_PASSWORD || '').trim() || masterPassword);
  const adminPassword = options.adminPassword !== undefined
    ? options.adminPassword
    : ((process.env.SEB_ADMIN_PASSWORD || '').trim() || masterPassword);

  const settings = {
    allowBrowsingBackForward: true,
    allowDeveloperTools: false,
    allowDictionaryLookup: false,
    allowDisplayMirroring: false,
    allowPDFPlugIn: true,
    allowPDFReaderToolbar: true,
    allowPreferencesWindow: false,
    allowPrint: false,
    allowQuit: true,
    allowScreenSharing: false,
    allowSpellCheck: false,
    allowSwitchToApplications: false,
    allowVirtualMachine: false,
    allowWlan: true,
    browserScreenKeyboard: false,
    browserShowNavigationBar: false,
    browserURLFilter: true,
    browserViewMode: 1,
    createNewDesktop: true,
    enableBrowserWindowToolbar: false,
    enableJavaScript: true,
    enablePlugIns: true,
    enableTouchExit: false,
    enableURLContentFilter: true,
    enableURLFilter: true,
    examSessionClearCookiesOnEnd: false,
    examSessionClearCookiesOnStart: false,
    hashedAdminPassword: sha256HexUpper(adminPassword),
    hashedQuitPassword: sha256HexUpper(quitPassword),
    hideBrowserWindowToolbar: true,
    newBrowserWindowByLinkPolicy: 0,
    newBrowserWindowByScriptPolicy: 0,
    prohibitedProcesses: buildProhibitedProcessesConfig(options),
    quitURLConfirm: true,
    removeBrowserProfile: false,
    sebConfigPurpose: 0,
    sendBrowserExamKey: true,
    showMenuBar: false,
    showReloadButton: true,
    showReloadWarning: false,
    showTaskBar: false,
    startURL,
    URLFilterEnable: true,
    URLFilterEnableContentFilter: true,
    URLFilterRules: buildUrlFilterRules(portalBaseUrl, apiBaseUrl)
  };

  return settings;
}

function compareSebKeys(a, b) {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (al < bl) return -1;
  if (al > bl) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Normalize an object into SEB canonical representation:
 * - Strip originatorVersion
 * - Omit empty objects/dicts and empty arrays (matches SEB Config Key spec & Json.Serialize)
 * - Sort dictionary keys case-insensitively (OrdinalIgnoreCase) at every nesting level
 */
function canonicalizeSebValue(val) {
  if (val === null || val === undefined) return undefined;
  if (Array.isArray(val)) {
    return val
      .map((item) => canonicalizeSebValue(item))
      .filter((item) => item !== undefined);
  }
  if (typeof val === 'object') {
    const sortedKeys = Object.keys(val).sort(compareSebKeys);
    const result = {};
    let hasKey = false;
    for (const k of sortedKeys) {
      if (k === 'originatorVersion') continue;
      const converted = canonicalizeSebValue(val[k]);
      if (converted !== undefined) {
        result[k] = converted;
        hasKey = true;
      }
    }
    return hasKey ? result : undefined;
  }
  return val;
}

function serializeSebCanonicalJson(settingsObj) {
  const normalized = canonicalizeSebValue(settingsObj) || {};
  return JSON.stringify(normalized);
}

function computeConfigKey(settingsObj) {
  const canonicalJson = serializeSebCanonicalJson(settingsObj);
  return sha256HexLower(canonicalJson);
}

function plistValueToXml(val, indent = '  ') {
  if (typeof val === 'boolean') {
    return `${indent}<${val ? 'true' : 'false'}/>`;
  }
  if (typeof val === 'number') {
    return Number.isInteger(val)
      ? `${indent}<integer>${val}</integer>`
      : `${indent}<real>${val}</real>`;
  }
  if (typeof val === 'string') {
    return `${indent}<string>${escapeXml(val)}</string>`;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return `${indent}<array/>`;
    const items = val.map((item) => plistValueToXml(item, `${indent}  `)).join('\n');
    return `${indent}<array>\n${items}\n${indent}</array>`;
  }
  if (val && typeof val === 'object') {
    const keys = Object.keys(val).sort(compareSebKeys);
    if (keys.length === 0) return `${indent}<dict/>`;
    const entries = keys
      .map((k) => `${indent}  <key>${escapeXml(k)}</key>\n${plistValueToXml(val[k], `${indent}  `)}`)
      .join('\n');
    return `${indent}<dict>\n${entries}\n${indent}</dict>`;
  }
  return `${indent}<string/>`;
}

function generateSebPlistXml(options = {}) {
  const settings = buildSebSettingsObject(options);
  const configKey = computeConfigKey(settings);
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistValueToXml(settings, ''),
    '</plist>',
    ''
  ].join('\n');

  return { xml, settings, configKey };
}

function stripUrlFragment(url) {
  if (!url) return '';
  const idx = String(url).indexOf('#');
  return idx >= 0 ? String(url).slice(0, idx) : String(url);
}

function verifyUrlKeyHash(targetUrl, baseKeyHex, receivedHash) {
  if (!targetUrl || !baseKeyHex || !receivedHash) return false;
  const cleanUrl = stripUrlFragment(targetUrl);
  const cleanReceived = String(receivedHash).trim().toLowerCase();
  const cleanKeyLower = String(baseKeyHex).trim().toLowerCase();

  const expected = sha256HexLower(`${cleanUrl}${cleanKeyLower}`);
  if (expected.length !== cleanReceived.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(cleanReceived, 'utf8'));
}

module.exports = {
  DEFAULT_PROHIBITED_PROCESSES,
  sha256HexLower,
  sha256HexUpper,
  buildSebSettingsObject,
  serializeSebCanonicalJson,
  computeConfigKey,
  generateSebPlistXml,
  verifyUrlKeyHash,
  stripUrlFragment
};
