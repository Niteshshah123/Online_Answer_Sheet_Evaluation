const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const AppError = require('../exceptions/AppError');
const User = require('../models/entities/userModel');
const StudentRepository = require('../repositories/StudentRepository');
const AuditLogRepository = require('../repositories/AuditLogRepository');
const EmailService = require('./EmailService');

const VALID_ROLES = new Set(['ADMIN', 'FACULTY', 'STUDENT']);
const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const MIN_PASSWORD_LENGTH = 6;

function normalizeRole(role) {
  const upper = String(role || '').trim().toUpperCase();
  if (!VALID_ROLES.has(upper)) {
    throw new AppError('Invalid portal role for password reset.', 400);
  }
  return upper;
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hashOtp(email, otp) {
  return crypto
    .createHash('sha256')
    .update(`${String(email || '').trim().toLowerCase()}:${String(otp || '').trim()}`, 'utf8')
    .digest('hex');
}

function maskEmail(email) {
  const clean = String(email || '').trim();
  const atIndex = clean.indexOf('@');
  if (atIndex <= 0) return clean;
  const local = clean.slice(0, atIndex);
  const domain = clean.slice(atIndex + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function safeCompareHex(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

class PasswordResetService {
  async findUserForReset(identifier, role) {
    const cleanRole = normalizeRole(role);
    const raw = String(identifier || '').trim();
    if (!raw) {
      throw new AppError(
        cleanRole === 'STUDENT' ? 'Email or roll number is required.' : 'Email address is required.',
        400
      );
    }

    const normalized = raw.toLowerCase();

    if (cleanRole === 'STUDENT') {
      const derivedEmail = normalized.includes('@')
        ? normalized
        : `${normalized}@ch.students.amrita.edu`;

      let user = await User.findOne({
        role: 'STUDENT',
        $or: [{ email: normalized }, { email: derivedEmail }]
      });

      if (!user) {
        const student = await StudentRepository.findByRegistrationNumber(raw);
        if (student?.userId) {
          user = await User.findOne({ _id: student.userId, role: 'STUDENT' });
        } else if (student?.email) {
          user = await User.findOne({
            email: new RegExp(`^${escapeRegex(student.email.trim())}$`, 'i'),
            role: 'STUDENT'
          });
        }
      }

      return user;
    }

    return User.findOne({
      role: cleanRole,
      email: new RegExp(`^${escapeRegex(normalized)}$`, 'i')
    });
  }

  async requestOtp({ identifier, role }) {
    const cleanRole = normalizeRole(role);
    const user = await this.findUserForReset(identifier, cleanRole);
    if (!user) {
      throw new AppError('No matching account found for this portal.', 404);
    }

    if (!EmailService.isConfigured()) {
      throw new AppError(
        'Email service (SMTP) is not configured on the server. Contact your administrator.',
        503
      );
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    user.resetOtpHash = hashOtp(user.email, otp);
    user.resetOtpExpiresAt = new Date(Date.now() + OTP_TTL_MS);
    user.resetOtpAttempts = 0;
    await user.save();

    const portalLabel =
      cleanRole === 'ADMIN' ? 'Admin' : cleanRole === 'FACULTY' ? 'Faculty' : 'Student';

    const mailRes = await EmailService.sendMail({
      to: user.email,
      subject: `Password Reset OTP (${portalLabel} Portal) - Amrita Examination Cell`,
      text: [
        `Hello ${user.name || 'User'},`,
        '',
        `Your 6-digit OTP to reset your ${portalLabel} Portal password is: ${otp}`,
        '',
        'This OTP is valid for 10 minutes. Do not share it with anyone.',
        'If you did not request a password reset, you can safely ignore this email.'
      ].join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #0f172a; max-width: 520px;">
          <h2 style="margin: 0 0 12px 0; color: #1E3A5F;">Password Reset Verification</h2>
          <p>Hello ${user.name || 'User'},</p>
          <p>Use the following 6-digit OTP to reset your <strong>${portalLabel} Portal</strong> password:</p>
          <div style="margin: 16px 0; padding: 14px 20px; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 26px; font-weight: 700; letter-spacing: 6px; text-align: center; color: #0f172a;">
            ${otp}
          </div>
          <p style="font-size: 13px; color: #475569;">This OTP expires in <strong>10 minutes</strong>. Do not share it with anyone.</p>
          <p style="font-size: 12px; color: #64748b;">If you did not request a password reset, you can safely ignore this email.</p>
        </div>
      `
    });

    if (!mailRes?.sent) {
      user.resetOtpHash = null;
      user.resetOtpExpiresAt = null;
      user.resetOtpAttempts = 0;
      await user.save();
      throw new AppError(
        'Failed to send OTP email. Please verify SMTP settings or try again later.',
        503
      );
    }

    await AuditLogRepository.create({
      action: 'PASSWORD_RESET_OTP_SENT',
      performedBy: user.email,
      details: `Sent 6-digit password reset OTP for ${cleanRole} portal`
    });

    return {
      maskedEmail: maskEmail(user.email),
      expiresInMinutes: 10
    };
  }

  async resetPassword({ identifier, role, otp, newPassword }) {
    const cleanRole = normalizeRole(role);
    const cleanOtp = String(otp || '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      throw new AppError('Please enter a valid 6-digit OTP.', 400);
    }

    const cleanPassword = String(newPassword || '');
    if (cleanPassword.length < MIN_PASSWORD_LENGTH) {
      throw new AppError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters long.`, 400);
    }

    const user = await this.findUserForReset(identifier, cleanRole);
    if (!user) {
      throw new AppError('No matching account found for this portal.', 404);
    }

    if (!user.resetOtpHash || !user.resetOtpExpiresAt) {
      throw new AppError('No active OTP found. Please request a new 6-digit OTP.', 400);
    }

    if (new Date(user.resetOtpExpiresAt).getTime() < Date.now()) {
      user.resetOtpHash = null;
      user.resetOtpExpiresAt = null;
      user.resetOtpAttempts = 0;
      await user.save();
      throw new AppError('OTP has expired. Please request a new 6-digit OTP.', 400);
    }

    if ((user.resetOtpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
      user.resetOtpHash = null;
      user.resetOtpExpiresAt = null;
      user.resetOtpAttempts = 0;
      await user.save();
      throw new AppError('Too many incorrect OTP attempts. Please request a new OTP.', 429);
    }

    const candidateHash = hashOtp(user.email, cleanOtp);
    if (!safeCompareHex(candidateHash, user.resetOtpHash)) {
      user.resetOtpAttempts = (user.resetOtpAttempts || 0) + 1;
      await user.save();
      const remaining = Math.max(0, MAX_OTP_ATTEMPTS - user.resetOtpAttempts);
      throw new AppError(
        remaining > 0
          ? `Invalid OTP. ${remaining} attempt(s) remaining.`
          : 'Too many incorrect OTP attempts. Please request a new OTP.',
        400
      );
    }

    user.password = await bcrypt.hash(cleanPassword, 10);
    user.resetOtpHash = null;
    user.resetOtpExpiresAt = null;
    user.resetOtpAttempts = 0;
    await user.save();

    await AuditLogRepository.create({
      action: 'PASSWORD_RESET_COMPLETED',
      performedBy: user.email,
      details: `Reset password via email OTP for ${cleanRole} portal`
    });

    return {
      success: true,
      email: user.email,
      message: 'Password updated successfully. You can now sign in with your new password.'
    };
  }
}

module.exports = new PasswordResetService();
module.exports.PasswordResetService = PasswordResetService;
module.exports.hashOtp = hashOtp;
module.exports.maskEmail = maskEmail;
