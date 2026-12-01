const dns = require('dns').promises;
const nodemailer = require('nodemailer');
const env = require('../config/env');
const { AppError } = require('../utils/errors');
const { buildOrderReceiptHtml, buildOrderReceiptText } = require('../utils/orderBill');

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'tempmail.com',
  'temp-mail.org',
  '10minutemail.com',
  'guerrillamail.com',
  'yopmail.com',
  'trashmail.com',
  'fakeinbox.com',
  'throwawaymail.com',
  'dispostable.com',
  'getnada.com',
  'sharklasers.com',
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'invalid.com',
]);

let cachedTransporter = null;

const assertOtpEmailServiceReady = () => {
  if (!getTransporter() && !env.otp.exposeDevOtp) {
    throw new AppError(
      'Email verification service is not configured on the server. Please configure SMTP settings to send OTP emails.',
      503,
      'EMAIL_SERVICE_UNCONFIGURED'
    );
  }
};

const getTransporter = () => {
  if (!env.smtp.host || !env.smtp.user || !env.smtp.pass) {
    return null;
  }
  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.secure,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      auth: {
        user: env.smtp.user,
        pass: env.smtp.pass,
      },
    });
  }
  return cachedTransporter;
};

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) => {
      const err = new Error('DNS lookup timed out');
      err.code = 'ETIMEOUT';
      setTimeout(() => reject(err), ms);
    }),
  ]);

const verifyEmailDomain = async (email) => {
  const normalized = String(email || '').trim().toLowerCase();
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex < 1) {
    throw new AppError('Enter a valid email address', 422, 'INVALID_EMAIL');
  }
  const domain = normalized.slice(atIndex + 1);
  if (!domain || !domain.includes('.')) {
    throw new AppError('Enter a valid email address', 422, 'INVALID_EMAIL');
  }

  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    throw new AppError(
      'Temporary, disposable, or placeholder email domains are not allowed. Please use your real email address.',
      422,
      'DISPOSABLE_EMAIL_NOT_ALLOWED'
    );
  }

  try {
    const mxRecords = await withTimeout(dns.resolveMx(domain), 2500);
    if (Array.isArray(mxRecords) && mxRecords.length > 0) {
      return { domain, hasMx: true };
    }
    throw new AppError(
      'This email domain cannot receive emails. Please check for typos.',
      422,
      'INVALID_EMAIL_DOMAIN'
    );
  } catch (mxErr) {
    if (mxErr instanceof AppError) throw mxErr;
    const code = mxErr?.code;
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'ENOTIMP') {
      try {
        const aRecords = await withTimeout(dns.resolve4(domain), 2000);
        if (Array.isArray(aRecords) && aRecords.length > 0) {
          return { domain, hasMx: false, hasARecord: true };
        }
      } catch (aErr) {
        const aCode = aErr?.code;
        if (aCode === 'ENOTFOUND' || aCode === 'ENODATA' || aCode === 'SERVFAIL') {
          throw new AppError(
            'This email domain does not exist or cannot receive mail. Please enter a real email address.',
            422,
            'INVALID_EMAIL_DOMAIN'
          );
        }
      }
      throw new AppError(
        'This email domain does not exist or cannot receive mail. Please enter a real email address.',
        422,
        'INVALID_EMAIL_DOMAIN'
      );
    }

    return { domain, hasMx: null };
  }
};

const sendOtpEmail = async ({ to, fullName = 'Patron', otp, ttlMinutes, purpose = 'register' }) => {
  const transporter = getTransporter();
  const safeName = String(fullName || 'Patron').replace(/[<>&]/g, '');
  const isReset = purpose === 'reset_password';
  const subject = isReset
    ? `${otp} is your Taantira password reset OTP`
    : `${otp} is your Taantira email verification code`;
  const headingIntro = isReset
    ? 'We received a request to reset the password for your Taantira account. Enter the following 6-digit verification OTP to proceed:'
    : 'Please enter the following 6-digit code to verify your email address and complete your Taantira registration:';
  const textIntro = isReset
    ? `Your Taantira password reset verification code is: ${otp}`
    : `Your Taantira registration verification code is: ${otp}`;

  if (transporter) {
    try {
      await transporter.sendMail({
        from: env.smtp.from,
        to,
        subject,
        text: `Namaste ${fullName || 'Patron'},\n\n${textIntro}\n\nThis code expires in ${ttlMinutes} minutes. Do not share this code with anyone.\n\nWarm regards,\nTaantira Handloom Sarees & Jewellery`,
        html: `
        <div style="font-family: Georgia, serif; max-width: 520px; margin: 0 auto; background: #FCF7F1; border: 1px solid #C39A52; border-radius: 16px; padding: 28px; color: #3D1023;">
          <p style="font-size: 20px; letter-spacing: 0.22em; margin: 0 0 6px; color: #641B32;">TAANTIRA</p>
          <p style="font-size: 12px; color: #6F545E; margin: 0 0 20px;">A Thread That Connects Indian Heritage</p>
          <p style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6;">Namaste ${safeName},</p>
          <p style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6;">${headingIntro}</p>
          <div style="margin: 22px 0; padding: 14px 20px; background: #FFF9F2; border: 1px dashed #C39A52; border-radius: 12px; text-align: center; font-family: monospace; font-size: 30px; font-weight: bold; letter-spacing: 8px; color: #641B32;">
            ${otp}
          </div>
          <p style="font-family: Arial, sans-serif; font-size: 12px; color: #6F545E;">This code expires in ${ttlMinutes} minutes. If you did not request this verification, you may safely ignore this email.</p>
        </div>
      `,
      });
    } catch (smtpErr) {
      cachedTransporter = null;
      throw new AppError(
        `Could not send verification email to ${to} (${smtpErr.responseCode || smtpErr.code || smtpErr.message}). Please verify SMTP credentials.`,
        502,
        'EMAIL_DELIVERY_FAILED'
      );
    }

    return { delivered: true, deliveryMode: 'smtp' };
  }

  console.info(`[Taantira Mail] ${purpose} OTP for ${to}: ${otp} (expires in ${ttlMinutes} min)`);

  if (!env.otp.exposeDevOtp) {
    throw new AppError(
      'Email verification service is not configured on the server. Please configure SMTP settings to send OTP emails.',
      503,
      'EMAIL_SERVICE_UNCONFIGURED'
    );
  }

  return {
    delivered: false,
    deliveryMode: 'dev_preview',
    devOtp: otp,
  };
};

const sendRegistrationOtpEmail = async (params) =>
  sendOtpEmail({ ...params, purpose: 'register' });

const sendPasswordResetOtpEmail = async (params) =>
  sendOtpEmail({ ...params, purpose: 'reset_password' });

const sendOrderReceiptEmail = async ({ to, order }) => {
  if (!to || !order) {
    return { delivered: false, recipient: to || null, deliveryMode: 'skipped' };
  }
  const transporter = getTransporter();
  const subject = `Taantira Order Receipt & Tax Bill — ${order.order_number}`;
  const html = buildOrderReceiptHtml(order, { includeOtp: true });
  const text = buildOrderReceiptText(order);

  if (!transporter) {
    console.info(`[Taantira Mail] Order receipt preview for ${to} (${order.order_number})`);
    return {
      delivered: false,
      recipient: to,
      deliveryMode: 'dev_preview',
    };
  }

  try {
    await transporter.sendMail({
      from: env.smtp.from,
      to,
      subject,
      text,
      html,
    });
    return {
      delivered: true,
      recipient: to,
      deliveryMode: 'smtp',
    };
  } catch (smtpErr) {
    cachedTransporter = null;
    console.error(`[Taantira Order Email Error] Failed to send receipt for ${order.order_number} to ${to}:`, smtpErr.message);
    return {
      delivered: false,
      recipient: to,
      deliveryMode: 'smtp_error',
      error: smtpErr.message,
    };
  }
};

module.exports = {
  verifyEmailDomain,
  assertOtpEmailServiceReady,
  sendOtpEmail,
  sendRegistrationOtpEmail,
  sendPasswordResetOtpEmail,
  sendOrderReceiptEmail,
};
