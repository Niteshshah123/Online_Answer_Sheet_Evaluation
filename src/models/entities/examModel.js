const mongoose = require('mongoose');

const deadlineExtensionSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['EVALUATION', 'REVIEW'], required: true },
    previousDeadline: { type: Date, default: null },
    newDeadline: { type: Date, required: true },
    extendedBy: { type: String, required: true },
    extendedAt: { type: Date, default: Date.now },
    reason: { type: String, default: '' }
  },
  { _id: false }
);

const examSchema = new mongoose.Schema({
  academicSession: { type: String, default: '' },
  course: { type: String, required: true },
  subject: { type: String, required: true },
  semester: { type: String, required: true },
  section: { type: String, required: true },
  examType: { type: String, required: true },
  questionWeightage: [{ type: Number }],
  convertedScale: { type: Number, default: 30 },
  questionPaperUrl: { type: String, default: '' },
  answerKeyUrl: { type: String, default: '' },
  courseInChargeFacultyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', default: null },
  handedOverFacultyIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Faculty' }],
  evaluationDeadline: { type: Date, default: null },
  deadlineDateKey: { type: String, default: '' },
  reviewDeadline: { type: Date, default: null },
  deadlineExtensionHistory: [deadlineExtensionSchema],
  evaluationStatus: {
    type: String,
    enum: ['EVALUATION_IN_PROGRESS', 'EVALUATION_SUBMITTED', 'SUBMITTED_TO_ADMIN', 'PUBLISHED'],
    default: 'EVALUATION_IN_PROGRESS'
  },
  finalSubmittedToAdmin: { type: Boolean, default: false },
  isPublished: { type: Boolean, default: false },
  status: { type: String, default: 'ACTIVE' },
  createdAt: { type: Date, default: Date.now }
});

examSchema.index({ course: 1, subject: 1, semester: 1, section: 1, examType: 1 }, { unique: true });

const Exam = mongoose.model('Exam', examSchema);
module.exports = Exam;


