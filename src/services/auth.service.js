const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { ROLES } = require('../config/constants');
const {
  sequelize,
  User,
  Role,
  UserRole,
  RefreshToken,
  EmailOtpVerification,
  CustomerProfile,
  Wishlist,
} = require('../models');
const { loadUserAuthContext } = require('../middleware/auth');
const {
  verifyEmailDomain,
  assertOtpEmailServiceReady,
  sendRegistrationOtpEmail,
  sendPasswordResetOtpEmail,
} = require('./email.service');
const { AppError } = require('../utils/errors');

const hashToken = (rawToken) => crypto.createHash('sha256').update(rawToken).digest('hex');

const hashEmailOtp = (email, otp) =>
  crypto
    .createHash('sha256')
    .update(`${String(email || '').trim().toLowerCase()}:${String(otp || '').trim()}`)
    .digest('hex');

let otpTableReady = false;
const ensureOtpTable = async () => {
  if (!otpTableReady) {
    await EmailOtpVerification.sync();
    otpTableReady = true;
  }
};

const signAccessToken = (userContext) =>
  jwt.sign(
    {
      sub: userContext.id,
      email: userContext.email,
      roles: userContext.roles,
    },
    env.jwt.accessSecret,
    { expiresIn: env.jwt.accessExpiresIn }
  );

const issueTokenPair = async ({ userId, userAgent = null, ipAddress = null, transaction = null }) => {
  const userContext = await loadUserAuthContext(userId);
  if (!userContext) {
    throw new AppError('User account inactive or unavailable', 401, 'UNAUTHORIZED');
  }

  const accessToken = signAccessToken(userContext);
  const rawRefreshToken = crypto.randomBytes(48).toString('hex');
  const tokenHash = hashToken(rawRefreshToken);
  const expiresAt = new Date(Date.now() + env.jwt.refreshExpiresDays * 24 * 60 * 60 * 1000);

  await RefreshToken.create(
    {
      user_id: userId,
      token_hash: tokenHash,
      user_agent: userAgent,
      ip_address: ipAddress,
      expires_at: expiresAt,
    },
    { transaction }
  );

  return {
    accessToken,
    refreshToken: rawRefreshToken,
    user: userContext,
  };
};

const checkEmailAvailability = async ({ email }) => {
  await verifyEmailDomain(email);

  const existing = await User.findOne({ where: { email } });
  if (existing) {
    return {
      email,
      exists: true,
      available: false,
      verified: Boolean(existing.is_email_verified),
      message: 'An account with this email already exists. Please sign in instead.',
    };
  }

  return {
    email,
    exists: false,
    available: true,
    domainVerified: true,
    message: 'Email verified and available for OTP registration.',
  };
};

const issueEmailOtpRecord = async ({ email, purpose, userAgent = null, ipAddress = null }) => {
  await ensureOtpTable();

  const latestActive = await EmailOtpVerification.findOne({
    where: { email, purpose, consumed_at: null },
    order: [['id', 'DESC']],
  });

  if (latestActive) {
    const createdAtMs = new Date(latestActive.created_at || latestActive.createdAt).getTime();
    const elapsedSec = Math.floor((Date.now() - createdAtMs) / 1000);
    const effectiveCooldown = Math.max(0, env.otp.resendCooldownSeconds - 1);
    if (Number.isFinite(elapsedSec) && elapsedSec >= 0 && elapsedSec < effectiveCooldown) {
      const waitSeconds = env.otp.resendCooldownSeconds - elapsedSec;
      throw new AppError(
        `Please wait ${waitSeconds}s before requesting a new verification code.`,
        429,
        'OTP_COOLDOWN'
      );
    }
  }

  const now = new Date();
  await EmailOtpVerification.update(
    { consumed_at: now },
    { where: { email, purpose, consumed_at: null } }
  );

  const otp = String(crypto.randomInt(100000, 1000000));
  const expiresAt = new Date(Date.now() + env.otp.ttlMinutes * 60 * 1000);

  const createdRecord = await EmailOtpVerification.create({
    email,
    purpose,
    otp_hash: hashEmailOtp(email, otp),
    attempts: 0,
    max_attempts: 5,
    expires_at: expiresAt,
    ip_address: ipAddress,
    user_agent: userAgent,
  });

  return { id: createdRecord.id, otp };
};

const verifyEmailOtpRecord = async ({ email, purpose, otp }) => {
  await ensureOtpTable();

  const otpRecord = await EmailOtpVerification.findOne({
    where: { email, purpose, consumed_at: null },
    order: [['id', 'DESC']],
  });

  if (!otpRecord || new Date(otpRecord.expires_at) < new Date()) {
    throw new AppError(
      'Verification code has expired or was not requested. Please request a new OTP.',
      400,
      'OTP_EXPIRED_OR_INVALID'
    );
  }

  if (otpRecord.attempts >= otpRecord.max_attempts) {
    await otpRecord.update({ consumed_at: new Date() });
    throw new AppError('Too many failed attempts. Please request a new verification OTP.', 429, 'OTP_MAX_ATTEMPTS');
  }

  const submittedHash = Buffer.from(hashEmailOtp(email, otp), 'hex');
  const storedHash = Buffer.from(otpRecord.otp_hash, 'hex');
  const matches =
    submittedHash.length === storedHash.length &&
    crypto.timingSafeEqual(submittedHash, storedHash);

  if (!matches) {
    const nextAttempts = otpRecord.attempts + 1;
    const remaining = Math.max(0, otpRecord.max_attempts - nextAttempts);
    await otpRecord.update({
      attempts: nextAttempts,
      ...(remaining === 0 ? { consumed_at: new Date() } : {}),
    });
    throw new AppError(
      remaining > 0
        ? `Incorrect verification code. ${remaining} attempt(s) remaining.`
        : 'Maximum OTP attempts exceeded. Please request a new verification code.',
      400,
      'INVALID_OTP'
    );
  }

  return otpRecord;
};

const requestRegistrationOtp = async ({
  full_name,
  email,
  phone,
  userAgent = null,
  ipAddress = null,
}) => {
  await verifyEmailDomain(email);

  const existingEmail = await User.findOne({ where: { email } });
  if (existingEmail) {
    throw new AppError('An account with this email already exists. Please sign in instead.', 409, 'EMAIL_EXISTS');
  }

  const existingPhone = await User.findOne({ where: { phone } });
  if (existingPhone) {
    throw new AppError('An account with this mobile number already exists.', 409, 'PHONE_EXISTS');
  }

  assertOtpEmailServiceReady();

  const otpEntry = await issueEmailOtpRecord({
    email,
    purpose: 'register',
    userAgent,
    ipAddress,
  });

  let mailResult;
  try {
    mailResult = await sendRegistrationOtpEmail({
      to: email,
      fullName: full_name,
      otp: otpEntry.otp,
      ttlMinutes: env.otp.ttlMinutes,
    });
  } catch (mailErr) {
    await EmailOtpVerification.update(
      { consumed_at: new Date() },
      { where: { id: otpEntry.id } }
    ).catch(() => null);
    throw mailErr;
  }

  return {
    email,
    expiresInMinutes: env.otp.ttlMinutes,
    resendCooldownSeconds: env.otp.resendCooldownSeconds,
    deliveryMode: mailResult.deliveryMode,
    ...(mailResult.devOtp ? { devOtp: mailResult.devOtp } : {}),
  };
};

const verifyRegistrationOtpAndRegister = async ({
  full_name,
  email,
  phone,
  password,
  otp,
  userAgent,
  ipAddress,
}) => {
  const otpRecord = await verifyEmailOtpRecord({ email, purpose: 'register', otp });
  const password_hash = await bcrypt.hash(password, 10);

  const createdUser = await sequelize.transaction(async (transaction) => {
    const existingEmail = await User.findOne({ where: { email }, transaction });
    if (existingEmail) {
      throw new AppError('An account with this email already exists. Please sign in instead.', 409, 'EMAIL_EXISTS');
    }

    const existingPhone = await User.findOne({ where: { phone }, transaction });
    if (existingPhone) {
      throw new AppError('An account with this mobile number already exists.', 409, 'PHONE_EXISTS');
    }

    const verifiedNow = new Date();
    await otpRecord.update(
      { verified_at: verifiedNow, consumed_at: verifiedNow },
      { transaction }
    );

    const user = await User.create(
      {
        full_name,
        email,
        phone,
        password_hash,
        status: 'active',
        is_email_verified: true,
      },
      { transaction }
    );

    const customerRole = await Role.findOne({ where: { slug: ROLES.CUSTOMER }, transaction });
    if (customerRole) {
      await UserRole.create({ user_id: user.id, role_id: customerRole.id }, { transaction });
    }

    await CustomerProfile.create({ user_id: user.id }, { transaction });
    await Wishlist.create({ user_id: user.id }, { transaction });
    return user;
  });

  return issueTokenPair({ userId: createdUser.id, userAgent, ipAddress });
};

const requestPasswordResetOtp = async ({ email, userAgent = null, ipAddress = null }) => {
  await verifyEmailDomain(email);

  const user = await User.findOne({ where: { email } });
  if (!user) {
    throw new AppError(
      'No account found with this email address. Please check the spelling or create a new account.',
      404,
      'EMAIL_NOT_FOUND'
    );
  }
  if (user.status !== 'active') {
    throw new AppError('Your account is currently inactive or suspended.', 403, 'ACCOUNT_INACTIVE');
  }

  assertOtpEmailServiceReady();

  const otpEntry = await issueEmailOtpRecord({
    email,
    purpose: 'reset_password',
    userAgent,
    ipAddress,
  });

  let mailResult;
  try {
    mailResult = await sendPasswordResetOtpEmail({
      to: email,
      fullName: user.full_name,
      otp: otpEntry.otp,
      ttlMinutes: env.otp.ttlMinutes,
    });
  } catch (mailErr) {
    await EmailOtpVerification.update(
      { consumed_at: new Date() },
      { where: { id: otpEntry.id } }
    ).catch(() => null);
    throw mailErr;
  }

  return {
    email,
    expiresInMinutes: env.otp.ttlMinutes,
    resendCooldownSeconds: env.otp.resendCooldownSeconds,
    deliveryMode: mailResult.deliveryMode,
    ...(mailResult.devOtp ? { devOtp: mailResult.devOtp } : {}),
  };
};

const verifyPasswordResetOtp = async ({ email, otp }) => {
  const user = await User.findOne({ where: { email } });
  if (!user) {
    throw new AppError('No account found with this email address.', 404, 'EMAIL_NOT_FOUND');
  }
  const otpRecord = await verifyEmailOtpRecord({ email, purpose: 'reset_password', otp });
  if (!otpRecord.verified_at) {
    await otpRecord.update({ verified_at: new Date() });
  }
  return { email, verified: true };
};

const resetPasswordWithOtp = async ({ email, otp, password }) => {
  const user = await User.findOne({ where: { email } });
  if (!user) {
    throw new AppError('No account found with this email address.', 404, 'EMAIL_NOT_FOUND');
  }
  if (user.status !== 'active') {
    throw new AppError('Your account is currently inactive or suspended.', 403, 'ACCOUNT_INACTIVE');
  }

  const otpRecord = await verifyEmailOtpRecord({ email, purpose: 'reset_password', otp });
  const password_hash = await bcrypt.hash(password, 10);

  await sequelize.transaction(async (transaction) => {
    const now = new Date();
    await user.update(
      { password_hash, is_email_verified: true },
      { transaction }
    );
    await otpRecord.update(
      { verified_at: otpRecord.verified_at || now, consumed_at: now },
      { transaction }
    );
    await RefreshToken.update(
      { revoked_at: now },
      { where: { user_id: user.id, revoked_at: null }, transaction }
    );
  });

  return { email, passwordUpdated: true };
};

const loginUser = async ({ email, password, userAgent, ipAddress }) => {
  const user = await User.findOne({ where: { email } });
  if (!user) {
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
  }
  if (user.status !== 'active') {
    throw new AppError('Your account is currently inactive or suspended', 403, 'ACCOUNT_INACTIVE');
  }

  const passwordValid = await bcrypt.compare(password, user.password_hash);
  if (!passwordValid) {
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
  }

  if (!user.is_email_verified) {
    throw new AppError(
      'Your email address has not been verified yet. Please register and verify via OTP before signing in.',
      403,
      'EMAIL_NOT_VERIFIED'
    );
  }

  await user.update({ last_login_at: new Date() });
  return issueTokenPair({ userId: user.id, userAgent, ipAddress });
};

const rotateRefreshToken = async ({ rawRefreshToken, userAgent, ipAddress }) => {
  if (!rawRefreshToken) {
    throw new AppError('Refresh token missing', 401, 'REFRESH_MISSING');
  }
  const tokenHash = hashToken(rawRefreshToken);
  const stored = await RefreshToken.findOne({ where: { token_hash: tokenHash } });

  if (!stored) {
    throw new AppError('Invalid refresh token', 401, 'REFRESH_INVALID');
  }
  if (stored.revoked_at) {
    await RefreshToken.update(
      { revoked_at: new Date() },
      { where: { user_id: stored.user_id, revoked_at: null } }
    );
    throw new AppError('Refresh token reuse detected. Please log in again.', 401, 'REFRESH_REUSED');
  }
  if (new Date(stored.expires_at) < new Date()) {
    throw new AppError('Refresh token expired', 401, 'REFRESH_EXPIRED');
  }

  const nextTokens = await issueTokenPair({ userId: stored.user_id, userAgent, ipAddress });
  await stored.update({
    revoked_at: new Date(),
    replaced_by_token_hash: hashToken(nextTokens.refreshToken),
  });

  return nextTokens;
};

const revokeRefreshToken = async (rawRefreshToken) => {
  if (!rawRefreshToken) return;
  const tokenHash = hashToken(rawRefreshToken);
  await RefreshToken.update(
    { revoked_at: new Date() },
    { where: { token_hash: tokenHash, revoked_at: null } }
  );
};

module.exports = {
  hashToken,
  hashEmailOtp,
  signAccessToken,
  issueTokenPair,
  checkEmailAvailability,
  requestRegistrationOtp,
  verifyRegistrationOtpAndRegister,
  registerCustomer: verifyRegistrationOtpAndRegister,
  requestPasswordResetOtp,
  verifyPasswordResetOtp,
  resetPasswordWithOtp,
  loginUser,
  rotateRefreshToken,
  revokeRefreshToken,
};
