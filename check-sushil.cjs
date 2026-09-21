require('dotenv').config({ path: './backend/.env' });

const pool = require('./backend/src/db');

(async () => {
  try {
    const result = await pool.query(`
      SELECT
        u.id AS user_id,
        u.name,
        u.email,
        u.kyc_status,
        k.id AS kyc_id,
        k.status AS kyc_status,
        k.submitted_at
      FROM users u
      LEFT JOIN kyc_records k ON k.user_id = u.id
      WHERE LOWER(u.email) = LOWER('bajajsushil64@gmail.com')
    `);

    console.table(result.rows);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
