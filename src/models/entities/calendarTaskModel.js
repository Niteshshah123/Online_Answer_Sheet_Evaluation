const mongoose = require('mongoose');

const calendarTaskSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  title: { type: String, required: true, trim: true },
  dateKey: { type: String, required: true, index: true }, // YYYY-MM-DD
  dueTime: { type: String, default: '17:00' }, // HH:MM
  dueAt: { type: Date, required: true },
  remindAt: { type: Date, default: null },
  reminderMinutesBefore: { type: Number, default: 1440 }, // 1 day before by default
  examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', default: null },
  source: { type: String, enum: ['MANUAL', 'EXCEL_IMPORT'], default: 'MANUAL' },
  isDeadline: { type: Boolean, default: true },
  done: { type: Boolean, default: false },
  reminderSent: { type: Boolean, default: false, index: true },
  inAppSent: { type: Boolean, default: false },
  reminderSentAt: { type: Date, default: null },
  emailSent: { type: Boolean, default: false },
  emailRetryCount: { type: Number, default: 0 },
  lastEmailError: { type: String, default: '' },
  nextEmailRetryAt: { type: Date, default: null },
  processingStartedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
});

const CalendarTask = mongoose.model('CalendarTask', calendarTaskSchema);
module.exports = CalendarTask;
