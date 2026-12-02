const test = require('node:test');
const assert = require('node:assert/strict');

const {
  sendEmail,
  sendWelcomeEmail,
  sendKycSubmittedEmail,
  sendKycApprovedEmail,
  sendKycRejectedEmail,
  sendPasswordResetEmail,
  sendSecurityNotificationEmail,
  sendSystemTestEmail,
  emailHealthCheck,
  getEmailService,
  EMAIL_ERROR_CODES,
  buildWelcomeHtml,
  buildKycSubmittedHtml,
  buildKycApprovedHtml,
  buildKycRejectedHtml,
  buildPasswordResetHtml,
  buildSecurityNotificationHtml,
} = require('../src/services/email');

const ORIGINAL_ENV = { ...process.env };

function resetEnv() {
  process.env = { ...ORIGINAL_ENV };
}

function setupTestEnv() {
  process.env.EMAIL_HOST = 'smtp.test.com';
  process.env.EMAIL_PORT = '465';
  process.env.EMAIL_SECURE = 'true';
  process.env.EMAIL_USER = 'test@test.com';
  process.env.EMAIL_PASS = 'testpass';
  process.env.SMTP_FROM_NAME = 'Test Sender';
  process.env.SMTP_FROM_EMAIL = 'sender@test.com';
  process.env.APP_BASE_URL = 'https://test.com';
  process.env.VEXARO_SUPPORT_EMAIL = 'support@test.com';
}

function clearTestEnv() {
  delete process.env.EMAIL_HOST;
  delete process.env.EMAIL_PORT;
  delete process.env.EMAIL_SECURE;
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;
  delete process.env.SMTP_FROM_NAME;
  delete process.env.SMTP_FROM_EMAIL;
  delete process.env.APP_BASE_URL;
  delete process.env.VEXARO_SUPPORT_EMAIL;
}

function createMockTransporter(options = {}) {
  const {
    sendMailImpl = async () => ({ messageId: '<test-message-id@test.com>' }),
    verifyImpl = async () => {},
    shouldFail = false,
    failError = null,
    failAfterAttempts = 0,
  } = options;

  let attemptCount = 0;
  return {
    sendMail: async (mailOptions) => {
      attemptCount++;
      if (shouldFail) {
        const err = failError || new Error('Mock SMTP error');
        if (failAfterAttempts > 0 && attemptCount >= failAfterAttempts) {
          // succeed after some failures
        } else {
          throw err;
        }
      }
      return sendMailImpl(mailOptions);
    },
    verify: verifyImpl,
    close: () => {},
    on: () => {},
    _attemptCount: () => attemptCount,
  };
}

let currentMockTransporter = null;
let originalCreateTransport = null;

function patchNodemailer(mockTransporter) {
  currentMockTransporter = mockTransporter;
  const nodemailer = require('nodemailer');
  originalCreateTransport = nodemailer.createTransport;
  nodemailer.createTransport = () => mockTransporter;
}

function restoreNodemailer() {
  if (originalCreateTransport) {
    const nodemailer = require('nodemailer');
    nodemailer.createTransport = originalCreateTransport;
    originalCreateTransport = null;
  }
  currentMockTransporter = null;
}

function resetEmailService() {
  const service = getEmailService();
  service.transporter = null;
  service.initialized = false;
  service.config = null;
  service.dedupeCache.clear();
  service.healthCheckCache = { status: 'unknown', lastCheck: 0, details: null };
  // Re-initialize with current env
  service.initialize();
}

test.beforeEach(() => {
  resetEnv();
  setupTestEnv();
  resetEmailService();
});

test.afterEach(() => {
  restoreNodemailer();
  resetEnv();
  resetEmailService();
});

// ─── Template Rendering Tests ──────────────────────────────────

test('buildWelcomeHtml renders without errors', () => {
  const html = buildWelcomeHtml({ name: 'John Doe', userId: 123 });
  assert.ok(typeof html === 'string');
  assert.ok(html.length > 0);
  assert.ok(html.includes('John Doe'));
  assert.ok(html.includes('VX-000123'));
  assert.ok(html.includes('Welcome to Vexaro'));
});

test('buildKycSubmittedHtml renders without errors', () => {
  const html = buildKycSubmittedHtml({ name: 'Jane Smith', userId: 456, submittedAt: new Date() });
  assert.ok(typeof html === 'string');
  assert.ok(html.length > 0);
  assert.ok(html.includes('Jane Smith'));
  assert.ok(html.includes('VX-000456'));
  assert.ok(html.includes('KYC Application Submitted'));
});

test('buildKycApprovedHtml renders without errors', () => {
  const html = buildKycApprovedHtml({
    name: 'Bob Wilson',
    userId: 789,
    submittedAt: new Date('2024-01-01'),
    reviewedAt: new Date('2024-01-15'),
  });
  assert.ok(typeof html === 'string');
  assert.ok(html.length > 0);
  assert.ok(html.includes('Bob Wilson'));
  assert.ok(html.includes('VX-000789'));
  assert.ok(html.includes('KYC Verification Approved'));
  assert.ok(html.includes('APPROVED'));
});

test('buildKycRejectedHtml renders without errors', () => {
  const html = buildKycRejectedHtml({
    name: 'Alice Brown',
    userId: 101,
    submittedAt: new Date('2024-01-01'),
    reviewedAt: new Date('2024-01-10'),
    rejectionReason: 'PAN card image is blurry',
  });
  assert.ok(typeof html === 'string');
  assert.ok(html.length > 0);
  assert.ok(html.includes('Alice Brown'));
  assert.ok(html.includes('VX-000101'));
  assert.ok(html.includes('Action Required'));
  assert.ok(html.includes('PAN card image is blurry'));
});

test('buildPasswordResetHtml renders without errors', () => {
  const html = buildPasswordResetHtml({
    name: 'Test User',
    resetUrl: 'https://test.com/reset?token=abc123',
    expiresInMinutes: 30,
  });
  assert.ok(typeof html === 'string');
  assert.ok(html.length > 0);
  assert.ok(html.includes('Test User'));
  assert.ok(html.includes('Reset Your Password'));
  assert.ok(html.includes('30 minutes'));
  assert.ok(html.includes('https://test.com/reset?token=abc123'));
});

test('buildSecurityNotificationHtml renders without errors', () => {
  const html = buildSecurityNotificationHtml({
    name: 'Secure User',
    event: 'New Device Login',
    eventTime: new Date('2024-01-15T10:30:00Z'),
    deviceInfo: 'Chrome on Windows',
  });
  assert.ok(typeof html === 'string');
  assert.ok(html.length > 0);
  assert.ok(html.includes('Secure User'));
  assert.ok(html.includes('Security Notification'));
  assert.ok(html.includes('New Device Login'));
  assert.ok(html.includes('Chrome on Windows'));
});

// ─── Email Validation Tests ────────────────────────────────────

test('sendEmail rejects invalid email format', async () => {
  const mockTransporter = createMockTransporter();
  patchNodemailer(mockTransporter);
  resetEmailService();

  const result = await sendEmail({
    to: 'invalid-email',
    subject: 'Test',
    html: '<p>Test</p>',
    emailType: 'test email',
  });

  assert.equal(result.sent, false);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'invalid_email');
  assert.equal(result.errorCode, EMAIL_ERROR_CODES.INVALID_RECIPIENT);
});

test('sendEmail rejects missing email', async () => {
  const mockTransporter = createMockTransporter();
  patchNodemailer(mockTransporter);
  resetEmailService();

  const result = await sendEmail({
    to: '',
    subject: 'Test',
    html: '<p>Test</p>',
    emailType: 'test email',
  });

  assert.equal(result.sent, false);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'invalid_email');
  assert.equal(result.errorCode, EMAIL_ERROR_CODES.INVALID_RECIPIENT);
});

test('sendEmail returns skipped when not configured', async () => {
  clearTestEnv();
  resetEmailService();
  // Don't patch nodemailer - service should detect missing config

  const result = await sendEmail({
    to: 'test@example.com',
    subject: 'Test',
    html: '<p>Test</p>',
    emailType: 'test email',
  });

  assert.equal(result.sent, false);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'email_not_configured');
  assert.equal(result.errorCode, EMAIL_ERROR_CODES.CONFIG_ERROR);
});

// ─── Deduplication Tests ───────────────────────────────────────

test('sendEmail deduplicates within window', async () => {
  const mockTransporter = createMockTransporter();
  patchNodemailer(mockTransporter);
  resetEmailService();

  const dedupeKey = 'test-dedupe-key';
  const result1 = await sendEmail({
    to: 'test@example.com',
    subject: 'Test 1',
    html: '<p>Test 1</p>',
    dedupeKey,
    emailType: 'test email',
  });

  const result2 = await sendEmail({
    to: 'test@example.com',
    subject: 'Test 2',
    html: '<p>Test 2</p>',
    dedupeKey,
    emailType: 'test email',
  });

  assert.equal(result1.sent, true);
  assert.equal(result2.sent, false);
  assert.equal(result2.skipped, true);
  assert.equal(result2.reason, 'deduplicated');
});

test('sendEmail does not deduplicate failed config attempts — retry works after config fix', async () => {
  // First: simulate missing config (no mock transporter patched)
  clearTestEnv();
  resetEmailService();

  const dedupeKey = 'config-fix-retry-key';
  const result1 = await sendEmail({
    to: 'test@example.com',
    subject: 'Test 1',
    html: '<p>Test 1</p>',
    dedupeKey,
    emailType: 'test email',
  });

  assert.equal(result1.sent, false);
  assert.equal(result1.skipped, true);
  assert.equal(result1.reason, 'email_not_configured');

  // Second: now configure and patch transporter - should NOT be deduplicated
  setupTestEnv();
  const mockTransporter = createMockTransporter();
  patchNodemailer(mockTransporter);
  resetEmailService();

  const result2 = await sendEmail({
    to: 'test@example.com',
    subject: 'Test 2',
    html: '<p>Test 2</p>',
    dedupeKey,
    emailType: 'test email',
  });

  assert.equal(result2.sent, true);
  assert.equal(result2.skipped, false);
  assert.ok(result2.messageId);
});

test('sendEmail does not deduplicate failed send attempts (auth failure)', async () => {
  let attemptCount = 0;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async () => {
      attemptCount++;
      const err = new Error('Authentication failed');
      err.code = 'EAUTH';
      throw err;
    },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const dedupeKey = 'auth-fail-retry-key';
  const result1 = await sendEmail({
    to: 'test@example.com',
    subject: 'Test 1',
    html: '<p>Test 1</p>',
    dedupeKey,
    emailType: 'test email',
  });

  assert.equal(result1.sent, false);
  assert.equal(result1.errorCode, EMAIL_ERROR_CODES.AUTH_FAILED);
  assert.equal(attemptCount, 1);

  // Replace transporter with working one - should NOT be deduplicated
  const workingTransporter = createMockTransporter();
  patchNodemailer(workingTransporter);
  resetEmailService();

  const result2 = await sendEmail({
    to: 'test@example.com',
    subject: 'Test 2',
    html: '<p>Test 2</p>',
    dedupeKey,
    emailType: 'test email',
  });

  assert.equal(result2.sent, true);
  assert.equal(result2.skipped, false);
  assert.ok(result2.messageId);
});

// ─── Retry Logic Tests ─────────────────────────────────────────

test('sendEmail retries on connection timeout', async () => {
  let attemptCount = 0;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async () => {
      attemptCount++;
      if (attemptCount < 3) {
        const err = new Error('Connection timeout');
        err.code = 'ETIMEDOUT';
        throw err;
      }
      return { messageId: '<test@test.com>' };
    },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const result = await sendEmail({
    to: 'test@example.com',
    subject: 'Test',
    html: '<p>Test</p>',
    emailType: 'test email',
  });

  assert.equal(result.sent, true);
  assert.equal(attemptCount, 3);
});

test('sendEmail does not retry on auth failure', async () => {
  let attemptCount = 0;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async () => {
      attemptCount++;
      const err = new Error('Authentication failed');
      err.code = 'EAUTH';
      throw err;
    },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const result = await sendEmail({
    to: 'test@example.com',
    subject: 'Test',
    html: '<p>Test</p>',
    emailType: 'test email',
  });

  assert.equal(result.sent, false);
  assert.equal(result.errorCode, EMAIL_ERROR_CODES.AUTH_FAILED);
  assert.equal(attemptCount, 1);
});

test('sendEmail does not retry on invalid recipient (550)', async () => {
  let attemptCount = 0;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async () => {
      attemptCount++;
      const err = new Error('Invalid recipient');
      err.responseCode = 550;
      throw err;
    },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const result = await sendEmail({
    to: 'test@example.com',
    subject: 'Test',
    html: '<p>Test</p>',
    emailType: 'test email',
  });

  assert.equal(result.sent, false);
  assert.equal(result.errorCode, EMAIL_ERROR_CODES.INVALID_RECIPIENT);
  assert.equal(attemptCount, 1);
});

// ─── Specific Email Type Tests ─────────────────────────────────

test('sendWelcomeEmail sends successfully', async () => {
  let sentTo = null;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async (opts) => { sentTo = opts.to; return { messageId: '<welcome@test.com>' }; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const user = { email: 'welcome@test.com', id: 1, name: 'Welcome User' };
  const result = await sendWelcomeEmail(user);

  assert.equal(result.sent, true);
  assert.equal(sentTo, 'welcome@test.com');
  assert.ok(result.messageId);
});

test('sendWelcomeEmail skips when email missing', async () => {
  const mockTransporter = createMockTransporter();
  patchNodemailer(mockTransporter);
  resetEmailService();

  const result = await sendWelcomeEmail({ id: 1, name: 'No Email User' });

  assert.equal(result.sent, false);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'missing_email');
});

test('sendKycSubmittedEmail sends successfully', async () => {
  let sentTo = null;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async (opts) => { sentTo = opts.to; return { messageId: '<kyc-submitted@test.com>' }; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const user = { email: 'kyc@test.com', id: 2, name: 'KYC User', kycId: 100 };
  const result = await sendKycSubmittedEmail(user);

  assert.equal(result.sent, true);
  assert.equal(sentTo, 'kyc@test.com');
});

test('sendKycApprovedEmail sends successfully', async () => {
  let sentTo = null;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async (opts) => { sentTo = opts.to; return { messageId: '<kyc-approved@test.com>' }; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const user = { email: 'approved@test.com', id: 3, name: 'Approved User', kycId: 200, submittedAt: new Date() };
  const result = await sendKycApprovedEmail(user);

  assert.equal(result.sent, true);
  assert.equal(sentTo, 'approved@test.com');
});

test('sendKycRejectedEmail sends successfully', async () => {
  let sentTo = null;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async (opts) => { sentTo = opts.to; return { messageId: '<kyc-rejected@test.com>' }; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const user = { email: 'rejected@test.com', id: 4, name: 'Rejected User', kycId: 300, submittedAt: new Date(), rejectionReason: 'Documents unclear' };
  const result = await sendKycRejectedEmail(user);

  assert.equal(result.sent, true);
  assert.equal(sentTo, 'rejected@test.com');
});

test('sendPasswordResetEmail sends successfully', async () => {
  let sentTo = null;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async (opts) => { sentTo = opts.to; return { messageId: '<pwd-reset@test.com>' }; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const user = { email: 'reset@test.com', name: 'Reset User' };
  const result = await sendPasswordResetEmail(user, 'https://test.com/reset?token=xyz', 60);

  assert.equal(result.sent, true);
  assert.equal(sentTo, 'reset@test.com');
});

test('sendSecurityNotificationEmail sends successfully', async () => {
  let sentTo = null;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async (opts) => { sentTo = opts.to; return { messageId: '<security@test.com>' }; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const user = { email: 'security@test.com', name: 'Security User' };
  const result = await sendSecurityNotificationEmail(user, { event: 'Login', deviceInfo: 'Test Browser' });

  assert.equal(result.sent, true);
  assert.equal(sentTo, 'security@test.com');
});

test('sendSystemTestEmail sends successfully', async () => {
  let sentTo = null;
  const mockTransporter = createMockTransporter({
    sendMailImpl: async (opts) => { sentTo = opts.to; return { messageId: '<system-test@test.com>' }; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const result = await sendSystemTestEmail('system-test@test.com');

  assert.equal(result.sent, true);
  assert.equal(sentTo, 'system-test@test.com');
});

// ─── Health Check Tests ────────────────────────────────────────

test('emailHealthCheck returns misconfigured when not set up', async () => {
  clearTestEnv();
  resetEmailService();

  const health = await emailHealthCheck();

  assert.equal(health.status, 'misconfigured');
  assert.equal(health.configuration.configured, false);
  assert.ok(health.details.includes('not configured'));
});

test('emailHealthCheck returns healthy when transporter verifies', async () => {
  const mockTransporter = createMockTransporter({
    verifyImpl: async () => {},
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const health = await emailHealthCheck();

  assert.equal(health.status, 'healthy');
  assert.equal(health.configuration.configured, true);
  assert.equal(health.connectivity.reachable, true);
  assert.equal(health.connectivity.authenticated, true);
  assert.ok(typeof health.connectivity.latencyMs === 'number');
});

test('emailHealthCheck returns auth_failed when verify throws auth error', async () => {
  const mockTransporter = createMockTransporter({
    verifyImpl: async () => { const err = new Error('Auth failed'); err.code = 'EAUTH'; throw err; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const health = await emailHealthCheck();

  assert.equal(health.status, 'auth_failed');
  assert.equal(health.connectivity.authenticated, false);
});

test('emailHealthCheck returns timeout when verify times out', async () => {
  const mockTransporter = createMockTransporter({
    verifyImpl: async () => { const err = new Error('Connection timeout'); err.code = 'ETIMEDOUT'; throw err; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  const health = await emailHealthCheck();

  assert.equal(health.status, 'timeout');
});

test('emailHealthCheck caches result within TTL', async () => {
  let verifyCount = 0;
  const mockTransporter = createMockTransporter({
    verifyImpl: async () => { verifyCount++; },
  });
  patchNodemailer(mockTransporter);
  resetEmailService();

  await emailHealthCheck();
  await emailHealthCheck();
  await emailHealthCheck();

  assert.equal(verifyCount, 1);
});

// ─── Error Code Categorization Tests ───────────────────────────

test('getErrorCode categorizes auth errors', () => {
  const service = getEmailService();
  const err = new Error('Authentication failed');
  err.code = 'EAUTH';
  assert.equal(service.constructor.getErrorCode(err), EMAIL_ERROR_CODES.AUTH_FAILED);
});

test('getErrorCode categorizes connection timeout', () => {
  const service = getEmailService();
  const err = new Error('Connection timeout');
  err.code = 'ETIMEDOUT';
  assert.equal(service.constructor.getErrorCode(err), EMAIL_ERROR_CODES.CONNECTION_TIMEOUT);
});

test('getErrorCode categorizes connection refused', () => {
  const service = getEmailService();
  const err = new Error('Connection refused');
  err.code = 'ECONNREFUSED';
  assert.equal(service.constructor.getErrorCode(err), EMAIL_ERROR_CODES.CONNECTION_FAILED);
});

test('getErrorCode categorizes rate limit (421)', () => {
  const service = getEmailService();
  const err = new Error('Rate limited');
  err.responseCode = 421;
  assert.equal(service.constructor.getErrorCode(err), EMAIL_ERROR_CODES.RATE_LIMITED);
});

test('getErrorCode categorizes invalid recipient (550)', () => {
  const service = getEmailService();
  const err = new Error('Mailbox not found');
  err.responseCode = 550;
  assert.equal(service.constructor.getErrorCode(err), EMAIL_ERROR_CODES.INVALID_RECIPIENT);
});

test('getErrorCode categorizes temporary rejection (450)', () => {
  const service = getEmailService();
  const err = new Error('Temporary failure');
  err.responseCode = 450;
  assert.equal(service.constructor.getErrorCode(err), EMAIL_ERROR_CODES.RATE_LIMITED);
});

test('getErrorCode categorizes 5xx as temporary rejection (non-550)', () => {
  const service = getEmailService();
  const err = new Error('Server error');
  err.responseCode = 503;
  assert.equal(service.constructor.getErrorCode(err), EMAIL_ERROR_CODES.TEMPORARY_REJECTION);
});

test('isRetryable returns correct values', () => {
  const service = getEmailService();
  assert.equal(service.constructor.isRetryable(EMAIL_ERROR_CODES.CONNECTION_FAILED), true);
  assert.equal(service.constructor.isRetryable(EMAIL_ERROR_CODES.CONNECTION_TIMEOUT), true);
  assert.equal(service.constructor.isRetryable(EMAIL_ERROR_CODES.RATE_LIMITED), true);
  assert.equal(service.constructor.isRetryable(EMAIL_ERROR_CODES.TEMPORARY_REJECTION), true);
  assert.equal(service.constructor.isRetryable(EMAIL_ERROR_CODES.AUTH_FAILED), false);
  assert.equal(service.constructor.isRetryable(EMAIL_ERROR_CODES.INVALID_RECIPIENT), false);
  assert.equal(service.constructor.isRetryable(EMAIL_ERROR_CODES.CONFIG_ERROR), false);
});

// ─── Configuration Tests ───────────────────────────────────────

test('service loads config from SMTP_* prefixed vars', () => {
  resetEnv();
  process.env.SMTP_HOST = 'smtp.smtp.com';
  process.env.SMTP_PORT = '587';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = 'smtp@test.com';
  process.env.SMTP_PASSWORD = 'smtppass';
  process.env.SMTP_FROM_NAME = 'SMTP Sender';
  process.env.SMTP_FROM_EMAIL = 'smtp-sender@test.com';

  const service = getEmailService();
  service.initialized = false;
  const config = service.loadConfig();

  assert.equal(config.host, 'smtp.smtp.com');
  assert.equal(config.port, 587);
  assert.equal(config.secure, false);
  assert.equal(config.user, 'smtp@test.com');
  assert.equal(config.pass, 'smtppass');
  assert.equal(config.fromName, 'SMTP Sender');
  assert.equal(config.fromEmail, 'smtp-sender@test.com');
});

test('service loads config from EMAIL_* prefixed vars as fallback', () => {
  resetEnv();
  // Clear SMTP_* vars to test EMAIL_* fallback
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_PORT;
  delete process.env.SMTP_SECURE;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASSWORD;
  delete process.env.SMTP_PASS;
  delete process.env.SMTP_FROM_NAME;
  delete process.env.SMTP_FROM_EMAIL;

  process.env.EMAIL_HOST = 'smtp.email.com';
  process.env.EMAIL_PORT = '2525';
  process.env.EMAIL_SECURE = 'false';
  process.env.EMAIL_USER = 'email@test.com';
  process.env.EMAIL_PASS = 'emailpass';
  process.env.EMAIL_FROM_NAME = 'Email Sender';
  process.env.EMAIL_FROM_ADDRESS = 'email-sender@test.com';

  const service = getEmailService();
  service.initialized = false;
  const config = service.loadConfig();

  assert.equal(config.host, 'smtp.email.com');
  assert.equal(config.port, 2525);
  assert.equal(config.secure, false);
  assert.equal(config.user, 'email@test.com');
  assert.equal(config.pass, 'emailpass');
  assert.equal(config.fromName, 'Email Sender');
  assert.equal(config.fromEmail, 'email-sender@test.com');
});

test('service strips spaces from password', () => {
  resetEnv();
  process.env.EMAIL_HOST = 'smtp.test.com';
  process.env.EMAIL_PORT = '465';
  process.env.EMAIL_USER = 'test@test.com';
  process.env.EMAIL_PASS = 'pa ss wo rd';

  const service = getEmailService();
  service.initialized = false;
  const config = service.loadConfig();

  assert.equal(config.pass, 'password');
});

// ─── HTML Escaping Tests ───────────────────────────────────────

test('escapeHtml prevents XSS in user input', () => {
  const service = getEmailService();
  const malicious = '<script>alert("xss")</script>&"';
  const escaped = service.escapeHtml(malicious);
  // Script tags should be escaped
  assert.ok(!escaped.includes('<script>'));
  assert.ok(!escaped.includes('</script>'));
  // Angle brackets should be escaped
  assert.ok(!escaped.includes('<'));
  assert.ok(!escaped.includes('>'));
  // Ampersand should be escaped (but & contains &)
  assert.ok(escaped.includes('&amp;'));
  // Verify the actual HTML entities are present
  assert.ok(escaped.includes('&lt;'));
  assert.ok(escaped.includes('&gt;'));
  assert.ok(escaped.includes('&amp;'));
  assert.ok(escaped.includes('&quot;'));
});