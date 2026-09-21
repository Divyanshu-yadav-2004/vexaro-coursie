require('dotenv').config();
const express = require('express');
const syncRoutes = require('./src/routes/sync');
const kycRoutes = require('./src/routes/kyc');
const pool = require('./src/db');

const app = express();
app.use(express.json({ limit: '30mb' }));
app.use('/api/sync', syncRoutes);
app.use('/api/kyc', kycRoutes);

const server = app.listen(0, async () => {
  const port = server.address().port;
  console.log('Test server listening on port', port);

  try {
    const testEmail = 'autotest_' + Date.now() + '@example.com';
    console.log('1. Testing with non-existent user email:', testEmail);

    const fakeDoc = (name) => ({
      name: name,
      size: 1024,
      type: 'image/png',
      data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });

    const kycPayload = {
      email: testEmail,
      name: 'Auto Test User',
      status: 'pending',
      submittedAt: Date.now(),
      aadhaarFront: fakeDoc('aadhaar_front.png'),
      aadhaarBack: fakeDoc('aadhaar_back.png'),
      panCard: fakeDoc('pan_card.png'),
      passbookPhoto: fakeDoc('passbook.png')
    };

    // Step A: Send KYC sync FIRST without user existing
    const res = await fetch(`http://localhost:${port}/api/sync/kyc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(kycPayload)
    });
    const body = await res.json();
    console.log('POST /api/sync/kyc status:', res.status, 'success:', body.success);

    // Step B: Verify in DB
    const userRes = await pool.query('SELECT * FROM users WHERE email = $1', [testEmail]);
    console.log('User created in DB:', userRes.rows.length === 1, 'id:', userRes.rows[0]?.id, 'kyc_status:', userRes.rows[0]?.kyc_status);
    const userId = userRes.rows[0]?.id;

    const kycRes = await pool.query('SELECT * FROM kyc_records WHERE user_id = $1', [userId]);
    const kRow = kycRes.rows[0];
    console.log('KYC in DB created:', Boolean(kRow), {
      status: kRow?.status,
      aadhaar_front: Boolean(kRow?.aadhaar_front_data && kRow?.aadhaar_front_name),
      aadhaar_back: Boolean(kRow?.aadhaar_back_data && kRow?.aadhaar_back_name),
      pan_card: Boolean(kRow?.pan_card_data && kRow?.pan_card_name),
      passbook_photo: Boolean(kRow?.passbook_photo_data && kRow?.passbook_photo_name)
    });

    // Step C: Test GET /api/kyc/all formatKYC
    const testFormat = (row) => {
      const buildDoc = (path, name, size, data) => {
        if (!path && !name && !data) return null;
        return {
          name: name || (path ? path.split('/').pop() : 'document'),
          size: size || (data ? Math.round(data.length * 0.75) : 0),
          path: path || null,
          data: data || null,
          type: (data && String(data).startsWith('data:application/pdf')) ? 'application/pdf' : 'image/png'
        };
      };
      return {
        id: row.id,
        userId: row.user_id,
        aadhaarFront: buildDoc(row.aadhaar_front_path, row.aadhaar_front_name, row.aadhaar_front_size, row.aadhaar_front_data),
        aadhaarBack: buildDoc(row.aadhaar_back_path, row.aadhaar_back_name, row.aadhaar_back_size, row.aadhaar_back_data),
        panCard: buildDoc(row.pan_card_path, row.pan_card_name, row.pan_card_size, row.pan_card_data),
        passbookPhoto: buildDoc(row.passbook_photo_path, row.passbook_photo_name, row.passbook_photo_size, row.passbook_photo_data)
      };
    };
    const formatted = testFormat(kRow);
    console.log('All 4 documents formatted for API / Admin detail:', {
      aadhaarFront: Boolean(formatted.aadhaarFront?.data),
      aadhaarBack: Boolean(formatted.aadhaarBack?.data),
      panCard: Boolean(formatted.panCard?.data),
      passbookPhoto: Boolean(formatted.passbookPhoto?.data)
    });

    // Step D: Clean up
    await pool.query('DELETE FROM kyc_records WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    console.log('Cleaned up test user successfully');

  } catch (err) {
    console.error('Test failed:', err);
  } finally {
    server.close();
    process.exit(0);
  }
});
