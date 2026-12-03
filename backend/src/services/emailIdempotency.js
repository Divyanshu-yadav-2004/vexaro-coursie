'use strict';

const { Pool } = require('pg');
const { randomUUID } = require('crypto');
const pool = require('../db');

const IDEMPOTENCY_TTL_MS = 30 * 60 * 1000; // 30 minutes
const LEASE_DURATION_MS = 5 * 60 * 1000; // 5 minutes
const LEASE_EXTENSION_MS = 5 * 60 * 1000; // 5 minutes extension
const HEARTBEAT_INTERVAL_MS = 60 * 1000; // 1 minute

const EMAIL_ERROR_CODES = {
  AUTH_FAILED: 'AUTH_FAILED',
  CONNECTION_FAILED: 'CONNECTION_FAILED',
  CONNECTION_TIMEOUT: 'CONNECTION_TIMEOUT',
  INVALID_RECIPIENT: 'INVALID_RECIPIENT',
  RATE_LIMITED: 'RATE_LIMITED',
  TEMPORARY_REJECTION: 'TEMPORARY_REJECTION',
  TEMPLATE_ERROR: 'TEMPLATE_ERROR',
  CONFIG_ERROR: 'CONFIG_ERROR',
  UNKNOWN_ERROR: 'UNKNOWN_ERROR',
  DUPLICATE_SENT: 'DUPLICATE_SENT',
};

const getErrorCode = (error, responseCode) => {
    if (!error) return EMAIL_ERROR_CODES.UNKNOWN_ERROR;

    const message = error.message?.toLowerCase() || '';
    const code = error.code?.toLowerCase() || '';

    if (responseCode === 401 || code === 'unauthorized' || message.includes('unauthorized') || message.includes('invalid api key') || message.includes('authentication')) {
      return EMAIL_ERROR_CODES.AUTH_FAILED;
    }
    if (code === 'etimedout' || code === 'esocket' || message.includes('timeout') || message.includes('timed out')) {
      return EMAIL_ERROR_CODES.CONNECTION_TIMEOUT;
    }
    if (code === 'econnrefused' || code === 'enetunreach' || code === 'econnreset' ||
        message.includes('connection refused') || message.includes('network') || message.includes('econn')) {
      return EMAIL_ERROR_CODES.CONNECTION_FAILED;
    }
    if (responseCode === 429 || responseCode === 450 || responseCode === 451 ||
        message.includes('rate limit') || message.includes('too many') || message.includes('throttle')) {
      return EMAIL_ERROR_CODES.RATE_LIMITED;
    }
    if (responseCode >= 500 && responseCode < 600) {
      if (responseCode === 550 || responseCode === 551 || responseCode === 552 || responseCode === 553 || responseCode === 554) {
        return EMAIL_ERROR_CODES.INVALID_RECIPIENT;
      }
      return EMAIL_ERROR_CODES.TEMPORARY_REJECTION;
    }
    if (responseCode >= 400 && responseCode < 500) {
      if (message.includes('recipient') || message.includes('address') || message.includes('mailbox') || message.includes('invalid email')) {
        return EMAIL_ERROR_CODES.INVALID_RECIPIENT;
      }
      return EMAIL_ERROR_CODES.TEMPORARY_REJECTION;
    }
    if (message.includes('temporary') || message.includes('try again')) {
      return EMAIL_ERROR_CODES.TEMPORARY_REJECTION;
    }
    return EMAIL_ERROR_CODES.UNKNOWN_ERROR;
  };

const isRetryable = (errorCode) => {
    return RETRYABLE_ERROR_CODES.has(errorCode);
  };

const DEFINITE_FAILURE_CODES = new Set([
  EMAIL_ERROR_CODES.AUTH_FAILED,
  EMAIL_ERROR_CODES.INVALID_RECIPIENT,
  EMAIL_ERROR_CODES.CONFIG_ERROR,
  EMAIL_ERROR_CODES.TEMPLATE_ERROR,
]);

const RETRYABLE_ERROR_CODES = new Set([
  EMAIL_ERROR_CODES.CONNECTION_FAILED,
  EMAIL_ERROR_CODES.CONNECTION_TIMEOUT,
  EMAIL_ERROR_CODES.RATE_LIMITED,
  EMAIL_ERROR_CODES.TEMPORARY_REJECTION,
]);

class EmailIdempotencyStore {
  constructor(customPool = null) {
    this.pool = customPool || pool;
    this.leaseOwner = `${require('os').hostname()}:${process.pid}`;
  }

  async reserve(dedupeKey) {
    if (!dedupeKey) {
      return { 
        idempotencyKey: randomUUID(), 
        acquired: true, 
        status: 'pending', 
        message: 'no_dedupe_key', 
        leaseToken: randomUUID() 
      };
    }

    const leaseToken = randomUUID();
    const idempotencyKey = randomUUID();

    try {
      const result = await this.pool.query(
        `SELECT * FROM reserve_email_event($1, $2, $3, $4)`,
        [dedupeKey, leaseToken, `${LEASE_DURATION_MS / 1000} seconds`, idempotencyKey]
      );
      
      const row = result.rows[0];
      if (!row) {
        // Should not happen - function always returns a row
        return { 
          idempotencyKey, 
          acquired: false, 
          status: 'unknown', 
          message: 'reservation_returned_no_row', 
          leaseToken: null 
        };
      }

      return { 
        idempotencyKey: row.idempotency_key, 
        acquired: row.acquired, 
        status: row.status, 
        message: row.message, 
        leaseToken: row.acquired ? leaseToken : null 
      };
    } catch (err) {
      console.error('[EmailIdempotencyStore] reserve error:', err.message);
      throw err;
    }
  }

  async extendLease(dedupeKey, leaseToken) {
    if (!dedupeKey || !leaseToken) return false;
    
    try {
      const result = await this.pool.query(
        `SELECT extend_email_lease($1, $2, $3)`,
        [dedupeKey, leaseToken, `${LEASE_EXTENSION_MS / 1000} seconds`]
      );
      return result.rows[0]?.extend_email_lease === true;
    } catch (err) {
      console.error('[EmailIdempotencyStore] extendLease error:', err.message);
      return false;
    }
  }

  async release(dedupeKey, leaseToken) {
    if (!dedupeKey || !leaseToken) return false;
    
    try {
      const result = await this.pool.query(
        `SELECT release_email_lease($1, $2)`,
        [dedupeKey, leaseToken]
      );
      return result.rows[0]?.release_email_lease === true;
    } catch (err) {
      console.error('[EmailIdempotencyStore] release error:', err.message);
      return false;
    }
  }

  async recordSent(dedupeKey, leaseToken, brevoMessageId, brevoResponse) {
    if (!dedupeKey || !leaseToken) return { success: false, message: 'missing_params' };
    
    try {
      const result = await this.pool.query(
        `SELECT * FROM record_email_result($1, $2, 'sent', $3, $4, NULL, NULL)`,
        [dedupeKey, leaseToken, brevoMessageId, brevoResponse]
      );
      return result.rows[0] || { success: false, message: 'no_result_returned' };
    } catch (err) {
      console.error('[EmailIdempotencyStore] recordSent error:', err.message);
      return { success: false, message: err.message };
    }
  }

  async recordFailed(dedupeKey, leaseToken, errorCode, errorMessage, brevoResponse) {
    if (!dedupeKey || !leaseToken) return { success: false, message: 'missing_params' };
    
    try {
      const result = await this.pool.query(
        `SELECT * FROM record_email_result($1, $2, 'failed', NULL, $3, $4, $5)`,
        [dedupeKey, leaseToken, brevoResponse, errorCode, errorMessage]
      );
      return result.rows[0] || { success: false, message: 'no_result_returned' };
    } catch (err) {
      console.error('[EmailIdempotencyStore] recordFailed error:', err.message);
      return { success: false, message: err.message };
    }
  }

  async recordUncertain(dedupeKey, leaseToken, errorCode, errorMessage, brevoResponse) {
    if (!dedupeKey || !leaseToken) return { success: false, message: 'missing_params' };
    
    try {
      const result = await this.pool.query(
        `SELECT * FROM record_email_result($1, $2, 'uncertain', NULL, $3, $4, $5)`,
        [dedupeKey, leaseToken, brevoResponse, errorCode, errorMessage]
      );
      return result.rows[0] || { success: false, message: 'no_result_returned' };
    } catch (err) {
      console.error('[EmailIdempotencyStore] recordUncertain error:', err.message);
      return { success: false, message: err.message };
    }
  }

  async recordDuplicate(dedupeKey, leaseToken, brevoResponse) {
    if (!dedupeKey || !leaseToken) return { success: false, message: 'missing_params' };
    
    try {
      const result = await this.pool.query(
        `SELECT * FROM record_brevo_duplicate($1, $2, $3)`,
        [dedupeKey, leaseToken, brevoResponse]
      );
      return result.rows[0] || { success: false, message: 'no_result_returned' };
    } catch (err) {
      console.error('[EmailIdempotencyStore] recordDuplicate error:', err.message);
      return { success: false, message: err.message };
    }
  }

  async retryFailed(dedupeKey) {
    if (!dedupeKey) return { idempotencyKey: null, acquired: false, message: 'no_dedupe_key', leaseToken: null };
    
    const leaseToken = randomUUID();
    
    try {
      const result = await this.pool.query(
        `SELECT * FROM retry_failed_event($1, $2, $3)`,
        [dedupeKey, leaseToken, `${LEASE_DURATION_MS / 1000} seconds`]
      );
      const row = result.rows[0];
      return { 
        idempotencyKey: row?.idempotency_key || null, 
        acquired: row?.acquired === true, 
        message: row?.message || 'not_found_or_not_failed', 
        leaseToken: row?.acquired === true ? leaseToken : null 
      };
    } catch (err) {
      console.error('[EmailIdempotencyStore] retryFailed error:', err.message);
      return { idempotencyKey: null, acquired: false, message: err.message, leaseToken: null };
    }
  }

  async reconcileUncertain(dedupeKey, action) {
    if (!dedupeKey) return { idempotencyKey: null, success: false, message: 'no_dedupe_key', leaseToken: null };
    if (!['retry', 'mark_sent', 'mark_failed'].includes(action)) {
      return { idempotencyKey: null, success: false, message: 'invalid_action', leaseToken: null };
    }
    
    const leaseToken = action === 'retry' ? randomUUID() : null;
    
    try {
      const result = await this.pool.query(
        `SELECT * FROM reconcile_uncertain_event($1, $2, $3, $4)`,
        [dedupeKey, leaseToken, action, `${LEASE_DURATION_MS / 1000} seconds`]
      );
      const row = result.rows[0];
      return { 
        idempotencyKey: row?.idempotency_key || null, 
        success: row?.success === true, 
        message: row?.message || 'unknown', 
        leaseToken: row?.success === true && action === 'retry' ? leaseToken : null 
      };
    } catch (err) {
      console.error('[EmailIdempotencyStore] reconcileUncertain error:', err.message);
      return { idempotencyKey: null, success: false, message: err.message, leaseToken: null };
    }
  }

  async getState(dedupeKey) {
    if (!dedupeKey) return null;
    
    try {
      const result = await this.pool.query(
        `SELECT idempotency_key, status, lease_token, lease_until, brevo_message_id, 
                attempt_count, first_attempt_at, last_attempt_at, updated_at
         FROM email_idempotency_keys WHERE dedupe_key = $1`,
        [dedupeKey]
      );
      return result.rows[0] || null;
    } catch (err) {
      console.error('[EmailIdempotencyStore] getState error:', err.message);
      return null;
    }
  }

  async cleanupExpiredLeases() {
    try {
      const result = await this.pool.query(`SELECT cleanup_expired_leases()`);
      return result.rows[0]?.cleanup_expired_leases || 0;
    } catch (err) {
      console.error('[EmailIdempotencyStore] cleanupExpiredLeases error:', err.message);
      return 0;
    }
  }
}

// EmailSender class that integrates with Brevo API
class EmailSender {
  constructor(emailService, store) {
    this.emailService = emailService;
    this.store = store;
    this.activeHeartbeats = new Map(); // dedupeKey -> { intervalId, leaseToken, controller }
  }

  async sendWithIdempotency({ to, subject, html, dedupeKey, emailType }) {
    const logPrefix = `[EMAIL] ${emailType}`;

    if (!to || typeof to !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim())) {
      const errorMsg = `Invalid recipient email address "${to}"`;
      console.error(`${logPrefix} failed: ${errorMsg}`);
      return { sent: false, skipped: true, error: errorMsg, reason: 'invalid_email', errorCode: EMAIL_ERROR_CODES.INVALID_RECIPIENT };
    }

    if (!this.emailService.isConfigured()) {
      console.error(`${logPrefix} failed for ${to}: Email service not configured`);
      console.error('[EMAIL ERROR] BREVO_API_KEY not configured in environment');
      return { sent: false, skipped: true, reason: 'email_not_configured', errorCode: EMAIL_ERROR_CODES.CONFIG_ERROR };
    }

    console.log(`${logPrefix} attempting to: ${to}`);

    const { idempotencyKey, acquired, status, message, leaseToken } = await this.store.reserve(dedupeKey);

    if (!acquired) {
      if (status === 'sent') {
        const state = await this.store.getState(dedupeKey);
        return { sent: true, skipped: true, reason: 'already_sent', messageId: state?.brevo_message_id };
      }
      if (status === 'uncertain') return { sent: false, skipped: true, reason: 'uncertain_requires_reconciliation' };
      if (status === 'failed') return { sent: false, skipped: true, reason: 'failed_requires_explicit_retry' };
      return { sent: false, skipped: true, reason: message };
    }

    let sendResult = null;
    let heartbeatTimer = null;
    let heartbeatAborted = false;

    try {
      // Start heartbeat
      heartbeatTimer = setInterval(() => {
        if (heartbeatAborted) return;
        this.store.extendLease(dedupeKey, leaseToken).catch(() => {});
      }, HEARTBEAT_INTERVAL_MS);

      // Send email with idempotencyKey
      sendResult = await this._sendEmail({
        to, subject, html, dedupeKey, emailType, idempotencyKey, leaseToken, logPrefix
      });

      // Handle result
      if (sendResult.duplicate) {
        await this.store.recordDuplicate(dedupeKey, leaseToken, sendResult.response);
        return { sent: true, duplicate: true, idempotencyKey };
      }
      
      if (sendResult.sent) {
        await this.store.recordSent(dedupeKey, leaseToken, sendResult.messageId, sendResult.response);
        return { sent: true, messageId: sendResult.messageId, idempotencyKey };
      }

      // Handle failures - classify ambiguous vs definite
      const isAmbiguous = ['CONNECTION_TIMEOUT', 'CONNECTION_FAILED', 'UNKNOWN_ERROR'].includes(sendResult.errorCode);
      const isDefinite = DEFINITE_FAILURE_CODES.has(sendResult.errorCode);

      if (isDefinite) {
        await this.store.recordFailed(dedupeKey, leaseToken, sendResult.errorCode, sendResult.error, sendResult.response);
        return { ...sendResult, recovery: 'recorded_failed' };
      } else {
        // Ambiguous - preserve idempotencyKey, mark uncertain
        await this.store.recordUncertain(dedupeKey, leaseToken, sendResult.errorCode, sendResult.error, sendResult.response);
        return { ...sendResult, recovery: 'preserved_uncertain', preservedIdempotencyKey: idempotencyKey };
      }

    } finally {
      heartbeatAborted = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      
      // Only release if we didn't already record a terminal result
      if (sendResult && !sendResult.sent && !sendResult.duplicate) {
        const state = await this.store.getState(dedupeKey);
        if (state?.lease_token === leaseToken && state?.status === 'pending') {
          await this.store.release(dedupeKey, leaseToken);
        }
      }
    }
  }

  async _sendEmail({ to, subject, html, dedupeKey, emailType, idempotencyKey, leaseToken, logPrefix }) {
    const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
    const BREVO_API_TIMEOUT_MS = 15000;
    
    const from = this.emailService.getFromAddress();
    const payload = {
      sender: from,
      to: [{ email: to.trim() }],
      subject,
      htmlContent: html,
      headers: {
        'X-Mailer': 'Vexaro KYC Portal',
        'X-Priority': '3',
        'idempotencyKey': idempotencyKey,
      },
    };

    const maxAttempts = 3;
    const baseDelayMs = 1000;
    let lastError = null;
    let lastErrorCode = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), BREVO_API_TIMEOUT_MS);

        const response = await fetch(BREVO_API_URL, {
          method: 'POST',
          headers: {
            'api-key': this.emailService.apiKey,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        const responseText = await response.text();
        let responseData = {};
        try {
          responseData = responseText ? JSON.parse(responseText) : {};
        } catch (parseErr) {
          console.error(`${logPrefix} failed to parse response: ${parseErr.message}`);
        }

         if (!response.ok) {
          if (response.status === 400 && responseData?.code === 'duplicate_parameter') {
            console.log(`${logPrefix} duplicate_parameter — email already accepted by Brevo (idempotency: ${idempotencyKey})`);
            return { 
              sent: true, 
              duplicate: true, 
              messageId: responseData.messageId, 
              response: responseData 
            };
          }
          const errorCode = getErrorCode(
            new Error(responseData.message || response.statusText || 'Brevo API error'),
            response.status
          );
          const err = new Error(responseData.message || `HTTP ${response.status}: ${response.statusText}`);
          err.code = errorCode;
          err.responseCode = response.status;
          err.responseData = responseData;
          throw err;
        }

        console.log(`${logPrefix} sent successfully: ${responseData.messageId || 'unknown'} (idempotency: ${idempotencyKey})`);
        return { sent: true, skipped: false, messageId: responseData.messageId };
       } catch (err) {
        lastError = err;
        const responseCode = err.responseCode || (err.name === 'AbortError' ? 'timeout' : null);
        lastErrorCode = getErrorCode(err, responseCode);
        console.error(`${logPrefix} send attempt ${attempt}/${maxAttempts} failed for ${to}: ${err.message} (code: ${lastErrorCode})`);

        if (attempt < maxAttempts && isRetryable(lastErrorCode)) {
          const delay = baseDelayMs * Math.pow(2, attempt - 1) + Math.random() * 500;
          console.log(`${logPrefix} retrying in ${Math.round(delay)}ms... (idempotency key: ${idempotencyKey})`);
          await new Promise(r => setTimeout(r, delay));
        } else if (DEFINITE_FAILURE_CODES.has(lastErrorCode)) {
          console.log(`${logPrefix} definite failure (${lastErrorCode}), stopping retries`);
          break;
        } else if (lastErrorCode === EMAIL_ERROR_CODES.CONNECTION_TIMEOUT || lastErrorCode === EMAIL_ERROR_CODES.CONNECTION_FAILED) {
          console.log(`${logPrefix} ambiguous failure (${lastErrorCode}), stopping retries but PRESERVING idempotency key`);
          break;
        } else {
          console.log(`${logPrefix} non-retryable error (${lastErrorCode}), stopping retries`);
          break;
        }
      }
    }

    return { sent: false, skipped: false, error: lastError?.message || 'Brevo API delivery failed', errorCode: lastErrorCode };
  }
}

module.exports = { EmailIdempotencyStore, EmailSender, EMAIL_ERROR_CODES, DEFINITE_FAILURE_CODES, IDEMPOTENCY_TTL_MS, LEASE_DURATION_MS, getErrorCode, isRetryable };