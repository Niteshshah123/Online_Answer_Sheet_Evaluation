const AppError = require('../exceptions/AppError');

function getDefaultTimezoneOffset() {
  const raw = String(process.env.APP_TIMEZONE_OFFSET || '+05:30').trim();
  return /^[+-]\d{2}:\d{2}$/.test(raw) ? raw : '+05:30';
}

function getDefaultDeadlineTime() {
  const raw = String(process.env.DEFAULT_DEADLINE_TIME || '17:00').trim();
  return /^\d{2}:\d{2}$/.test(raw) ? raw : '17:00';
}

function getDefaultReminderMinutesBefore() {
  const raw = String(process.env.DEADLINE_REMINDER_MINUTES_BEFORE ?? '').trim();
  if (raw !== '') {
    const mins = Number(raw);
    if (Number.isFinite(mins) && mins >= 0) return mins;
  }
  return 2880; // 2 days before deadline by default
}

function formatDateKey(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatTimeHm(hour, minute) {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function isValidYmd(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function parseTimePart(timePart, fallbackTime) {
  const raw = String(timePart || '').trim();
  if (!raw) return fallbackTime;

  const m = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(AM|PM)?$/i);
  if (!m) {
    throw new AppError(`Invalid deadline time "${raw}". Use HH:MM (24h) or HH:MM AM/PM.`, 400);
  }
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const meridiem = m[3] ? m[3].toUpperCase() : null;

  if (meridiem) {
    if (hour < 1 || hour > 12 || minute < 0 || minute > 59) {
      throw new AppError(`Invalid deadline time "${raw}".`, 400);
    }
    if (meridiem === 'AM' && hour === 12) hour = 0;
    else if (meridiem === 'PM' && hour < 12) hour += 12;
  } else if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new AppError(`Invalid deadline time "${raw}".`, 400);
  }

  return formatTimeHm(hour, minute);
}

function buildDueDate(dateKey, dueTime = getDefaultDeadlineTime()) {
  const cleanTime = /^\d{2}:\d{2}$/.test(String(dueTime || '')) ? dueTime : getDefaultDeadlineTime();
  const offset = getDefaultTimezoneOffset();
  const dt = new Date(`${dateKey}T${cleanTime}:00${offset}`);
  if (Number.isNaN(dt.getTime())) {
    throw new AppError(`Invalid deadline date/time (${dateKey} ${cleanTime})`, 400);
  }
  return { dueAt: dt, cleanTime };
}

/**
 * Parses a deadline cell from Excel/CSV/UI supporting:
 * - Date-only: "2026-12-28", "28-12-2026", "28/12/2026" (defaults time to DEFAULT_DEADLINE_TIME / 17:00)
 * - Date + Hour/Min: "2026-12-28 13:20", "2026-12-28T13:20", "28-12-2026 1:20 PM"
 * - Excel serial number (including fractional time-of-day, e.g. 46384.559028)
 */
function parseExcelDeadline(rawValue, defaultDueTime = getDefaultDeadlineTime()) {
  if (rawValue === null || rawValue === undefined) {
    return { dateKey: '', dueTime: '', deadline: null, formatted: '' };
  }

  if (rawValue instanceof Date) {
    if (Number.isNaN(rawValue.getTime())) {
      throw new AppError('Invalid deadline date in Excel sheet.', 400);
    }
    const dateKey = formatDateKey(rawValue.getFullYear(), rawValue.getMonth() + 1, rawValue.getDate());
    const hasExplicitTime = rawValue.getHours() !== 0 || rawValue.getMinutes() !== 0;
    const dueTime = hasExplicitTime
      ? formatTimeHm(rawValue.getHours(), rawValue.getMinutes())
      : defaultDueTime;
    const deadline = buildDueDate(dateKey, dueTime).dueAt;
    return { dateKey, dueTime, deadline, formatted: `${dateKey} ${dueTime}` };
  }

  const str = String(rawValue).trim();
  if (!str) {
    return { dateKey: '', dueTime: '', deadline: null, formatted: '' };
  }

  // Excel numeric date/datetime serial (e.g. 46384 or 46384.559028)
  if (typeof rawValue === 'number' || /^\d{4,6}(\.\d+)?$/.test(str)) {
    const serial = Number(str);
    if (!Number.isFinite(serial) || serial < 1) {
      throw new AppError(`Invalid deadline Excel serial "${str}".`, 400);
    }
    const excelEpochMs = Date.UTC(1899, 11, 30);
    let wholeDays = Math.floor(serial);
    const frac = serial - wholeDays;
    let dueTime = defaultDueTime;
    if (frac > 0.0001) {
      let totalMinutes = Math.round(frac * 24 * 60);
      if (totalMinutes >= 24 * 60) {
        wholeDays += 1;
        totalMinutes = 0;
      }
      dueTime = formatTimeHm(Math.floor(totalMinutes / 60), totalMinutes % 60);
    }
    const parsed = new Date(excelEpochMs + wholeDays * 86400 * 1000);
    const y = parsed.getUTCFullYear();
    const m = parsed.getUTCMonth() + 1;
    const d = parsed.getUTCDate();
    if (!isValidYmd(y, m, d)) {
      throw new AppError(`Invalid deadline Excel serial "${str}".`, 400);
    }
    const dateKey = formatDateKey(y, m, d);
    return { dateKey, dueTime, deadline: buildDueDate(dateKey, dueTime).dueAt, formatted: `${dateKey} ${dueTime}` };
  }

  // YYYY-MM-DD [HH:MM[:SS] [AM|PM]] or YYYY/MM/DD [HH:MM]
  let match = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(.+))?$/);
  if (match) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    if (!isValidYmd(y, m, d)) {
      throw new AppError(`Invalid deadline date "${str}". Expected YYYY-MM-DD [HH:MM].`, 400);
    }
    const dateKey = formatDateKey(y, m, d);
    // Strip trailing Z or timezone offset if ISO string provided from UI
    const rawTime = match[4] ? match[4].replace(/(?:Z|[+-]\d{2}:?\d{2})$/i, '').trim() : '';
    const dueTime = parseTimePart(rawTime, defaultDueTime);
    return { dateKey, dueTime, deadline: buildDueDate(dateKey, dueTime).dueAt, formatted: `${dateKey} ${dueTime}` };
  }

  // MM/DD/YYYY or DD/MM/YYYY or DD-MM-YYYY with optional [HH:MM[:SS] [AM|PM]]
  match = str.match(/^(\d{1,2})([-/])(\d{1,2})[-/](\d{4})(?:[T\s]+(.+))?$/);
  if (match) {
    const first = Number(match[1]);
    const sep = match[2];
    const second = Number(match[3]);
    const y = Number(match[4]);

    let m;
    let d;
    if (first > 12) {
      d = first;
      m = second;
    } else if (second > 12) {
      m = first;
      d = second;
    } else if (sep === '/') {
      // Excel US slash dates (e.g. 12/05/2026 13:40) use MM/DD/YYYY
      m = first;
      d = second;
    } else {
      // Hyphen dates (e.g. 05-12-2026) default to DD-MM-YYYY
      d = first;
      m = second;
    }

    if (!isValidYmd(y, m, d)) {
      throw new AppError(`Invalid deadline date "${str}". Expected MM/DD/YYYY [HH:MM], DD-MM-YYYY [HH:MM], or YYYY-MM-DD [HH:MM].`, 400);
    }
    const dateKey = formatDateKey(y, m, d);
    const dueTime = parseTimePart(match[5], defaultDueTime);
    return { dateKey, dueTime, deadline: buildDueDate(dateKey, dueTime).dueAt, formatted: `${dateKey} ${dueTime}` };
  }

  // Fallback for natural strings like "Dec 28, 2026 14:30"
  const parsedNatural = new Date(str);
  if (!Number.isNaN(parsedNatural.getTime())) {
    const dateKey = formatDateKey(
      parsedNatural.getFullYear(),
      parsedNatural.getMonth() + 1,
      parsedNatural.getDate()
    );
    const hasExplicitTime = parsedNatural.getHours() !== 0 || parsedNatural.getMinutes() !== 0;
    const dueTime = hasExplicitTime
      ? formatTimeHm(parsedNatural.getHours(), parsedNatural.getMinutes())
      : defaultDueTime;
    return { dateKey, dueTime, deadline: buildDueDate(dateKey, dueTime).dueAt, formatted: `${dateKey} ${dueTime}` };
  }

  throw new AppError(`Invalid deadline date "${str}". Use YYYY-MM-DD HH:MM or DD-MM-YYYY HH:MM.`, 400);
}

module.exports = {
  getDefaultTimezoneOffset,
  getDefaultDeadlineTime,
  getDefaultReminderMinutesBefore,
  buildDueDate,
  parseExcelDeadline
};
