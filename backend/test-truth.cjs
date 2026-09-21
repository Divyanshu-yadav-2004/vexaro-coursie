require('dotenv').config();
const pool = require('./src/db');
const express = require('express');

async function testSourceOfTruth() {
  console.log('=== TEST 1: DATABASE AS SOURCE OF TRUTH & BROWSER CACHE INDEPENDENCE ===');
  const testEmail = 'truth_test_' + Date.now() + '@example.com';
  
  const fakeDoc = (name) => ({
    name: name,
    size: 2048,
    type: 'image/png',
    data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9QzwAEjAwMDAwAFAcDAflQh0cAAAAASUVORK5CYII='
  });

  const syncKyc = require('./src/routes/sync');
  const app = express();
  app.use(express.json({ limit: '30mb' }));
  app.use('/api/sync', syncKyc);
  app.use('/api/kyc', require('./src/routes/kyc'));

  const server = app.listen(0, async () => {
    const port = server.address().port;

    // 1. Submit KYC via sync endpoint
    const res = await fetch(`http://localhost:${port}/api/sync/kyc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: testEmail,
        name: 'Truth Test User',
        status: 'pending',
        submittedAt: Date.now(),
        aadhaarFront: fakeDoc('af.png'),
        aadhaarBack: fakeDoc('ab.png'),
        panCard: fakeDoc('pan.png'),
        passbookPhoto: fakeDoc('pb.png')
      })
    });
    const resData = await res.json();
    console.log('Server response:', res.status, resData.success, 'syncConfirmed:', resData.data?.syncConfirmed);
    if (!resData.data?.syncConfirmed) throw new Error('syncConfirmed missing!');

    // 2. Clear browser storage simulation:
    console.log('Simulating complete wipe of browser storage, then retrieving fresh data from backend...');
    const syncGet = await fetch(`http://localhost:${port}/api/sync`);
    const syncGetData = await syncGet.json();

    const retrievedUser = syncGetData.users.find(u => u.email.toLowerCase() === testEmail.toLowerCase());
    const retrievedKyc = syncGetData.records.find(r => r.userId === retrievedUser?.id);

    console.log('Retrieved User from server after browser wipe:', Boolean(retrievedUser), {
      id: retrievedUser?.id,
      email: retrievedUser?.email,
      kycStatus: retrievedUser?.kycStatus
    });

    console.log('Retrieved KYC from server after browser wipe:', Boolean(retrievedKyc), {
      id: retrievedKyc?.id,
      status: retrievedKyc?.status,
      aadhaarFront: Boolean(retrievedKyc?.aadhaarFront?.data),
      aadhaarBack: Boolean(retrievedKyc?.aadhaarBack?.data),
      panCard: Boolean(retrievedKyc?.panCard?.data),
      passbookPhoto: Boolean(retrievedKyc?.passbookPhoto?.data)
    });

    // 3. Admin detail page simulation:
    const adminDetailDocsPresent = 
      Boolean(retrievedKyc?.aadhaarFront?.data) &&
      Boolean(retrievedKyc?.aadhaarBack?.data) &&
      Boolean(retrievedKyc?.panCard?.data) &&
      Boolean(retrievedKyc?.passbookPhoto?.data);
    console.log('Admin Detail Page Document Visibility Test:', adminDetailDocsPresent ? 'PASS' : 'FAIL');

    // 4. Test Idempotency: re-submit exact same KYC payload
    console.log('Testing Idempotency (resubmitting same KYC payload)...');
    const resRetry = await fetch(`http://localhost:${port}/api/sync/kyc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: testEmail,
        name: 'Truth Test User',
        status: 'pending',
        submittedAt: Date.now(),
        aadhaarFront: fakeDoc('af.png'),
        aadhaarBack: fakeDoc('ab.png'),
        panCard: fakeDoc('pan.png'),
        passbookPhoto: fakeDoc('pb.png')
      })
    });
    const retryData = await resRetry.json();
    console.log('Retry response:', resRetry.status, retryData.success, 'syncConfirmed:', retryData.data?.syncConfirmed);

    // Verify in PostgreSQL that no duplicate kyc_records row was created!
    const numericUserId = parseInt(retrievedUser.id.replace('u', ''), 10);
    const dbRows = await pool.query('SELECT count(*) FROM kyc_records WHERE user_id = $1', [numericUserId]);
    console.log('PostgreSQL kyc_records count for user (must be 1):', dbRows.rows[0].count);
    if (parseInt(dbRows.rows[0].count, 10) !== 1) throw new Error('Duplicate KYC record created in PostgreSQL!');

    // Cleanup test data
    await pool.query('DELETE FROM kyc_records WHERE user_id = $1', [numericUserId]);
    await pool.query('DELETE FROM users WHERE email = $1', [testEmail]);
    console.log('Cleaned up test record from PostgreSQL.');

    server.close();
    process.exit(0);
  });
}

testSourceOfTruth().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
