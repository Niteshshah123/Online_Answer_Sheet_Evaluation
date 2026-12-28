const authService = require('../services/AuthService');
const importService = require('../services/ImportService');
const dashboardService = require('../services/DashboardService');
const evaluationService = require('../services/EvaluationService');
const distributionService = require('../services/DistributionService');
const reportService = require('../services/ReportService');
const AuditLogRepository = require('../repositories/AuditLogRepository');
const bcrypt = require('bcryptjs');
const User = require('../models/entities/userModel');
const FacultyRepository = require('../repositories/FacultyRepository');
const AppError = require('../exceptions/AppError');

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

class AdminFacade {
  async login(email, password) {
    return authService.login(email, password);
  }

  async getDashboard() {
    return dashboardService.getDashboard();
  }

  async previewExcel(fileBuffer) {
    return importService.parseExcel(fileBuffer);
  }

  async importRows(rows) {
    return importService.importRows(rows);
  }

  async importExcel(fileBuffer) {
    return importService.importFromExcel(fileBuffer);
  }

  async getAuditLogs() {
    return AuditLogRepository.findAll();
  }

  async unlockEvaluation(payload, performedBy) {
    const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
    const AnswerSheetRepository = require('../repositories/AnswerSheetRepository');
    const ReviewerService = require('../services/ReviewerService');
    if (!payload) throw new Error('No payload for unlock');

    // unlock single evaluation by id
    if (payload.evaluationId) {
      const ev = await QuestionEvaluationRepository.findById(payload.evaluationId);
      if (ev) {
        const sheet = await AnswerSheetRepository.findById(ev.sheetId);
        if (sheet) {
          await ReviewerService.assertOriginalMarksEditable(sheet.examId, ev.facultyId);
        }
      }
      return evaluationService.unlockEvaluation(payload.evaluationId, performedBy);
    }

    // unlock all evaluations for a sheet + faculty (sheet-level unlock)
    if (payload.sheetId && payload.facultyId) {
      const sheet = await AnswerSheetRepository.findById(payload.sheetId);
      if (sheet) {
        await ReviewerService.assertOriginalMarksEditable(sheet.examId, payload.facultyId);
      }
      const evals = await QuestionEvaluationRepository.findAll({ sheetId: payload.sheetId, facultyId: payload.facultyId, status: 'UNLOCK_REQUESTED' });
      let count = 0;
      for (const ev of evals) {
        ev.status = 'UNLOCKED';
        ev.updatedAt = new Date();
        await ev.save();
        count += 1;
      }
      await AuditLogRepository.create({ action: 'ADMIN_UNLOCK_SHEET', performedBy, details: `Unlocked ${count} evaluations for sheet ${payload.sheetId} and faculty ${payload.facultyId}` });
      return { success: true, unlockedCount: count };
    }

    throw new Error('Invalid unlock payload');
  }

  async rejectUnlock(payload, performedBy) {
    const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
    if (!payload || !payload.sheetId || !payload.facultyId) throw new Error('sheetId and facultyId are required');
    const evals = await QuestionEvaluationRepository.findAll({ sheetId: payload.sheetId, facultyId: payload.facultyId, status: 'UNLOCK_REQUESTED' });
    let count = 0;
    for (const ev of evals) {
      ev.status = 'LOCKED';
      ev.updatedAt = new Date();
      await ev.save();
      count += 1;
    }
    await AuditLogRepository.create({ action: 'ADMIN_REJECT_UNLOCK', performedBy, details: `Rejected unlock for ${count} evaluations on sheet ${payload.sheetId} for faculty ${payload.facultyId}` });
    return { success: true, rejectedCount: count };
  }

  async configureDistribution(examId, strategyType, allocations) {
    return distributionService.configureDistribution(examId, strategyType, allocations);
  }

  async resyncAllocations() {
    return importService.resyncAllAllocations();
  }

  async togglePublishExam(examId, performedBy) {
    const ExamRepository = require('../repositories/ExamRepository');
    const ReviewerService = require('../services/ReviewerService');
    const exam = await ExamRepository.findById(examId);
    if (!exam) throw new Error('Exam not found');

    // Only allow publishing if teacher has submitted marks to admin and reviews are finalized
    if (!exam.isPublished && !exam.finalSubmittedToAdmin) {
      throw new Error('Cannot publish results: The faculty evaluator has not submitted final marks to Admin yet.');
    }
    if (!exam.isPublished) {
      await ReviewerService.assertExamReviewsFinalizedForPublishOrSubmit(exam, 'publish results');
    }

    exam.isPublished = !exam.isPublished;
    exam.evaluationStatus = exam.isPublished ? 'PUBLISHED' : (exam.finalSubmittedToAdmin ? 'SUBMITTED_TO_ADMIN' : 'EVALUATION_SUBMITTED');
    await exam.save();
    await ReviewerService.syncAssignmentsPublishedStatus(exam._id, exam.isPublished);
    await AuditLogRepository.create({
      action: exam.isPublished ? 'PUBLISH_EXAM_RESULTS' : 'UNPUBLISH_EXAM_RESULTS',
      performedBy,
      details: `${exam.isPublished ? 'Published' : 'Unpublished'} results for ${exam.course} / ${exam.subject} (${exam.semester} ${exam.section} ${exam.examType})`
    });
    return { success: true, isPublished: exam.isPublished, exam };
  }

  async getReports() {
    return reportService.getReports();
  }

  async getUnlockRequests() {
    const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
    const AnswerSheetRepository = require('../repositories/AnswerSheetRepository');
    const StudentRepository = require('../repositories/StudentRepository');
    const FacultyRepository = require('../repositories/FacultyRepository');
    const ExamRepository = require('../repositories/ExamRepository');
    const evaluations = await QuestionEvaluationRepository.findAll({ status: 'UNLOCK_REQUESTED' });
    // group by sheetId + facultyId
    const map = new Map();
    for (const ev of evaluations) {
      const key = `${ev.sheetId.toString()}_${ev.facultyId.toString()}`;
      if (!map.has(key)) map.set(key, { sheetId: ev.sheetId, facultyId: ev.facultyId, questionNumbers: [], evaluations: [] });
      const entry = map.get(key);
      entry.questionNumbers.push(ev.questionNumber);
      entry.evaluations.push(ev);
    }

    const results = [];
    for (const [, entry] of map) {
      const sheet = await AnswerSheetRepository.findById(entry.sheetId);
      const student = sheet ? await StudentRepository.findById(sheet.studentId) : null;
      const faculty = await FacultyRepository.findById(entry.facultyId);
      const exam = sheet ? await ExamRepository.findById(sheet.examId) : null;

      results.push({
        sheetId: entry.sheetId,
        facultyId: entry.facultyId,
        facultyEmail: faculty?.email || null,
        facultyName: faculty?.name || null,
        studentId: student?._id || null,
        studentName: student?.name || 'Unknown',
        registrationNumber: student?.registrationNumber || 'N/A',
        examName: exam ? `${exam.course} / ${exam.subject}` : 'Unknown',
        questionNumbers: entry.questionNumbers.sort((a, b) => a - b)
      });
    }

    return results;
  }

  async listTeachers() {
    return User.find({ role: 'FACULTY' }).select('email name createdAt').lean();
  }

  async createTeacher({ email, name, password }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanName = String(name || '').trim();
    if (!cleanEmail || !cleanName) {
      throw new AppError('Name and email are required', 400);
    }

    const existing = await User.findOne({ email: new RegExp(`^${escapeRegex(cleanEmail)}$`, 'i') });
    if (existing) {
      throw new AppError('Email already exists', 400);
    }

    const hashed = await bcrypt.hash(password || 'faculty123', 10);
    const user = await User.create({ role: 'FACULTY', email: cleanEmail, password: hashed, name: cleanName });

    const existingFaculty = await FacultyRepository.findByEmail(cleanEmail);
    if (existingFaculty) {
      existingFaculty.userId = user._id;
      existingFaculty.name = cleanName;
      existingFaculty.email = cleanEmail;
      await existingFaculty.save();
    } else {
      await FacultyRepository.create({ userId: user._id, name: cleanName, email: cleanEmail });
    }
    return { id: user._id, email: user.email, name: user.name };
  }

  async updateTeacher(id, { email, name }) {
    const user = await User.findById(id);
    if (!user) throw new Error('User not found');
    if (email && email !== user.email) {
      const dup = await User.findOne({ email });
      if (dup) throw new Error('Email already exists');
      user.email = email;
    }
    if (name) user.name = name;
    await user.save();

    const faculty = await FacultyRepository.findOne({ userId: user._id });
    if (faculty) {
      faculty.name = user.name;
      faculty.email = user.email;
      await faculty.save();
    }

    return { id: user._id, email: user.email, name: user.name };
  }

  async deleteTeacher(id, performedBy = 'ADMIN') {
    const Exam = require('../models/entities/examModel');
    const FacultyMapping = require('../models/entities/facultyMappingModel');
    const QuestionAllocation = require('../models/entities/questionAllocationModel');
    const CalendarTask = require('../models/entities/calendarTaskModel');
    const Notification = require('../models/entities/notificationModel');

    let user = await User.findById(id);
    let faculty = null;

    if (!user) {
      faculty = await FacultyRepository.findById(id);
      if (faculty && faculty.userId) {
        user = await User.findById(faculty.userId);
      }
    }

    if (!user && !faculty) {
      throw new AppError('Faculty account not found', 404);
    }
    if (user && user.role !== 'FACULTY') {
      throw new AppError('Target user is not a faculty account', 400);
    }

    const emailToMatch = user?.email || faculty?.email || '';
    const facultyMatches = [];
    if (faculty) facultyMatches.push(faculty);
    if (user) {
      const byUserId = await FacultyRepository.findOne({ userId: user._id });
      if (byUserId) facultyMatches.push(byUserId);
    }
    if (emailToMatch) {
      const byEmail = await FacultyRepository.findByEmail(emailToMatch);
      if (byEmail) facultyMatches.push(byEmail);
    }

    const facultyIds = Array.from(new Set(facultyMatches.map((f) => String(f._id))));

    if (user) {
      await User.findByIdAndDelete(user._id);
      await CalendarTask.deleteMany({ userId: user._id });
      await Notification.deleteMany({ userId: user._id });
    }

    for (const fId of facultyIds) {
      await FacultyRepository.deleteById(fId);
    }

    if (facultyIds.length > 0) {
      await FacultyMapping.deleteMany({ facultyId: { $in: facultyIds } });
      await QuestionAllocation.deleteMany({ facultyId: { $in: facultyIds } });
      await Exam.updateMany(
        { courseInChargeFacultyId: { $in: facultyIds } },
        { $set: { courseInChargeFacultyId: null } }
      );
      await Exam.updateMany(
        { handedOverFacultyIds: { $in: facultyIds } },
        { $pull: { handedOverFacultyIds: { $in: facultyIds } } }
      );
    }

    await AuditLogRepository.create({
      action: 'ADMIN_DELETE_TEACHER',
      performedBy,
      details: `Deleted faculty account ${emailToMatch || id}`
    });

    return { success: true };
  }

  async deleteExam(examId, performedBy) {
    const Exam = require('../models/entities/examModel');
    const AnswerSheet = require('../models/entities/answerSheetModel');
    const QuestionAllocation = require('../models/entities/questionAllocationModel');
    const QuestionEvaluation = require('../models/entities/questionEvaluationModel');
    const FacultyMapping = require('../models/entities/facultyMappingModel');

    const exam = await Exam.findById(examId);
    if (!exam) throw new Error('Exam not found');

    const sheets = await AnswerSheet.find({ examId });
    for (const sheet of sheets) {
      await QuestionEvaluation.deleteMany({ sheetId: sheet._id });
    }
    await AnswerSheet.deleteMany({ examId });
    await QuestionAllocation.deleteMany({ examId });
    await FacultyMapping.deleteMany({
      course: exam.course,
      subject: exam.subject,
      semester: exam.semester,
      section: exam.section,
      examType: exam.examType
    });
    const ReviewAssignment = require('../models/entities/reviewAssignmentModel');
    const StudentReview = require('../models/entities/studentReviewModel');
    await StudentReview.deleteMany({ examId });
    await ReviewAssignment.deleteMany({ examId });
    await Exam.findByIdAndDelete(examId);

    await AuditLogRepository.create({
      action: 'ADMIN_DELETE_EXAM',
      performedBy,
      details: `Deleted exam ${exam.course} / ${exam.subject} (${exam.semester} ${exam.section} ${exam.examType})`
    });

    return { success: true, message: 'Exam deleted successfully' };
  }

  async deleteAnswerSheet(sheetId, performedBy) {
    const AnswerSheet = require('../models/entities/answerSheetModel');
    const QuestionEvaluation = require('../models/entities/questionEvaluationModel');

    const sheet = await AnswerSheet.findById(sheetId);
    if (!sheet) throw new Error('Answer sheet not found');

    await QuestionEvaluation.deleteMany({ sheetId: sheet._id });
    await AnswerSheet.findByIdAndDelete(sheetId);

    await AuditLogRepository.create({
      action: 'ADMIN_DELETE_ANSWER_SHEET',
      performedBy,
      details: `Deleted student answer sheet ${sheetId}`
    });

    return { success: true, message: 'Answer sheet deleted successfully' };
  }

  async getEnrichedExams(filter = {}) {
    const Exam = require('../models/entities/examModel');
    const AnswerSheet = require('../models/entities/answerSheetModel');
    const QuestionAllocation = require('../models/entities/questionAllocationModel');
    const QuestionEvaluation = require('../models/entities/questionEvaluationModel');
    const Faculty = require('../models/entities/facultyModel');

    const exams = await Exam.find(filter).sort({ course: 1, subject: 1, semester: 1, section: 1 });
    const enriched = await Promise.all(exams.map(async (exam) => {
      const sheets = await AnswerSheet.find({ examId: exam._id });
      const studentCount = sheets.length;

      let evaluatedCount = 0;
      for (const sheet of sheets) {
        const evals = await QuestionEvaluation.find({ sheetId: sheet._id });
        if (evals.length > 0 && evals.every(e => e.status === 'SUBMITTED' || e.status === 'LOCKED')) {
          evaluatedCount++;
        }
      }

      const allocations = await QuestionAllocation.find({ examId: exam._id }).populate('facultyId');
      const facultyMap = new Map();
      for (const alloc of allocations) {
        if (alloc.facultyId) {
          const fId = alloc.facultyId._id ? alloc.facultyId._id.toString() : alloc.facultyId.toString();
          if (!facultyMap.has(fId)) {
            facultyMap.set(fId, {
              id: fId,
              name: alloc.facultyId.name || 'Faculty',
              email: alloc.facultyId.email || '',
              department: alloc.facultyId.department || ''
            });
          }
        }
      }
      const facultyList = Array.from(facultyMap.values());

      const ReviewAssignment = require('../models/entities/reviewAssignmentModel');
      const reviewAssigns = await ReviewAssignment.find({ examId: exam._id, status: { $ne: 'CANCELLED' } });

      return {
        ...exam.toObject(),
        studentCount,
        evaluatedCount,
        facultyList,
        reviewSummary: reviewAssigns.map((ra) => ({
          assignmentId: ra._id,
          status: ra.status,
          selectedStudentCount: ra.selectedStudentCount,
          eligibleStudentCount: ra.eligibleStudentCount,
          reviewDeadline: ra.reviewDeadline || exam.reviewDeadline || null
        }))
      };
    }));

    return enriched;
  }

  async bulkPublishExams(examIds, isPublished, performedBy) {
    const Exam = require('../models/entities/examModel');
    const ReviewerService = require('../services/ReviewerService');
    if (!Array.isArray(examIds) || examIds.length === 0) {
      throw new Error('No exam IDs provided for bulk action');
    }

    const exams = await Exam.find({ _id: { $in: examIds } });
    let modifiedCount = 0;

    for (const exam of exams || []) {
      if (isPublished) {
        if (!exam.finalSubmittedToAdmin) {
          continue;
        }
        await ReviewerService.assertExamReviewsFinalizedForPublishOrSubmit(exam, 'bulk publish results');
        if (!exam.isPublished) {
          exam.isPublished = true;
          exam.evaluationStatus = 'PUBLISHED';
          await exam.save();
          modifiedCount += 1;
        }
        await ReviewerService.syncAssignmentsPublishedStatus(exam._id, true);
      } else {
        if (exam.isPublished) {
          exam.isPublished = false;
          exam.evaluationStatus = exam.finalSubmittedToAdmin ? 'SUBMITTED_TO_ADMIN' : 'EVALUATION_SUBMITTED';
          await exam.save();
          modifiedCount += 1;
        }
        await ReviewerService.syncAssignmentsPublishedStatus(exam._id, false);
      }
    }

    await AuditLogRepository.create({
      action: isPublished ? 'BULK_PUBLISH_EXAMS' : 'BULK_UNPUBLISH_EXAMS',
      performedBy,
      details: `${isPublished ? 'Published' : 'Unpublished'} ${modifiedCount} exams`
    });
    return { success: true, count: modifiedCount };
  }

  async bulkDeleteExams(examIds, performedBy) {
    if (!Array.isArray(examIds) || examIds.length === 0) {
      throw new Error('No exam IDs provided for bulk deletion');
    }
    let deletedCount = 0;
    for (const examId of examIds) {
      try {
        await this.deleteExam(examId, performedBy);
        deletedCount++;
      } catch (err) {
        // continue with other exams
      }
    }
    return { success: true, count: deletedCount };
  }
}

module.exports = new AdminFacade();
