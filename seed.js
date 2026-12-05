require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const User = require('./src/models/entities/userModel');
const Faculty = require('./src/models/entities/facultyModel');
const Student = require('./src/models/entities/studentModel');
const Exam = require('./src/models/entities/examModel');
const FacultyMapping = require('./src/models/entities/facultyMappingModel');
const AnswerSheet = require('./src/models/entities/answerSheetModel');
const QuestionAllocation = require('./src/models/entities/questionAllocationModel');
const QuestionEvaluation = require('./src/models/entities/questionEvaluationModel');
const AuditLog = require('./src/models/entities/auditLogModel');

async function seed() {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/online_valuation';
  console.log('Connecting to MongoDB...');

  await mongoose.connect(mongoUri);
  console.log('Connected to MongoDB. Clearing existing collections...');

  await Promise.all([
    User.deleteMany({}),
    Faculty.deleteMany({}),
    Student.deleteMany({}),
    Exam.deleteMany({}),
    FacultyMapping.deleteMany({}),
    AnswerSheet.deleteMany({}),
    QuestionAllocation.deleteMany({}),
    QuestionEvaluation.deleteMany({}),
    AuditLog.deleteMany({})
  ]);

  const adminEmail = 'admin@gmail.com';
  const adminPass = 'admin123';
  await User.create({
    role: 'ADMIN',
    email: adminEmail,
    password: await bcrypt.hash(adminPass, 10),
    name: 'System Administrator'
  });

  console.log('Database seeded successfully with the admin user only.');
  console.log(`ADMIN | ${adminEmail} | ${adminPass}`);

  await mongoose.disconnect();
}

seed().catch(async (err) => {
  console.error('Error seeding database:', err);
  await mongoose.disconnect();
  process.exitCode = 1;
});
