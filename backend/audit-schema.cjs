require('dotenv').config();
const pool = require('./src/db');

async function auditSchema() {
  const kycCols = await pool.query(`
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_name = 'kyc_records'
    ORDER BY ordinal_position
  `);
  console.log('--- kyc_records Columns ---');
  console.table(kycCols.rows);

  const dupCheck = await pool.query(`
    SELECT user_id, count(*)
    FROM kyc_records
    GROUP BY user_id
    HAVING count(*) > 1
  `);
  console.log('--- Duplicate user_ids in kyc_records ---');
  console.log(dupCheck.rows);

  const constraints = await pool.query(`
    SELECT conname, contype, pg_get_constraintdef(c.oid) as def
    FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE conrelid = 'kyc_records'::regclass
  `);
  console.log('--- Constraints on kyc_records ---');
  console.table(constraints.rows);

  await pool.end();
  process.exit(0);
}

auditSchema().catch(err => {
  console.error(err);
  process.exit(1);
});
