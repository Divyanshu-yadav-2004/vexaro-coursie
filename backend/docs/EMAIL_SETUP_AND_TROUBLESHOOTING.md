# Vexaro Email System — Setup & Troubleshooting Guide

## Overview

The Vexaro KYC Backend uses a centralized `EmailService` class (in `src/services/email.js`) for all transactional and notification emails. It is built on **Nodemailer** with connection pooling, structured error categorization, exponential backoff retries, and in-memory deduplication.

---

## Required Environment Variables

### Primary SMTP Configuration (Recommended)

| Variable | Description | Example |
|----------|-------------|---------|
| `SMTP_HOST` | SMTP server hostname | `smtp.gmail.com` |
| `SMTP_PORT` | SMTP server port | `465` (SSL) or `587` (STARTTLS) |
| `SMTP_SECURE` | Use TLS/SSL (`true` for port 465, `false` for 587) | `true` |
| `SMTP_USER` | SMTP authentication username (usually your email) | `vexarocouriersolution@gmail.com` |
| `SMTP_PASSWORD` | SMTP password or App Password (no spaces) | `nvijesqvaoniarku` |
| `SMTP_FROM_NAME` | Display name in From header | `Vexaro` |
| `SMTP_FROM_EMAIL` | Sender email address | `vexarocouriersolution@gmail.com` |

### Legacy EMAIL_* Prefixed Variables (Supported for Backward Compatibility)

| Variable | Maps To |
|----------|---------|
| `EMAIL_HOST` | `SMTP_HOST` |
| `EMAIL_PORT` | `SMTP_PORT` |
| `EMAIL_SECURE` | `SMTP_SECURE` |
| `EMAIL_USER` | `SMTP_USER` |
| `EMAIL_PASS` | `SMTP_PASSWORD` |
| `EMAIL_FROM_NAME` | `SMTP_FROM_NAME` |
| `EMAIL_FROM_ADDRESS` | `SMTP_FROM_EMAIL` |

### Additional Email Settings

| Variable | Description | Default |
|----------|-------------|---------|
| `APP_BASE_URL` | Base URL for CTA links in emails | `https://vexaro.co.in` |
| `VEXARO_SUPPORT_EMAIL` | Support email shown in footers | `vexarocouriersolution@gmail.com` |
| `VEXARO_LOGO_URL` | Logo image URL for email templates | GitHub raw asset URL |
| `VEXARO_PORTAL_URL` | Alternative portal URL | `APP_BASE_URL` |

---

## Gmail App Password Setup

If using Gmail SMTP (`smtp.gmail.com`):

1. Enable **2-Step Verification** on your Google Account
2. Go to **App Passwords**: https://myaccount.google.com/apppasswords
3. Create a new app password for "Mail" → "Other" → name it "Vexaro Backend"
4. Copy the **16-character password** (remove all spaces)
5. Set `SMTP_PASSWORD` to this value (no spaces)

**Important**: The code automatically strips spaces from the password, but it's best to store it without spaces.

---

## Railway Deployment Configuration

In Railway project → Variables, add all SMTP variables:

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=vexarocouriersolution@gmail.com
SMTP_PASSWORD=your16charapppassword
SMTP_FROM_NAME=Vexaro
SMTP_FROM_EMAIL=vexarocouriersolution@gmail.com
APP_BASE_URL=https://vexaro.co.in
VEXARO_SUPPORT_EMAIL=vexarocouriersolution@gmail.com
```

**Do not** commit `.env` to git. Use Railway's variable UI.

---

## Email Templates

The system sends 6 types of emails:

| Type | Trigger | Function |
|------|---------|----------|
| Welcome | User registration | `sendWelcomeEmail()` |
| KYC Submitted | KYC submission | `sendKycSubmittedEmail()` |
| KYC Approved | Admin approves KYC | `sendKycApprovedEmail()` |
| KYC Rejected | Admin rejects KYC | `sendKycRejectedEmail()` |
| Password Reset | Forgot password flow | `sendPasswordResetEmail()` |
| Security Notification | Login/new device | `sendSecurityNotificationEmail()` |

All templates are self-contained HTML with inline CSS, responsive design, and Outlook/MSO fallbacks.

---

## Health Check Endpoint

### `GET /api/email/health`

Returns email system status **without exposing secrets**.

**Response (healthy):**
```json
{
  "status": "healthy",
  "timestamp": "2024-01-15T10:30:00.000Z",
  "connectivity": {
    "reachable": true,
    "authenticated": true,
    "latencyMs": 142
  },
  "configuration": {
    "configured": true,
    "host": "[configured]",
    "port": 465,
    "secure": true
  },
  "details": "SMTP connection verified (142ms)"
}
```

**Response (unhealthy):**
```json
{
  "status": "auth_failed",
  "timestamp": "2024-01-15T10:30:00.000Z",
  "connectivity": { "reachable": true, "authenticated": false, "latencyMs": null },
  "configuration": { "configured": true, "host": "[configured]", "port": 465, "secure": true },
  "details": "SMTP authentication failed"
}
```

**Status Values:**
- `healthy` — SMTP reachable and authenticated
- `misconfigured` — Missing required env vars
- `auth_failed` — Credentials invalid/revoked
- `timeout` — Connection timeout
- `unreachable` — Server unreachable (network/DNS)
- `error` — Other verification error

**Note**: This endpoint is **public** (no auth) but returns no sensitive data. Results are cached for 60 seconds.

---

## Testing Email Delivery

### 1. Automated Tests (Mocked SMTP)

```bash
cd backend
npm test
```
Runs all tests including `test/email.test.js` with mocked Nodemailer.

### 2. Manual Test via API (Admin Only in Production)

```bash
curl -X POST https://your-api.railway.app/api/email/test \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <admin-jwt>" \
  -d '{
    "email": "your-test@email.com",
    "type": "welcome",
    "name": "Test User"
  }'
```

**Available types:** `welcome`, `submitted`, `approved`, `rejected`, `password_reset`, `security`, `test`

### 3. Preview Templates in Browser

```
https://your-api.railway.app/api/email/preview?type=welcome
https://your-api.railway.app/api/email/preview?type=approved
https://your-api.railway.app/api/email/preview?type=rejected
```
(Requires admin auth in production)

### 4. Health Check

```bash
curl https://your-api.railway.app/api/email/health
```

---

## Common Errors & Solutions

| Error | Cause | Solution |
|-------|-------|----------|
| `AUTH_FAILED` | Wrong password, App Password revoked, 2FA not enabled | Regenerate Gmail App Password; ensure 2FA is on |
| `CONNECTION_TIMEOUT` | Firewall blocking port 465/587, wrong host/port | Verify Railway allows outbound SMTP; check host/port |
| `CONNECTION_FAILED` | DNS failure, network issue | Check `SMTP_HOST` spelling; try `telnet smtp.gmail.com 465` |
| `INVALID_RECIPIENT` | Typo in email, mailbox doesn't exist | Validate email format before sending |
| `RATE_LIMITED` | Too many emails sent quickly | Nodemailer pool limits to 10/sec; wait or upgrade plan |
| `TEMPORARY_REJECTION` | Greylisting, server busy | Automatic retry with backoff (3 attempts) |
| `CONFIG_ERROR` | Missing env vars | Set all required `SMTP_*` variables in Railway |
| `TEMPLATE_ERROR` | Missing template variables | Check template builder receives all required params |

---

## Troubleshooting Steps

### 1. Verify Configuration
```bash
curl https://your-api.railway.app/api/email/health
```
Check `status` and `details`.

### 2. Check Logs
Railway logs show:
```
[EMAIL] Welcome email sent successfully: <msg-id@domain>
[EMAIL ERROR] Send attempt 1 failed for user@domain: Connection timeout (code: CONNECTION_TIMEOUT)
```

### 3. Test SMTP Connectivity (from Railway shell)
```bash
# If Railway provides shell access
nc -zv smtp.gmail.com 465
# or
openssl s_client -connect smtp.gmail.com:465 -crlf
```

### 4. Verify App Password
- Log into Gmail with the account
- Check Security → App Passwords → ensure it exists and hasn't been revoked
- Generate new one if needed

### 5. Check Railway Network
- Railway allows outbound connections on standard ports
- If using custom SMTP, ensure it's not blocking Railway IPs

---

## Security Requirements

1. **Never commit credentials** to git (`.env` is in `.gitignore`)
2. **Use App Passwords**, not account passwords
3. **Rotate credentials** every 90 days
4. **TLS verification enabled** (`rejectUnauthorized: true` in code)
5. **Connection pooling** limits concurrent connections (max 5)
6. **Rate limiting** built into transporter (10 emails/second)
7. **Health endpoint** exposes no secrets

---

## Credential Rotation Procedure

1. Generate new Gmail App Password
2. Update `SMTP_PASSWORD` in Railway Variables
3. Redeploy backend (or wait for auto-redeploy)
4. Verify with `GET /api/email/health`
5. Send test email via `POST /api/email/test`
6. Revoke old App Password in Google Account

---

## Architecture Notes

### Connection Pooling
- Single `Transporter` instance with pool (`maxConnections: 5`)
- Reused across all email sends
- Created at startup via `EmailService.initialize()`

### Retry Logic
- Max 3 attempts (1 initial + 2 retries)
- Exponential backoff: ~1s, ~2s + jitter (0-500ms)
- Only retries on: `CONNECTION_FAILED`, `CONNECTION_TIMEOUT`, `RATE_LIMITED`, `TEMPORARY_REJECTION`
- **Never retries**: `AUTH_FAILED`, `INVALID_RECIPIENT`, `CONFIG_ERROR`

### Deduplication
- In-memory `Map` with 30-second window
- Keyed by `dedupeKey` (e.g., `welcome:123:user@domain.com`)
- Prevents duplicate sends from rapid retries or double-clicks
- Auto-cleans entries older than 60 seconds

### Error Categorization
Structured error codes (`EMAIL_ERROR_CODES`) enable:
- Proper retry decisions
- Alerting on specific failure types
- Debugging without exposing SMTP details

---

## File Locations

| File | Purpose |
|------|---------|
| `src/services/email.js` | Core EmailService class & send functions |
| `src/routes/email.js` | REST endpoints: `/health`, `/test`, `/preview` |
| `test/email.test.js` | Automated tests (mocked SMTP) |
| `.env.example` | Template for required variables |
| `docs/EMAIL_SETUP_AND_TROUBLESHOOTING.md` | This file |

---

## Support

For email delivery issues:
1. Check `/api/email/health` status
2. Review Railway logs for `[EMAIL]` entries
3. Verify SMTP credentials in Railway Variables
4. Test with a known-good recipient address
5. Contact Vexaro support if issue persists