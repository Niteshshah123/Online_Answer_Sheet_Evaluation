const express = require('express');
const crypto = require('crypto');
const { verifyToken } = require('../security/jwt');
const User = require('../models/entities/userModel');
const calendarService = require('../services/CalendarService');
const AppError = require('../exceptions/AppError');

const router = express.Router();

async function staffAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      throw new AppError('Missing or invalid token', 401);
    }
    const token = authHeader.split(' ')[1];
    let decoded;
    try {
      decoded = verifyToken(token);
    } catch (err) {
      throw new AppError(err.name === 'TokenExpiredError' ? 'Session expired' : 'Invalid token', 401);
    }

    const user = await User.findById(decoded.userId);
    if (!user || !['ADMIN', 'FACULTY'].includes(user.role)) {
      throw new AppError('Access denied', 403);
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

router.get('/tasks', staffAuth, async (req, res, next) => {
  try {
    const result = await calendarService.getTasksAndOptions(req.user);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.post('/tasks', staffAuth, async (req, res, next) => {
  try {
    const {
      title,
      dateKey,
      dueTime,
      examId,
      targetFacultyIds,
      reminderMinutesBefore,
      isDeadline
    } = req.body || {};

    const result = await calendarService.createTask({
      actorUser: req.user,
      title,
      dateKey,
      dueTime,
      examId: examId || null,
      targetFacultyIds,
      reminderMinutesBefore,
      isDeadline
    });

    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.patch('/tasks/:id/toggle', staffAuth, async (req, res, next) => {
  try {
    const task = await calendarService.toggleTaskDone(req.user, req.params.id);
    res.json({ success: true, data: task });
  } catch (error) {
    next(error);
  }
});

router.post('/tasks/:id/remind', staffAuth, async (req, res, next) => {
  try {
    const result = await calendarService.sendReminderNow(req.user, req.params.id);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

router.delete('/tasks/:id', staffAuth, async (req, res, next) => {
  try {
    const result = await calendarService.deleteTask(req.user, req.params.id);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// Trigger reminder processing from external cron (x-cron-secret) or authenticated Admin
router.post('/process-reminders', async (req, res, next) => {
  try {
    const cronSecret = (process.env.CRON_SECRET || '').trim();
    const providedSecret = String(req.headers['x-cron-secret'] || '').trim();
    let authorized = false;

    if (cronSecret && providedSecret) {
      const a = Buffer.from(cronSecret, 'utf8');
      const b = Buffer.from(providedSecret, 'utf8');
      authorized = a.length === b.length && crypto.timingSafeEqual(a, b);
    }

    if (!authorized) {
      const authHeader = req.headers.authorization || '';
      if (!authHeader.startsWith('Bearer ')) {
        throw new AppError('Unauthorized', 401);
      }
      const decoded = verifyToken(authHeader.split(' ')[1]);
      const user = await User.findById(decoded.userId);
      if (!user || user.role !== 'ADMIN') {
        throw new AppError('Admin privileges required', 403);
      }
    }

    const result = await calendarService.processDueReminders();
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
