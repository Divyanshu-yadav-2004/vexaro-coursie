require('dotenv').config();
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

async function main() {
  // Step 1: Get user record
  const userRes = await pool.query(
    `SELECT id, name, email, kyc_status, state, created_at FROM users WHERE LOWER(email) = LOWER('bajajsushil64@gmail.com')`
  );
  if (userRes.rows.length === 0) {
    console.log('USER: MISSING from database');
    await pool.end(); return;
  }
  const user = userRes.rows[0];
  console.log('USER RECORD:');
  console.log('  id:', user.id);
  console.log('  name:', user.name);
  console.log('  email:', user.email);
  console.log('  kyc_status:', user.kyc_status);
  console.log('  status:', user.status);
  console.log('  created_at:', user.created_at);

  // Step 2: Get KYC record with document metadata (no actual data)
  const kycRes = await pool.query(`
    SELECT
      id,
      user_id,
      status,
      submitted_at,
      reviewed_at,
      aadhaar_front_name,
      aadhaar_front_size,
      CASE WHEN aadhaar_front_data IS NOT NULL AND aadhaar_front_data != '' THEN 'PRESENT' ELSE 'MISSING' END AS aadhaar_front_status,
      aadhaar_back_name,
      aadhaar_back_size,
      CASE WHEN aadhaar_back_data IS NOT NULL AND aadhaar_back_data != '' THEN 'PRESENT' ELSE 'MISSING' END AS aadhaar_back_status,
      pan_card_name,
      pan_card_size,
      CASE WHEN pan_card_data IS NOT NULL AND pan_card_data != '' THEN 'PRESENT' ELSE 'MISSING' END AS pan_card_status,
      passbook_photo_name,
      passbook_photo_size,
      CASE WHEN passbook_photo_data IS NOT NULL AND passbook_photo_data != '' THEN 'PRESENT' ELSE 'MISSING' END AS passbook_photo_status
    FROM kyc_records
    WHERE user_id = $1
  `, [user.id]);

  if (kycRes.rows.length === 0) {
    console.log('\nKYC RECORD: MISSING from kyc_records for user_id =', user.id);
    await pool.end(); return;
  }

  const kyc = kycRes.rows[0];
  console.log('\nKYC RECORD:');
  console.log('  kyc id:', kyc.id);
  console.log('  user_id:', kyc.user_id);
  console.log('  status:', kyc.status);
  console.log('  submitted_at:', kyc.submitted_at);
  console.log('  reviewed_at:', kyc.reviewed_at);
  console.log('\n  DOCUMENTS IN DATABASE:');
  console.log('  Aadhaar Front:', kyc.aadhaar_front_status, '| name:', kyc.aadhaar_front_name, '| size:', kyc.aadhaar_front_size, 'bytes');
  console.log('  Aadhaar Back: ', kyc.aadhaar_back_status,  '| name:', kyc.aadhaar_back_name,  '| size:', kyc.aadhaar_back_size,  'bytes');
  console.log('  PAN Card:     ', kyc.pan_card_status,      '| name:', kyc.pan_card_name,      '| size:', kyc.pan_card_size,      'bytes');
  console.log('  Passbook:     ', kyc.passbook_photo_status, '| name:', kyc.passbook_photo_name, '| size:', kyc.passbook_photo_size, 'bytes');

  await pool.end();
}

main().catch(e => { console.error(e); pool.end(); });
