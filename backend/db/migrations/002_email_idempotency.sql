-- ============================================================
-- Migration: 002_email_idempotency.sql
-- PostgreSQL-backed email idempotency with lease tokens & terminal protection
-- ============================================================

-- Reuse existing update_updated_at() function from schema.sql
-- CREATE OR REPLACE FUNCTION update_updated_at() ...

-- ─── EMAIL IDEMPOTENCY KEYS TABLE ───────────────────────────────
CREATE TABLE email_idempotency_keys (
  dedupe_key           VARCHAR(200) PRIMARY KEY,           -- e.g., 'kyc-submitted:42'
  idempotency_key      UUID NOT NULL UNIQUE,               -- Brevo idempotencyKey (random UUID v4, generated ONCE)
  status               VARCHAR(20) NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending','sent','failed','uncertain')),
  lease_token          UUID,                               -- Unique per reservation attempt
  lease_until          TIMESTAMPTZ,                        -- Lease expiration
  brevo_message_id     VARCHAR(255),                       -- Brevo response messageId (if available)
  brevo_response       JSONB,                              -- Full Brevo response for audit
  error_code           VARCHAR(50),                        -- EMAIL_ERROR_CODES on failure
  error_message        TEXT,                               -- Error details
  attempt_count        INT NOT NULL DEFAULT 0,             -- Total attempts made
  first_attempt_at     TIMESTAMPTZ,                        -- NEVER CHANGES - Brevo window anchor
  last_attempt_at      TIMESTAMPTZ,                        -- Last attempt timestamp
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for finding stale leases and uncertain records
CREATE INDEX idx_email_idempotency_status_updated
  ON email_idempotency_keys (status, updated_at)
  WHERE status IN ('pending','uncertain');

-- Index for lease cleanup by token
CREATE INDEX idx_email_idempotency_lease
  ON email_idempotency_keys (lease_token, lease_until)
  WHERE lease_token IS NOT NULL;

-- ─── TRIGGER: auto-update updated_at ───────────────────────────
CREATE TRIGGER email_idempotency_keys_updated_at
  BEFORE UPDATE ON email_idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── LEASE CLEANUP FUNCTION ────────────────────────────────────
CREATE OR REPLACE FUNCTION cleanup_expired_leases()
RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
  expired_count INTEGER;
BEGIN
  -- Release expired leases ONLY - NEVER change status
  UPDATE email_idempotency_keys
  SET lease_token = NULL,
      lease_until = NULL,
      updated_at = NOW()
  WHERE lease_token IS NOT NULL
    AND lease_until < NOW()
    AND status = 'pending';

  GET DIAGNOSTICS expired_count = ROW_COUNT;

  -- Mark records older than 30 minutes as uncertain
  UPDATE email_idempotency_keys
  SET status = 'uncertain',
      lease_token = NULL,
      lease_until = NULL,
      updated_at = NOW()
  WHERE status = 'pending'
    AND first_attempt_at IS NOT NULL
    AND first_attempt_at < NOW() - INTERVAL '30 minutes';

  RETURN expired_count;
END;
$$;

-- ─── ATOMIC RESERVATION WITH LEASE TOKEN ────────────────────────
-- Returns: (idempotency_key, acquired, status, message)
CREATE OR REPLACE FUNCTION reserve_email_event(
  p_dedupe_key     VARCHAR(200),
  p_lease_token    UUID,                         -- Unique per attempt
  p_lease_duration INTERVAL DEFAULT INTERVAL '5 minutes',
  p_idempotency_key UUID DEFAULT gen_random_uuid()
) RETURNS TABLE (
  idempotency_key UUID,
  acquired        BOOLEAN,
  status          VARCHAR(20),
  message         TEXT
) LANGUAGE plpgsql AS $$
BEGIN
  WITH upsert AS (
    INSERT INTO email_idempotency_keys (dedupe_key, idempotency_key, status, lease_token, lease_until, attempt_count, first_attempt_at, last_attempt_at)
    VALUES (p_dedupe_key, p_idempotency_key, 'pending', p_lease_token, NOW() + p_lease_duration, 1, NOW(), NOW())
    ON CONFLICT (dedupe_key) DO UPDATE SET
      -- Only allow lease acquisition if:
      -- 1. No existing lease (lease_token IS NULL) OR lease expired (lease_until < NOW)
      -- 2. Status is 'pending' (NOT sent, NOT uncertain, NOT failed)
      lease_token = CASE
        WHEN email_idempotency_keys.lease_token IS NULL
             OR email_idempotency_keys.lease_until < NOW()
        THEN p_lease_token
        ELSE email_idempotency_keys.lease_token
      END,
      lease_until = CASE
        WHEN email_idempotency_keys.lease_token IS NULL
             OR email_idempotency_keys.lease_until < NOW()
        THEN NOW() + p_lease_duration
        ELSE email_idempotency_keys.lease_until
      END,
      attempt_count = email_idempotency_keys.attempt_count + 1,
      last_attempt_at = NOW(),
      updated_at = NOW()
    -- ONLY acquire lease on PENDING records with no valid lease
    WHERE (email_idempotency_keys.lease_token IS NULL
           OR email_idempotency_keys.lease_until < NOW())
      AND email_idempotency_keys.status = 'pending'
    RETURNING email_idempotency_keys.idempotency_key,
              email_idempotency_keys.lease_token,
              email_idempotency_keys.status,
              (xmax = 0) AS is_new
  )
  SELECT
    u.idempotency_key,
    (u.lease_token = p_lease_token AND u.status = 'pending') AS acquired,
    u.status,
    CASE
      WHEN u.is_new THEN 'new_event_created'
      WHEN u.lease_token = p_lease_token AND u.status = 'pending' THEN 'lease_acquired'
      ELSE 'lease_held_by_other_or_not_pending'
    END AS message
  FROM upsert u;
END;
$$;

-- ─── LEASE HEARTBEAT / EXTENSION (CONDITIONAL ON TOKEN) ────────
CREATE OR REPLACE FUNCTION extend_email_lease(
  p_dedupe_key  VARCHAR(200),
  p_lease_token UUID,
  p_extension   INTERVAL DEFAULT INTERVAL '5 minutes'
) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE
  updated_count INTEGER;
BEGIN
  UPDATE email_idempotency_keys
  SET lease_until = NOW() + p_extension,
      updated_at = NOW()
  WHERE dedupe_key = p_dedupe_key
    AND lease_token = p_lease_token        -- MUST match exact token
    AND lease_until > NOW()
    AND status = 'pending';                -- ONLY extend pending leases

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN updated_count > 0;
END;
$$;

-- ─── RELEASE LEASE (CONDITIONAL ON TOKEN, NEVER CHANGES STATUS) ─
CREATE OR REPLACE FUNCTION release_email_lease(
  p_dedupe_key  VARCHAR(200),
  p_lease_token UUID
) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE
  updated_count INTEGER;
BEGIN
  UPDATE email_idempotency_keys
  SET lease_token = NULL,
      lease_until = NULL,
      updated_at = NOW()
  WHERE dedupe_key = p_dedupe_key
    AND lease_token = p_lease_token;       -- MUST match exact token

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN updated_count > 0;
END;
$$;

-- ─── RECORD SEND RESULT (CONDITIONAL ON TOKEN) ─────────────────
CREATE OR REPLACE FUNCTION record_email_result(
  p_dedupe_key        VARCHAR(200),
  p_lease_token       UUID,
  p_status            VARCHAR(20),          -- 'sent' | 'failed' | 'uncertain'
  p_brevo_message_id  VARCHAR(255) DEFAULT NULL,
  p_brevo_response    JSONB DEFAULT NULL,
  p_error_code        VARCHAR(50) DEFAULT NULL,
  p_error_message     TEXT DEFAULT NULL
) RETURNS TABLE (
  success BOOLEAN,
  message TEXT
) LANGUAGE plpgsql AS $$
BEGIN
  UPDATE email_idempotency_keys
  SET status = p_status,
      brevo_message_id = COALESCE(p_brevo_message_id, brevo_message_id),
      brevo_response = COALESCE(p_brevo_response, brevo_response),
      error_code = p_error_code,
      error_message = p_error_message,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = NOW()
  WHERE dedupe_key = p_dedupe_key
    AND lease_token = p_lease_token;       -- MUST own the lease

  IF FOUND THEN
    RETURN QUERY SELECT true, 'recorded';
  ELSE
    RETURN QUERY SELECT false, 'no_lease_ownership_or_not_found';
  END IF;
END;
$$;

-- ─── HANDLE BREVO DUPLICATE_PARAMETER (CONDITIONAL ON TOKEN) ────
CREATE OR REPLACE FUNCTION record_brevo_duplicate(
  p_dedupe_key       VARCHAR(200),
  p_lease_token      UUID,
  p_brevo_response   JSONB
) RETURNS TABLE (
  success BOOLEAN,
  message TEXT
) LANGUAGE plpgsql AS $$
BEGIN
  UPDATE email_idempotency_keys
  SET status = 'uncertain',           -- duplicate_parameter = prior acceptance, outcome unknown
      brevo_response = p_brevo_response,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = NOW()
  WHERE dedupe_key = p_dedupe_key
    AND lease_token = p_lease_token;       -- MUST own the lease

  IF FOUND THEN
    RETURN QUERY SELECT true, 'duplicate_response_recorded';
  ELSE
    RETURN QUERY SELECT false, 'no_lease_ownership_or_not_found';
  END IF;
END;
$$;

-- ─── EXPLICIT RETRY FOR FAILED RECORDS (ADMIN/RECONCILIATION) ───
-- Creates a NEW lease token for a retry attempt on a FAILED record
CREATE OR REPLACE FUNCTION retry_failed_event(
  p_dedupe_key     VARCHAR(200),
  p_lease_token    UUID,
  p_lease_duration INTERVAL DEFAULT INTERVAL '5 minutes'
) RETURNS TABLE (
  idempotency_key UUID,
  acquired        BOOLEAN,
  message         TEXT
) LANGUAGE plpgsql AS $$
BEGIN
  UPDATE email_idempotency_keys
  SET lease_token = p_lease_token,
      lease_until = NOW() + p_lease_duration,
      status = 'pending',               -- Move from failed -> pending for retry
      attempt_count = attempt_count + 1,
      last_attempt_at = NOW(),
      updated_at = NOW()
  WHERE dedupe_key = p_dedupe_key
    AND status = 'failed';              -- ONLY failed records can be explicitly retried

  IF FOUND THEN
    RETURN QUERY SELECT idempotency_key, true, 'failed_retry_started';
  ELSE
    RETURN QUERY SELECT NULL::UUID, false, 'not_found_or_not_failed';
  END IF;
END;
$$;

-- ─── EXPLICIT RECONCILIATION FOR UNCERTAIN (ADMIN/RECONCILIATION) ─
-- Allows an uncertain event to be retried (if within 30-min window) or marked resolved
CREATE OR REPLACE FUNCTION reconcile_uncertain_event(
  p_dedupe_key     VARCHAR(200),
  p_lease_token    UUID,
  p_action         VARCHAR(20),         -- 'retry' | 'mark_sent' | 'mark_failed'
  p_lease_duration INTERVAL DEFAULT INTERVAL '5 minutes'
) RETURNS TABLE (
  idempotency_key UUID,
  success         BOOLEAN,
  message         TEXT
) LANGUAGE plpgsql AS $$
DECLARE
  v_status VARCHAR(20);
  v_first_attempt TIMESTAMPTZ;
BEGIN
  SELECT status, first_attempt_at INTO v_status, v_first_attempt
  FROM email_idempotency_keys
  WHERE dedupe_key = p_dedupe_key;

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::UUID, false, 'not_found';
  END IF;

  IF v_status != 'uncertain' THEN
    RETURN QUERY SELECT NULL::UUID, false, 'not_uncertain';
  END IF;

  -- Brevo 30-min window check from FIRST_ATTEMPT
  IF v_first_attempt IS NOT NULL AND v_first_attempt < NOW() - INTERVAL '30 minutes' THEN
    IF p_action = 'retry' THEN
      RETURN QUERY SELECT NULL::UUID, false, 'brevo_window_expired_cannot_retry';
    END IF;
  END IF;

  IF p_action = 'retry' THEN
    UPDATE email_idempotency_keys
    SET lease_token = p_lease_token,
        lease_until = NOW() + p_lease_duration,
        status = 'pending',
        attempt_count = attempt_count + 1,
        last_attempt_at = NOW(),
        updated_at = NOW()
    WHERE dedupe_key = p_dedupe_key;
    RETURN QUERY SELECT idempotency_key, true, 'uncertain_retry_started';

  ELSIF p_action = 'mark_sent' THEN
    UPDATE email_idempotency_keys
    SET status = 'sent',
        lease_token = NULL,
        lease_until = NULL,
        updated_at = NOW()
    WHERE dedupe_key = p_dedupe_key;
    RETURN QUERY SELECT idempotency_key, true, 'uncertain_marked_sent';

  ELSIF p_action = 'mark_failed' THEN
    UPDATE email_idempotency_keys
    SET status = 'failed',
        lease_token = NULL,
        lease_until = NULL,
        updated_at = NOW()
    WHERE dedupe_key = p_dedupe_key;
    RETURN QUERY SELECT idempotency_key, true, 'uncertain_marked_failed';

  ELSE
    RETURN QUERY SELECT NULL::UUID, false, 'invalid_action';
  END IF;
END;
$$;

-- ─── PROTECT IMMUTABLE FIELDS ──────────────────────────────────
-- Prevent idempotency_key and first_attempt_at from being modified after creation
CREATE OR REPLACE FUNCTION protect_immutable_fields()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- Prevent idempotency_key changes
  IF OLD.idempotency_key IS DISTINCT FROM NEW.idempotency_key THEN
    RAISE EXCEPTION 'idempotency_key is immutable and cannot be changed';
  END IF;

  -- Prevent first_attempt_at changes once set
  IF OLD.first_attempt_at IS NOT NULL AND OLD.first_attempt_at IS DISTINCT FROM NEW.first_attempt_at THEN
    RAISE EXCEPTION 'first_attempt_at is immutable and cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER email_idempotency_protect_immutable
  BEFORE UPDATE ON email_idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION protect_immutable_fields();