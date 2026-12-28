const express = require('express');
const AppError = require('../exceptions/AppError');
const facultyService = require('../services/FacultyService');
const facultyEvaluationService = require('../services/FacultyEvaluationService');
const reviewerService = require('../services/ReviewerService');
const facultyAuthMiddleware = require('../middleware/facultyAuthMiddleware');
const sebMiddleware = require('../middleware/sebMiddleware');

const router = express.Router();

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) {
      throw new AppError('Email and password are required', 400);
    }
    const User = require('../models/entities/userModel');
    const FacultyRepository = require('../repositories/FacultyRepository');
    const escaped = cleanEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const user = await User.findOne({ email: new RegExp(`^${escaped}$`, 'i') });
    if (!user) {
      throw new AppError("Account doesn't exist", 404);
    }
    if (user.role !== 'FACULTY') {
      throw new AppError('Access denied', 403);
    }
    const faculty =
      (await FacultyRepository.findByUserId(user._id)) ||
      (await FacultyRepository.findByEmail(user.email));
    if (!faculty) {
      throw new AppError("Account doesn't exist", 404);
    }
    const result = await require('../services/AuthService').login(user.email, password);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/dashboard', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await facultyService.getDashboard(req.user.email);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/assignments', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await facultyService.getAssignedItems(req.user.email);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/evaluations', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const result = await facultyEvaluationService.getFacultySheetEvaluations(req.user.email, req.query.sheetId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.put('/evaluations/sheet/:sheetId/draft', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const result = await facultyEvaluationService.saveDraft(req.user.email, req.params.sheetId, req.body.updates);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.put('/evaluations/sheet/:sheetId/submit', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const result = await facultyEvaluationService.submitSheet(req.user.email, req.params.sheetId, req.body.updates);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/evaluations/sheet/:sheetId/request-unlock', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await facultyEvaluationService.requestUnlock(req.user.email, req.params.sheetId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.put('/evaluations/:evaluationId', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const result = await facultyService.updateEvaluation(req.params.evaluationId, req.user.email, req.body);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/evaluations/:evaluationId/submit', facultyAuthMiddleware, sebMiddleware, async (req, res, next) => {
  try {
    const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
    const FacultyRepository = require('../repositories/FacultyRepository');
    const evaluation = await QuestionEvaluationRepository.findById(req.params.evaluationId);
    if (!evaluation) return res.status(404).json({ success: false, message: 'Evaluation not found' });
    const faculty = await FacultyRepository.findOne({ email: req.user.email });
    if (!faculty || String(evaluation.facultyId) !== String(faculty._id)) {
      throw new AppError('Access denied', 403);
    }
    // gather all evaluations for this sheet and faculty
    const evs = await QuestionEvaluationRepository.findAll({ sheetId: evaluation.sheetId, facultyId: faculty._id });
    const updates = evs.map((ev) => ({ evaluationId: ev._id, marksObtained: ev.marksObtained, review: ev.review }));
    const result = await facultyEvaluationService.submitSheet(req.user.email, evaluation.sheetId.toString(), updates);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/evaluations/:evaluationId/request-unlock', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
    const FacultyRepository = require('../repositories/FacultyRepository');
    const evaluation = await QuestionEvaluationRepository.findById(req.params.evaluationId);
    if (!evaluation) return res.status(404).json({ success: false, message: 'Evaluation not found' });
    const faculty = await FacultyRepository.findOne({ email: req.user.email });
    if (!faculty || String(evaluation.facultyId) !== String(faculty._id)) {
      throw new AppError('Access denied', 403);
    }
    // request unlock for the entire sheet (paper) for this faculty
    const result = await facultyEvaluationService.requestUnlock(req.user.email, evaluation.sheetId.toString());
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/exams/:examId/final-submit', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await facultyEvaluationService.finalSubmitToAdmin(req.user.email, req.params.examId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/exams/:examId/publish', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await facultyEvaluationService.toggleFacultyPublish(req.user.email, req.params.examId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/exams/:examId/export-aums', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const buffer = await facultyEvaluationService.generateAUMSExport(req.user.email, req.params.examId);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=AUMS_Score_Report_${req.params.examId}.xlsx`);
    res.send(buffer);
  } catch (error) {
    next(error);
  }
});

router.post('/exams/:examId/handover', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await facultyEvaluationService.handoverExam(req.user.email, req.params.examId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/change-password', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const { oldPassword, newPassword } = req.body;
    const result = await facultyService.changePassword(req.user.email, oldPassword, newPassword);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/doubts', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const doubtService = require('../services/DoubtService');
    const result = await doubtService.getFacultyDoubts(req.user.email, req.query.status);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/doubts/:doubtId/reply', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const doubtService = require('../services/DoubtService');
    const { teacherReply, status, updatedMarks } = req.body;
    const result = await doubtService.replyDoubt({
      facultyEmail: req.user.email,
      doubtId: req.params.doubtId,
      teacherReply,
      status,
      updatedMarks
    });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.put('/profile', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const AppError = require('../exceptions/AppError');
    const { name } = req.body;
    if (!name || !name.trim()) throw new AppError('Name is required', 400);
    req.user.name = name.trim();
    await req.user.save();
    // also update faculty entity name
    const FacultyRepository = require('../repositories/FacultyRepository');
    const faculty = await FacultyRepository.findOne({ userId: req.user._id });
    if (faculty) { faculty.name = req.user.name; await faculty.save(); }
    res.json({ success: true, data: { name: req.user.name } });
  } catch (error) {
    next(error);
  }
});

router.get('/me', facultyAuthMiddleware, async (req, res, next) => {
  try {
    res.json({ success: true, data: { name: req.user.name, email: req.user.email, role: req.user.role } });
  } catch (error) {
    next(error);
  }
});

// Reviewer Evaluation Module routes
router.post('/exams/:examId/submit-to-reviewer', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await reviewerService.submitToReviewer(req.user.email, req.params.examId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/reviews', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await reviewerService.getReviewerAssignments(req.user.email);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/returned-reviews', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await reviewerService.getReturnedReviewsForOriginalFaculty(req.user.email);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/reviews/sheet/:reviewId', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await reviewerService.getStudentReviewWorkspace(req.user.email, req.params.reviewId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.put('/reviews/sheet/:reviewId/draft', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await reviewerService.saveReviewDraft(req.user.email, req.params.reviewId, req.body.updates);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.put('/reviews/sheet/:reviewId/submit', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await reviewerService.submitStudentReview(req.user.email, req.params.reviewId, req.body.updates);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/reviews/:assignmentId', facultyAuthMiddleware, async (req, res, next) => {
  try {
    const result = await reviewerService.getReviewerAssignmentDetails(req.user.email, req.params.assignmentId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
