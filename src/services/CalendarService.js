const AppError = require('../exceptions/AppError');
const CalendarTask = require('../models/entities/calendarTaskModel');
const User = require('../models/entities/userModel');
const FacultyRepository = require('../repositories/FacultyRepository');
const ExamRepository = require('../repositories/ExamRepository');
const AnswerSheetRepository = require('../repositories/AnswerSheetRepository');
const QuestionAllocationRepository = require('../repositories/QuestionAllocationRepository');
const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
const FacultyMappingRepository = require('../repositories/FacultyMappingRepository');
const NotificationService = require('./NotificationService');
const EmailService = require('./EmailService');
const {
  buildDueDate,
  getDefaultDeadlineTime,
  getDefaultReminderMinutesBefore,
  getDefaultTimezoneOffset
} = require('../utils/deadlineDate');

const MAX_EMAIL_RETRIES = 5;

function getTimezoneOffsetMinutes() {
  const offsetStr = getDefaultTimezoneOffset();
  const sign = offsetStr[0] === '-' ? -1 : 1;
  return sign * (Number(offsetStr.slice(1, 3)) * 60 + Number(offsetStr.slice(4, 6)));
}

function toOffsetDateAndTime(dateObj) {
  const shifted = new Date(new Date(dateObj).getTime() + getTimezoneOffsetMinutes() * 60 * 1000);
  const dateKey = `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
  const dueTime = `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
  return { dateKey, dueTime };
}

function parseDateTime(dateKey, dueTime = getDefaultDeadlineTime()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ''))) {
    throw new AppError('Invalid dateKey format (expected YYYY-MM-DD)', 400);
  }
  return buildDueDate(dateKey, dueTime);
}

function getRelativeDueLabel(dateKey, dueAt, now = new Date()) {
  const targetMs = dueAt ? new Date(dueAt).getTime() : NaN;
  if (!Number.isNaN(targetMs)) {
    const diffMs = targetMs - now.getTime();
    const absMins = Math.round(Math.abs(diffMs) / 60000);
    if (diffMs < 0) {
      if (absMins < 60) return `${Math.max(1, absMins)} minute(s) overdue`;
      if (absMins < 24 * 60) return `${Math.round(absMins / 60)} hour(s) overdue`;
      return `${Math.max(1, Math.round(absMins / (24 * 60)))} day(s) overdue`;
    }
    if (absMins < 60) {
      return `in ${Math.max(1, absMins)} minute(s)`;
    }
    if (absMins < 12 * 60) {
      return `in ${Math.round(absMins / 60)} hour(s)`;
    }
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ''))) {
    return dateKey;
  }
  const localNow = new Date(now.getTime() + getTimezoneOffsetMinutes() * 60 * 1000);
  const todayUtcMs = Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate());
  const [y, m, d] = dateKey.split('-').map(Number);
  const dueUtcMs = Date.UTC(y, m - 1, d);
  const diffDays = Math.round((dueUtcMs - todayUtcMs) / (24 * 60 * 60 * 1000));

  if (diffDays === 2) return 'day after tomorrow';
  if (diffDays === 1) return 'tomorrow';
  if (diffDays === 0) return 'today';
  if (diffDays < 0) return `${Math.abs(diffDays)} day(s) overdue`;
  return `in ${diffDays} days`;
}

function computeRemindAt(dueAt, reminderMinutesBefore) {
  if (reminderMinutesBefore === null || reminderMinutesBefore === undefined || reminderMinutesBefore === '') {
    return null;
  }
  const mins = Number(reminderMinutesBefore);
  if (Number.isNaN(mins) || mins < 0) return null;
  return new Date(dueAt.getTime() - mins * 60 * 1000);
}

function formatDueLabel(dateKey, dueTime) {
  return `${dateKey} at ${dueTime || '17:00'}`;
}

class CalendarService {
  async getTasksAndOptions(user) {
    if (!user) throw new AppError('Unauthorized', 401);

    const tasks = await CalendarTask.find({ userId: user._id })
      .populate('examId', 'course subject semester section examType')
      .sort({ dateKey: 1, dueAt: 1, createdAt: 1 })
      .lean();

    let exams = [];
    let faculties = [];

    if (user.role === 'ADMIN') {
      const allExams = await ExamRepository.findAll({});
      exams = allExams.map((e) => ({
        _id: e._id,
        label: `${e.course} / ${e.subject} (${e.semester} ${e.section} · ${e.examType})`
      }));
      const allFaculty = await FacultyRepository.findAll({});
      faculties = allFaculty.map((f) => ({
        _id: f._id,
        userId: f.userId,
        name: f.name,
        email: f.email
      }));
    } else if (user.role === 'FACULTY') {
      const faculty =
        (await FacultyRepository.findByUserId(user._id)) ||
        (await FacultyRepository.findByEmail(user.email));
      if (faculty) {
        const allocs = await QuestionAllocationRepository.findByFacultyId(faculty._id);
        const examIdSet = new Set(allocs.map((a) => String(a.examId)));
        const allExams = await ExamRepository.findAll({});
        exams = allExams
          .filter((e) => examIdSet.has(String(e._id)) || String(e.courseInChargeFacultyId) === String(faculty._id))
          .map((e) => ({
            _id: e._id,
            label: `${e.course} / ${e.subject} (${e.semester} ${e.section} · ${e.examType})`
          }));
      }
    }

    return {
      tasks,
      exams,
      faculties,
      smtpConfigured: EmailService.isConfigured()
    };
  }

  async resolveAdminTargetUsers({ actorUser, examId, targetFacultyIds }) {
    const userIds = new Set();

    if (Array.isArray(targetFacultyIds) && targetFacultyIds.length > 0) {
      for (const fid of targetFacultyIds) {
        if (fid === 'ALL_EXAM_FACULTY') continue;
        const fac = await FacultyRepository.findById(fid);
        if (fac && fac.userId) {
          userIds.add(String(fac.userId));
        } else {
          const u = await User.findById(fid);
          if (u) userIds.add(String(u._id));
        }
      }
    }

    const assignAllForExam =
      Array.isArray(targetFacultyIds) && targetFacultyIds.includes('ALL_EXAM_FACULTY');

    if (assignAllForExam && examId) {
      const exam = await ExamRepository.findById(examId);
      if (exam) {
        const allocs = await QuestionAllocationRepository.findByExam(exam._id);
        const mappings = await FacultyMappingRepository.findByExamContext(
          exam.course,
          exam.subject,
          exam.semester,
          exam.section,
          exam.examType
        );
        const facIds = new Set([
          ...allocs.map((a) => String(a.facultyId)),
          ...mappings.map((m) => String(m.facultyId)),
          ...(exam.courseInChargeFacultyId ? [String(exam.courseInChargeFacultyId)] : [])
        ]);
        for (const fId of facIds) {
          const fac = await FacultyRepository.findById(fId);
          if (fac && fac.userId) userIds.add(String(fac.userId));
        }
      }
    }

    if (userIds.size === 0) {
      userIds.add(String(actorUser._id));
    }

    return Array.from(userIds);
  }

  async createTask({
    actorUser,
    title,
    dateKey,
    dueTime = '17:00',
    examId = null,
    targetFacultyIds = [],
    reminderMinutesBefore = 1440,
    isDeadline = true
  }) {
    if (!actorUser) throw new AppError('Unauthorized', 401);
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) {
      throw new AppError('Task or deadline title is required', 400);
    }

    const { dueAt, cleanTime } = parseDateTime(dateKey, dueTime);
    const remindAt = computeRemindAt(dueAt, reminderMinutesBefore);

    let exam = null;
    if (examId) {
      exam = await ExamRepository.findById(examId);
      if (!exam) throw new AppError('Linked exam not found', 404);
    }

    const targetUserIds =
      actorUser.role === 'ADMIN'
        ? await this.resolveAdminTargetUsers({ actorUser, examId, targetFacultyIds })
        : [String(actorUser._id)];

    const createdTasks = [];

    for (const targetUserId of targetUserIds) {
      const task = await CalendarTask.create({
        userId: targetUserId,
        createdBy: actorUser._id,
        title: cleanTitle,
        dateKey,
        dueTime: cleanTime,
        dueAt,
        remindAt,
        reminderMinutesBefore:
          reminderMinutesBefore === null || reminderMinutesBefore === undefined || reminderMinutesBefore === ''
            ? null
            : Number(reminderMinutesBefore),
        examId: exam ? exam._id : null,
        isDeadline: Boolean(isDeadline),
        done: false,
        reminderSent: false
      });

      // If Admin assigned a deadline to another user (faculty), notify them immediately as well
      if (String(targetUserId) !== String(actorUser._id)) {
        const targetUser = await User.findById(targetUserId);
        const examSuffix = exam ? ` (${exam.course} / ${exam.subject} - Sec ${exam.section})` : '';
        await NotificationService.createNotification({
          userId: targetUserId,
          title: `New Evaluation Deadline: ${cleanTitle}`,
          message: `Due on ${formatDueLabel(dateKey, cleanTime)}${examSuffix}.`,
          type: 'DEADLINE_REMINDER',
          link: '/faculty/assignments',
          referenceId: task._id
        });

        if (targetUser && targetUser.email) {
          await EmailService.sendMail({
            to: targetUser.email,
            subject: `New Evaluation Deadline: ${cleanTitle}`,
            text: `Hello ${targetUser.name || 'Faculty'},\n\nA new evaluation deadline has been scheduled:\n- Task: ${cleanTitle}${examSuffix}\n- Due: ${formatDueLabel(dateKey, cleanTime)}\n\nPlease complete your evaluation before the deadline.\n`,
            html: `<p>Hello ${targetUser.name || 'Faculty'},</p><p>A new evaluation deadline has been scheduled:</p><ul><li><strong>Task:</strong> ${cleanTitle}${examSuffix}</li><li><strong>Due:</strong> ${formatDueLabel(dateKey, cleanTime)}</li></ul><p>Please complete your evaluation before the deadline.</p>`
          });
        }
      }

      createdTasks.push(task);
    }

    // Trigger immediate check in case remindAt is already due (e.g., today's deadline)
    await this.processDueReminders();

    const populated = await CalendarTask.find({
      _id: { $in: createdTasks.map((t) => t._id) }
    })
      .populate('examId', 'course subject semester section examType')
      .lean();

    return {
      tasks: populated,
      assignedCount: populated.length
    };
  }

  async toggleTaskDone(user, taskId) {
    const task = await CalendarTask.findById(taskId);
    if (!task) throw new AppError('Calendar task not found', 404);
    if (String(task.userId) !== String(user._id)) {
      throw new AppError('Access denied', 403);
    }

    task.done = !task.done;
    await task.save();
    return task;
  }

  async deleteTask(user, taskId) {
    const task = await CalendarTask.findById(taskId);
    if (!task) throw new AppError('Calendar task not found', 404);
    if (String(task.userId) !== String(user._id) && String(task.createdBy) !== String(user._id)) {
      throw new AppError('Access denied', 403);
    }

    await CalendarTask.findByIdAndDelete(taskId);
    return { success: true };
  }

  async getFacultyPendingSheetStats(user, exam, dateKey = '') {
    if (!exam || !user) return null;
    if (exam.finalSubmittedToAdmin) {
      return { totalSheets: 0, pendingSheets: 0 };
    }

    const faculty =
      (await FacultyRepository.findByUserId(user._id)) ||
      (await FacultyRepository.findByEmail(user.email));
    if (!faculty) return null;

    const sheets = await AnswerSheetRepository.findAll({ examId: exam._id });
    if (!sheets || sheets.length === 0) {
      return { totalSheets: 0, pendingSheets: 0 };
    }

    const scopedSheets =
      dateKey && sheets.some((s) => s.deadlineDateKey)
        ? sheets.filter((s) => !s.deadlineDateKey || s.deadlineDateKey === dateKey)
        : sheets;

    const targetSheets = scopedSheets.length > 0 ? scopedSheets : sheets;
    const sheetIds = targetSheets.map((s) => s._id);
    const evals = await QuestionEvaluationRepository.findAll({
      sheetId: { $in: sheetIds },
      facultyId: faculty._id
    });

    if (!evals || evals.length === 0) {
      return { totalSheets: 0, pendingSheets: 0 };
    }

    const bySheet = new Map();
    for (const ev of evals) {
      const sid = String(ev.sheetId);
      if (!bySheet.has(sid)) bySheet.set(sid, []);
      bySheet.get(sid).push(ev);
    }

    let pendingSheets = 0;
    for (const sheetEvals of bySheet.values()) {
      const sheetCompleted = sheetEvals.every(
        (ev) =>
          ev.marksObtained !== null &&
          ev.marksObtained !== undefined &&
          ev.marksObtained !== '' &&
          ['COMPLETED', 'SUBMITTED', 'LOCKED'].includes(ev.status)
      );
      if (!sheetCompleted) {
        pendingSheets += 1;
      }
    }

    return {
      totalSheets: bySheet.size,
      pendingSheets
    };
  }

  async syncImportedExamDeadlines(exams = []) {
    if (!Array.isArray(exams) || exams.length === 0) {
      return { synced: 0 };
    }

    const adminUser = await User.findOne({ role: 'ADMIN' });
    const reminderMins = getDefaultReminderMinutesBefore();
    let synced = 0;

    for (const exam of exams) {
      if (!exam || !exam._id || exam.finalSubmittedToAdmin) continue;

      const sheets = await AnswerSheetRepository.findAll({ examId: exam._id });
      const uniqueTargets = new Map(); // key `${dateKey}|${dueTime}` -> { dateKey, dueTime, dueAt }
      for (const s of sheets) {
        if (s.deadline) {
          const { dateKey, dueTime } = toOffsetDateAndTime(s.deadline);
          uniqueTargets.set(`${dateKey}|${dueTime}`, { dateKey, dueTime, dueAt: new Date(s.deadline) });
        }
      }
      if (uniqueTargets.size === 0 && exam.evaluationDeadline) {
        const { dateKey, dueTime } = toOffsetDateAndTime(exam.evaluationDeadline);
        uniqueTargets.set(`${dateKey}|${dueTime}`, {
          dateKey,
          dueTime,
          dueAt: new Date(exam.evaluationDeadline)
        });
      }
      if (uniqueTargets.size === 0) continue;

      const allocs = await QuestionAllocationRepository.findByExam(exam._id);
      const mappings = await FacultyMappingRepository.findByExamContext(
        exam.course,
        exam.subject,
        exam.semester,
        exam.section,
        exam.examType
      );
      const facultyIds = Array.from(
        new Set([
          ...allocs.map((a) => String(a.facultyId)),
          ...mappings.map((m) => String(m.facultyId)),
          ...(exam.courseInChargeFacultyId ? [String(exam.courseInChargeFacultyId)] : [])
        ].filter(Boolean))
      );

      const title = `Evaluate ${exam.course} / ${exam.subject} (Sem ${exam.semester} Sec ${exam.section} · ${exam.examType})`;

      for (const facId of facultyIds) {
        const fac = await FacultyRepository.findById(facId);
        if (!fac || !fac.userId) continue;

        for (const target of uniqueTargets.values()) {
          const { dateKey, dueTime, dueAt } = target;
          const remindAt = computeRemindAt(dueAt, reminderMins);

          const existing = await CalendarTask.findOne({
            userId: fac.userId,
            examId: exam._id,
            source: 'EXCEL_IMPORT'
          });

          if (!existing) {
            await CalendarTask.create({
              userId: fac.userId,
              createdBy: adminUser ? adminUser._id : fac.userId,
              title,
              dateKey,
              dueTime,
              dueAt,
              remindAt,
              reminderMinutesBefore: reminderMins,
              examId: exam._id,
              source: 'EXCEL_IMPORT',
              isDeadline: true,
              done: false,
              reminderSent: false,
              inAppSent: false,
              emailSent: false,
              emailRetryCount: 0
            });
            synced += 1;
          } else if (
            existing.dateKey !== dateKey ||
            existing.dueTime !== dueTime ||
            existing.reminderMinutesBefore !== reminderMins
          ) {
            existing.title = title;
            existing.dateKey = dateKey;
            existing.dueTime = dueTime;
            existing.dueAt = dueAt;
            existing.remindAt = remindAt;
            existing.reminderMinutesBefore = reminderMins;
            existing.done = false;
            existing.reminderSent = false;
            existing.inAppSent = false;
            existing.emailSent = false;
            existing.emailRetryCount = 0;
            existing.lastEmailError = '';
            existing.nextEmailRetryAt = null;
            await existing.save();
            synced += 1;
          }
        }
      }
    }

    await this.processDueReminders();
    return { synced };
  }

  async dispatchReminderForTask(task, now = new Date()) {
    const user = await User.findById(task.userId);
    if (!user) {
      task.reminderSent = true;
      task.reminderSentAt = now;
      task.processingStartedAt = null;
      await task.save();
      return { notificationSent: false, emailSent: false, emailReason: 'USER_NOT_FOUND' };
    }

    let exam = null;
    let examLabel = '';
    let pendingStats = null;
    if (task.examId) {
      exam = await ExamRepository.findById(task.examId);
      if (exam) {
        examLabel = ` (${exam.course} / ${exam.subject} · Sem ${exam.semester} Sec ${exam.section} · ${exam.examType})`;
        if (user.role === 'FACULTY') {
          pendingStats = await this.getFacultyPendingSheetStats(user, exam, task.dateKey);
          if (pendingStats && pendingStats.pendingSheets === 0) {
            task.done = true;
            task.reminderSent = true;
            task.reminderSentAt = now;
            task.processingStartedAt = null;
            await task.save();
            return { notificationSent: false, emailSent: false, skippedCompleted: true };
          }
        }
      }
    }

    const timingLabel = getRelativeDueLabel(task.dateKey, task.dueAt, now);
    const pendingLine =
      pendingStats && pendingStats.totalSheets > 0
        ? `You still have ${pendingStats.pendingSheets} out of ${pendingStats.totalSheets} assigned answer sheet(s) pending evaluation.`
        : 'Please complete your pending evaluation before the deadline.';

    const link = user.role === 'FACULTY' ? '/faculty/assignments' : '/exams';
    let notificationSent = false;

    if (!task.inAppSent) {
      await NotificationService.createNotification({
        userId: user._id,
        title: `Deadline Reminder (${timingLabel}): ${exam ? `${exam.subject} Sec ${exam.section}` : task.title}`,
        message: `Due ${timingLabel} (${formatDueLabel(task.dateKey, task.dueTime)})${examLabel}. ${pendingLine}`,
        type: 'DEADLINE_REMINDER',
        link,
        referenceId: task._id
      });
      task.inAppSent = true;
      notificationSent = true;
    }

    const subjectPendingTag =
      pendingStats && pendingStats.pendingSheets > 0
        ? ` - ${pendingStats.pendingSheets} Sheet(s) Pending`
        : '';

    const mailRes = await EmailService.sendMail({
      to: user.email,
      subject: `Evaluation Deadline Reminder (${timingLabel}): ${exam ? `${exam.subject} Sec ${exam.section}` : task.title}${subjectPendingTag}`,
      text:
        `Hello ${user.name || 'Faculty'},\n\n` +
        `This is a reminder that your paper evaluation deadline is ${timingLabel} (${formatDueLabel(task.dateKey, task.dueTime)}).\n` +
        `- Task: ${task.title}${examLabel}\n` +
        (pendingStats && pendingStats.totalSheets > 0
          ? `- Pending Papers: ${pendingStats.pendingSheets} of ${pendingStats.totalSheets} assigned answer sheet(s)\n`
          : '') +
        `\n${pendingLine}\nPlease complete evaluation inside Safe Exam Browser before the deadline.\n`,
      html:
        `<p>Hello ${user.name || 'Faculty'},</p>` +
        `<p>This is a reminder that your paper evaluation deadline is <strong>${timingLabel} (${formatDueLabel(task.dateKey, task.dueTime)})</strong>.</p>` +
        `<ul>` +
        `<li><strong>Task:</strong> ${task.title}${examLabel}</li>` +
        `<li><strong>Due:</strong> ${formatDueLabel(task.dateKey, task.dueTime)} (${timingLabel})</li>` +
        (pendingStats && pendingStats.totalSheets > 0
          ? `<li><strong>Pending Answer Sheets:</strong> ${pendingStats.pendingSheets} out of ${pendingStats.totalSheets} remaining</li>`
          : '') +
        `</ul>` +
        `<p>${pendingLine} Please complete evaluation inside Safe Exam Browser before the deadline.</p>`
    });

    task.reminderSentAt = now;
    task.processingStartedAt = null;

    if (mailRes.sent) {
      task.emailSent = true;
      task.reminderSent = true;
      task.lastEmailError = '';
      task.nextEmailRetryAt = null;
    } else if (mailRes.reason === 'SMTP_NOT_CONFIGURED' || mailRes.reason === 'MISSING_RECIPIENT_OR_SUBJECT') {
      task.emailSent = false;
      task.reminderSent = true;
      task.lastEmailError = mailRes.reason;
      task.nextEmailRetryAt = null;
    } else {
      task.emailSent = false;
      task.emailRetryCount = (task.emailRetryCount || 0) + 1;
      task.lastEmailError = mailRes.reason || 'SEND_ERROR';
      if (task.emailRetryCount >= MAX_EMAIL_RETRIES) {
        task.reminderSent = true;
        task.nextEmailRetryAt = null;
      } else {
        task.reminderSent = false;
        const backoffMins = Math.min(60, 5 * task.emailRetryCount);
        task.nextEmailRetryAt = new Date(now.getTime() + backoffMins * 60 * 1000);
      }
    }

    await task.save();

    return {
      notificationSent,
      emailSent: Boolean(mailRes.sent),
      emailReason: mailRes.reason || null,
      pendingStats
    };
  }

  async sendReminderNow(user, taskId) {
    const task = await CalendarTask.findById(taskId);
    if (!task) throw new AppError('Calendar task not found', 404);
    if (String(task.userId) !== String(user._id) && String(task.createdBy) !== String(user._id)) {
      throw new AppError('Access denied', 403);
    }
    return this.dispatchReminderForTask(task);
  }

  async processDueReminders(now = new Date()) {
    const staleLockBefore = new Date(now.getTime() - 5 * 60 * 1000);
    const eligibleFilter = {
      done: false,
      reminderSent: false,
      remindAt: { $ne: null, $lte: now },
      $and: [
        { $or: [{ nextEmailRetryAt: null }, { nextEmailRetryAt: { $lte: now } }] },
        { $or: [{ processingStartedAt: null }, { processingStartedAt: { $lte: staleLockBefore } }] }
      ]
    };

    let processed = 0;
    let sentCount = 0;
    let emailCount = 0;
    let skippedCompleted = 0;

    while (true) {
      const task = await CalendarTask.findOneAndUpdate(
        eligibleFilter,
        { $set: { processingStartedAt: now } },
        { new: true }
      );
      if (!task) break;

      processed += 1;
      const res = await this.dispatchReminderForTask(task, now);
      if (res.notificationSent) sentCount += 1;
      if (res.emailSent) emailCount += 1;
      if (res.skippedCompleted) skippedCompleted += 1;
    }

    return { processed, sentCount, emailCount, skippedCompleted };
  }
}

module.exports = new CalendarService();
