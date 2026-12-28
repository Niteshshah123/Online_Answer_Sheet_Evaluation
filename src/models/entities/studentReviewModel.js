const mongoose = require('mongoose');

const questionReviewItemSchema = new mongoose.Schema(
  {
    evaluationId: { type: mongoose.Schema.Types.ObjectId, ref: 'QuestionEvaluation', required: true },
    questionNumber: { type: Number, required: true },
    maxMark: { type: Number, default: null },
    originalMarks: { type: Number, required: true },
    reviewerMarks: { type: Number, default: null },
    finalMarks: { type: Number, default: null },
    comment: { type: String, default: '' }
  },
  { _id: false }
);

const correctionHistorySchema = new mongoose.Schema(
  {
    questionNumber: { type: Number, required: true },
    previousReviewerMarks: { type: Number, default: null },
    newReviewerMarks: { type: Number, default: null },
    previousFinalMarks: { type: Number, default: null },
    newFinalMarks: { type: Number, default: null },
    correctedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    correctedByEmail: { type: String, required: true },
    correctedAt: { type: Date, default: Date.now },
    reason: { type: String, default: '' }
  },
  { _id: false }
);

const studentReviewSchema = new mongoose.Schema({
  reviewAssignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'ReviewAssignment', required: true, index: true },
  examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
  academicSession: { type: String, default: '' },
  section: { type: String, default: '' },
  sheetId: { type: mongoose.Schema.Types.ObjectId, ref: 'AnswerSheet', required: true, index: true },
  studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true, index: true },
  originalFacultyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', required: true, index: true },
  reviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', required: true, index: true },
  questionReviews: [questionReviewItemSchema],
  originalTotalMarks: { type: Number, default: 0 },
  reviewerTotalMarks: { type: Number, default: null },
  finalTotalMarks: { type: Number, default: null },
  status: {
    type: String,
    enum: [
      'REVIEW_PENDING',
      'REVIEW_IN_PROGRESS',
      'REVIEW_SUBMITTED',
      'RETURNED_TO_ORIGINAL_FACULTY',
      'FINALIZED',
      'CANCELLED'
    ],
    default: 'REVIEW_PENDING',
    index: true
  },
  returnStatus: {
    type: String,
    enum: ['NOT_RETURNED', 'RETURNED_TO_ORIGINAL_FACULTY'],
    default: 'NOT_RETURNED',
    index: true
  },
  returnedToFacultyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', default: null, index: true },
  returnedAt: { type: Date, default: null },
  draftSavedAt: { type: Date, default: null },
  submittedAt: { type: Date, default: null },
  submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  correctionHistory: [correctionHistorySchema],
  reassignmentHistory: [
    {
      fromReviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', default: null },
      toReviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', required: true },
      reassignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
      reassignedAt: { type: Date, default: Date.now },
      reason: { type: String, default: '' }
    }
  ],
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

studentReviewSchema.index({ reviewAssignmentId: 1, sheetId: 1 }, { unique: true });
studentReviewSchema.index({ reviewAssignmentId: 1, studentId: 1 }, { unique: true });

const StudentReview = mongoose.model('StudentReview', studentReviewSchema);
module.exports = StudentReview;
