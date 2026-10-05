const BaseRepository = require('./BaseRepository');
const FacultyMapping = require('../models/entities/facultyMappingModel');

class FacultyMappingRepository extends BaseRepository {
  constructor() {
    super(FacultyMapping);
  }

  async findByExamContext(course, subject, semester, section, examType) {
    const filter = { course, subject, semester, section };
    if (examType) {
      if (/end/i.test(examType)) {
        filter.examType = { $regex: 'end', $options: 'i' };
      } else if (/mid|internal/i.test(examType)) {
        filter.examType = { $regex: 'mid|internal', $options: 'i' };
      } else {
        filter.examType = examType;
      }
    }
    return this.model.find(filter);
  }

  async findBySubjectAndSemester(course, subject, semester, examType) {
    const filter = { course, subject, semester };
    if (examType) {
      if (/end/i.test(examType)) {
        filter.examType = { $regex: 'end', $options: 'i' };
      } else if (/mid|internal/i.test(examType)) {
        filter.examType = { $regex: 'mid|internal', $options: 'i' };
      } else {
        filter.examType = examType;
      }
    }
    return this.model.find(filter);
  }
}

module.exports = new FacultyMappingRepository();
