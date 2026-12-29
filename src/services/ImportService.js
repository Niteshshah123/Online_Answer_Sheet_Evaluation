const bcrypt = require('bcryptjs');
const AppError = require('../exceptions/AppError');
const PoiExcelAdapter = require('../adapters/excel/PoiExcelAdapter');
const StudentRepository = require('../repositories/StudentRepository');
const ExamRepository = require('../repositories/ExamRepository');
const FacultyMappingRepository = require('../repositories/FacultyMappingRepository');
const FacultyRepository = require('../repositories/FacultyRepository');
const User = require('../models/entities/userModel');
const AnswerSheetRepository = require('../repositories/AnswerSheetRepository');
const QuestionAllocationRepository = require('../repositories/QuestionAllocationRepository');
const QuestionEvaluationRepository = require('../repositories/QuestionEvaluationRepository');
const EqualDistributionStrategy = require('../strategies/distribution/EqualDistributionStrategy');
const dashboardObserver = require('../observers/DashboardObserver');
const auditObserver = require('../observers/AuditObserver');
const calendarService = require('./CalendarService');
const { parseExcelDeadline } = require('../utils/deadlineDate');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizeName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

function splitList(val) {
  return String(val || '')
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

class ImportService {
  constructor() {
    this.excelAdapter = new PoiExcelAdapter();
    this.equalStrategy = new EqualDistributionStrategy();
  }

  validateRowStructureAndConsistency(rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new AppError('No data rows provided for import', 400);
    }

    const anyReviewerEnabled = rows.some((r) => {
      if (r && 'hasReviewerColumns' in r) {
        return (
          Boolean(r.hasReviewerColumns) ||
          Boolean(String(r.reviewerName || '').trim()) ||
          Boolean(String(r.reviewerEmail || '').trim())
        );
      }
      return (
        'reviewerName' in (r || {}) ||
        'reviewerEmail' in (r || {}) ||
        Boolean(String(r?.reviewerName || '').trim()) ||
        Boolean(String(r?.reviewerEmail || '').trim())
      );
    });

    const seenStudentExams = new Set();
    const groupReviewerMap = new Map();
    const emailNameMap = new Map();

    rows.forEach((row, idx) => {
      const rowNum = idx + 2;
      const regNo = String(row.registrationNumber || '').trim();
      const studentName = String(row.studentName || '').trim();
      const course = String(row.course || '').trim();
      const subject = String(row.subject || '').trim();
      const semester = String(row.semester || '').trim();
      const section = String(row.section || '').trim();
      const examType = String(row.examType || '').trim();
      const rowLabel = regNo || studentName || `Row ${rowNum}`;

      if (!regNo || !course || !subject || !semester || !section || !examType) {
        throw new AppError(
          `Row ${rowNum} (${rowLabel}): Missing required student or exam fields (registrationNumber, course, subject, semester, section, examType).`,
          400
        );
      }

      const studentExamKey = `${regNo.toUpperCase()}|${course}|${subject}|${semester}|${section}|${examType}`;
      if (seenStudentExams.has(studentExamKey)) {
        throw new AppError(
          `Duplicate student row for ${regNo} in ${course} / ${subject} (${semester} ${section} ${examType}).`,
          400
        );
      }
      seenStudentExams.add(studentExamKey);

      const rawFacEmails = splitList(row.facultyEmail).map(normalizeEmail);
      const rawFacNames = splitList(row.facultyName).map(normalizeName);

      for (let i = 0; i < rawFacEmails.length; i += 1) {
        const facEmail = rawFacEmails[i];
        const facName = rawFacNames[i] || rawFacNames[0] || '';
        if (!EMAIL_REGEX.test(facEmail)) {
          throw new AppError(`Row ${rowNum} (${rowLabel}): Invalid facultyEmail "${facEmail}".`, 400);
        }
        if (facName) {
          const prevFacName = emailNameMap.get(facEmail);
          if (prevFacName && prevFacName.toLowerCase() !== facName.toLowerCase()) {
            throw new AppError(
              `Inconsistent name for ${facEmail} in Excel: "${prevFacName}" vs "${facName}".`,
              400
            );
          }
          emailNameMap.set(facEmail, facName);
        }
      }

      const revName = normalizeName(row.reviewerName);
      const revEmail = normalizeEmail(row.reviewerEmail);

      if (anyReviewerEnabled || revName || revEmail) {
        if (!revName) {
          throw new AppError(`Row ${rowNum} (${rowLabel}): reviewerName is required.`, 400);
        }
        if (!revEmail) {
          throw new AppError(`Row ${rowNum} (${rowLabel}): reviewerEmail is required.`, 400);
        }
        if (!EMAIL_REGEX.test(revEmail)) {
          throw new AppError(`Row ${rowNum} (${rowLabel}): Invalid reviewerEmail "${row.reviewerEmail}".`, 400);
        }

        const prevRevName = emailNameMap.get(revEmail);
        if (prevRevName && prevRevName.toLowerCase() !== revName.toLowerCase()) {
          throw new AppError(
            `Inconsistent name for ${revEmail} in Excel: "${prevRevName}" vs "${revName}".`,
            400
          );
        }
        emailNameMap.set(revEmail, revName);

        const academicSession = String(row.academicSession || '').trim();
        const groupKey = `${academicSession}|${course}|${subject}|${semester}|${section}|${examType}|${[...rawFacEmails].sort().join(',')}`;
        const existingGroupRev = groupReviewerMap.get(groupKey);
        if (!existingGroupRev) {
          groupReviewerMap.set(groupKey, { reviewerEmail: revEmail, reviewerName: revName });
        } else if (
          existingGroupRev.reviewerEmail !== revEmail ||
          existingGroupRev.reviewerName.toLowerCase() !== revName.toLowerCase()
        ) {
          throw new AppError(
            `Inconsistent reviewer details in ${course} / ${subject} (${semester} ${section} ${examType}): "${existingGroupRev.reviewerName} <${existingGroupRev.reviewerEmail}>" vs "${revName} <${revEmail}>".`,
            400
          );
        }
      }
    });

    return { emailNameMap, anyReviewerEnabled };
  }

  async validateAgainstDatabase(rows, emailNameMap) {
    // 1. Check existing User / Faculty accounts for name conflicts or role conflicts
    for (const [email, excelName] of emailNameMap.entries()) {
      const existingUser = await User.findOne({ email });
      if (existingUser) {
        if (existingUser.role && existingUser.role !== 'FACULTY') {
          throw new AppError(
            `Email ${email} already belongs to a ${existingUser.role} account and cannot be used as faculty/reviewer.`,
            400
          );
        }
        const dbName = normalizeName(existingUser.name);
        if (dbName && excelName && dbName.toLowerCase() !== excelName.toLowerCase()) {
          throw new AppError(
            `Name conflict for existing account ${email}: system has "${dbName}", Excel has "${excelName}". Please verify with admin.`,
            400
          );
        }
      }

      const existingFaculty = await FacultyRepository.findOne({ email });
      if (existingFaculty) {
        const dbFacName = normalizeName(existingFaculty.name);
        if (dbFacName && excelName && dbFacName.toLowerCase() !== excelName.toLowerCase()) {
          throw new AppError(
            `Name conflict for existing faculty ${email}: system has "${dbFacName}", Excel has "${excelName}". Please verify with admin.`,
            400
          );
        }
      }
    }
  }

  async parseExcel(fileBuffer) {
    if (!fileBuffer) {
      throw new AppError('No file provided', 400);
    }
    const rows = await this.excelAdapter.read(fileBuffer);
    if (!rows || rows.length === 0) {
      throw new AppError('Excel file is empty or contains no readable data', 400);
    }
    this.validateRowStructureAndConsistency(rows);
    return rows;
  }

  async importRows(rows) {
    const { emailNameMap } = this.validateRowStructureAndConsistency(rows);
    await this.validateAgainstDatabase(rows, emailNameMap);

    const touchedExams = new Map();

    for (const row of rows) {
      const student = await this.ensureStudent(row);
      const exam = await this.ensureExam(row);
      if (exam && exam._id) {
        touchedExams.set(String(exam._id), exam);
      }
      const reviewer = await this.ensureReviewerAccount(row);
      const faculty = await this.ensureFacultyForRow(row, exam, reviewer);
      if (faculty && !exam.courseInChargeFacultyId) {
        exam.courseInChargeFacultyId = faculty._id;
        await exam.save();
      }
      const sheetPdf = (row.answerSheetPdfLink || '').replace(/^\/+/, '');
      const keyPdf = (row.answerKeyPdfLink || '').replace(/^\/+/, '');
      const paperPdf = (row.questionPaperPdfLink || '').replace(/^\/+/, '');
      const parsedDeadline = parseExcelDeadline(row.deadline || '');

      await this.ensureAnswerSheet(student._id, exam._id, sheetPdf, parsedDeadline);
      await this.ensureAnswerKey(exam, keyPdf);
      if (paperPdf && !exam.questionPaperUrl) {
        exam.questionPaperUrl = paperPdf;
        await exam.save();
      }
    }

    const touchedExamList = Array.from(touchedExams.values());
    const touchedContexts = new Set(
      touchedExamList.map((e) => `${e.course}|${e.subject}|${String(e.semester)}`)
    );
    const allExams = await ExamRepository.findAll();
    const siblingExams = (allExams || []).filter((e) =>
      touchedContexts.has(`${e.course}|${e.subject}|${String(e.semester)}`)
    );
    const examsToSyncMap = new Map();
    for (const e of [...touchedExamList, ...siblingExams]) {
      if (e && e._id) examsToSyncMap.set(String(e._id), e);
    }
    const examsToSync = Array.from(examsToSyncMap.values());

    for (const exam of examsToSync) {
      await this.ensureAllocationsForExam(exam);
      await this.ensureEvaluationsForExam(exam);
      await this.ensureReviewAssignmentsForExam(exam);
    }

    try {
      await calendarService.syncImportedExamDeadlines(examsToSync);
    } catch (err) {
      console.warn('[ImportService] Non-blocking deadline reminder sync error:', err.message);
    }

    await dashboardObserver.onImportCompleted();
    await auditObserver.onEvent('IMPORT', 'ADMIN', 'Excel import completed');

    return { success: true, message: `Import completed successfully (${rows.length} records processed)` };
  }

  async importFromExcel(fileBuffer) {
    const rows = await this.parseExcel(fileBuffer);
    return this.importRows(rows);
  }

  async ensureFacultyAccount(facultyName, facultyEmail) {
    const cleanName = normalizeName(facultyName);
    const cleanEmail = normalizeEmail(facultyEmail);
    if (!cleanName || !cleanEmail) return null;

    let user = await User.findOne({ email: cleanEmail });
    if (!user) {
      const pass = 'faculty123';
      const hashedPassword = await bcrypt.hash(pass, 10);
      user = await User.create({
        role: 'FACULTY',
        email: cleanEmail,
        password: hashedPassword,
        name: cleanName
      });
    }

    let faculty = await FacultyRepository.findOne({ email: cleanEmail });
    if (!faculty) {
      faculty = await FacultyRepository.create({
        userId: user._id,
        name: cleanName,
        email: cleanEmail
      });
    }

    return faculty;
  }

  async ensureReviewerAccount(row) {
    const revName = normalizeName(row.reviewerName);
    const revEmail = normalizeEmail(row.reviewerEmail);
    if (!revName || !revEmail) return null;
    return this.ensureFacultyAccount(revName, revEmail);
  }

  async ensureStudent(row) {
    const regNo = String(row.registrationNumber || '').trim();
    const email = `${regNo.toLowerCase()}@ch.students.amrita.edu`;
    let student = await StudentRepository.findByRegistrationNumber(regNo);

    if (!student) {
      student = await StudentRepository.create({
        registrationNumber: regNo,
        name: row.studentName || `Student ${regNo}`,
        email: email
      });
    } else {
      if (row.studentName) student.name = row.studentName;
      student.email = email;
      await student.save();
    }

    let user = null;
    if (student.userId) {
      user = await User.findById(student.userId);
    }
    if (!user) {
      user = await User.findOne({ email });
    }

    if (!user) {
      const pass = 'std123';
      const hashedPassword = await bcrypt.hash(pass, 10);
      user = await User.create({
        role: 'STUDENT',
        email: email,
        password: hashedPassword,
        name: row.studentName || student.name
      });
    } else {
      user.email = email;
      if (row.studentName) user.name = row.studentName;
      user.role = 'STUDENT';
      await user.save();
    }

    student.email = email;
    student.userId = user._id;
    await student.save();

    return student;
  }

  async ensureExam(row) {
    let exam = await ExamRepository.findByContext(
      row.course,
      row.subject,
      row.semester,
      row.section,
      row.examType
    );

    const paperPdf = (row.questionPaperPdfLink || row.questionPaperUrl || '').replace(/^\/+/, '');
    const keyPdf = (row.answerKeyPdfLink || row.answerKeyUrl || '').replace(/^\/+/, '');
    const parsedDeadline = parseExcelDeadline(row.deadline || '');

    if (!exam) {
      let rawMarks = [];
      if (Array.isArray(row.questionWeightage) && row.questionWeightage.length > 0) {
        rawMarks = row.questionWeightage;
      } else if (row.questionMarks) {
        rawMarks = String(row.questionMarks)
          .split(',')
          .map((item) => Number(item.trim()))
          .filter((value) => !Number.isNaN(value) && value > 0);
      }

      const examTypeLower = String(row.examType || '').toLowerCase();
      const defaultConvertedScale = (examTypeLower.includes('mid') || examTypeLower.includes('internal')) ? 20 : 30;

      const session = String(row.academicSession || '').trim();
      exam = await ExamRepository.create({
        academicSession: session,
        course: row.course,
        subject: row.subject,
        semester: row.semester,
        section: row.section,
        examType: row.examType,
        questionWeightage: rawMarks.length ? rawMarks : [10, 10, 10, 10, 10],
        convertedScale: row.convertedScale || defaultConvertedScale,
        questionPaperUrl: paperPdf,
        answerKeyUrl: keyPdf,
        evaluationDeadline: parsedDeadline.deadline,
        deadlineDateKey: parsedDeadline.dateKey
      });
    } else {
      let dirty = false;
      if (row.academicSession && !exam.academicSession) {
        exam.academicSession = String(row.academicSession).trim();
        dirty = true;
      }
      if (keyPdf && !exam.answerKeyUrl) {
        exam.answerKeyUrl = keyPdf;
        dirty = true;
      }
      if (paperPdf && !exam.questionPaperUrl) {
        exam.questionPaperUrl = paperPdf;
        dirty = true;
      }
      if (
        parsedDeadline.deadline &&
        (!exam.evaluationDeadline || new Date(exam.evaluationDeadline).getTime() !== parsedDeadline.deadline.getTime())
      ) {
        exam.evaluationDeadline = parsedDeadline.deadline;
        exam.deadlineDateKey = parsedDeadline.dateKey;
        dirty = true;
      }
      if (dirty) {
        await exam.save();
      }
    }

    return exam;
  }

  async ensureFacultyForRow(row, exam, reviewer = null) {
    const rawNames = splitList(row.facultyName);
    const rawEmails = splitList(row.facultyEmail).map(normalizeEmail);

    if (rawEmails.length === 0) {
      return null;
    }

    let firstFaculty = null;

    for (let i = 0; i < rawEmails.length; i += 1) {
      const facultyEmail = rawEmails[i];
      const facultyName = rawNames[i] || rawNames[0] || facultyEmail.split('@')[0];
      if (!facultyName || !facultyEmail) continue;

      const faculty = await this.ensureFacultyAccount(facultyName, facultyEmail);
      if (!faculty) continue;

      const existingMapping = await FacultyMappingRepository.findOne({
        course: exam.course,
        subject: exam.subject,
        semester: exam.semester,
        section: exam.section,
        examType: exam.examType,
        facultyId: faculty._id
      });

      if (!existingMapping) {
        await FacultyMappingRepository.create({
          academicSession: exam.academicSession || String(row.academicSession || '').trim(),
          course: exam.course,
          subject: exam.subject,
          semester: exam.semester,
          section: exam.section,
          examType: exam.examType,
          facultyId: faculty._id,
          reviewerId: reviewer ? reviewer._id : null,
          examId: exam._id
        });
      } else {
        let dirty = false;
        if (reviewer && (!existingMapping.reviewerId || String(existingMapping.reviewerId) !== String(reviewer._id))) {
          existingMapping.reviewerId = reviewer._id;
          dirty = true;
        }
        if (!existingMapping.examId && exam._id) {
          existingMapping.examId = exam._id;
          dirty = true;
        }
        if (dirty && typeof existingMapping.save === 'function') {
          await existingMapping.save();
        }
      }

      if (!firstFaculty) {
        firstFaculty = faculty;
      }
    }

    return firstFaculty;
  }

  async ensureAnswerSheet(studentId, examId, pdfUrl, parsedDeadline = { dateKey: '', deadline: null }) {
    const cleanUrl = (pdfUrl || '').replace(/^\/+/, '');
    const existing = await AnswerSheetRepository.findByStudentAndExam(studentId, examId);
    if (!existing) {
      await AnswerSheetRepository.create({
        studentId,
        examId,
        pdfUrl: cleanUrl,
        deadline: parsedDeadline?.deadline || null,
        deadlineDateKey: parsedDeadline?.dateKey || ''
      });
    } else {
      let dirty = false;
      if (cleanUrl && existing.pdfUrl !== cleanUrl) {
        existing.pdfUrl = cleanUrl;
        dirty = true;
      }
      if (
        parsedDeadline?.deadline &&
        (!existing.deadline || new Date(existing.deadline).getTime() !== parsedDeadline.deadline.getTime())
      ) {
        existing.deadline = parsedDeadline.deadline;
        existing.deadlineDateKey = parsedDeadline.dateKey;
        dirty = true;
      }
      if (dirty) {
        await existing.save();
      }
    }
  }

  async ensureAnswerKey(exam, pdfUrl) {
    const cleanUrl = (pdfUrl || '').replace(/^\/+/, '');
    if (exam && cleanUrl && !exam.answerKeyUrl) {
      exam.answerKeyUrl = cleanUrl;
      await exam.save();
    }
  }

  async ensureAllocationsForExam(exam, forceResync = false) {
    const existingAllocations = await QuestionAllocationRepository.findByExam(exam._id);
    if (exam.finalSubmittedToAdmin && existingAllocations.length > 0) {
      return;
    }

    // Fetch all faculty teaching this course + subject + semester + examType across all sections
    let mappings = await FacultyMappingRepository.findBySubjectAndSemester(
      exam.course,
      exam.subject,
      exam.semester,
      exam.examType
    );

    if (!mappings || mappings.length === 0) {
      mappings = await FacultyMappingRepository.findByExamContext(
        exam.course,
        exam.subject,
        exam.semester,
        exam.section,
        exam.examType
      );
    }

    const scopedMappings = (mappings || []).filter((mapping) => {
      if (!mapping || !mapping.facultyId) return false;
      if (mapping.course !== undefined && String(mapping.course) !== String(exam.course)) return false;
      if (mapping.subject !== undefined && String(mapping.subject) !== String(exam.subject)) return false;
      if (mapping.semester !== undefined && String(mapping.semester) !== String(exam.semester)) return false;
      return true;
    });

    if (scopedMappings.length === 0) {
      return;
    }

    // Deduplicate and sort faculty IDs across all sections for deterministic splitting
    const cohortFacultyIds = Array.from(new Set(scopedMappings.map((mapping) => mapping.facultyId.toString())))
      .filter(Boolean)
      .sort();

    const currentAllocatedFacultyIds = Array.from(new Set(existingAllocations.map((a) => a.facultyId.toString())))
      .filter(Boolean)
      .sort();

    const isSameFacultyList =
      !forceResync &&
      existingAllocations.length > 0 &&
      currentAllocatedFacultyIds.length === cohortFacultyIds.length &&
      currentAllocatedFacultyIds.every((id, idx) => id === cohortFacultyIds[idx]);

    if (isSameFacultyList) {
      return;
    }

    // Remove old allocations when rebalancing across the new faculty list
    if (existingAllocations.length > 0) {
      for (const oldAlloc of existingAllocations) {
        await QuestionAllocationRepository.deleteById(oldAlloc._id);
      }
    }

    const allocations = this.equalStrategy.distribute(exam.questionWeightage, cohortFacultyIds);

    for (const allocation of allocations) {
      await QuestionAllocationRepository.create({
        examId: exam._id,
        facultyId: allocation.facultyId,
        fromQuestion: allocation.fromQuestion,
        toQuestion: allocation.toQuestion,
        allocationType: 'EQUAL'
      });
    }
  }

  async ensureEvaluationsForExam(exam) {
    const answerSheets = await AnswerSheetRepository.findAll({ examId: exam._id });
    const rawAllocations = await QuestionAllocationRepository.findByExam(exam._id);
    const allocations = (rawAllocations || []).filter(
      (a) => a.examId === undefined || String(a.examId) === String(exam._id)
    );
    const totalQuestions = exam.questionWeightage?.length || 10;

    for (const sheet of answerSheets) {
      for (let q = 1; q <= totalQuestions; q += 1) {
        const assignedFaculty = allocations.find((allocation) => q >= allocation.fromQuestion && q <= allocation.toQuestion);
        if (!assignedFaculty) {
          continue;
        }

        const existing = await QuestionEvaluationRepository.findOne({ sheetId: sheet._id, questionNumber: q });
        if (!existing) {
          await QuestionEvaluationRepository.create({
            sheetId: sheet._id,
            questionNumber: q,
            marksObtained: null,
            review: null,
            status: 'PENDING',
            facultyId: assignedFaculty.facultyId
          });
        } else {
          // Re-sync faculty assignment if exam is not final submitted to admin yet
          const targetFacultyIdStr = assignedFaculty.facultyId.toString();

          if (!exam.finalSubmittedToAdmin && existing.facultyId?.toString() !== targetFacultyIdStr) {
            existing.facultyId = assignedFaculty.facultyId;
            existing.updatedAt = new Date();
            await existing.save();
          }
        }
      }
    }
  }

  async ensureReviewAssignmentsForExam(exam) {
    if (!exam || !exam._id) return;
    const ReviewAssignment = require('../models/entities/reviewAssignmentModel');

    const mappings = await FacultyMappingRepository.findByExamContext(
      exam.course,
      exam.subject,
      exam.semester,
      exam.section,
      exam.examType
    );

    const answerSheets = await AnswerSheetRepository.findAll({ examId: exam._id });
    const eligibleCount = (answerSheets || []).length;

    for (const mapping of mappings || []) {
      if (!mapping || !mapping.facultyId || !mapping.reviewerId) continue;

      const existing = await ReviewAssignment.findOne({
        examId: exam._id,
        originalFacultyId: mapping.facultyId
      });

      if (!existing) {
        try {
          await ReviewAssignment.create({
            examId: exam._id,
            academicSession: exam.academicSession || mapping.academicSession || '',
            course: exam.course,
            subject: exam.subject,
            semester: String(exam.semester),
            section: exam.section,
            examType: exam.examType,
            originalFacultyId: mapping.facultyId,
            reviewerId: mapping.reviewerId,
            reviewPercentage: 20,
            eligibleStudentCount: eligibleCount,
            selectedStudentCount: 0,
            selectedStudentIds: [],
            selectedSheetIds: [],
            reviewDeadline: exam.reviewDeadline || null,
            status: 'EVALUATION_IN_PROGRESS'
          });
        } catch (err) {
          if (!(err && (err.code === 11000 || String(err.message || '').includes('E11000')))) {
            throw err;
          }
        }
      } else if (existing.status === 'EVALUATION_IN_PROGRESS' && !existing.selectedAt) {
        existing.eligibleStudentCount = eligibleCount;
        if (!existing.reviewerId) existing.reviewerId = mapping.reviewerId;
        existing.updatedAt = new Date();
        if (typeof existing.save === 'function') await existing.save();
      }
    }
  }

  async resyncAllAllocations() {
    const exams = await ExamRepository.findAll();
    for (const exam of exams) {
      await this.ensureAllocationsForExam(exam, true);
      await this.ensureEvaluationsForExam(exam);
    }
    await dashboardObserver.onImportCompleted();
    await auditObserver.onEvent('RESYNC', 'ADMIN', 'Re-synchronized question allocations and evaluations across all exams');
    return { success: true, message: `Allocations and pending evaluations successfully synchronized across ${exams.length} exams.` };
  }
}

module.exports = new ImportService();
