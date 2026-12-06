const AppError = require('../exceptions/AppError');
const sebService = require('../services/SebService');

function sebMiddleware(req, res, next) {
  try {
    const sebToken = req.headers['x-seb-session-token'] || req.query?.sebToken || '';
    const enforce = sebService.isEnforcementEnabled();

    if (!sebToken) {
      const headerCheck = sebService.verifySebRequest({ req });
      if (enforce && !headerCheck.verified) {
        return res.status(403).json({
          success: false,
          code: 'SEB_REQUIRED',
          message:
            'Paper checking is restricted to Safe Exam Browser (SEB). Please launch this portal inside SEB using the official .seb configuration file.'
        });
      }
      return res.status(403).json({
        success: false,
        code: 'SEB_PASSWORD_REQUIRED',
        message: 'Secondary evaluation password verification is required before opening answer sheets.'
      });
    }

    const decoded = sebService.verifySebSessionToken(sebToken, req.user?.email);
    req.sebSession = decoded;
    return next();
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status || 403).json({
        success: false,
        code: sebService.isEnforcementEnabled() ? 'SEB_REQUIRED' : 'SEB_PASSWORD_REQUIRED',
        message: error.message
      });
    }
    return next(error);
  }
}

module.exports = sebMiddleware;
