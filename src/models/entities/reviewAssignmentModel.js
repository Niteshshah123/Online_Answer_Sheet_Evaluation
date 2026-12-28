const mongoose = require('mongoose');

const reassignmentHistorySchema = new mongoose.Schema(
  {
    fromReviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', default: null },
    toReviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', required: true },
    reassignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    reassignedByEmail: { type: String, required: true },
    reassignedAt: { type: Date, default: Date.now },
    reassignedPendingCount: { type: Number, default: 0 },
    reason: { type: String, default: '' }
  },
  { _id: false }
);

const deadlineExtensionSchema = new mongoose.Schema(
  {
    previousDeadline: { type: Date, default: null },
    newDeadline: { type: Date, required: true },
    extendedBy: { type: String, required: true },
    extendedAt: { type: Date, default: Date.now },
    reason: { type: String, default: '' }
  },
  { _id: false }
);

const reviewAssignmentSchema = new mongoose.Schema({
  examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
  academicSession: { type: String, default: '' },
  course: { type: String, required: true },
  subject: { type: String, required: true },
  semester: { type: String, required: true },
  section: { type: String, required: true },
  examType: { type: String, required: true },
  originalFacultyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', required: true, index: true },
  reviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', required: true, index: true },
  reviewPercentage: { type: Number, default: 20, immutable: true },
  eligibleStudentCount: { type: Number, default: 0, min: 0 },
  selectedStudentCount: { type: Number, default: 0, min: 0 },
  selectedStudentIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Student' }],
  selectedSheetIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'AnswerSheet' }],
  reviewDeadline: { type: Date, default: null },
  deadlineExtensionHistory: [deadlineExtensionSchema],
  status: {
    type: String,
    enum: [
      'EVALUATION_IN_PROGRESS',
      'EVALUATION_SUBMITTED',
      'REVIEW_PENDING',
      'REVIEW_IN_PROGRESS',
      'REVIEW_SUBMITTED',
      'RETURNED_TO_ORIGINAL_FACULTY',
      'FINALIZED',
      'SUBMITTED_TO_ADMIN',
      'PUBLISHED',
      'CANCELLED'
    ],
    default: 'EVALUATION_IN_PROGRESS',
    index: true
  },
  selectedAt: { type: Date, default: null },
  submittedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  returnedAt: { type: Date, default: null },
  finalizedAt: { type: Date, default: null },
  submittedToAdminAt: { type: Date, default: null },
  reassignmentHistory: [reassignmentHistorySchema],
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

reviewAssignmentSchema.index({ examId: 1, originalFacultyId: 1 }, { unique: true });

const ReviewAssignment = mongoose.model('ReviewAssignment', reviewAssignmentSchema);
module.exports = ReviewAssignment;
