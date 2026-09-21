require('dotenv').config();
const express = require('express');
const syncRoutes = require('./src/routes/sync');
const http = require('http');

const app = express();
app.use(express.json());
app.use('/api/sync', syncRoutes);

const server = app.listen(0, async () => {
  const port = server.address().port;
  console.log('Test server listening on port', port);

  try {
    const res = await fetch(`http://localhost:${port}/api/sync`);
    const data = await res.json();
    console.log('GET /api/sync response:');
    console.log('  success:', data.success);
    console.log('  syncType:', data.syncType);
    console.log('  users count:', data.users?.length);
    console.log('  records count:', data.records?.length);
    console.log('  activities count:', data.activities?.length);

    // Users breakdown by role
    const roles = {};
    data.users.forEach(u => {
      roles[u.role] = (roles[u.role] || 0) + 1;
    });
    console.log('  users roles:', roles);

    // Users breakdown by kycStatus
    const kycStatuses = {};
    data.users.forEach(u => {
      kycStatuses[u.kycStatus] = (kycStatuses[u.kycStatus] || 0) + 1;
    });
    console.log('  users kycStatuses:', kycStatuses);

    // Records breakdown by status
    const recStatuses = {};
    data.records.forEach(r => {
      recStatuses[r.status] = (recStatuses[r.status] || 0) + 1;
    });
    console.log('  records statuses:', recStatuses);

  } catch (err) {
    console.error(err);
  } finally {
    server.close();
    process.exit(0);
  }
});
