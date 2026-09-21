require('dotenv').config();
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

async function check() {
  const r = await pool.query(`
    SELECT
      COUNT(*) as total,
      COUNT(aadhaar_front_path) as has_af_path,
      COUNT(aadhaar_front_data) as has_af_data,
      COUNT(pan_card_data) as has_pan_data,
      COUNT(aadhaar_front_name) as has_af_name
    FROM kyc_records
  `);
  console.log('Counts across all kyc_records:');
  console.log(r.rows[0]);

  const sample = await pool.query(`
    SELECT id, user_id, aadhaar_front_name, aadhaar_front_size,
           CASE WHEN aadhaar_front_data IS NOT NULL THEN length(aadhaar_front_data) ELSE NULL END as af_data_len,
           aadhaar_front_path
    FROM kyc_records
    WHERE aadhaar_front_data IS NOT NULL OR aadhaar_front_name IS NOT NULL
    LIMIT 3
  `);
  console.log('\nSample records with docs:');
  console.log(sample.rows);
  await pool.end();
}
check().catch(e => { console.error(e); pool.end(); });
