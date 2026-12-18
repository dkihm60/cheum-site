// PostgreSQL 연결 (Lambda 실행 환경에서 재사용)
import pg from 'pg';

let pool = null;

export function getPool(env = process.env) {
  if (pool) return pool;
  const ssl = env.DB_SSL === 'false' ? false : { rejectUnauthorized: false }; // VPC 내부 RDS 연결(암호화)
  pool = new pg.Pool({
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 5432),
    database: env.DB_NAME || 'cheum',
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    ssl,
    max: 2,                       // Lambda 인스턴스당 소수의 연결만 사용 (RDS 연결 수 보호)
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 8000,
  });
  pool.on('error', (e) => console.error('pg pool error', e.message));
  return pool;
}

export async function closePool() {
  if (pool) { await pool.end(); pool = null; }
}
