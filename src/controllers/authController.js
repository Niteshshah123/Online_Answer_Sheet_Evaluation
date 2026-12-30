const express = require('express');
const passwordResetService = require('../services/PasswordResetService');

const router = express.Router();

router.post('/forgot-password', async (req, res, next) => {
  try {
    const { identifier, email, role } = req.body || {};
    const result = await passwordResetService.requestOtp({
      identifier: identifier ?? email,
      role
    });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/reset-password', async (req, res, next) => {
  try {
    const { identifier, email, role, otp, newPassword } = req.body || {};
    const result = await passwordResetService.resetPassword({
      identifier: identifier ?? email,
      role,
      otp,
      newPassword
    });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
