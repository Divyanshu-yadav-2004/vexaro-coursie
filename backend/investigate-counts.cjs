require('dotenv').config();
const { Pool } = require('pg');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

async function main() {
  try {
    const res = await pool.query('SELECT * FROM users ORDER BY id ASC');
    const users = res.rows;

    const kycRes = await pool.query('SELECT * FROM kyc_records ORDER BY id ASC');
    const kycs = kycRes.rows;

    console.log('Total users:', users.length);
    console.log('Total kyc:', kycs.length);

    // Let's test combinations of properties on users to see which one equals 55
    const checks = [
      { name: 'role == user', fn: u => u.role === 'user' },
      { name: 'role == user && kyc_status == approved', fn: u => u.role === 'user' && u.kyc_status === 'approved' },
      { name: 'role == user && has KYC row', fn: u => u.role === 'user' && kycs.some(k => k.user_id === u.id) },
      { name: 'role == user && has KYC row && KYC status approved', fn: u => u.role === 'user' && kycs.some(k => k.user_id === u.id && k.status === 'approved') },
      { name: 'has mobile && role == user', fn: u => u.role === 'user' && Boolean(u.mobile) },
      { name: 'created_by == self', fn: u => u.created_by === 'self' },
      { name: 'created_by == self && role == user', fn: u => u.created_by === 'self' && u.role === 'user' },
      { name: 'created_by == self && kyc_status == approved', fn: u => u.created_by === 'self' && u.kyc_status === 'approved' },
      { name: 'id <= 70', fn: u => u.id <= 70 },
      { name: 'created before 2026-09-01', fn: u => new Date(u.created_at) < new Date('2026-09-01') },
      { name: 'created before 2026-09-01 && role == user', fn: u => u.role === 'user' && new Date(u.created_at) < new Date('2026-09-01') },
      { name: 'created before 2026-08-31', fn: u => new Date(u.created_at) < new Date('2026-08-31') },
      { name: 'created before 2026-08-31 && role == user', fn: u => u.role === 'user' && new Date(u.created_at) < new Date('2026-08-31') },
    ];

    for (const c of checks) {
      const match = users.filter(c.fn);
      console.log(`${c.name}: ${match.length}`);
    }

  } catch (e) {
    console.error(e);
  } finally {
    await pool.end();
  }
}
main();
