const env = require('../config/env');
const authService = require('../services/auth.service');
const { sendSuccess } = require('../utils/response');

const REFRESH_COOKIE_NAME = 'taantira_refresh_token';

const setRefreshCookie = (res, token) => {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.cookies.secure,
    sameSite: env.cookies.sameSite,
    path: '/api/auth',
    maxAge: env.jwt.refreshExpiresDays * 24 * 60 * 60 * 1000,
  });
};

const clearRefreshCookie = (res) => {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.cookies.secure,
    sameSite: env.cookies.sameSite,
    path: '/api/auth',
  });
};

const checkEmail = async (req, res, next) => {
  try {
    const result = await authService.checkEmailAvailability({ email: req.body.email });
    return sendSuccess(res, result, result.message);
  } catch (err) {
    return next(err);
  }
};

const requestRegisterOtp = async (req, res, next) => {
  try {
    const result = await authService.requestRegistrationOtp({
      ...req.body,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    return sendSuccess(
      res,
      result,
      'Verification OTP sent to your email address'
    );
  } catch (err) {
    return next(err);
  }
};

const verifyRegisterOtp = async (req, res, next) => {
  try {
    const result = await authService.verifyRegistrationOtpAndRegister({
      ...req.body,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    setRefreshCookie(res, result.refreshToken);
    return sendSuccess(
      res,
      {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        user: result.user,
      },
      'Email verified and account registered successfully',
      201
    );
  } catch (err) {
    return next(err);
  }
};

const login = async (req, res, next) => {
  try {
    const result = await authService.loginUser({
      ...req.body,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    setRefreshCookie(res, result.refreshToken);
    return sendSuccess(
      res,
      {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        user: result.user,
      },
      'Logged in successfully'
    );
  } catch (err) {
    return next(err);
  }
};

const refresh = async (req, res, next) => {
  try {
    const rawRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME] || req.body?.refreshToken;
    const result = await authService.rotateRefreshToken({
      rawRefreshToken,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    setRefreshCookie(res, result.refreshToken);
    return sendSuccess(
      res,
      {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        user: result.user,
      },
      'Token refreshed'
    );
  } catch (err) {
    return next(err);
  }
};

const logout = async (req, res, next) => {
  try {
    const rawRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME] || req.body?.refreshToken;
    await authService.revokeRefreshToken(rawRefreshToken);
    clearRefreshCookie(res);
    return sendSuccess(res, null, 'Logged out successfully');
  } catch (err) {
    return next(err);
  }
};

const requestForgotPasswordOtp = async (req, res, next) => {
  try {
    const result = await authService.requestPasswordResetOtp({
      email: req.body.email,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    return sendSuccess(
      res,
      result,
      'Password reset OTP sent to your registered email address'
    );
  } catch (err) {
    return next(err);
  }
};

const verifyForgotPasswordOtp = async (req, res, next) => {
  try {
    const result = await authService.verifyPasswordResetOtp({
      email: req.body.email,
      otp: req.body.otp,
    });
    return sendSuccess(res, result, 'OTP verified. You may now set your new password.');
  } catch (err) {
    return next(err);
  }
};

const resetPassword = async (req, res, next) => {
  try {
    const result = await authService.resetPasswordWithOtp({
      email: req.body.email,
      otp: req.body.otp,
      password: req.body.password,
    });
    clearRefreshCookie(res);
    return sendSuccess(res, result, 'Your password has been updated. Please sign in.');
  } catch (err) {
    return next(err);
  }
};

const me = async (req, res) => {
  return sendSuccess(res, { user: req.user }, 'Authenticated user profile');
};

module.exports = {
  checkEmail,
  requestRegisterOtp,
  verifyRegisterOtp,
  register: verifyRegisterOtp,
  requestForgotPasswordOtp,
  verifyForgotPasswordOtp,
  resetPassword,
  login,
  refresh,
  logout,
  me,
};
