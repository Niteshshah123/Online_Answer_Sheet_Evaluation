require('dotenv').config();
const app = require('./src/app');
const { connectDatabase } = require('./src/config/database');
const calendarService = require('./src/services/CalendarService');

(async () => {
  try {
    await connectDatabase();
    const port = process.env.PORT || 3000;
    app.listen(port, '0.0.0.0', () => {
      console.log(`Server running on http://127.0.0.1:${port}`);
    });

    // Periodically check and dispatch due deadline reminders (in-app notifications + SMTP email)
    calendarService.processDueReminders().catch((err) => {
      console.error('[CalendarReminder] Initial check failed:', err.message);
    });
    setInterval(() => {
      calendarService.processDueReminders().catch((err) => {
        console.error('[CalendarReminder] Scheduled check failed:', err.message);
      });
    }, 60 * 1000);
  } catch (err) {
    console.error('Server startup error:', err);
  }
})();

