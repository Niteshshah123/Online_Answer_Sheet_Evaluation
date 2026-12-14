const nodemailer = require('nodemailer');

class EmailService {
  getSmtpConfig() {
    const host = (process.env.SMTP_HOST || '').trim();
    let service = (process.env.SMTP_SERVICE || '').trim();
    const user = (process.env.SMTP_USER || '').trim();
    const pass = (process.env.SMTP_PASS || '').trim();
    const port = Number(process.env.SMTP_PORT || 587);
    const secure = String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
    const from = (process.env.SMTP_FROM || user || 'noreply@amrita.edu').trim();

    if (!host && !service && user.toLowerCase().endsWith('@gmail.com')) {
      service = 'gmail';
    }

    return { host, service, user, pass, port, secure, from };
  }

  isConfigured() {
    const cfg = this.getSmtpConfig();
    return Boolean((cfg.host || cfg.service) && cfg.user && cfg.pass);
  }

  async sendMail({ to, subject, text, html }) {
    if (!to || !subject) {
      return { sent: false, reason: 'MISSING_RECIPIENT_OR_SUBJECT' };
    }

    if (!this.isConfigured()) {
      return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
    }

    const cfg = this.getSmtpConfig();
    const transportConfig = cfg.service
      ? { service: cfg.service, auth: { user: cfg.user, pass: cfg.pass } }
      : {
          host: cfg.host,
          port: cfg.port,
          secure: cfg.secure,
          auth: { user: cfg.user, pass: cfg.pass }
        };

    try {
      const transporter = nodemailer.createTransport(transportConfig);
      const info = await transporter.sendMail({
        from: cfg.from,
        to,
        subject,
        text,
        html
      });
      return { sent: true, messageId: info.messageId || null };
    } catch (err) {
      console.error('[EmailService] Failed to send email:', err.message);
      return { sent: false, reason: err.message || 'SEND_ERROR' };
    }
  }
}

module.exports = new EmailService();
