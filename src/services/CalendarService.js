const AppError = require('../exceptions/AppError');
const CalendarTask = require('../models/entities/calendarTaskModel');
const User = require('../models/entities/userModel');
const FacultyRepository = require('../repositories/FacultyRepository');
const ExamRepository = require('../repositories/ExamRepository');
const QuestionAllocationRepository = require('../repositories/QuestionAllocationRepository');
const FacultyMappingRepository = require('../repositories/FacultyMappingRepository');
const NotificationService = require('./NotificationService');
const EmailService = require('./EmailService');

function parseDateTime(dateKey, dueTime = '17:00') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ''))) {
    throw new AppError('Invalid dateKey format (expected YYYY-MM-DD)', 400);
  }
  const cleanTime = /^\d{2}:\d{2}$/.test(String(dueTime || '')) ? dueTime : '17:00';
  const dt = new Date(`${dateKey}T${cleanTime}:00`);
  if (Number.isNaN(dt.getTime())) {
    throw new AppError('Invalid due date/time', 400);
  }
  return { dueAt: dt, cleanTime };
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
          title: `📅 New Evaluation Deadline: ${cleanTitle}`,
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

  async dispatchReminderForTask(task) {
    const user = await User.findById(task.userId);
    if (!user) {
      task.reminderSent = true;
      task.reminderSentAt = new Date();
      await task.save();
      return { notificationSent: false, emailSent: false, emailReason: 'USER_NOT_FOUND' };
    }

    let examLabel = '';
    if (task.examId) {
      const exam = await ExamRepository.findById(task.examId);
      if (exam) {
        examLabel = ` (${exam.course} / ${exam.subject} · ${exam.semester} ${exam.section})`;
      }
    }

    const link = user.role === 'FACULTY' ? '/faculty/assignments' : '/exams';
    await NotificationService.createNotification({
      userId: user._id,
      title: `⏰ Deadline Reminder: ${task.title}`,
      message: `Due on ${formatDueLabel(task.dateKey, task.dueTime)}${examLabel}. Please complete your pending task.`,
      type: 'DEADLINE_REMINDER',
      link,
      referenceId: task._id
    });

    const mailRes = await EmailService.sendMail({
      to: user.email,
      subject: `⏰ Reminder: ${task.title} (Due ${formatDueLabel(task.dateKey, task.dueTime)})`,
      text: `Hello ${user.name || 'User'},\n\nThis is a reminder for your upcoming task/deadline:\n- Task: ${task.title}${examLabel}\n- Due: ${formatDueLabel(task.dateKey, task.dueTime)}\n\nPlease complete it on time.\n`,
      html: `<p>Hello ${user.name || 'User'},</p><p>This is a reminder for your upcoming task/deadline:</p><ul><li><strong>Task:</strong> ${task.title}${examLabel}</li><li><strong>Due:</strong> ${formatDueLabel(task.dateKey, task.dueTime)}</li></ul><p>Please complete it on time.</p>`
    });

    task.reminderSent = true;
    task.reminderSentAt = new Date();
    task.emailSent = Boolean(mailRes.sent);
    await task.save();

    return {
      notificationSent: true,
      emailSent: Boolean(mailRes.sent),
      emailReason: mailRes.reason || null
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
    const dueTasks = await CalendarTask.find({
      done: false,
      reminderSent: false,
      remindAt: { $ne: null, $lte: now }
    });

    let sentCount = 0;
    let emailCount = 0;
    for (const task of dueTasks) {
      const res = await this.dispatchReminderForTask(task);
      if (res.notificationSent) sentCount += 1;
      if (res.emailSent) emailCount += 1;
    }

    return { processed: dueTasks.length, sentCount, emailCount };
  }
}

module.exports = new CalendarService();
