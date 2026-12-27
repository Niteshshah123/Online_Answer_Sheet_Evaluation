const AppError = require('../exceptions/AppError');
const FacultyRepository = require('../repositories/FacultyRepository');
const QuestionAllocationRepository = require('../repositories/QuestionAllocationRepository');
const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
const AnswerSheetRepository = require('../repositories/AnswerSheetRepository');
const ExamRepository = require('../repositories/ExamRepository');
const StudentRepository = require('../repositories/StudentRepository');
const AuditLogRepository = require('../repositories/AuditLogRepository');
const aumsExportAdapter = require('../adapters/excel/AUMSExportAdapter');
const ReviewerService = require('./ReviewerService');

class FacultyEvaluationService {
  async getFacultySheetEvaluations(facultyEmail, sheetId) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const sheet = await AnswerSheetRepository.findById(sheetId);
    if (!sheet) throw new AppError('Answer sheet not found', 404);

    const assignedEvaluations = await QuestionEvaluationRepository.findAll({
      sheetId,
      facultyId: faculty._id
    });
    if (!assignedEvaluations.length) {
      throw new AppError('Access denied: You are not allocated to evaluate this answer sheet.', 403);
    }

    const exam = await ExamRepository.findById(sheet.examId);
    const answerKeyUrl = exam ? (exam.answerKeyUrl || '') : '';
    const questionPaperUrl = exam ? (exam.questionPaperUrl || '') : '';
    const convertedScale = exam?.convertedScale || 30;
    const finalSubmittedToAdmin = Boolean(exam?.finalSubmittedToAdmin);
    const isPublished = Boolean(exam?.isPublished);

    // Fetch ALL evaluations for this sheet (to show co-evaluators' scores & live running total)
    const allEvaluations = await QuestionEvaluationRepository.findAll({ sheetId });

    // Filter evaluations assigned specifically to the requesting faculty
    const myEvaluations = allEvaluations.filter(
      (ev) => ev.facultyId && ev.facultyId.toString() === faculty._id.toString()
    );

    if (myEvaluations.length === 0) {
      throw new AppError('Access denied: You are not allocated to evaluate this answer sheet.', 403);
    }

    // Build co-evaluators information
    const coEvaluatorsMap = new Map();
    for (const ev of allEvaluations) {
      if (ev.facultyId.toString() !== faculty._id.toString()) {
        const facId = ev.facultyId.toString();
        if (!coEvaluatorsMap.has(facId)) {
          const coFac = await FacultyRepository.findById(ev.facultyId);
          coEvaluatorsMap.set(facId, {
            name: coFac?.name || 'Co-Evaluator',
            evaluations: []
          });
        }
        coEvaluatorsMap.get(facId).evaluations.push({
          questionNumber: ev.questionNumber,
          marksObtained: ev.marksObtained,
          status: ev.status,
          maxMark: exam?.questionWeightage?.[ev.questionNumber - 1] ?? null
        });
      }
    }

    const coEvaluators = Array.from(coEvaluatorsMap.values());

    const fullExamMaxMarks = exam?.questionWeightage?.reduce((a, b) => a + Number(b), 0) || 50;

    let coEvaluatorScore = 0;
    let coEvaluatorMax = 0;
    allEvaluations.forEach((ev) => {
      if (ev.facultyId.toString() !== faculty._id.toString()) {
        if (ev.marksObtained != null && ev.marksObtained !== '') {
          coEvaluatorScore += Number(ev.marksObtained);
        }
        const maxM = exam?.questionWeightage?.[ev.questionNumber - 1];
        if (maxM != null) coEvaluatorMax += Number(maxM);
      }
    });

    const formattedMyEvals = myEvaluations
      .map((item) => ({
        evaluationId: item._id,
        questionNumber: item.questionNumber,
        marksObtained: item.marksObtained,
        review: item.review || '',
        status: item.status,
        maxMark: exam?.questionWeightage?.[item.questionNumber - 1] ?? null
      }))
      .sort((a, b) => a.questionNumber - b.questionNumber);

    const DoubtRepository = require('../repositories/DoubtRepository');
    const allSheetDoubts = await DoubtRepository.model.find({ sheetId: sheet._id }).sort({ createdAt: 1 });
    const myQuestionNumbers = new Set(myEvaluations.map((e) => Number(e.questionNumber)));
    const isCourseInCharge = exam && (
      String(exam.courseInChargeFacultyId) === String(faculty._id) ||
      String(exam.courseInChargeFacultyId) === String(faculty.userId)
    );
    const sheetDoubts = allSheetDoubts.filter((d) => {
      if (d.questionNumber) {
        return myQuestionNumbers.has(Number(d.questionNumber));
      }
      return isCourseInCharge;
    });
    const student = await StudentRepository.findById(sheet.studentId);

    return {
      sheetId: sheet._id,
      studentName: student?.name || 'Student',
      registrationNumber: student?.registrationNumber || '—',
      sheetPdfUrl: sheet.pdfUrl || '',
      questionPaperUrl,
      answerKeyUrl,
      examType: exam ? exam.examType : 'Mid_Term',
      convertedScale,
      fullExamMaxMarks,
      coEvaluatorScore,
      coEvaluatorMax,
      finalSubmittedToAdmin,
      isPublished,
      evaluations: formattedMyEvals,
      allEvaluations: allEvaluations.map((item) => ({
        questionNumber: item.questionNumber,
        marksObtained: item.marksObtained,
        maxMark: exam?.questionWeightage?.[item.questionNumber - 1] ?? null,
        facultyId: item.facultyId
      })),
      coEvaluators,
      doubts: sheetDoubts
    };
  }

  async saveDraft(facultyEmail, sheetId, updates) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const sheet = await AnswerSheetRepository.findById(sheetId);
    if (!sheet) throw new AppError('Answer sheet not found', 404);

    const assignedEvaluations = await QuestionEvaluationRepository.findAll({
      sheetId,
      facultyId: faculty._id
    });
    if (!assignedEvaluations.length) {
      throw new AppError('Access denied: You are not allocated to evaluate this answer sheet.', 403);
    }

    const exam = await ExamRepository.findById(sheet.examId);
    if (exam?.finalSubmittedToAdmin) {
      throw new AppError('Evaluation is permanently locked post Final Submission to Admin.', 403);
    }
    if (exam) {
      await ReviewerService.assertOriginalMarksEditable(exam._id, faculty._id);
    }
    if (assignedEvaluations.some((ev) => ev.status === 'LOCKED' || ev.status === 'SUBMITTED')) {
      throw new AppError('Evaluation is locked after submission to reviewer and cannot be edited unless unlocked by Admin.', 403);
    }

    for (const update of updates || []) {
      const evaluation = await QuestionEvaluationRepository.findById(update.evaluationId);
      if (!evaluation) continue;
      if (evaluation.facultyId.toString() !== faculty._id.toString()) continue;
      if (evaluation.sheetId.toString() !== sheetId) continue;
      if (exam?.finalSubmittedToAdmin) {
        throw new AppError('Evaluation is permanently locked post Final Submission to Admin.', 403);
      }
      if (evaluation.status === 'LOCKED' || evaluation.status === 'SUBMITTED') {
        throw new AppError('Evaluation is locked after submission to reviewer and cannot be edited unless unlocked by Admin.', 403);
      }

      if (update.marksObtained !== undefined && update.marksObtained !== null && update.marksObtained !== '') {
        const val = Number(update.marksObtained);
        if (Number.isNaN(val) || !Number.isInteger(val)) {
          throw new AppError(`Marks for Question ${evaluation.questionNumber} must be a whole integer`, 400);
        }
        if (val < 0) throw new AppError(`Marks for Question ${evaluation.questionNumber} cannot be negative`, 400);

        const maxMark = exam?.questionWeightage?.[evaluation.questionNumber - 1];
        if (maxMark != null && val > maxMark) {
          throw new AppError(`Marks for Question ${evaluation.questionNumber} (${val}) cannot exceed maximum allowed mark (${maxMark})`, 400);
        }
        evaluation.marksObtained = val;
      } else {
        evaluation.marksObtained = null;
      }

      evaluation.review = update.review ?? evaluation.review;
      evaluation.status = 'DRAFT';
      evaluation.updatedAt = new Date();
      await evaluation.save();
    }

    await AuditLogRepository.create({ action: 'FACULTY_DRAFT_SAVE', performedBy: facultyEmail, details: `Draft save for sheet ${sheetId}` });
    try {
      await require('./SebService').completeActiveSessionForSheet(faculty._id, sheet._id, 'DRAFT_SAVED', false);
    } catch (err) {
      console.warn('[SEB] Non-blocking session close error on draft save:', err.message);
    }
    return { success: true };
  }

  async submitSheet(facultyEmail, sheetId, updates) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const sheet = await AnswerSheetRepository.findById(sheetId);
    if (!sheet) throw new AppError('Answer sheet not found', 404);

    const assignedEvaluations = await QuestionEvaluationRepository.findAll({
      sheetId,
      facultyId: faculty._id
    });
    if (!assignedEvaluations.length) {
      throw new AppError('Access denied: You are not allocated to evaluate this answer sheet.', 403);
    }

    const exam = await ExamRepository.findById(sheet.examId);
    if (exam?.finalSubmittedToAdmin) {
      throw new AppError('Evaluation is permanently locked post Final Submission to Admin.', 403);
    }
    if (exam) {
      await ReviewerService.assertOriginalMarksEditable(exam._id, faculty._id);
    }
    if (assignedEvaluations.some((ev) => ev.status === 'LOCKED' || ev.status === 'SUBMITTED')) {
      throw new AppError('Evaluation is locked after submission to reviewer and cannot be modified unless unlocked by Admin.', 403);
    }
    ReviewerService.assertEvaluationDeadlineOpen(exam);

    const updateMap = new Map();
    (updates || []).forEach((u) => updateMap.set(String(u.evaluationId), u));

    for (const ev of assignedEvaluations) {
      const u = updateMap.get(String(ev._id));
      const markValue = u ? u.marksObtained : ev.marksObtained;
      if (markValue === null || markValue === undefined || markValue === '') {
        throw new AppError(`Cannot submit evaluation: Question ${ev.questionNumber} has not been evaluated yet. All assigned questions must be marked before submission.`, 400);
      }
      const val = Number(markValue);
      if (Number.isNaN(val) || !Number.isInteger(val)) {
        throw new AppError(`Marks for Question ${ev.questionNumber} must be a whole integer`, 400);
      }
      if (val < 0) {
        throw new AppError(`Marks for Question ${ev.questionNumber} cannot be negative`, 400);
      }
      const maxMark = exam?.questionWeightage?.[ev.questionNumber - 1];
      if (maxMark != null && val > maxMark) {
        throw new AppError(`Marks for Question ${ev.questionNumber} (${val}) cannot exceed maximum allowed mark (${maxMark})`, 400);
      }
    }

    for (const evaluation of assignedEvaluations) {
      const u = updateMap.get(String(evaluation._id));
      if (u) {
        evaluation.marksObtained = Number(u.marksObtained);
        evaluation.review = u.review ?? evaluation.review;
      }
      evaluation.status = 'COMPLETED';
      evaluation.evaluatorSubmitted = true;
      evaluation.updatedAt = new Date();
      await evaluation.save();
    }

    await AuditLogRepository.create({ action: 'FACULTY_SUBMIT', performedBy: facultyEmail, details: `Submitted section evaluations for sheet ${sheetId}` });
    try {
      await require('./SebService').completeActiveSessionForSheet(faculty._id, sheet._id, 'COMPLETED', true);
    } catch (err) {
      console.warn('[SEB] Non-blocking session close error on submit:', err.message);
    }
    return { success: true };
  }

  async finalSubmitToAdmin(facultyEmail, examId) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const exam = await ExamRepository.findById(examId);
    if (!exam) throw new AppError('Exam not found', 404);

    if (exam.finalSubmittedToAdmin) {
      throw new AppError('Exam has already been final-submitted to Admin.', 400);
    }

    const answerSheets = await AnswerSheetRepository.findAll({ examId });
    const allocations = await QuestionAllocationRepository.findByExam(exam._id);
    const isCourseInCharge = Boolean(
      exam.courseInChargeFacultyId &&
      (String(exam.courseInChargeFacultyId) === String(faculty._id) ||
        (faculty.userId && String(exam.courseInChargeFacultyId) === String(faculty.userId)))
    );
    const isAllocated = (allocations || []).some((a) => String(a.facultyId) === String(faculty._id));
    let hasSheetEvaluation = isAllocated || isCourseInCharge;
    if (!hasSheetEvaluation && answerSheets.length > 0) {
      for (const sh of answerSheets) {
        const facEvals = await QuestionEvaluationRepository.findAll({ sheetId: sh._id, facultyId: faculty._id });
        if (facEvals && facEvals.length > 0) {
          hasSheetEvaluation = true;
          break;
        }
      }
    }

    if (exam.courseInChargeFacultyId ? !isCourseInCharge : !hasSheetEvaluation) {
      throw new AppError('Access denied: Only the Course In-Charge / allocated evaluating faculty can final-submit this exam.', 403);
    }

    const examFacultyIds = Array.from(new Set((allocations || []).map((a) => String(a.facultyId))));
    const inChargeId = exam.courseInChargeFacultyId ? String(exam.courseInChargeFacultyId) : null;
    const coEvaluatorIds = examFacultyIds.filter((id) => id !== inChargeId);
    const handedOverIds = (exam.handedOverFacultyIds || []).map((id) => String(id));
    const allCoHandedOver = coEvaluatorIds.length === 0 || coEvaluatorIds.every((id) => handedOverIds.includes(id));
    if (!allCoHandedOver) {
      throw new AppError('Cannot perform Final Submit: Co-faculty evaluations have not been handed over to the Course In-Charge yet.', 400);
    }

    await ReviewerService.assertExamReviewsFinalizedForPublishOrSubmit(exam, 'perform Final Submit to Admin');

    // Verify all answer sheets for this exam have 100% completed question evaluations
    for (const sheet of answerSheets) {
      const evals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id });
      const pendingCount = evals.filter((e) => e.marksObtained === null || e.marksObtained === undefined).length;
      if (pendingCount > 0) {
        throw new AppError(`Cannot perform Final Submit: Student answer sheet ${sheet._id} still has ${pendingCount} un-evaluated question(s).`, 400);
      }
    }

    for (const sheet of answerSheets) {
      const evals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id });
      for (const evaluation of evals) {
        evaluation.status = 'SUBMITTED';
        await evaluation.save();
      }
    }

    exam.finalSubmittedToAdmin = true;
    exam.evaluationStatus = 'SUBMITTED_TO_ADMIN';
    await exam.save();

    await ReviewerService.markAssignmentsSubmittedToAdmin(exam._id);

    await AuditLogRepository.create({
      action: 'FACULTY_FINAL_SUBMIT_TO_ADMIN',
      performedBy: facultyEmail,
      details: `Final submitted exam ${exam.course} / ${exam.subject} (${exam.semester} ${exam.section} ${exam.examType}) to Admin`
    });

    return { success: true, message: 'Final submission completed. Exam marks are now permanently locked.' };
  }

  async toggleFacultyPublish(facultyEmail, examId) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const exam = await ExamRepository.findById(examId);
    if (!exam) throw new AppError('Exam not found', 404);

    if (exam.courseInChargeFacultyId && exam.courseInChargeFacultyId.toString() !== faculty._id.toString()) {
      throw new AppError('Only the Course Handling Faculty can publish results for student review.', 403);
    }

    if (!exam.isPublished) {
      // 1. Verify all co-evaluators for this exam cohort have handed over to In-Charge
      const examAllocations = await QuestionAllocationRepository.findByExam(exam._id);
      const examFacultyIds = Array.from(new Set(examAllocations.map((a) => a.facultyId.toString())));
      const inChargeId = exam.courseInChargeFacultyId ? exam.courseInChargeFacultyId.toString() : null;
      const coEvaluatorIds = examFacultyIds.filter((id) => id !== inChargeId);
      const handedOverIds = (exam.handedOverFacultyIds || []).map((id) => id.toString());
      const allHandedOver = coEvaluatorIds.length === 0 || coEvaluatorIds.every((id) => handedOverIds.includes(id));

      if (!allHandedOver) {
        throw new AppError('Cannot Publish for Review: Co-faculty evaluations have not been handed over to the Course In-Charge yet.', 400);
      }

      // 2. Verify all answer sheets for this exam have 100% completed question evaluations across ALL questions
      const answerSheets = await AnswerSheetRepository.findAll({ examId });
      for (const sheet of answerSheets) {
        const evals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id });
        const pendingCount = evals.filter((e) => e.marksObtained === null || e.marksObtained === undefined).length;
        if (pendingCount > 0) {
          throw new AppError(`Cannot Publish for Review: Co-faculty or section evaluations are incomplete. ${pendingCount} question(s) remain un-evaluated across section papers.`, 400);
        }
      }

      // 3. Verify reviewer evaluation is completed and finalized if reviewer is configured
      await ReviewerService.assertExamReviewsFinalizedForPublishOrSubmit(exam, 'publish results for review');
    }

    exam.isPublished = !exam.isPublished;
    await exam.save();

    await AuditLogRepository.create({
      action: exam.isPublished ? 'FACULTY_PUBLISH_RESULTS' : 'FACULTY_UNPUBLISH_RESULTS',
      performedBy: facultyEmail,
      details: `${exam.isPublished ? 'Published' : 'Unpublished'} results for ${exam.course} / ${exam.subject}`
    });

    return { success: true, isPublished: exam.isPublished };
  }

  async handoverExam(facultyEmail, examId) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const exam = await ExamRepository.findById(examId);
    if (!exam) throw new AppError('Exam not found', 404);

    // Verify all answer sheets for this exam assigned to this faculty have 100% completed evaluations
    const answerSheets = await AnswerSheetRepository.findAll({ examId });
    let assignedEvaluationCount = 0;
    for (const sheet of answerSheets) {
      const evals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id, facultyId: faculty._id });
      assignedEvaluationCount += evals.length;
      const pendingCount = evals.filter((e) => e.marksObtained === null || e.marksObtained === undefined).length;
      if (pendingCount > 0) {
        throw new AppError(`Cannot Handover: You still have un-evaluated papers remaining for this section. Please complete 100% of your assigned questions first.`, 400);
      }
    }
    if (assignedEvaluationCount === 0) {
      throw new AppError('Access denied: You are not allocated to this exam.', 403);
    }

    if (!exam.handedOverFacultyIds) exam.handedOverFacultyIds = [];
    if (!exam.handedOverFacultyIds.some((id) => id.toString() === faculty._id.toString())) {
      exam.handedOverFacultyIds.push(faculty._id);
      await exam.save();
    }

    await AuditLogRepository.create({
      action: 'FACULTY_HANDOVER_EVALUATION',
      performedBy: facultyEmail,
      details: `Handed over paper evaluations for ${exam.course} / ${exam.subject} (${exam.semester} ${exam.section}) to Course In-Charge`
    });

    return { success: true, message: 'Paper evaluations handed over to Course Handling Faculty successfully.' };
  }

  async generateAUMSExport(facultyEmail, examId) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const exam = await ExamRepository.findById(examId);
    if (!exam) throw new AppError('Exam not found', 404);

    const isCourseInCharge = exam.courseInChargeFacultyId && (
      exam.courseInChargeFacultyId.toString() === faculty._id.toString() ||
      (faculty.userId && exam.courseInChargeFacultyId.toString() === faculty.userId.toString())
    );
    const examAllocations = await QuestionAllocationRepository.findAll({ examId: exam._id, facultyId: faculty._id });
    if (!isCourseInCharge && examAllocations.length === 0) {
      throw new AppError('Access denied: You are not allocated to this exam.', 403);
    }

    if (!exam.finalSubmittedToAdmin) {
      throw new AppError('Access Denied: Excel report export is restricted until Final Submission to Admin is completed.', 403);
    }

    const answerSheets = await AnswerSheetRepository.findAll({ examId: exam._id });
    const fullRawMarks = (exam.questionWeightage || []).reduce((a, b) => a + b, 0);
    const convertedScale = exam.convertedScale || 30;

    const rows = [];
    for (const sheet of answerSheets) {
      const student = await StudentRepository.findById(sheet.studentId);
      const evals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id });

      let rawScore = 0;
      let isComplete = true;
      evals.forEach((e) => {
        const effectiveMark =
          e.finalMarksObtained !== null && e.finalMarksObtained !== undefined
            ? e.finalMarksObtained
            : e.marksObtained;
        if (effectiveMark !== null && effectiveMark !== undefined) {
          rawScore += Number(effectiveMark);
        } else {
          isComplete = false;
        }
      });
      rawScore = Math.round(rawScore * 100) / 100;

      const convertedMarks = fullRawMarks > 0 ? Math.round((rawScore / fullRawMarks) * convertedScale) : 0;

      rows.push({
        registrationNumber: student?.registrationNumber || 'N/A',
        studentName: student?.name || 'Unknown Student',
        course: exam.course,
        subject: exam.subject,
        semester: exam.semester,
        section: exam.section,
        examType: exam.examType,
        rawMarks: rawScore,
        convertedMarks,
        status: isComplete ? 'EVALUATED' : 'PARTIAL'
      });
    }

    return aumsExportAdapter.generateAUMSWorkbook(rows);
  }

  async requestUnlock(facultyEmail, sheetId) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const sheet = await AnswerSheetRepository.findById(sheetId);
    if (!sheet) throw new AppError('Answer sheet not found', 404);

    const evaluations = await QuestionEvaluationRepository.findAll({ sheetId, facultyId: faculty._id });
    if (!evaluations.length) {
      throw new AppError('Access denied: You are not allocated to this answer sheet.', 403);
    }
    const exam = await ExamRepository.findById(sheet.examId);
    if (exam?.finalSubmittedToAdmin) {
      throw new AppError('Evaluation is permanently locked post Final Submission to Admin.', 403);
    }
    if (exam) {
      await ReviewerService.assertOriginalMarksEditable(exam._id, faculty._id);
    }
    for (const evaluation of evaluations) {
      if (evaluation.status === 'LOCKED' || evaluation.status === 'SUBMITTED') {
        evaluation.status = 'UNLOCK_REQUESTED';
        evaluation.updatedAt = new Date();
        await evaluation.save();
      }
    }

    await AuditLogRepository.create({ action: 'FACULTY_UNLOCK_REQUEST', performedBy: facultyEmail, details: `Unlock requested for sheet ${sheetId}` });
    return { success: true };
  }

  async getFacultyDashboardItems(facultyEmail) {
    const faculty = await FacultyRepository.findOne({ email: facultyEmail });
    if (!faculty) throw new AppError('Faculty not found', 404);

    const allocations = await QuestionAllocationRepository.findByFacultyId(faculty._id);
    const items = [];

    for (const allocation of allocations) {
      const exam = await ExamRepository.findById(allocation.examId);
      const answerSheets = await QuestionEvaluationRepository.findAll({ facultyId: faculty._id });
      const sheetIds = new Set(answerSheets.map((item) => item.sheetId.toString()));

      for (const sheetId of sheetIds) {
        const sheet = await AnswerSheetRepository.findById(sheetId);
        if (!sheet || sheet.examId.toString() !== allocation.examId.toString()) continue;

        const evaluations = await QuestionEvaluationRepository.findAll({ sheetId, facultyId: faculty._id });
        const relevant = evaluations.filter((item) => item.questionNumber >= allocation.fromQuestion && item.questionNumber <= allocation.toQuestion);
        const statuses = relevant.map((item) => item.status);
        const min = relevant[0]?.questionNumber;
        const max = relevant[relevant.length - 1]?.questionNumber;
        const student = await StudentRepository.findById(sheet.studentId);
        items.push({
          sheetId: sheet._id,
          examId: exam._id,
          studentName: student?.name || 'Unknown',
          registrationNumber: student?.registrationNumber || 'N/A',
          examName: exam ? `${exam.course} / ${exam.subject}` : 'Unknown',
          questionRange: min && max ? `Q${min} to Q${max}` : 'N/A',
          status: statuses.includes('LOCKED') ? 'LOCKED' : statuses.includes('UNLOCK_REQUESTED') ? 'UNLOCK_REQUESTED' : statuses.includes('DRAFT') ? 'DRAFT' : 'PENDING',
          finalSubmittedToAdmin: Boolean(exam?.finalSubmittedToAdmin),
          isPublished: Boolean(exam?.isPublished)
        });
      }
    }

    return items;
  }
}

module.exports = new FacultyEvaluationService();


