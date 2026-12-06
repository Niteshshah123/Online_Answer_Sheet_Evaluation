const BaseRepository = require('./BaseRepository');
const EvaluationSession = require('../models/entities/evaluationSessionModel');

class EvaluationSessionRepository extends BaseRepository {
  constructor() {
    super(EvaluationSession);
  }

  async findLatestActiveSession(facultyId, sheetId) {
    return this.model
      .findOne({
        facultyId,
        sheetId,
        status: { $in: ['ACTIVE', 'INTERRUPTED'] }
      })
      .sort({ startedAt: -1 });
  }

  async findAllPopulated(filter = {}, limit = 250) {
    return this.model
      .find(filter)
      .populate('facultyId', 'name email')
      .populate('examId', 'course subject semester section examType')
      .populate({
        path: 'sheetId',
        select: 'studentId examId pdfUrl',
        populate: { path: 'studentId', select: 'name registrationNumber' }
      })
      .sort({ startedAt: -1 })
      .limit(limit)
      .lean();
  }
}

module.exports = new EvaluationSessionRepository();
