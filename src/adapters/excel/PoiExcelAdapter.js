const xlsx = require('xlsx');
const ExcelAdapter = require('./ExcelAdapter');
const { parseExcelDeadline } = require('../../utils/deadlineDate');

class PoiExcelAdapter extends ExcelAdapter {
  async read(fileBuffer) {
    let buffer = fileBuffer;
    if (
      Buffer.isBuffer(buffer) &&
      buffer.length >= 3 &&
      buffer[0] === 0xef &&
      buffer[1] === 0xbb &&
      buffer[2] === 0xbf
    ) {
      buffer = buffer.subarray(3);
    }
    const workbook = xlsx.read(buffer, { type: 'buffer', codepage: 65001, raw: true });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const rows = xlsx.utils.sheet_to_json(sheet, { defval: '' });

    const hasReviewerColumns = rows.some((row) =>
      Object.keys(row).some((k) => /^(reviewer[\s_]?name|reviewer[\s_]?email)$/i.test(String(k).trim()))
    );

    return rows.map((row) => {
      const rawDeadline =
        row.deadline ??
        row.Deadline ??
        row.dueDate ??
        row.DueDate ??
        row.evaluationDeadline ??
        row.EvaluationDeadline ??
        row['Evaluation Deadline'] ??
        row['Due Date'] ??
        '';
      const parsedDeadline = parseExcelDeadline(rawDeadline);

      return {
        registrationNumber: String(row.registrationNumber || row.RegistrationNumber || row.regNo || row.RegNo || row['Register Number'] || row['Roll Number'] || '').trim(),
        studentName: String(row.studentName || row.StudentName || row['Student Name'] || '').trim(),
        studentEmail: String(row.studentEmail || row.StudentEmail || row['Student Email'] || row.email || row.Email || '').trim(),
        academicSession: String(row.academicSession || row.AcademicSession || row['Academic Session'] || row.session || row.Session || '').trim(),
        course: String(row.course || row.Course || row['Course Code'] || '').trim(),
        subject: String(row.subject || row.Subject || '').trim(),
        semester: String(row.semester || row.Semester || row.sem || row.Sem || '').trim(),
        section: String(row.section || row.Section || row.sec || row.Sec || '').trim(),
        examType: String(row.examType || row.ExamType || row['Exam Type'] || '').trim(),
        questionPaperPdfLink: String(row.questionPaperPdfLink || row.QuestionPaperPdfLink || row.questionPaperUrl || row.QuestionPaperUrl || row['Question Paper PDF'] || row['Question Paper'] || '').trim(),
        answerSheetPdfLink: String(row.answerSheetPdfLink || row.AnswerSheetPdfLink || row.answerSheetUrl || row.AnswerSheetUrl || row['Answer Sheet PDF'] || row['Answer Sheet'] || '').trim(),
        answerKeyPdfLink: String(row.answerKeyPdfLink || row.AnswerKeyPdfLink || row.answerKeyUrl || row.AnswerKeyUrl || row['Answer Key PDF'] || row['Answer Key'] || '').trim(),
        questionMarks: String(row.questionMarks || row.QuestionMarks || row['Question Weightages'] || row['Question Marks'] || '').trim(),
        facultyName: String(row.facultyName || row.FacultyName || row['Faculty Name'] || '').trim(),
        facultyEmail: String(row.facultyEmail || row.FacultyEmail || row['Faculty Email'] || '').trim(),
        reviewerName: String(row.reviewerName || row.ReviewerName || row['Reviewer Name'] || row.reviewer_name || '').trim(),
        reviewerEmail: String(row.reviewerEmail || row.ReviewerEmail || row['Reviewer Email'] || row.reviewer_email || '').trim(),
        deadline: parsedDeadline.formatted,
        hasReviewerColumns
      };
    });
  }
}

module.exports = PoiExcelAdapter;
