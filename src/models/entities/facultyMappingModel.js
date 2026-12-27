const mongoose = require('mongoose');

const facultyMappingSchema = new mongoose.Schema({
  academicSession: { type: String, default: '' },
  course: { type: String, required: true },
  subject: { type: String, required: true },
  semester: { type: String, required: true },
  section: { type: String, required: true },
  examType: { type: String, required: true },
  facultyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', required: true },
  reviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Faculty', default: null },
  examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', default: null }
});

const FacultyMapping = mongoose.model('FacultyMapping', facultyMappingSchema);
module.exports = FacultyMapping;
