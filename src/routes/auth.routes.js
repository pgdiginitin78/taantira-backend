const express = require('express');
const rateLimit = require('express-rate-limit');
const env = require('../config/env');
const authController = require('../controllers/auth.controller');
const { authenticate } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const {
  checkEmailSchema,
  registerRequestOtpSchema,
  registerVerifyOtpSchema,
  loginSchema,
  forgotPasswordRequestOtpSchema,
  forgotPasswordVerifyOtpSchema,
  resetPasswordSchema,
} = require('../validators/auth.validators');

const router = express.Router();

const authLimiter = rateLimit({
  windowMs: env.rateLimit.windowMs,
  max: env.rateLimit.authMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Please try again shortly.', code: 'RATE_LIMITED' },
});

router.post('/check-email', authLimiter, validate(checkEmailSchema), authController.checkEmail);
router.post('/register/request-otp', authLimiter, validate(registerRequestOtpSchema), authController.requestRegisterOtp);
router.post('/register/verify-otp', authLimiter, validate(registerVerifyOtpSchema), authController.verifyRegisterOtp);
router.post('/register', authLimiter, validate(registerVerifyOtpSchema), authController.register);
router.post('/forgot-password/request-otp', authLimiter, validate(forgotPasswordRequestOtpSchema), authController.requestForgotPasswordOtp);
router.post('/forgot-password/verify-otp', authLimiter, validate(forgotPasswordVerifyOtpSchema), authController.verifyForgotPasswordOtp);
router.post('/reset-password', authLimiter, validate(resetPasswordSchema), authController.resetPassword);
router.post('/login', authLimiter, validate(loginSchema), authController.login);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);
router.get('/me', authenticate, authController.me);

module.exports = router;
