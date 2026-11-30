require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const pool = require('./db');
const authRoutes = require('./routes/auth');
const kycRoutes  = require('./routes/kyc');
const userRoutes = require('./routes/users');
const syncRoutes  = require('./routes/sync');
const whatsappRoutes = require('./routes/whatsapp');
const emailRoutes = require('./routes/email');
const { getEmailService } = require('./services/email');

const app = express();
const PORT = process.env.PORT || 5000;
const BODY_LIMIT_MB = process.env.BODY_LIMIT_MB || 30;
const BODY_LIMIT = `${BODY_LIMIT_MB}mb`;

// ─── Email Service Startup Initialization ──────────────────────
const emailService = getEmailService();
if (emailService.isConfigured()) {
  console.log('[EMAIL] Email service initialized and ready');
} else {
  console.warn('[EMAIL] Email service not fully configured — check SMTP environment variables');
}

// ─── CORS ─────────────────────────────────────────────────────
const ALLOWED_ORIGINS = [
  // Production
  'https://vexaro.co.in',
  'http://vexaro.co.in',
  'https://www.vexaro.co.in',
  'http://www.vexaro.co.in',
  // Railway (frontend service, if served from Railway)
  'https://vexaro-coursie-production.up.railway.app',
  // Local development
  'http://localhost:5173',  // Vite dev server
  'http://localhost:3000',
  'http://localhost:4173',  // Vite preview
  'http://localhost:5500',  // VS Code Live Server
  'http://127.0.0.1:5500',  // VS Code Live Server loopback
];

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (mobile apps, curl, Postman, server-to-server)
    if (!origin) return callback(null, true);
    if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
    // Allow any *.railway.app subdomain (covers preview deployments)
    if (/\.railway\.app$/.test(origin)) return callback(null, true);
    callback(new Error(`CORS policy: origin '${origin}' is not allowed.`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// ─── Body Parsing ─────────────────────────────────────────────
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: BODY_LIMIT }));

// ─── Static: Serve Uploaded Files ────────────────────────────
// Files accessible at: GET /uploads/<filename>
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// ─── Routes ──────────────────────────────────────────────────
app.use('/api/auth',  authRoutes);
app.use('/api/kyc',   kycRoutes);
app.use('/api/users', userRoutes);
app.use('/api/sync',  syncRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/email', emailRoutes);

// ─── Health Check ────────────────────────────────────────────
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      status: 'ok',
      database: 'connected'
    });
  } catch (err) {
    res.status(500).json({
      status: 'error',
      database: 'disconnected',
      error: err.message
    });
  }
});

// ─── 404 Handler ─────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} not found` });
});

// ─── Global Error Handler ────────────────────────────────────
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    console.error('Request body too large:', {
      method: req.method,
      path: req.path,
      limit: BODY_LIMIT,
      length: err.length
    });
    return res.status(413).json({
      error: `Request body too large. Maximum size is ${BODY_LIMIT}`
    });
  }
  // Multer file size error
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      error: `File too large. Maximum size is ${process.env.MAX_FILE_SIZE_MB || 5}MB`
    });
  }
  // Multer file type error
  if (err.message && err.message.includes('Only JPG')) {
    return res.status(400).json({ error: err.message });
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ─── Start Server ────────────────────────────────────────────
const server = app.listen(PORT, () => {
  console.log(`
  ╔═══════════════════════════════════════╗
  ║  🚀 Vexaro KYC Backend Running        ║
  ║  Port: ${PORT}                           ║
  ║  Health: http://localhost:${PORT}/api/health ║
  ╚═══════════════════════════════════════╝
  `);
});

// Prevent unhandled errors/disconnects from crashing server
process.on('uncaughtException', (err) => {
  console.error('[SERVER ERROR] Uncaught exception:', err.message, err.code || '');
});

process.on('unhandledRejection', (reason) => {
  console.error('[SERVER ERROR] Unhandled promise rejection:', reason?.message || reason);
});

// ─── Graceful Shutdown ────────────────────────────────────────
async function shutdown(signal) {
  console.log(`\n[SERVER] ${signal} received, shutting down gracefully...`);
  server.close(async () => {
    console.log('[SERVER] HTTP server closed');
    try {
      await emailService.close();
      await pool.end();
      console.log('[SERVER] Database pool and email service closed');
      process.exit(0);
    } catch (err) {
      console.error('[SERVER] Error during shutdown:', err.message);
      process.exit(1);
    }
  });

  // Force close after 10 seconds
  setTimeout(() => {
    console.error('[SERVER] Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = app;
