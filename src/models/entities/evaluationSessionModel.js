const mongoose = require('mongoose');

const interruptionEventSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      required: true,
      enum: [
        'DISCONNECTED',
        'RECONNECTED',
        'HEARTBEAT_GAP',
        'CRASH_RECOVERY',
        'UNAUTHORIZED_EXIT_ATTEMPT',
        'SEB_VALIDATION_FAILURE'
      ]
    },
    timestamp: { type: Date, default: Date.now },
    durationGapSeconds: { type: Number, default: 0 },
    details: { type: String, default: '' }
  },
  { _id: false }
);

const focusLossEventSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      required: true,
      enum: ['WINDOW_BLUR', 'TAB_HIDDEN', 'WINDOW_FOCUS', 'TAB_VISIBLE']
    },
    timestamp: { type: Date, default: Date.now },
    details: { type: String, default: '' }
  },
  { _id: false }
);

const evaluationSessionSchema = new mongoose.Schema({
  facultyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', required: true },
  sheetId: { type: mongoose.Schema.Types.ObjectId, ref: 'AnswerSheet', required: true },
  examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', required: true },
  status: {
    type: String,
    default: 'ACTIVE',
    enum: ['ACTIVE', 'DRAFT_SAVED', 'COMPLETED', 'INTERRUPTED', 'EXPIRED']
  },
  startedAt: { type: Date, required: true, default: Date.now },
  lastHeartbeatAt: { type: Date, required: true, default: Date.now },
  endedAt: { type: Date, default: null },
  submissionTime: { type: Date, default: null },
  totalActiveSeconds: { type: Number, default: 0 },
  totalDurationSeconds: { type: Number, default: 0 },
  sebVerified: { type: Boolean, default: false },
  verificationMethod: {
    type: String,
    default: 'JS_API_CK',
    enum: ['HEADER_CK', 'HEADER_BEK', 'JS_API_CK', 'JS_API_BEK', 'DEV_BYPASS']
  },
  sebVersion: { type: String, default: '' },
  clientIp: { type: String, default: '' },
  userAgent: { type: String, default: '' },
  interruptionEvents: { type: [interruptionEventSchema], default: [] },
  focusLossEvents: { type: [focusLossEventSchema], default: [] },
  interruptionCount: { type: Number, default: 0 },
  focusLossCount: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});

evaluationSessionSchema.index({ facultyId: 1, sheetId: 1, startedAt: -1 });
evaluationSessionSchema.index({ examId: 1, status: 1 });
evaluationSessionSchema.index({ status: 1, lastHeartbeatAt: 1 });

const EvaluationSession = mongoose.model('EvaluationSession', evaluationSessionSchema);
module.exports = EvaluationSession;
