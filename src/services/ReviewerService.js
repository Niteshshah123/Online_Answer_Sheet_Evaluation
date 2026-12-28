const crypto = require('crypto');
const AppError = require('../exceptions/AppError');
const ReviewAssignment = require('../models/entities/reviewAssignmentModel');
const StudentReview = require('../models/entities/studentReviewModel');
const User = require('../models/entities/userModel');
const FacultyRepository = require('../repositories/FacultyRepository');
const ExamRepository = require('../repositories/ExamRepository');
const AnswerSheetRepository = require('../repositories/AnswerSheetRepository');
const StudentRepository = require('../repositories/StudentRepository');
const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
const QuestionAllocationRepository = require('../repositories/QuestionAllocationRepository');
const FacultyMappingRepository = require('../repositories/FacultyMappingRepository');
const AuditLogRepository = require('../repositories/AuditLogRepository');
const NotificationService = require('./NotificationService');
const EmailService = require('./EmailService');

const REVIEW_PERCENTAGE = 20;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isMarkPresent(val) {
  return val !== null && val !== undefined && val !== '' && !Number.isNaN(Number(val));
}

function roundMark(val) {
  return Math.round(Number(val) * 100) / 100;
}

function computeFinalQuestionMark(originalMarks, reviewerMarks) {
  const orig = Number(originalMarks);
  const rev = Number(reviewerMarks);
  const averaged = (orig + rev) / 2;
  return roundMark(Math.max(averaged, rev));
}

function calculateSampleCount(eligibleCount, percentage = REVIEW_PERCENTAGE) {
  if (!eligibleCount || eligibleCount <= 0) return 0;
  return Math.ceil((eligibleCount * Number(percentage)) / 100);
}

function selectRandomSample(items, count) {
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

function parseOptionalDate(raw, label) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new AppError(`Invalid ${label} date/time format.`, 400);
  }
  return d;
}

class ReviewerService {
  calculateSampleCount(eligibleCount) {
    return calculateSampleCount(eligibleCount, REVIEW_PERCENTAGE);
  }

  selectRandomSample(items, count) {
    return selectRandomSample(items, count);
  }

  computeFinalQuestionMark(originalMarks, reviewerMarks) {
    return computeFinalQuestionMark(originalMarks, reviewerMarks);
  }

  assertEvaluationDeadlineOpen(exam, now = new Date()) {
    if (exam && exam.evaluationDeadline) {
      const deadline = new Date(exam.evaluationDeadline);
      if (!Number.isNaN(deadline.getTime()) && now > deadline) {
        throw new AppError(
          `Evaluation deadline (${deadline.toISOString()}) has passed. Saved drafts remain preserved; contact Admin to extend the deadline.`,
          403
        );
      }
    }
  }

  assertReviewDeadlineOpen(assignment, exam = null, now = new Date()) {
    const rawDeadline = assignment?.reviewDeadline || exam?.reviewDeadline || null;
    if (rawDeadline) {
      const deadline = new Date(rawDeadline);
      if (!Number.isNaN(deadline.getTime()) && now > deadline) {
        throw new AppError(
          `Review deadline (${deadline.toISOString()}) has passed. Saved drafts remain preserved; contact Admin to extend the deadline.`,
          403
        );
      }
    }
  }

  async resolveFacultyByEmail(email) {
    const clean = normalizeEmail(email);
    const faculty =
      (await FacultyRepository.findOne({ email: clean })) ||
      (await FacultyRepository.findOne({ email })) ||
      (typeof FacultyRepository.findByEmail === 'function' ? await FacultyRepository.findByEmail(clean) : null);
    if (!faculty) throw new AppError('Faculty not found', 404);
    return faculty;
  }

  async getActiveReviewAssignmentForFaculty(examId, facultyId) {
    if (!examId || !facultyId) return null;
    let assignment = null;
    try {
      assignment = await ReviewAssignment.findOne({
        examId,
        originalFacultyId: facultyId
      });
    } catch (err) {
      if (err && err.name === 'CastError') {
        return null;
      }
      throw err;
    }
    if (
      assignment &&
      assignment.status !== 'CANCELLED' &&
      assignment.status !== 'EVALUATION_IN_PROGRESS' &&
      assignment.selectedAt
    ) {
      return assignment;
    }
    return null;
  }

  async assertOriginalMarksEditable(examId, facultyId) {
    const active = await this.getActiveReviewAssignmentForFaculty(examId, facultyId);
    if (active) {
      throw new AppError(
        `Original marks are locked after submission to reviewer (${active.status}) and cannot be modified unless through Admin authorized mark correction.`,
        403
      );
    }
  }

  async getConfiguredReviewerForExamFaculty(exam, facultyId) {
    const mappings = await FacultyMappingRepository.findByExamContext(
      exam.course,
      exam.subject,
      exam.semester,
      exam.section,
      exam.examType
    );
    const mapping = (mappings || []).find(
      (m) => m.facultyId && String(m.facultyId) === String(facultyId)
    );
    if (!mapping || !mapping.reviewerId) return null;
    return FacultyRepository.findById(mapping.reviewerId);
  }

  async submitToReviewer(facultyEmail, examId) {
    const faculty = await this.resolveFacultyByEmail(facultyEmail);
    const exam = await ExamRepository.findById(examId);
    if (!exam) throw new AppError('Exam not found', 404);

    // Check existing assignment for idempotent return BEFORE rejecting deadline on repeated clicks
    const existingAssignment = await ReviewAssignment.findOne({
      examId: exam._id,
      originalFacultyId: faculty._id
    });

    if (
      existingAssignment &&
      existingAssignment.status !== 'CANCELLED' &&
      existingAssignment.selectedAt &&
      existingAssignment.status !== 'EVALUATION_IN_PROGRESS'
    ) {
      const existingCount = await StudentReview.countDocuments({ reviewAssignmentId: existingAssignment._id });
      if (existingAssignment.selectedStudentCount > 0 && existingCount === 0) {
        throw new AppError('Review submission is currently in progress. Please retry in a moment.', 409);
      }
      const existingReviewer = await FacultyRepository.findById(existingAssignment.reviewerId);
      return {
        alreadySubmitted: true,
        assignment: existingAssignment,
        selectedCount: existingAssignment.selectedStudentCount,
        eligibleCount: existingAssignment.eligibleStudentCount,
        reviewPercentage: existingAssignment.reviewPercentage || REVIEW_PERCENTAGE,
        reviewDeadline: existingAssignment.reviewDeadline || exam.reviewDeadline || null,
        reviewer: existingReviewer
          ? { _id: existingReviewer._id, name: existingReviewer.name, email: existingReviewer.email }
          : null
      };
    }

    this.assertEvaluationDeadlineOpen(exam);

    const reviewer = await this.getConfiguredReviewerForExamFaculty(exam, faculty._id);
    if (!reviewer) {
      throw new AppError(
        'No reviewer is assigned for this exam/section. Please re-import Excel with reviewer details.',
        400
      );
    }
    if (
      String(reviewer._id) === String(faculty._id) ||
      normalizeEmail(reviewer.email) === normalizeEmail(faculty.email)
    ) {
      throw new AppError('A faculty member cannot review an assignment they originally evaluated.', 403);
    }

    const reviewerUser = reviewer.userId
      ? await User.findById(reviewer.userId)
      : await User.findOne({ email: normalizeEmail(reviewer.email) });
    if (!reviewerUser || reviewerUser.role !== 'FACULTY') {
      throw new AppError('Assigned reviewer account is missing or inactive.', 400);
    }

    const sheets = await AnswerSheetRepository.findAll({ examId: exam._id });
    if (!sheets || sheets.length === 0) {
      throw new AppError('No answer sheets found for this exam.', 400);
    }

    const allAllocations = await QuestionAllocationRepository.findByExam(exam._id);
    const facultyAllocations = (allAllocations || []).filter(
      (a) => String(a.facultyId) === String(faculty._id)
    );
    const expectedQuestionSet = new Set();
    for (const alloc of facultyAllocations) {
      const fromQ = Number(alloc.fromQuestion);
      const toQ = Number(alloc.toQuestion);
      if (!Number.isNaN(fromQ) && !Number.isNaN(toQ) && toQ >= fromQ) {
        for (let q = fromQ; q <= toQ; q += 1) {
          expectedQuestionSet.add(q);
        }
      }
    }

    // Pre-pass: gather evaluations for this faculty across all sheets in the exam
    const sheetEvalPairs = [];
    const inferredQuestionSet = new Set();
    for (const sheet of sheets) {
      const evals = await QuestionEvaluationRepository.findAll({
        sheetId: sheet._id,
        facultyId: faculty._id
      });
      for (const ev of evals || []) {
        inferredQuestionSet.add(Number(ev.questionNumber));
      }
      sheetEvalPairs.push({ sheet, evals: evals || [] });
    }

    const requiredQuestionSet = expectedQuestionSet.size > 0 ? expectedQuestionSet : inferredQuestionSet;
    if (requiredQuestionSet.size === 0) {
      throw new AppError('No eligible evaluated students found for this faculty in this exam.', 400);
    }

    // Deduplicate by studentId while verifying 100% of allocated students & questions are completed and submitted
    const eligibleByStudent = new Map();
    const allFacultyEvaluations = [];

    for (const { sheet, evals } of sheetEvalPairs) {
      if (evals.length === 0) {
        throw new AppError(
          `Cannot submit to reviewer: Answer sheet ${sheet._id} has missing evaluation records for your allocated questions.`,
          400
        );
      }

      const presentQs = new Set(evals.map((ev) => Number(ev.questionNumber)));
      for (const reqQ of requiredQuestionSet) {
        if (!presentQs.has(reqQ)) {
          throw new AppError(
            `Cannot submit to reviewer: Answer sheet ${sheet._id} is missing Question ${reqQ} evaluation record.`,
            400
          );
        }
      }

      const missing = evals.filter((ev) => !isMarkPresent(ev.marksObtained));
      if (missing.length > 0) {
        throw new AppError(
          `Cannot submit to reviewer: Answer sheet ${sheet._id} still has ${missing.length} un-evaluated question(s). Complete all assigned questions first.`,
          400
        );
      }

      const unsubmitted = evals.filter((ev) => !['COMPLETED', 'SUBMITTED', 'LOCKED'].includes(ev.status));
      if (unsubmitted.length > 0) {
        throw new AppError(
          `Cannot submit to reviewer: Answer sheet ${sheet._id} is still in ${unsubmitted[0].status} status. Complete and submit all answer sheets before submitting to reviewer.`,
          400
        );
      }

      allFacultyEvaluations.push(...evals);
      const stuKey = String(sheet.studentId);
      if (!eligibleByStudent.has(stuKey)) {
        eligibleByStudent.set(stuKey, {
          studentId: sheet.studentId,
          sheetId: sheet._id,
          sheet,
          evals: [...evals].sort((a, b) => a.questionNumber - b.questionNumber)
        });
      }
    }

    const eligibleItems = Array.from(eligibleByStudent.values());
    if (eligibleItems.length === 0) {
      throw new AppError('No eligible evaluated students found for this faculty in this exam.', 400);
    }

    const eligibleCount = eligibleItems.length;
    const selectedCount = calculateSampleCount(eligibleCount, REVIEW_PERCENTAGE);
    const selectedItems = selectRandomSample(eligibleItems, selectedCount);
    const now = new Date();

    // Lock submitted original evaluations against ordinary editing
    for (const ev of allFacultyEvaluations) {
      if (ev.status !== 'SUBMITTED') {
        ev.status = 'LOCKED';
      }
      ev.evaluatorSubmitted = true;
      ev.updatedAt = now;
      await ev.save();
    }

    for (const item of eligibleItems) {
      const origTotal = roundMark(item.evals.reduce((s, e) => s + Number(e.marksObtained), 0));
      item.sheet.originalTotalMarks = origTotal;
      if (typeof item.sheet.save === 'function') {
        await item.sheet.save();
      }
    }

    const activationSet = {
      examId: exam._id,
      academicSession: exam.academicSession || '',
      course: exam.course,
      subject: exam.subject,
      semester: String(exam.semester),
      section: exam.section,
      examType: exam.examType,
      originalFacultyId: faculty._id,
      reviewerId: reviewer._id,
      reviewPercentage: REVIEW_PERCENTAGE,
      eligibleStudentCount: eligibleCount,
      selectedStudentCount: selectedCount,
      selectedStudentIds: selectedItems.map((i) => i.studentId),
      selectedSheetIds: selectedItems.map((i) => i.sheetId),
      reviewDeadline: existingAssignment?.reviewDeadline || exam.reviewDeadline || null,
      status: 'REVIEW_PENDING',
      selectedAt: now,
      submittedAt: now,
      updatedAt: now
    };

    const buildIdempotentDupReturn = async (dupDoc) => {
      let currentDup = dupDoc;
      let srCount = await StudentReview.countDocuments({ reviewAssignmentId: currentDup._id });
      for (let attempt = 0; attempt < 5 && currentDup.selectedStudentCount > 0 && srCount === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        currentDup = await ReviewAssignment.findById(dupDoc._id);
        if (!currentDup || currentDup.status === 'EVALUATION_IN_PROGRESS' || currentDup.status === 'CANCELLED') {
          throw new AppError('Previous review submission did not complete. Please retry.', 409);
        }
        srCount = await StudentReview.countDocuments({ reviewAssignmentId: currentDup._id });
      }
      if (currentDup.selectedStudentCount > 0 && srCount === 0) {
        throw new AppError('Review submission is currently in progress. Please retry in a moment.', 409);
      }
      const dupRev = await FacultyRepository.findById(currentDup.reviewerId);
      return {
        alreadySubmitted: true,
        assignment: currentDup,
        selectedCount: currentDup.selectedStudentCount,
        eligibleCount: currentDup.eligibleStudentCount,
        reviewPercentage: currentDup.reviewPercentage || REVIEW_PERCENTAGE,
        reviewDeadline: currentDup.reviewDeadline || exam.reviewDeadline || null,
        reviewer: dupRev ? { _id: dupRev._id, name: dupRev.name, email: dupRev.email } : null
      };
    };

    let assignment = null;
    if (existingAssignment && existingAssignment.status === 'EVALUATION_IN_PROGRESS' && !existingAssignment.selectedAt) {
      assignment = await ReviewAssignment.findOneAndUpdate(
        {
          _id: existingAssignment._id,
          originalFacultyId: faculty._id,
          reviewerId: reviewer._id,
          status: 'EVALUATION_IN_PROGRESS',
          selectedAt: null
        },
        { $set: activationSet },
        { new: true }
      );
      if (!assignment) {
        const dup = await ReviewAssignment.findOne({ examId: exam._id, originalFacultyId: faculty._id });
        if (dup && dup.selectedAt && dup.status !== 'EVALUATION_IN_PROGRESS') {
          return buildIdempotentDupReturn(dup);
        }
        throw new AppError('Concurrent reviewer assignment update detected. Please refresh and retry.', 409);
      }
    } else {
      try {
        assignment = await ReviewAssignment.create(activationSet);
      } catch (err) {
        if (err && (err.code === 11000 || String(err.message || '').includes('E11000'))) {
          const dup = await ReviewAssignment.findOne({ examId: exam._id, originalFacultyId: faculty._id });
          if (dup) {
            return buildIdempotentDupReturn(dup);
          }
        }
        throw err;
      }
    }

    // Only transition exam evaluationStatus when no co-evaluator mapping/ReviewAssignment remains unsubmitted
    const [allExamAssignments, examMappings] = await Promise.all([
      ReviewAssignment.find({ examId: exam._id, status: { $ne: 'CANCELLED' } }),
      FacultyMappingRepository.findByExamContext(
        exam.course,
        exam.subject,
        exam.semester,
        exam.section,
        exam.examType
      )
    ]);
    const submittedFacIds = new Set(
      (allExamAssignments || [])
        .filter((a) => String(a._id) === String(assignment._id) || a.status !== 'EVALUATION_IN_PROGRESS')
        .map((a) => String(a.originalFacultyId))
    );
    const anyMappingPending = (examMappings || []).some(
      (m) => m && m.facultyId && m.reviewerId && !submittedFacIds.has(String(m.facultyId))
    );
    const anyAssignmentStillEvaluating = (allExamAssignments || []).some(
      (a) => String(a._id) !== String(assignment._id) && a.status === 'EVALUATION_IN_PROGRESS'
    );
    if (!anyAssignmentStillEvaluating && !anyMappingPending && (exam.evaluationStatus === 'EVALUATION_IN_PROGRESS' || !exam.evaluationStatus)) {
      exam.evaluationStatus = 'EVALUATION_SUBMITTED';
      if (typeof exam.save === 'function') await exam.save();
    }

    // Create StudentReview records preserving originalFacultyId on every sheet
    const prevWasPreCreated = Boolean(existingAssignment);
    try {
      for (const item of selectedItems) {
        const questionReviews = item.evals.map((ev) => ({
          evaluationId: ev._id,
          questionNumber: ev.questionNumber,
          maxMark: exam.questionWeightage?.[ev.questionNumber - 1] ?? null,
          originalMarks: Number(ev.marksObtained),
          reviewerMarks: null,
          finalMarks: null,
          comment: ''
        }));

        const originalTotalMarks = roundMark(
          questionReviews.reduce((sum, q) => sum + Number(q.originalMarks), 0)
        );

        await StudentReview.create({
          reviewAssignmentId: assignment._id,
          examId: exam._id,
          academicSession: exam.academicSession || '',
          section: exam.section || '',
          sheetId: item.sheetId,
          studentId: item.studentId,
          originalFacultyId: faculty._id,
          reviewerId: reviewer._id,
          questionReviews,
          originalTotalMarks,
          reviewerTotalMarks: null,
          finalTotalMarks: null,
          status: 'REVIEW_PENDING',
          returnStatus: 'NOT_RETURNED',
          returnedToFacultyId: null
        });

        item.sheet.reviewStatus = 'REVIEW_PENDING';
        if (typeof item.sheet.save === 'function') {
          await item.sheet.save();
        }
      }
    } catch (err) {
      await StudentReview.deleteMany({ reviewAssignmentId: assignment._id }).catch(() => {});
      if (prevWasPreCreated) {
        await ReviewAssignment.findOneAndUpdate(
          { _id: assignment._id },
          {
            $set: {
              selectedStudentCount: 0,
              selectedStudentIds: [],
              selectedSheetIds: [],
              status: 'EVALUATION_IN_PROGRESS',
              selectedAt: null,
              submittedAt: null,
              updatedAt: new Date()
            }
          }
        ).catch(() => {});
      } else {
        await ReviewAssignment.findByIdAndDelete(assignment._id).catch(() => {});
      }
      throw err;
    }

    try {
      await NotificationService.createNotification({
        userId: reviewerUser._id,
        title: `Review Assignment: ${exam.course} / ${exam.subject} (Sec ${exam.section})`,
        message: `${faculty.name} submitted ${selectedCount} of ${eligibleCount} answer sheets (20% sample) for your review.`,
        type: 'REVIEW_ASSIGNED',
        link: '/faculty/assignments?tab=reviewer',
        referenceId: assignment._id
      });
      await EmailService.sendMail({
        to: reviewerUser.email,
        subject: `New Review Assignment: ${exam.course} / ${exam.subject} (Sec ${exam.section})`,
        text: `Hello ${reviewer.name},\n\n${faculty.name} submitted ${exam.course} / ${exam.subject} (Sem ${exam.semester}, Sec ${exam.section}, ${exam.examType}) for review.\nSelected papers: ${selectedCount} of ${eligibleCount} (20%).\n\nPlease open Reviewer Assignments in your Faculty Portal.\n`,
        html: `<p>Hello ${reviewer.name},</p><p><strong>${faculty.name}</strong> submitted <strong>${exam.course} / ${exam.subject}</strong> (Sem ${exam.semester}, Sec ${exam.section}, ${exam.examType}) for review.</p><p>Selected papers: <strong>${selectedCount}</strong> of ${eligibleCount} (20%).</p><p>Please open <strong>Reviewer Assignments</strong> in your Faculty Portal.</p>`
      });
    } catch (notifErr) {
      console.warn('[ReviewerService] Non-blocking notification error:', notifErr.message);
    }

    await AuditLogRepository.create({
      action: 'SUBMIT_TO_REVIEWER',
      performedBy: facultyEmail,
      details: `Submitted ${exam.course}/${exam.subject} (Sem ${exam.semester} Sec ${exam.section}) to reviewer ${reviewer.email} (${selectedCount}/${eligibleCount} selected, 20%)`
    });

    return {
      alreadySubmitted: false,
      assignment,
      selectedCount,
      eligibleCount,
      reviewPercentage: REVIEW_PERCENTAGE,
      reviewDeadline: assignment.reviewDeadline || exam.reviewDeadline || null,
      reviewer: { _id: reviewer._id, name: reviewer.name, email: reviewer.email }
    };
  }

  async getReviewerAssignments(facultyEmail) {
    const faculty = await this.resolveFacultyByEmail(facultyEmail);

    const myReviews = await StudentReview.find({ reviewerId: faculty._id }).sort({ createdAt: 1 });
    const reviewsByAssignment = new Map();
    for (const r of myReviews) {
      const aId = String(r.reviewAssignmentId);
      if (!reviewsByAssignment.has(aId)) reviewsByAssignment.set(aId, []);
      reviewsByAssignment.get(aId).push(r);
    }

    const directAssignments = await ReviewAssignment.find({ reviewerId: faculty._id });
    const assignmentIds = Array.from(
      new Set([
        ...Array.from(reviewsByAssignment.keys()),
        ...directAssignments.map((a) => String(a._id))
      ])
    );

    const result = [];
    for (const aId of assignmentIds) {
      const assignment = await ReviewAssignment.findById(aId);
      if (!assignment || assignment.status === 'CANCELLED') continue;
      if (String(assignment.originalFacultyId) === String(faculty._id)) continue;

      const assignedReviews = reviewsByAssignment.get(aId) || [];
      if (assignedReviews.length === 0) continue; // Only show activated assignments with sampled papers

      const [origFaculty, exam] = await Promise.all([
        FacultyRepository.findById(assignment.originalFacultyId),
        ExamRepository.findById(assignment.examId)
      ]);

      const completedReviews = assignedReviews.filter((r) =>
        ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED'].includes(r.status)
      ).length;
      const inProgressReviews = assignedReviews.filter((r) => r.status === 'REVIEW_IN_PROGRESS').length;
      const totalSelectedForReviewer = assignedReviews.length;
      const pendingReviews = totalSelectedForReviewer - completedReviews;

      let status = 'Pending';
      if (completedReviews === totalSelectedForReviewer && totalSelectedForReviewer > 0) {
        status = 'Completed';
      } else if (completedReviews > 0 || inProgressReviews > 0) {
        status = 'In Progress';
      }

      const effectiveDeadline = assignment.reviewDeadline || exam?.reviewDeadline || null;
      const isOverdue = Boolean(
        pendingReviews > 0 && effectiveDeadline && new Date() > new Date(effectiveDeadline)
      );

      result.push({
        assignmentId: assignment._id,
        examId: assignment.examId,
        academicSession: assignment.academicSession || exam?.academicSession || '',
        course: assignment.course,
        subject: assignment.subject,
        semester: assignment.semester,
        section: assignment.section,
        examType: assignment.examType,
        originalFacultyId: assignment.originalFacultyId,
        originalFacultyName: origFaculty?.name || 'Original Faculty',
        originalFacultyEmail: origFaculty?.email || '',
        reviewPercentage: assignment.reviewPercentage || REVIEW_PERCENTAGE,
        eligibleStudentCount: assignment.eligibleStudentCount,
        totalSelectedPapers: totalSelectedForReviewer,
        completedReviews,
        pendingReviews,
        reviewDeadline: effectiveDeadline,
        isOverdue,
        status,
        backendStatus: assignment.status,
        submittedAt: assignment.submittedAt,
        finalizedAt: assignment.finalizedAt
      });
    }

    return result;
  }

  async getReviewerAssignmentDetails(facultyEmail, assignmentId) {
    const faculty = await this.resolveFacultyByEmail(facultyEmail);
    const assignment = await ReviewAssignment.findById(assignmentId);
    if (!assignment) throw new AppError('Review assignment not found', 404);

    if (String(assignment.originalFacultyId) === String(faculty._id)) {
      throw new AppError('Access denied: Original evaluator cannot review their own assignment.', 403);
    }

    const myReviews = await StudentReview.find({
      reviewAssignmentId: assignment._id,
      reviewerId: faculty._id
    }).sort({ createdAt: 1 });

    if (myReviews.length === 0) {
      throw new AppError('Access denied: You are not assigned to review any papers in this assignment.', 403);
    }

    const [origFaculty, exam] = await Promise.all([
      FacultyRepository.findById(assignment.originalFacultyId),
      ExamRepository.findById(assignment.examId)
    ]);

    const students = [];
    for (const rev of myReviews) {
      const student = await StudentRepository.findById(rev.studentId);
      students.push({
        reviewId: rev._id,
        sheetId: rev.sheetId,
        studentId: rev.studentId,
        studentName: student?.name || 'Student',
        registrationNumber: student?.registrationNumber || 'N/A',
        section: rev.section || assignment.section,
        questionCount: (rev.questionReviews || []).length,
        originalTotalMarks: rev.originalTotalMarks,
        reviewerTotalMarks: rev.reviewerTotalMarks,
        finalTotalMarks: rev.finalTotalMarks,
        status: rev.status,
        returnStatus: rev.returnStatus,
        returnedAt: rev.returnedAt,
        submittedAt: rev.submittedAt
      });
    }

    const completedReviews = myReviews.filter((r) =>
      ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED'].includes(r.status)
    ).length;
    const pendingReviews = myReviews.length - completedReviews;
    const effectiveDeadline = assignment.reviewDeadline || exam?.reviewDeadline || null;

    return {
      assignmentId: assignment._id,
      examId: assignment.examId,
      academicSession: assignment.academicSession || exam?.academicSession || '',
      course: assignment.course,
      subject: assignment.subject,
      semester: assignment.semester,
      section: assignment.section,
      examType: assignment.examType,
      convertedScale: exam?.convertedScale || 30,
      originalFacultyName: origFaculty?.name || 'Original Faculty',
      originalFacultyEmail: origFaculty?.email || '',
      reviewPercentage: assignment.reviewPercentage || REVIEW_PERCENTAGE,
      eligibleStudentCount: assignment.eligibleStudentCount,
      totalSelectedPapers: myReviews.length,
      completedReviews,
      pendingReviews,
      reviewDeadline: effectiveDeadline,
      isOverdue: Boolean(pendingReviews > 0 && effectiveDeadline && new Date() > new Date(effectiveDeadline)),
      backendStatus: assignment.status,
      students
    };
  }

  async assertReviewerAccess(faculty, studentReview, assignment) {
    if (!studentReview) throw new AppError('Student review not found', 404);
    if (String(studentReview.originalFacultyId) === String(faculty._id)) {
      throw new AppError('Access denied: Original evaluator cannot review their own answer sheet.', 403);
    }
    if (String(studentReview.reviewerId) !== String(faculty._id)) {
      throw new AppError('Access denied: You are not the assigned reviewer for this paper.', 403);
    }
    if (assignment) {
      const inSelected = (assignment.selectedSheetIds || []).some(
        (id) => String(id) === String(studentReview.sheetId)
      );
      if (!inSelected) {
        throw new AppError('Access denied: Student is not part of the selected review sample.', 403);
      }
    }
  }

  async getStudentReviewWorkspace(facultyEmail, reviewId) {
    const faculty = await this.resolveFacultyByEmail(facultyEmail);
    const studentReview = await StudentReview.findById(reviewId);
    if (!studentReview) throw new AppError('Student review not found', 404);

    const assignment = await ReviewAssignment.findById(studentReview.reviewAssignmentId);
    await this.assertReviewerAccess(faculty, studentReview, assignment);

    const [sheet, exam, student, origFaculty] = await Promise.all([
      AnswerSheetRepository.findById(studentReview.sheetId),
      ExamRepository.findById(studentReview.examId),
      StudentRepository.findById(studentReview.studentId),
      FacultyRepository.findById(studentReview.originalFacultyId)
    ]);

    const fullExamMaxMarks = (exam?.questionWeightage || []).reduce((a, b) => a + Number(b), 0) || 50;

    const questions = [...(studentReview.questionReviews || [])]
      .sort((a, b) => a.questionNumber - b.questionNumber)
      .map((q) => ({
        evaluationId: q.evaluationId,
        questionNumber: q.questionNumber,
        maxMark: q.maxMark ?? exam?.questionWeightage?.[q.questionNumber - 1] ?? null,
        originalMarks: q.originalMarks,
        marksObtained: q.reviewerMarks,
        reviewerMarks: q.reviewerMarks,
        finalMarks: q.finalMarks,
        review: q.comment || ''
      }));

    return {
      reviewId: studentReview._id,
      reviewAssignmentId: studentReview.reviewAssignmentId,
      sheetId: studentReview.sheetId,
      section: studentReview.section || exam?.section || '',
      studentName: student?.name || 'Student',
      registrationNumber: student?.registrationNumber || '—',
      sheetPdfUrl: sheet?.pdfUrl || '',
      questionPaperUrl: exam?.questionPaperUrl || '',
      answerKeyUrl: exam?.answerKeyUrl || '',
      examType: exam?.examType || 'Mid_Term',
      convertedScale: exam?.convertedScale || 30,
      fullExamMaxMarks,
      reviewDeadline: assignment?.reviewDeadline || exam?.reviewDeadline || null,
      status: studentReview.status,
      returnStatus: studentReview.returnStatus,
      assignmentStatus: assignment?.status || studentReview.status,
      originalFacultyName: origFaculty?.name || 'Original Faculty',
      originalTotalMarks: studentReview.originalTotalMarks,
      reviewerTotalMarks: studentReview.reviewerTotalMarks,
      finalTotalMarks: studentReview.finalTotalMarks,
      evaluations: questions
    };
  }

  validateMarkValue(rawValue, questionNumber, maxMark, { allowNull = false } = {}) {
    if (rawValue === null || rawValue === undefined || rawValue === '') {
      if (allowNull) return null;
      throw new AppError(`Marks for Question ${questionNumber} are required before submission.`, 400);
    }
    const val = Number(rawValue);
    if (Number.isNaN(val) || !Number.isFinite(val)) {
      throw new AppError(`Marks for Question ${questionNumber} must be a valid number.`, 400);
    }
    if (val < 0) {
      throw new AppError(`Marks for Question ${questionNumber} cannot be negative.`, 400);
    }
    if (maxMark !== null && maxMark !== undefined && val > Number(maxMark)) {
      throw new AppError(
        `Marks for Question ${questionNumber} (${val}) cannot exceed maximum allowed mark (${maxMark}).`,
        400
      );
    }
    return roundMark(val);
  }

  async saveReviewDraft(facultyEmail, reviewId, updates = []) {
    const faculty = await this.resolveFacultyByEmail(facultyEmail);
    const studentReview = await StudentReview.findById(reviewId);
    if (!studentReview) throw new AppError('Student review not found', 404);

    const assignment = await ReviewAssignment.findById(studentReview.reviewAssignmentId);
    await this.assertReviewerAccess(faculty, studentReview, assignment);

    if (
      ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED', 'CANCELLED'].includes(
        studentReview.status
      )
    ) {
      throw new AppError('This student review is already submitted and locked.', 403);
    }

    const exam = await ExamRepository.findById(studentReview.examId);
    const updateMap = new Map();
    for (const u of updates || []) {
      if (u.questionNumber != null) updateMap.set(`q:${u.questionNumber}`, u);
      if (u.evaluationId != null) updateMap.set(`e:${u.evaluationId}`, u);
    }

    const nextQuestionReviews = studentReview.questionReviews.map((qItem) => {
      const plain = typeof qItem.toObject === 'function' ? qItem.toObject() : { ...qItem };
      const u = updateMap.get(`q:${plain.questionNumber}`) || updateMap.get(`e:${plain.evaluationId}`);
      if (u) {
        const maxMark = plain.maxMark ?? exam?.questionWeightage?.[plain.questionNumber - 1] ?? null;
        const incoming = u.reviewerMarks !== undefined ? u.reviewerMarks : u.marksObtained;
        plain.reviewerMarks = this.validateMarkValue(incoming, plain.questionNumber, maxMark, { allowNull: true });
        if (u.comment !== undefined || u.review !== undefined) {
          plain.comment = String(u.comment ?? u.review ?? '');
        }
      }
      return plain;
    });

    const allMarkedValues = nextQuestionReviews
      .map((q) => q.reviewerMarks)
      .filter((v) => isMarkPresent(v));
    const reviewerTotalMarks = allMarkedValues.length
      ? roundMark(allMarkedValues.reduce((s, v) => s + Number(v), 0))
      : null;
    const now = new Date();

    const saved = await StudentReview.findOneAndUpdate(
      {
        _id: studentReview._id,
        reviewerId: faculty._id,
        status: { $in: ['REVIEW_PENDING', 'REVIEW_IN_PROGRESS'] }
      },
      {
        $set: {
          questionReviews: nextQuestionReviews,
          reviewerTotalMarks,
          status: 'REVIEW_IN_PROGRESS',
          draftSavedAt: now,
          updatedAt: now
        }
      },
      { new: true }
    );
    if (!saved) {
      throw new AppError('This student review was already submitted, locked, or reassigned.', 409);
    }

    if (assignment && assignment.status === 'REVIEW_PENDING') {
      assignment.status = 'REVIEW_IN_PROGRESS';
      assignment.updatedAt = now;
      await assignment.save();
    }

    const sheet = await AnswerSheetRepository.findById(studentReview.sheetId);
    if (sheet && sheet.reviewStatus !== 'REVIEW_SUBMITTED' && sheet.reviewStatus !== 'FINALIZED') {
      sheet.reviewStatus = 'REVIEW_IN_PROGRESS';
      if (typeof sheet.save === 'function') await sheet.save();
    }

    return { success: true, status: saved.status, reviewerTotalMarks: saved.reviewerTotalMarks };
  }

  async submitStudentReview(facultyEmail, reviewId, updates = []) {
    const faculty = await this.resolveFacultyByEmail(facultyEmail);
    const studentReview = await StudentReview.findById(reviewId);
    if (!studentReview) throw new AppError('Student review not found', 404);

    const assignment = await ReviewAssignment.findById(studentReview.reviewAssignmentId);
    await this.assertReviewerAccess(faculty, studentReview, assignment);

    if (
      ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED', 'CANCELLED'].includes(
        studentReview.status
      )
    ) {
      throw new AppError('This student review has already been submitted and locked.', 403);
    }

    const exam = await ExamRepository.findById(studentReview.examId);
    this.assertReviewDeadlineOpen(assignment, exam);

    const updateMap = new Map();
    for (const u of updates || []) {
      if (u.questionNumber != null) updateMap.set(`q:${u.questionNumber}`, u);
      if (u.evaluationId != null) updateMap.set(`e:${u.evaluationId}`, u);
    }

    const nextQuestionReviews = studentReview.questionReviews.map((qItem) => {
      const plain = typeof qItem.toObject === 'function' ? qItem.toObject() : { ...qItem };
      const u = updateMap.get(`q:${plain.questionNumber}`) || updateMap.get(`e:${plain.evaluationId}`);
      const maxMark = plain.maxMark ?? exam?.questionWeightage?.[plain.questionNumber - 1] ?? null;

      const rawMark = u
        ? (u.reviewerMarks !== undefined ? u.reviewerMarks : u.marksObtained)
        : plain.reviewerMarks;

      const validatedMark = this.validateMarkValue(rawMark, plain.questionNumber, maxMark, { allowNull: false });
      plain.reviewerMarks = validatedMark;
      plain.finalMarks = computeFinalQuestionMark(plain.originalMarks, validatedMark);
      if (u && (u.comment !== undefined || u.review !== undefined)) {
        plain.comment = String(u.comment ?? u.review ?? '');
      }
      return plain;
    });

    const reviewerTotalMarks = roundMark(
      nextQuestionReviews.reduce((sum, q) => sum + Number(q.reviewerMarks), 0)
    );
    const finalTotalMarks = roundMark(
      nextQuestionReviews.reduce((sum, q) => sum + Number(q.finalMarks), 0)
    );
    const now = new Date();
    const reviewerUser = faculty.userId
      ? await User.findById(faculty.userId)
      : await User.findOne({ email: normalizeEmail(faculty.email) });

    // Atomically lock, apply MAX((orig+rev)/2, rev) formula, and route strictly to originalFacultyId
    const updatedReview = await StudentReview.findOneAndUpdate(
      {
        _id: studentReview._id,
        reviewerId: faculty._id,
        status: { $in: ['REVIEW_PENDING', 'REVIEW_IN_PROGRESS'] }
      },
      {
        $set: {
          questionReviews: nextQuestionReviews,
          reviewerTotalMarks,
          finalTotalMarks,
          status: 'RETURNED_TO_ORIGINAL_FACULTY',
          returnStatus: 'RETURNED_TO_ORIGINAL_FACULTY',
          returnedToFacultyId: studentReview.originalFacultyId,
          returnedAt: now,
          submittedAt: now,
          submittedBy: reviewerUser?._id || null,
          updatedAt: now
        }
      },
      { new: true }
    );

    if (!updatedReview) {
      throw new AppError('This student review was already submitted or reassigned.', 409);
    }

    // Mirror reviewerMarksObtained and finalMarksObtained onto QuestionEvaluation without touching marksObtained
    for (const qItem of updatedReview.questionReviews) {
      const ev = await QuestionEvaluationRepository.findById(qItem.evaluationId);
      if (ev) {
        ev.reviewerMarksObtained = qItem.reviewerMarks;
        ev.finalMarksObtained = qItem.finalMarks;
        ev.updatedAt = now;
        await ev.save();
      }
    }

    const sheet = await AnswerSheetRepository.findById(updatedReview.sheetId);
    if (sheet) {
      const allSheetEvals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id });
      const origSum = (allSheetEvals || []).length > 0 && allSheetEvals.every((e) => isMarkPresent(e.marksObtained))
        ? roundMark(allSheetEvals.reduce((s, e) => s + Number(e.marksObtained), 0))
        : updatedReview.originalTotalMarks;
      const finalSum = (allSheetEvals || []).length > 0 && allSheetEvals.every((e) => isMarkPresent(e.finalMarksObtained ?? e.marksObtained))
        ? roundMark(allSheetEvals.reduce((s, e) => s + Number(e.finalMarksObtained ?? e.marksObtained), 0))
        : finalTotalMarks;
      sheet.originalTotalMarks = origSum;
      sheet.reviewerTotalMarks = reviewerTotalMarks;
      sheet.finalTotalMarks = finalSum;
      sheet.reviewStatus = 'REVIEW_SUBMITTED';
      if (typeof sheet.save === 'function') await sheet.save();
    }

    // Notify ONLY the original faculty handler who evaluated this student's paper
    try {
      const origFac = await FacultyRepository.findById(updatedReview.originalFacultyId);
      const origUser = origFac?.userId
        ? await User.findById(origFac.userId)
        : origFac?.email
          ? await User.findOne({ email: normalizeEmail(origFac.email) })
          : null;
      if (origUser) {
        const student = await StudentRepository.findById(updatedReview.studentId);
        await NotificationService.createNotification({
          userId: origUser._id,
          title: `Reviewed Paper Returned: ${exam?.subject || ''} (Sec ${updatedReview.section || ''})`,
          message: `${student?.name || 'Student'} (${student?.registrationNumber || ''}) reviewed by ${faculty.name}. Original: ${updatedReview.originalTotalMarks}, Reviewer: ${reviewerTotalMarks}, Final: ${finalTotalMarks}.`,
          type: 'REVIEW_COMPLETED',
          link: '/faculty/assignments?tab=returned',
          referenceId: updatedReview._id
        });
      }
    } catch (notifErr) {
      console.warn('[ReviewerService] Non-blocking return notification error:', notifErr.message);
    }

    await AuditLogRepository.create({
      action: 'SUBMIT_AND_RETURN_REVIEW',
      performedBy: facultyEmail,
      details: `Submitted review ${updatedReview._id} for sheet ${updatedReview.sheetId} and returned to original faculty ${updatedReview.originalFacultyId} (Reviewer Total: ${reviewerTotalMarks}, Final Total: ${finalTotalMarks})`
    });

    const allBatchReviews = await StudentReview.find({ reviewAssignmentId: updatedReview.reviewAssignmentId });
    const allComplete =
      allBatchReviews.length > 0 &&
      allBatchReviews.every((r) =>
        ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED'].includes(r.status)
      );

    let finalizedResult = null;
    if (allComplete) {
      finalizedResult = await this.finalizeReviewAssignment(updatedReview.reviewAssignmentId);
    } else if (assignment && assignment.status === 'REVIEW_PENDING') {
      assignment.status = 'REVIEW_IN_PROGRESS';
      assignment.updatedAt = now;
      await assignment.save();
    }

    return {
      success: true,
      review: updatedReview,
      returnedToFacultyId: updatedReview.originalFacultyId,
      batchFinalized: Boolean(finalizedResult),
      finalization: finalizedResult
    };
  }

  async finalizeReviewAssignment(assignmentId) {
    const assignment = await ReviewAssignment.findById(assignmentId);
    if (!assignment) throw new AppError('Review assignment not found', 404);
    if (['FINALIZED', 'SUBMITTED_TO_ADMIN', 'PUBLISHED'].includes(assignment.status)) {
      return { alreadyFinalized: true, assignmentId: assignment._id };
    }

    const reviews = await StudentReview.find({ reviewAssignmentId: assignment._id });
    if (
      !reviews.length ||
      !reviews.every((r) =>
        ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED'].includes(r.status)
      )
    ) {
      throw new AppError('Cannot finalize review assignment: Not all selected papers have been submitted.', 400);
    }

    const now = new Date();
    const reviewedSheetIds = new Set();

    for (const rev of reviews) {
      reviewedSheetIds.add(String(rev.sheetId));
      const updatedQuestions = [];

      for (const qItem of rev.questionReviews) {
        if (!isMarkPresent(qItem.reviewerMarks) || !isMarkPresent(qItem.originalMarks)) {
          throw new AppError(
            `Cannot finalize: Incomplete marks for Q${qItem.questionNumber} on sheet ${rev.sheetId}.`,
            400
          );
        }
        const computed = computeFinalQuestionMark(qItem.originalMarks, qItem.reviewerMarks);
        qItem.finalMarks = computed;
        updatedQuestions.push(qItem);

        const ev = await QuestionEvaluationRepository.findById(qItem.evaluationId);
        if (ev) {
          ev.reviewerMarksObtained = Number(qItem.reviewerMarks);
          ev.finalMarksObtained = computed;
          ev.updatedAt = now;
          await ev.save();
        }
      }

      const finalTotal = roundMark(
        updatedQuestions.reduce((sum, q) => sum + Number(q.finalMarks), 0)
      );
      rev.finalTotalMarks = finalTotal;
      rev.status = 'FINALIZED';
      rev.returnStatus = 'RETURNED_TO_ORIGINAL_FACULTY';
      rev.returnedToFacultyId = rev.originalFacultyId;
      rev.returnedAt = rev.returnedAt || now;
      rev.updatedAt = now;
      await rev.save();

      const sheet = await AnswerSheetRepository.findById(rev.sheetId);
      if (sheet) {
        const allSheetEvals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id });
        const origSum = (allSheetEvals || []).length > 0 && allSheetEvals.every((e) => isMarkPresent(e.marksObtained))
          ? roundMark(allSheetEvals.reduce((s, e) => s + Number(e.marksObtained), 0))
          : rev.originalTotalMarks;
        const finalSum = (allSheetEvals || []).length > 0 && allSheetEvals.every((e) => isMarkPresent(e.finalMarksObtained ?? e.marksObtained))
          ? roundMark(allSheetEvals.reduce((s, e) => s + Number(e.finalMarksObtained ?? e.marksObtained), 0))
          : finalTotal;
        sheet.originalTotalMarks = origSum;
        sheet.reviewerTotalMarks = rev.reviewerTotalMarks;
        sheet.finalTotalMarks = finalSum;
        sheet.reviewStatus = 'FINALIZED';
        if (typeof sheet.save === 'function') await sheet.save();
      }
    }

    // Retain original marks as final marks for unselected sheets of this (examId, originalFacultyId)
    const allExamSheets = await AnswerSheetRepository.findAll({ examId: assignment.examId });
    for (const sheet of allExamSheets || []) {
      if (reviewedSheetIds.has(String(sheet._id))) continue;
      const evals = await QuestionEvaluationRepository.findAll({
        sheetId: sheet._id,
        facultyId: assignment.originalFacultyId
      });
      if (!evals || evals.length === 0) continue;

      // Skip unevaluated late-added sheets so we don't store 0 marks for pending papers
      if (evals.some((e) => !isMarkPresent(e.marksObtained))) continue;

      for (const e of evals) {
        if (isMarkPresent(e.marksObtained) && !isMarkPresent(e.finalMarksObtained)) {
          e.finalMarksObtained = Number(e.marksObtained);
          e.updatedAt = now;
          await e.save();
        }
      }

      const allSheetEvals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id });
      const allOriginalPresent = (allSheetEvals || []).length > 0 && allSheetEvals.every((e) => isMarkPresent(e.marksObtained));
      if (allOriginalPresent) {
        sheet.originalTotalMarks = roundMark(allSheetEvals.reduce((s, e) => s + Number(e.marksObtained), 0));
        sheet.finalTotalMarks = roundMark(
          allSheetEvals.reduce((s, e) => s + Number(e.finalMarksObtained ?? e.marksObtained), 0)
        );
      } else {
        const origTotal = roundMark(evals.reduce((s, e) => s + Number(e.marksObtained), 0));
        sheet.originalTotalMarks = origTotal;
        sheet.finalTotalMarks = origTotal;
      }
      if (!sheet.reviewStatus) sheet.reviewStatus = 'NONE';
      if (typeof sheet.save === 'function') await sheet.save();
    }

    assignment.status = 'FINALIZED';
    assignment.completedAt = assignment.completedAt || now;
    assignment.returnedAt = assignment.returnedAt || now;
    assignment.finalizedAt = now;
    assignment.updatedAt = now;
    await assignment.save();

    await AuditLogRepository.create({
      action: 'REVIEW_ASSIGNMENT_FINALIZED',
      performedBy: 'SYSTEM',
      details: `Finalized review assignment ${assignment._id} (${assignment.course}/${assignment.subject} Sec ${assignment.section}) and returned all ${reviews.length} papers to original faculty ${assignment.originalFacultyId}`
    });

    return { alreadyFinalized: false, assignmentId: assignment._id, finalizedCount: reviews.length };
  }

  async getReturnedReviewsForOriginalFaculty(facultyEmail) {
    const faculty = await this.resolveFacultyByEmail(facultyEmail);

    const returned = await StudentReview.find({
      originalFacultyId: faculty._id,
      returnStatus: 'RETURNED_TO_ORIGINAL_FACULTY'
    }).sort({ returnedAt: -1, createdAt: -1 });

    const results = [];
    for (const rev of returned) {
      const [student, exam, reviewer, assignment] = await Promise.all([
        StudentRepository.findById(rev.studentId),
        ExamRepository.findById(rev.examId),
        FacultyRepository.findById(rev.reviewerId),
        ReviewAssignment.findById(rev.reviewAssignmentId)
      ]);

      results.push({
        reviewId: rev._id,
        reviewAssignmentId: rev.reviewAssignmentId,
        examId: rev.examId,
        sheetId: rev.sheetId,
        studentId: rev.studentId,
        studentName: student?.name || 'Student',
        registrationNumber: student?.registrationNumber || 'N/A',
        academicSession: rev.academicSession || exam?.academicSession || '',
        course: exam?.course || assignment?.course || '',
        subject: exam?.subject || assignment?.subject || '',
        semester: exam?.semester || assignment?.semester || '',
        section: rev.section || exam?.section || assignment?.section || '',
        examType: exam?.examType || assignment?.examType || '',
        reviewerId: rev.reviewerId,
        reviewerName: reviewer?.name || 'Reviewer',
        reviewerEmail: reviewer?.email || '',
        originalTotalMarks: rev.originalTotalMarks,
        reviewerTotalMarks: rev.reviewerTotalMarks,
        finalTotalMarks: rev.finalTotalMarks,
        status: rev.status,
        returnStatus: rev.returnStatus,
        returnedAt: rev.returnedAt,
        submittedAt: rev.submittedAt,
        finalSubmittedToAdmin: Boolean(exam?.finalSubmittedToAdmin),
        isPublished: Boolean(exam?.isPublished),
        assignmentStatus: assignment?.status || rev.status,
        questionReviews: [...(rev.questionReviews || [])].sort(
          (a, b) => a.questionNumber - b.questionNumber
        )
      });
    }

    return results;
  }

  async getAdminReviewAssignments() {
    const assignments = await ReviewAssignment.find({}).sort({ createdAt: -1 });
    const result = [];

    for (const a of assignments) {
      const [origFac, revFac, exam, reviews] = await Promise.all([
        FacultyRepository.findById(a.originalFacultyId),
        FacultyRepository.findById(a.reviewerId),
        ExamRepository.findById(a.examId),
        StudentReview.find({ reviewAssignmentId: a._id })
      ]);

      const completedReviews = reviews.filter((r) =>
        ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED'].includes(r.status)
      ).length;
      const pendingReviews = reviews.length - completedReviews;

      const history = [];
      for (const h of a.reassignmentHistory || []) {
        const fromFac = h.fromReviewerId ? await FacultyRepository.findById(h.fromReviewerId) : null;
        const toFac = h.toReviewerId ? await FacultyRepository.findById(h.toReviewerId) : null;
        history.push({
          fromReviewerName: fromFac?.name || 'Previous Reviewer',
          fromReviewerEmail: fromFac?.email || '',
          toReviewerName: toFac?.name || 'New Reviewer',
          toReviewerEmail: toFac?.email || '',
          reassignedByEmail: h.reassignedByEmail,
          reassignedAt: h.reassignedAt,
          reassignedPendingCount: h.reassignedPendingCount,
          reason: h.reason || ''
        });
      }

      const originalFacultyObj = {
        _id: a.originalFacultyId,
        name: origFac?.name || 'Unknown',
        email: origFac?.email || ''
      };
      const reviewerObj = {
        _id: a.reviewerId,
        name: revFac?.name || 'Unknown',
        email: revFac?.email || ''
      };

      result.push({
        assignmentId: a._id,
        examId: a.examId,
        academicSession: a.academicSession || exam?.academicSession || '',
        course: a.course,
        subject: a.subject,
        semester: a.semester,
        section: a.section,
        examType: a.examType,
        originalFacultyId: a.originalFacultyId,
        originalFacultyName: originalFacultyObj.name,
        originalFacultyEmail: originalFacultyObj.email,
        originalFaculty: originalFacultyObj,
        reviewerId: a.reviewerId,
        reviewerName: reviewerObj.name,
        reviewerEmail: reviewerObj.email,
        reviewer: reviewerObj,
        reviewPercentage: a.reviewPercentage || REVIEW_PERCENTAGE,
        eligibleStudentCount: a.eligibleStudentCount,
        selectedStudentCount: a.selectedStudentCount,
        completedReviews,
        pendingReviews,
        completedCount: completedReviews,
        pendingCount: pendingReviews,
        evaluationDeadline: exam?.evaluationDeadline || null,
        reviewDeadline: a.reviewDeadline || exam?.reviewDeadline || null,
        status: a.status,
        submittedAt: a.submittedAt,
        returnedAt: a.returnedAt,
        finalizedAt: a.finalizedAt,
        submittedToAdminAt: a.submittedToAdminAt,
        reassignmentHistory: history,
        reviews: reviews.map((r) => ({
          reviewId: r._id,
          sheetId: r.sheetId,
          studentId: r.studentId,
          originalTotalMarks: r.originalTotalMarks,
          reviewerTotalMarks: r.reviewerTotalMarks,
          finalTotalMarks: r.finalTotalMarks,
          status: r.status,
          returnStatus: r.returnStatus
        }))
      });
    }

    return result;
  }

  async reassignReviewer({ adminUser, assignmentId, newReviewerFacultyId, reason = '' }) {
    if (!adminUser || adminUser.role !== 'ADMIN') {
      throw new AppError('Access denied: Admin privileges required.', 403);
    }

    const assignment = await ReviewAssignment.findById(assignmentId);
    if (!assignment) throw new AppError('Review assignment not found', 404);

    if (
      ['FINALIZED', 'REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'SUBMITTED_TO_ADMIN', 'PUBLISHED', 'CANCELLED'].includes(
        assignment.status
      )
    ) {
      throw new AppError('Cannot reassign a completed or cancelled review assignment.', 400);
    }

    const newReviewer =
      (await FacultyRepository.findById(newReviewerFacultyId)) ||
      (await FacultyRepository.findOne({ userId: newReviewerFacultyId }));
    if (!newReviewer) throw new AppError('Target reviewer faculty not found', 404);

    const newReviewerUser = newReviewer.userId
      ? await User.findById(newReviewer.userId)
      : await User.findOne({ email: normalizeEmail(newReviewer.email) });
    if (!newReviewerUser || newReviewerUser.role !== 'FACULTY') {
      throw new AppError('Target reviewer does not have an active faculty account.', 400);
    }

    if (String(newReviewer._id) === String(assignment.originalFacultyId)) {
      throw new AppError('Cannot reassign review to the original evaluating faculty.', 400);
    }

    if (String(newReviewer._id) === String(assignment.reviewerId)) {
      throw new AppError('This faculty member is already the current reviewer.', 400);
    }

    const pendingReviews = await StudentReview.find({
      reviewAssignmentId: assignment._id,
      status: { $in: ['REVIEW_PENDING', 'REVIEW_IN_PROGRESS'] }
    });

    if (
      !['EVALUATION_IN_PROGRESS', 'EVALUATION_SUBMITTED'].includes(assignment.status) &&
      (!pendingReviews || pendingReviews.length === 0)
    ) {
      throw new AppError('No pending student reviews remain to reassign.', 400);
    }

    const previousReviewerId = assignment.reviewerId;
    const now = new Date();
    const cleanReason = String(reason || '').trim();

    for (const rev of pendingReviews || []) {
      rev.reassignmentHistory = rev.reassignmentHistory || [];
      rev.reassignmentHistory.push({
        fromReviewerId: rev.reviewerId,
        toReviewerId: newReviewer._id,
        reassignedBy: adminUser._id,
        reassignedAt: now,
        reason: cleanReason
      });
      rev.reviewerId = newReviewer._id;
      rev.updatedAt = now;
      await rev.save();
    }

    const mappings = await FacultyMappingRepository.findByExamContext(
      assignment.course,
      assignment.subject,
      assignment.semester,
      assignment.section,
      assignment.examType
    );
    const matchingMapping = (mappings || []).find(
      (m) => m.facultyId && String(m.facultyId) === String(assignment.originalFacultyId)
    );
    if (matchingMapping && typeof matchingMapping.save === 'function') {
      matchingMapping.reviewerId = newReviewer._id;
      await matchingMapping.save();
    }

    assignment.reassignmentHistory = assignment.reassignmentHistory || [];
    assignment.reassignmentHistory.push({
      fromReviewerId: previousReviewerId,
      toReviewerId: newReviewer._id,
      reassignedBy: adminUser._id,
      reassignedByEmail: adminUser.email,
      reassignedAt: now,
      reassignedPendingCount: (pendingReviews || []).length,
      reason: cleanReason
    });
    assignment.reviewerId = newReviewer._id;
    assignment.updatedAt = now;
    await assignment.save();

    try {
      await NotificationService.createNotification({
        userId: newReviewerUser._id,
        title: `Review Reassigned: ${assignment.course} / ${assignment.subject} (Sec ${assignment.section})`,
        message: `Admin assigned ${(pendingReviews || []).length} pending paper(s) for your review.`,
        type: 'REVIEW_ASSIGNED',
        link: '/faculty/assignments?tab=reviewer',
        referenceId: assignment._id
      });
    } catch (notifErr) {
      console.warn('[ReviewerService] Non-blocking reassignment notification error:', notifErr.message);
    }

    await AuditLogRepository.create({
      action: 'ADMIN_REASSIGN_REVIEWER',
      performedBy: adminUser.email,
      details: `Reassigned ${(pendingReviews || []).length} pending review(s) in assignment ${assignment._id} to ${newReviewer.email}`
    });

    return {
      success: true,
      assignmentId: assignment._id,
      reassignedPendingCount: (pendingReviews || []).length,
      newReviewer: { _id: newReviewer._id, name: newReviewer.name, email: newReviewer.email }
    };
  }

  async setExamDeadlines({ adminUser, examId, evaluationDeadline, reviewDeadline, reason = '' }) {
    if (!adminUser || adminUser.role !== 'ADMIN') {
      throw new AppError('Access denied: Only Admin can configure or extend deadlines.', 403);
    }
    const exam = await ExamRepository.findById(examId);
    if (!exam) throw new AppError('Exam not found', 404);

    const parsedEval = parseOptionalDate(evaluationDeadline, 'evaluationDeadline');
    const parsedRev = parseOptionalDate(reviewDeadline, 'reviewDeadline');
    const now = new Date();
    const cleanReason = String(reason || '').trim();

    exam.deadlineExtensionHistory = exam.deadlineExtensionHistory || [];
    if (parsedEval !== undefined && String(exam.evaluationDeadline) !== String(parsedEval)) {
      exam.deadlineExtensionHistory.push({
        kind: 'EVALUATION',
        previousDeadline: exam.evaluationDeadline || null,
        newDeadline: parsedEval || now,
        extendedBy: adminUser.email,
        extendedAt: now,
        reason: cleanReason
      });
      exam.evaluationDeadline = parsedEval;
    }

    if (parsedRev !== undefined && String(exam.reviewDeadline) !== String(parsedRev)) {
      exam.deadlineExtensionHistory.push({
        kind: 'REVIEW',
        previousDeadline: exam.reviewDeadline || null,
        newDeadline: parsedRev || now,
        extendedBy: adminUser.email,
        extendedAt: now,
        reason: cleanReason
      });
      exam.reviewDeadline = parsedRev;
    }

    if (typeof exam.save === 'function') await exam.save();

    if (parsedRev !== undefined) {
      const assignments = await ReviewAssignment.find({ examId: exam._id, status: { $ne: 'CANCELLED' } });
      for (const a of assignments || []) {
        a.deadlineExtensionHistory = a.deadlineExtensionHistory || [];
        a.deadlineExtensionHistory.push({
          previousDeadline: a.reviewDeadline || null,
          newDeadline: parsedRev || now,
          extendedBy: adminUser.email,
          extendedAt: now,
          reason: cleanReason
        });
        a.reviewDeadline = parsedRev;
        a.updatedAt = now;
        await a.save();
      }
    }

    await AuditLogRepository.create({
      action: 'ADMIN_SET_DEADLINES',
      performedBy: adminUser.email,
      details: `Updated deadlines for ${exam.course}/${exam.subject} Sec ${exam.section} (eval: ${exam.evaluationDeadline || 'none'}, review: ${exam.reviewDeadline || 'none'})`
    });

    return {
      success: true,
      examId: exam._id,
      evaluationDeadline: exam.evaluationDeadline,
      reviewDeadline: exam.reviewDeadline
    };
  }

  async setReviewAssignmentDeadline({ adminUser, assignmentId, reviewDeadline, reason = '' }) {
    if (!adminUser || adminUser.role !== 'ADMIN') {
      throw new AppError('Access denied: Only Admin can extend review deadlines.', 403);
    }
    const assignment = await ReviewAssignment.findById(assignmentId);
    if (!assignment) throw new AppError('Review assignment not found', 404);

    const parsed = parseOptionalDate(reviewDeadline, 'reviewDeadline');
    const now = new Date();
    assignment.deadlineExtensionHistory = assignment.deadlineExtensionHistory || [];
    assignment.deadlineExtensionHistory.push({
      previousDeadline: assignment.reviewDeadline || null,
      newDeadline: parsed || now,
      extendedBy: adminUser.email,
      extendedAt: now,
      reason: String(reason || '').trim()
    });
    assignment.reviewDeadline = parsed;
    assignment.updatedAt = now;
    await assignment.save();

    await AuditLogRepository.create({
      action: 'ADMIN_EXTEND_REVIEW_DEADLINE',
      performedBy: adminUser.email,
      details: `Updated review deadline on assignment ${assignment._id} to ${parsed || 'cleared'}`
    });

    return { success: true, assignmentId: assignment._id, reviewDeadline: assignment.reviewDeadline };
  }

  async correctReviewedMarks({ adminUser, reviewId, corrections = [], reason = '' }) {
    if (!adminUser || adminUser.role !== 'ADMIN') {
      throw new AppError('Access denied: Only Admin can perform authorized mark corrections.', 403);
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      throw new AppError('A reason is required for authorized mark corrections.', 400);
    }

    const rev = await StudentReview.findById(reviewId);
    if (!rev) throw new AppError('Student review not found', 404);
    if (!['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED'].includes(rev.status)) {
      throw new AppError('Can only correct marks on submitted or finalized student reviews.', 400);
    }

    const exam = await ExamRepository.findById(rev.examId);
    const now = new Date();

    for (const c of corrections || []) {
      const qItem = rev.questionReviews.find((q) => Number(q.questionNumber) === Number(c.questionNumber));
      if (!qItem) continue;
      const maxMark = qItem.maxMark ?? exam?.questionWeightage?.[qItem.questionNumber - 1] ?? null;
      const nextRevMark = this.validateMarkValue(c.reviewerMarks, qItem.questionNumber, maxMark, { allowNull: false });
      const prevRev = qItem.reviewerMarks;
      const prevFinal = qItem.finalMarks;
      const nextFinal = computeFinalQuestionMark(qItem.originalMarks, nextRevMark);

      qItem.reviewerMarks = nextRevMark;
      qItem.finalMarks = nextFinal;

      rev.correctionHistory = rev.correctionHistory || [];
      rev.correctionHistory.push({
        questionNumber: qItem.questionNumber,
        previousReviewerMarks: prevRev,
        newReviewerMarks: nextRevMark,
        previousFinalMarks: prevFinal,
        newFinalMarks: nextFinal,
        correctedBy: adminUser._id,
        correctedByEmail: adminUser.email,
        correctedAt: now,
        reason: cleanReason
      });

      const ev = await QuestionEvaluationRepository.findById(qItem.evaluationId);
      if (ev) {
        ev.reviewerMarksObtained = nextRevMark;
        ev.finalMarksObtained = nextFinal;
        ev.updatedAt = now;
        await ev.save();
      }
    }

    for (const qItem of rev.questionReviews) {
      if (!isMarkPresent(qItem.reviewerMarks) || !isMarkPresent(qItem.finalMarks)) {
        throw new AppError(`Cannot finalize correction: Question ${qItem.questionNumber} is missing reviewer marks.`, 400);
      }
    }

    rev.reviewerTotalMarks = roundMark(rev.questionReviews.reduce((s, q) => s + Number(q.reviewerMarks), 0));
    rev.finalTotalMarks = roundMark(rev.questionReviews.reduce((s, q) => s + Number(q.finalMarks), 0));
    rev.updatedAt = now;
    await rev.save();

    const sheet = await AnswerSheetRepository.findById(rev.sheetId);
    if (sheet) {
      const allSheetEvals = await QuestionEvaluationRepository.findAll({ sheetId: sheet._id });
      const finalSum = (allSheetEvals || []).length > 0 && allSheetEvals.every((e) => isMarkPresent(e.finalMarksObtained ?? e.marksObtained))
        ? roundMark(allSheetEvals.reduce((s, e) => s + Number(e.finalMarksObtained ?? e.marksObtained), 0))
        : rev.finalTotalMarks;
      sheet.reviewerTotalMarks = rev.reviewerTotalMarks;
      sheet.finalTotalMarks = finalSum;
      if (typeof sheet.save === 'function') await sheet.save();
    }

    await AuditLogRepository.create({
      action: 'ADMIN_AUTHORIZED_MARK_CORRECTION',
      performedBy: adminUser.email,
      details: `Corrected review ${rev._id} (Reason: ${cleanReason}); Final Total: ${rev.finalTotalMarks}`
    });

    return {
      success: true,
      reviewId: rev._id,
      reviewerTotalMarks: rev.reviewerTotalMarks,
      finalTotalMarks: rev.finalTotalMarks
    };
  }

  async markAssignmentsSubmittedToAdmin(examId) {
    const assignments = await ReviewAssignment.find({ examId, status: { $ne: 'CANCELLED' } });
    const now = new Date();
    for (const a of assignments || []) {
      a.status = 'SUBMITTED_TO_ADMIN';
      a.submittedToAdminAt = now;
      a.updatedAt = now;
      await a.save();
    }
  }

  async syncAssignmentsPublishedStatus(examId, isPublished) {
    const assignments = await ReviewAssignment.find({ examId, status: { $ne: 'CANCELLED' } });
    const now = new Date();
    for (const a of assignments || []) {
      if (a.status === 'SUBMITTED_TO_ADMIN' || a.status === 'PUBLISHED' || a.status === 'FINALIZED') {
        a.status = isPublished ? 'PUBLISHED' : 'SUBMITTED_TO_ADMIN';
        a.updatedAt = now;
        await a.save();
      }
    }
  }

  async getExamReviewSummaryForFaculty(exam, facultyId) {
    if (!exam || !exam._id || !facultyId) {
      return { reviewerInfo: null, reviewAssignment: null };
    }

    const assignment = await ReviewAssignment.findOne({
      examId: exam._id,
      originalFacultyId: facultyId,
      status: { $ne: 'CANCELLED' }
    });

    if (assignment) {
      const reviewer = assignment.reviewerId
        ? await FacultyRepository.findById(assignment.reviewerId)
        : null;
      const completedReviews = await StudentReview.countDocuments({
        reviewAssignmentId: assignment._id,
        status: { $in: ['REVIEW_SUBMITTED', 'RETURNED_TO_ORIGINAL_FACULTY', 'FINALIZED'] }
      });
      const pendingReviews = Math.max(0, (assignment.selectedStudentCount || 0) - completedReviews);
      const reviewerInfo = reviewer
        ? {
            reviewerId: reviewer._id,
            reviewerName: reviewer.name,
            reviewerEmail: reviewer.email
          }
        : null;

      return {
        reviewerInfo,
        reviewAssignment: {
          assignmentId: assignment._id,
          status: assignment.status,
          eligibleStudentCount: assignment.eligibleStudentCount,
          selectedStudentCount: assignment.selectedStudentCount,
          reviewPercentage: assignment.reviewPercentage || REVIEW_PERCENTAGE,
          completedReviews,
          pendingReviews,
          reviewDeadline: assignment.reviewDeadline || exam.reviewDeadline || null,
          isActivated: Boolean(assignment.selectedAt && assignment.status !== 'EVALUATION_IN_PROGRESS'),
          reviewerId: reviewer?._id || assignment.reviewerId,
          reviewerName: reviewer?.name || 'Assigned Reviewer',
          reviewerEmail: reviewer?.email || '',
          submittedAt: assignment.submittedAt,
          returnedAt: assignment.returnedAt,
          finalizedAt: assignment.finalizedAt
        }
      };
    }

    const configuredReviewer = await this.getConfiguredReviewerForExamFaculty(exam, facultyId);
    if (!configuredReviewer) {
      return { reviewerInfo: null, reviewAssignment: null };
    }

    return {
      reviewerInfo: {
        reviewerId: configuredReviewer._id,
        reviewerName: configuredReviewer.name,
        reviewerEmail: configuredReviewer.email
      },
      reviewAssignment: null
    };
  }

  async assertExamReviewsFinalizedForPublishOrSubmit(exam, actionLabel = 'proceed') {
    if (!exam || !exam._id) return;

    const assignments = await ReviewAssignment.find({
      examId: exam._id,
      status: { $ne: 'CANCELLED' }
    });

    if (assignments && assignments.length > 0) {
      const doneStates = new Set(['FINALIZED', 'SUBMITTED_TO_ADMIN', 'PUBLISHED']);
      const incomplete = assignments.find((a) => !doneStates.has(a.status));
      if (incomplete) {
        throw new AppError(
          `Cannot ${actionLabel}: Reviewer evaluation is still ${incomplete.status}. All assigned reviewer checks must be completed and returned first.`,
          400
        );
      }
      return;
    }

    const mappings = await FacultyMappingRepository.findByExamContext(
      exam.course,
      exam.subject,
      exam.semester,
      exam.section,
      exam.examType
    );
    const hasConfiguredReviewer = (mappings || []).some((m) => Boolean(m.reviewerId));
    if (hasConfiguredReviewer) {
      throw new AppError(
        `Cannot ${actionLabel}: Answer sheets must be submitted to the assigned reviewer and finalized first.`,
        400
      );
    }
  }
}

module.exports = new ReviewerService();
