const AppError = require('../exceptions/AppError');
const User = require('../models/entities/userModel');
const Faculty = require('../models/entities/facultyModel');
const Exam = require('../models/entities/examModel');
const QuestionAllocation = require('../models/entities/questionAllocationModel');
const StudentRepository = require('../repositories/StudentRepository');
const AnswerSheetRepository = require('../repositories/AnswerSheetRepository');
const ExamRepository = require('../repositories/ExamRepository');
const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
const QuestionAllocationRepository = require('../repositories/QuestionAllocationRepository');
const FacultyRepository = require('../repositories/FacultyRepository');
const DoubtRepository = require('../repositories/DoubtRepository');
const QuestionEvaluation = require('../models/entities/questionEvaluationModel');

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

const NotificationService = require('./NotificationService');

class DoubtService {
  async assertStudentOwnsSheet(user, student, sheet, normalizedEmail) {
    const ownsByStudentId = Boolean(student && String(sheet.studentId) === String(student._id));
    if (ownsByStudentId) return;

    if (sheet.studentId) {
      const sheetOwner = await StudentRepository.findById(sheet.studentId);
      if (
        sheetOwner &&
        (normalizeEmail(sheetOwner.email) === normalizedEmail ||
          (sheetOwner.userId && String(sheetOwner.userId) === String(user._id)))
      ) {
        return;
      }
    }

    throw new AppError('Access denied: You can only access doubts for your own answer sheet', 403);
  }

  async raiseDoubt({ studentEmail, sheetId, questionNumber, category, comment }) {
    if (!comment || !String(comment).trim()) {
      throw new AppError('Comment is required to raise a doubt', 400);
    }

    const normalized = normalizeEmail(studentEmail);
    const user = await User.findOne({ email: normalized, role: 'STUDENT' });
    if (!user) {
      throw new AppError('Student not found', 404);
    }

    const student = await StudentRepository.findByEmailOrUserId(normalized, user._id);
    if (!student) {
      throw new AppError('Student profile not found', 404);
    }

    const sheet = await AnswerSheetRepository.findById(sheetId);
    if (!sheet) {
      throw new AppError('Answer sheet not found', 404);
    }

    await this.assertStudentOwnsSheet(user, student, sheet, normalized);

    const exam = await ExamRepository.findById(sheet.examId);
    if (!exam) {
      throw new AppError('Exam not found', 404);
    }

    const qNum = questionNumber ? Number(questionNumber) : null;
    let facultyId = null;

    // 1. Check if an evaluation exists for this question to find the exact faculty evaluator
    if (qNum) {
      const evaluation = await QuestionEvaluation.findOne({ sheetId: sheet._id, questionNumber: qNum });
      if (evaluation && evaluation.facultyId) {
        facultyId = evaluation.facultyId;
      }
    }

    // 2. If facultyId not found from evaluation, check allocations for this question
    if (!facultyId && qNum) {
      const allocations = await QuestionAllocationRepository.findAll({ examId: exam._id });
      const alloc = allocations.find(a => qNum >= a.fromQuestion && qNum <= a.toQuestion);
      if (alloc && alloc.facultyId) {
        facultyId = alloc.facultyId;
      }
    }

    // 3. Fallback to course in-charge faculty if available only for general paper queries
    if (!facultyId && !qNum && exam.courseInChargeFacultyId) {
      facultyId = exam.courseInChargeFacultyId;
    }

    if (qNum) {
      const existingPending = await DoubtRepository.model.findOne({
        sheetId: sheet._id,
        questionNumber: qNum,
        status: { $in: ['PENDING', 'IN_REVIEW'] }
      });
      if (existingPending) {
        throw new AppError('A query is already pending for this question. You can raise another query once your teacher replies.', 400);
      }
    }

    const existingCount = qNum
      ? await DoubtRepository.model.countDocuments({ sheetId: sheet._id, questionNumber: qNum })
      : 0;
    const iteration = existingCount + 1;

    const doubt = await DoubtRepository.create({
      sheetId: sheet._id,
      examId: exam._id,
      studentId: student._id,
      facultyId: facultyId || null,
      questionNumber: qNum,
      category: category || 'DOUBT',
      comment: String(comment).trim(),
      status: 'PENDING',
      iteration
    });

    // Notify only the assigned evaluator for this question (or in-charge for general query)
    try {
      let targetUserId = null;
      if (facultyId) {
        const facDoc = await FacultyRepository.findById(facultyId);
        if (facDoc && facDoc.userId) {
          targetUserId = facDoc.userId;
        } else {
          const userDoc = await User.findById(facultyId);
          if (userDoc) targetUserId = userDoc._id;
        }
      }
      if (!targetUserId && !qNum && exam.courseInChargeFacultyId) {
        const inChargeDoc = await FacultyRepository.findById(exam.courseInChargeFacultyId);
        if (inChargeDoc && inChargeDoc.userId) targetUserId = inChargeDoc.userId;
      }

      if (targetUserId) {
        await NotificationService.createNotification({
          userId: targetUserId,
          title: `Query on ${qNum ? 'Question ' + qNum : 'Paper'} (${student.name || 'Student'})`,
          message: `${student.name || 'Student'} (${student.registrationNumber || ''}) requested clarification: "${comment.substring(0, 100)}"`,
          type: 'DOUBT_RAISED',
          link: '/faculty/assignments?tab=doubts',
          referenceId: doubt._id
        });
      }
    } catch (notifErr) {
      console.error('Failed to notify faculty about doubt:', notifErr);
    }

    return doubt;
  }

  async getStudentDoubts(studentEmail, sheetId = null) {
    const normalized = normalizeEmail(studentEmail);
    const user = await User.findOne({ email: normalized, role: 'STUDENT' });
    if (!user) {
      throw new AppError('Student not found', 404);
    }

    const student = await StudentRepository.findByEmailOrUserId(normalized, user._id);
    let doubts = [];
    if (sheetId) {
      const sheet = await AnswerSheetRepository.findById(sheetId);
      if (!sheet) {
        throw new AppError('Answer sheet not found', 404);
      }
      await this.assertStudentOwnsSheet(user, student, sheet, normalized);
      doubts = await DoubtRepository.findBySheetId(sheet._id);
    } else {
      if (!student) {
        return [];
      }
      const studentSheets = await AnswerSheetRepository.findByStudentId(student._id);
      const sheetIds = studentSheets.map(s => s._id);

      doubts = await DoubtRepository.model.find({
        $or: [
          { studentId: student._id },
          ...(sheetIds.length > 0 ? [{ sheetId: { $in: sheetIds } }] : [])
        ]
      }).sort({ createdAt: -1 });
    }

    const enriched = [];

    for (const d of doubts) {
      let facultyName = 'Course Faculty';
      if (d.facultyId) {
        const faculty = await FacultyRepository.findById(d.facultyId);
        if (faculty) {
          const facultyUser = await User.findById(faculty.userId);
          facultyName = facultyUser?.name || faculty.name || 'Course Faculty';
        }
      }

      const cleanFacultyName = (facultyName || 'Course Faculty').replace(/\s*\(.*?\)\s*/g, '').trim() || 'Course Faculty';

      let exam = null;
      let sheet = null;
      if (d.examId) {
        exam = await Exam.findById(d.examId);
      }
      if (d.sheetId) {
        sheet = await AnswerSheetRepository.findById(d.sheetId);
      }

      let currentMark = null;
      let maxMark = null;
      let queryCount = 1;
      if (d.questionNumber && d.sheetId) {
        const ev = await QuestionEvaluation.findOne({ sheetId: d.sheetId, questionNumber: d.questionNumber });
        currentMark = ev ? ev.marksObtained : null;
        if (exam && exam.questionWeightage) {
          maxMark = exam.questionWeightage[d.questionNumber - 1] ?? null;
        }
        queryCount = await DoubtRepository.model.countDocuments({ sheetId: d.sheetId, questionNumber: d.questionNumber });
      }

      enriched.push({
        ...d.toObject(),
        facultyName,
        cleanFacultyName,
        course: exam?.course || '—',
        subject: exam?.subject || '—',
        examType: exam?.examType || 'EXAM',
        semester: exam?.semester || '',
        section: exam?.section || '',
        examName: exam ? `${exam.subject} (${exam.examType || 'Exam'})` : 'Exam',
        sheetPdfUrl: sheet?.pdfUrl || '',
        currentMark,
        maxMark,
        queryCount,
        iteration: d.iteration || queryCount || 1,
        finalSubmittedToAdmin: Boolean(exam?.finalSubmittedToAdmin)
      });
    }

    return enriched;
  }

  async followUpDoubt({ studentEmail, doubtId, followUpComment }) {
    const normalized = normalizeEmail(studentEmail);
    const user = await User.findOne({ email: normalized, role: 'STUDENT' });
    if (!user) {
      throw new AppError('Student not found', 404);
    }

    const student = await StudentRepository.findByEmailOrUserId(normalized, user._id);
    const doubt = await DoubtRepository.findById(doubtId);
    if (!doubt) {
      throw new AppError('Doubt not found', 404);
    }

    const ownsByStudentId = Boolean(student && String(doubt.studentId) === String(student._id));
    let ownsByOwnerProfile = false;
    if (!ownsByStudentId && doubt.studentId) {
      const doubtOwner = await StudentRepository.findById(doubt.studentId);
      if (doubtOwner) {
        ownsByOwnerProfile =
          normalizeEmail(doubtOwner.email) === normalized ||
          (doubtOwner.userId && String(doubtOwner.userId) === String(user._id));
      }
    }
    if (!ownsByStudentId && !ownsByOwnerProfile) {
      throw new AppError('Access denied: You can only submit follow-ups for your own doubts', 403);
    }

    if (!followUpComment || !String(followUpComment).trim()) {
      throw new AppError('Follow-up message is required', 400);
    }

    // Append follow-up comment
    doubt.comment = `${doubt.comment}\n\n[Student Follow-up - ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}]: ${String(followUpComment).trim()}`;
    doubt.status = 'PENDING';
    await doubt.save();

    // Notify evaluator
    if (doubt.facultyId) {
      try {
        const faculty = await FacultyRepository.findById(doubt.facultyId);
        let targetUserId = faculty?.userId;
        if (!targetUserId) {
          const uDoc = await User.findById(doubt.facultyId);
          if (uDoc) targetUserId = uDoc._id;
        }
        if (targetUserId) {
          await NotificationService.createNotification({
            userId: targetUserId,
            title: `Student Follow-up: Q${doubt.questionNumber || 'Paper'}`,
            message: `Student posted a follow-up query: "${followUpComment.substring(0, 100)}"`,
            type: 'DOUBT_FOLLOWUP',
            link: '/faculty/assignments?tab=doubts',
            referenceId: doubt._id
          });
        }
      } catch (err) {
        console.error('Failed to notify faculty about follow-up:', err);
      }
    }

    return doubt;
  }

  async getFacultyDoubts(facultyEmail, statusFilter) {
    const normalized = normalizeEmail(facultyEmail);
    const user = await User.findOne({ email: normalized, role: 'FACULTY' });
    if (!user) {
      throw new AppError('Faculty not found', 404);
    }

    const faculty = await FacultyRepository.findByUserId(user._id) || await FacultyRepository.findByEmail(normalized) || await Faculty.findOne({ email: normalized });
    if (!faculty) {
      throw new AppError('Faculty entity not found', 404);
    }

    const facIds = [faculty._id, user._id];

    // Find all question evaluations assigned specifically to this faculty
    const myEvals = await QuestionEvaluation.find({
      facultyId: { $in: facIds }
    }, 'sheetId questionNumber').lean();

    // Map of sheetId -> Set of question numbers assigned to this faculty
    const mySheetQuestionsMap = new Map();
    for (const ev of myEvals) {
      const sId = String(ev.sheetId);
      if (!mySheetQuestionsMap.has(sId)) {
        mySheetQuestionsMap.set(sId, new Set());
      }
      mySheetQuestionsMap.get(sId).add(Number(ev.questionNumber));
    }

    // Find exams where this faculty is the course in-charge (for general paper doubts)
    const inChargeExams = await Exam.find({
      $or: [{ courseInChargeFacultyId: faculty._id }, { courseInChargeFacultyId: user._id }]
    }).distinct('_id');
    const inChargeExamIdsSet = new Set(inChargeExams.map(String));

    // Find question allocations for fallback
    const myAllocations = await QuestionAllocation.find({
      facultyId: { $in: facIds }
    }).lean();

    const baseQuery = {};
    if (statusFilter && statusFilter !== 'ALL') {
      baseQuery.status = statusFilter;
    }

    const allDoubts = await DoubtRepository.model.find(baseQuery).sort({ createdAt: -1 });

    // Filter doubts to only those strictly belonging to this faculty
    const rawDoubts = allDoubts.filter(d => {
      const doubtFacIdStr = d.facultyId ? String(d.facultyId) : null;
      const isMyFacId = doubtFacIdStr && (doubtFacIdStr === String(faculty._id) || doubtFacIdStr === String(user._id));

      if (d.questionNumber) {
        const qNum = Number(d.questionNumber);
        const sId = String(d.sheetId);

        if (isMyFacId) return true;
        const assignedQs = mySheetQuestionsMap.get(sId);
        if (assignedQs && assignedQs.has(qNum)) return true;
        const isAllocated = myAllocations.some(a =>
          String(a.examId) === String(d.examId) && qNum >= a.fromQuestion && qNum <= a.toQuestion
        );
        if (isAllocated) return true;
        return false;
      } else {
        if (isMyFacId) return true;
        if (inChargeExamIdsSet.has(String(d.examId))) return true;
        return false;
      }
    });
    const enriched = [];

    for (const d of rawDoubts) {
      const student = await StudentRepository.findById(d.studentId);
      const exam = await ExamRepository.findById(d.examId);
      const sheet = await AnswerSheetRepository.findById(d.sheetId);

      // Check current marks if question-specific
      let currentMark = null;
      let maxMark = null;
      let queryCount = 1;
      if (d.questionNumber) {
        const ev = await QuestionEvaluation.findOne({ sheetId: d.sheetId, questionNumber: d.questionNumber });
        currentMark = ev ? ev.marksObtained : null;
        if (exam && exam.questionWeightage) {
          maxMark = exam.questionWeightage[d.questionNumber - 1] ?? null;
        }
        if (d.sheetId) {
          queryCount = await DoubtRepository.model.countDocuments({ sheetId: d.sheetId, questionNumber: d.questionNumber });
        }
      }

      enriched.push({
        ...d.toObject(),
        studentName: student?.name || 'Student',
        studentRegNo: student?.registrationNumber || '—',
        studentEmail: student?.email || '—',
        examName: exam ? `${exam.course} / ${exam.subject}` : 'Exam',
        examContext: exam ? `${exam.semester} ${exam.section} ${exam.examType}` : '',
        sheetPdfUrl: sheet?.pdfUrl || '',
        currentMark,
        maxMark,
        queryCount,
        iteration: d.iteration || queryCount || 1,
        finalSubmittedToAdmin: Boolean(exam?.finalSubmittedToAdmin)
      });
    }

    return enriched;
  }

  async replyDoubt({ facultyEmail, doubtId, teacherReply, status = 'RESOLVED', updatedMarks = null }) {
    const normalized = normalizeEmail(facultyEmail);
    const user = await User.findOne({ email: normalized, role: 'FACULTY' });
    if (!user) {
      throw new AppError('Faculty not found', 404);
    }

    const faculty =
      (await FacultyRepository.findByUserId(user._id)) ||
      (await FacultyRepository.findByEmail(normalized)) ||
      (await Faculty.findOne({ email: normalized }));
    if (!faculty) {
      throw new AppError('Faculty entity not found', 404);
    }

    const doubt = await DoubtRepository.findById(doubtId);
    if (!doubt) {
      throw new AppError('Doubt not found', 404);
    }

    const exam = await ExamRepository.findById(doubt.examId);

    const facIdSet = new Set([String(faculty._id), String(user._id)]);
    const isMyFacId = Boolean(doubt.facultyId && facIdSet.has(String(doubt.facultyId)));

    let isAuthorized = false;
    let evaluation = null;

    if (doubt.questionNumber) {
      const qNum = Number(doubt.questionNumber);
      evaluation = await QuestionEvaluation.findOne({
        sheetId: doubt.sheetId,
        questionNumber: qNum
      });

      if (evaluation && evaluation.facultyId) {
        isAuthorized = facIdSet.has(String(evaluation.facultyId));
      } else if (isMyFacId) {
        isAuthorized = true;
      } else {
        const allocations = await QuestionAllocationRepository.findAll({
          examId: doubt.examId,
          facultyId: { $in: [faculty._id, user._id] }
        });
        isAuthorized = allocations.some(
          (a) => qNum >= Number(a.fromQuestion) && qNum <= Number(a.toQuestion)
        );
      }
    } else {
      const isCourseInCharge = Boolean(
        exam &&
        exam.courseInChargeFacultyId &&
        facIdSet.has(String(exam.courseInChargeFacultyId))
      );
      isAuthorized = isMyFacId || isCourseInCharge;
    }

    if (!isAuthorized) {
      throw new AppError('Access denied: You are not assigned to this doubt or question.', 403);
    }

    if (!teacherReply || !String(teacherReply).trim()) {
      throw new AppError('Teacher response is required', 400);
    }

    const isFinalSubmitted = Boolean(exam?.finalSubmittedToAdmin);
    const ReviewerService = require('./ReviewerService');

    if (doubt.questionNumber && evaluation && updatedMarks !== null && updatedMarks !== undefined) {
      const isDifferentMark = Number(updatedMarks) !== Number(evaluation.marksObtained);
      if (isDifferentMark) {
        if (isFinalSubmitted) {
          throw new AppError('Marks cannot be modified: Exam marks are permanently submitted to Admin.', 403);
        }
        if (['LOCKED', 'SUBMITTED'].includes(evaluation.status)) {
          throw new AppError('Marks cannot be modified after submission to reviewer. Use Admin authorized mark correction instead.', 403);
        }
        if (exam && evaluation.facultyId) {
          await ReviewerService.assertOriginalMarksEditable(exam._id, evaluation.facultyId);
        }
        const val = Number(updatedMarks);
        if (Number.isNaN(val) || val < 0) {
          throw new AppError('Updated marks must be a valid non-negative number.', 400);
        }
        const maxMark = exam?.questionWeightage?.[Number(doubt.questionNumber) - 1];
        if (maxMark != null && val > maxMark) {
          throw new AppError(`Updated marks (${val}) cannot exceed maximum allowed mark (${maxMark}).`, 400);
        }
      }
    }

    // Save the teacher reply on the doubt record first
    doubt.teacherReply = String(teacherReply).trim();
    doubt.status = status || 'RESOLVED';
    doubt.resolvedAt = new Date();
    doubt.resolvedBy = user._id;
    await doubt.save();

    // If doubt is linked to a specific question, update the question evaluation marks & remarks history
    if (doubt.questionNumber) {
      if (evaluation) {
        // Handle marks adjustment if requested (already authorized above)
        if (updatedMarks !== null && updatedMarks !== undefined) {
          const isDifferentMark = Number(updatedMarks) !== Number(evaluation.marksObtained);
          if (!isFinalSubmitted && isDifferentMark) {
            evaluation.marksObtained = Number(updatedMarks);
          }
        }

        // Gather all doubts for this question sorted by createdAt to build sequential history
        const allQDoubts = await DoubtRepository.model.find({
          sheetId: doubt.sheetId,
          questionNumber: doubt.questionNumber
        }).sort({ createdAt: 1 });

        // Extract any initial evaluator note before "Doubt Resolution"
        let initialNote = '';
        if (evaluation.review) {
          const match = evaluation.review.match(/^(.*?)(?:\s*(?:\||\n)\s*)?Doubt Resolution\s*\d+:/is);
          if (match && match[1]?.trim()) {
            initialNote = match[1].replace(/^Initial Note:\s*/i, '').trim();
          } else if (!evaluation.review.includes('Doubt Resolution') && !evaluation.review.includes('[Doubt Resolution]')) {
            initialNote = evaluation.review.replace(/^Initial Note:\s*/i, '').trim();
          }
        }

        const resolutionParts = [];
        if (initialNote) {
          resolutionParts.push(`Initial Note: ${initialNote}`);
        }

        allQDoubts.forEach((dItem, idx) => {
          const reply = (String(dItem._id) === String(doubt._id))
            ? String(teacherReply).trim()
            : (dItem.teacherReply || '').trim();
          if (reply) {
            resolutionParts.push(`Doubt Resolution ${idx + 1}: ${reply}`);
          }
        });

        if (resolutionParts.length > 0) {
          evaluation.review = resolutionParts.join(' | ');
        }
        evaluation.updatedAt = new Date();
        await evaluation.save();
      }
    }

    // Notify the student about teacher's clarification
    try {
      const student = await StudentRepository.findById(doubt.studentId);
      let studentUserId = null;
      if (student && student.userId) {
        studentUserId = student.userId;
      } else if (student && student.email) {
        const studentUser = await User.findOne({ email: student.email.toLowerCase() });
        if (studentUser) studentUserId = studentUser._id;
      }

      if (studentUserId) {
        const markAdjustment = updatedMarks !== null && updatedMarks !== undefined ? ` (Marks updated to ${updatedMarks})` : '';
        await NotificationService.createNotification({
          userId: studentUserId,
          title: `Teacher Clarification: ${doubt.questionNumber ? 'Question ' + doubt.questionNumber : 'Paper'}`,
          message: `Status: ${doubt.status}. Teacher response: "${teacherReply.substring(0, 100)}"${markAdjustment}`,
          type: 'DOUBT_REPLIED',
          link: `/student/report/${doubt.sheetId}`,
          referenceId: doubt._id
        });
      }
    } catch (notifErr) {
      console.error('Failed to notify student about doubt reply:', notifErr);
    }

    return doubt;
  }
}

module.exports = new DoubtService();
