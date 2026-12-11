const { Pool } = require('pg');
require('dotenv').config();

const isInternal = process.env.DATABASE_URL?.includes('railway.internal');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isInternal ? false : { rejectUnauthorized: false },
  max: 15,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
});

const initDB = async () => {
  const queryText = `
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) DEFAULT 'Kullanıcı',
      email VARCHAR(150) UNIQUE,
      password_hash TEXT,
      weekly_income DECIMAL(10, 2) DEFAULT 10000.00,
      payday_of_week INT DEFAULT 6,
      push_token TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE users ADD COLUMN IF NOT EXISTS name VARCHAR(100) DEFAULT 'Kullanıcı';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(150) UNIQUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS username VARCHAR(60) UNIQUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;

    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id) ON DELETE CASCADE,
      type VARCHAR(10) CHECK (type IN ('income', 'expense')),
      account_type VARCHAR(20) DEFAULT 'Banka',
      category VARCHAR(50) NOT NULL,
      amount DECIMAL(10, 2) NOT NULL,
      quantity INT DEFAULT 1,
      note TEXT,
      transaction_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS account_type VARCHAR(20) DEFAULT 'Banka';

    CREATE TABLE IF NOT EXISTS recurring_debts (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(100) NOT NULL,
      amount DECIMAL(10, 2) NOT NULL,
      paid_amount DECIMAL(10, 2) DEFAULT 0.00,
      due_day INT NOT NULL,
      due_date DATE,
      total_installments INT DEFAULT 1,
      current_installment INT DEFAULT 1,
      is_variable BOOLEAN DEFAULT FALSE,
      needs_update BOOLEAN DEFAULT FALSE,
      monthly_schedule JSONB DEFAULT '[]'::jsonb,
      is_paid BOOLEAN DEFAULT FALSE,
      last_paid_date DATE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE recurring_debts ADD COLUMN IF NOT EXISTS paid_amount DECIMAL(10, 2) DEFAULT 0.00;
    ALTER TABLE recurring_debts ADD COLUMN IF NOT EXISTS due_date DATE;
    ALTER TABLE recurring_debts ADD COLUMN IF NOT EXISTS total_installments INT DEFAULT 1;
    ALTER TABLE recurring_debts ADD COLUMN IF NOT EXISTS current_installment INT DEFAULT 1;
    ALTER TABLE recurring_debts ADD COLUMN IF NOT EXISTS is_variable BOOLEAN DEFAULT FALSE;
    ALTER TABLE recurring_debts ADD COLUMN IF NOT EXISTS needs_update BOOLEAN DEFAULT FALSE;
    ALTER TABLE recurring_debts ADD COLUMN IF NOT EXISTS monthly_schedule JSONB DEFAULT '[]'::jsonb;

    CREATE TABLE IF NOT EXISTS fund_transactions (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id) ON DELETE CASCADE,
      asset_type VARCHAR(30) DEFAULT 'Fon',
      fund_code VARCHAR(20) NOT NULL,
      fund_name VARCHAR(100),
      action_type VARCHAR(10) CHECK (action_type IN ('buy', 'sell')),
      units DECIMAL(14, 6) NOT NULL,
      unit_price DECIMAL(14, 6) NOT NULL,
      total_amount DECIMAL(14, 4) NOT NULL,
      transaction_date DATE NOT NULL
    );

    ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS asset_type VARCHAR(30) DEFAULT 'Fon';
    ALTER TABLE fund_transactions ALTER COLUMN units TYPE DECIMAL(14, 6);
    ALTER TABLE fund_transactions ALTER COLUMN unit_price TYPE DECIMAL(14, 6);
    ALTER TABLE fund_transactions ALTER COLUMN total_amount TYPE DECIMAL(14, 4);

    CREATE TABLE IF NOT EXISTS asset_prices (
      fund_code VARCHAR(20) PRIMARY KEY,
      current_price DECIMAL(14, 6) NOT NULL,
      daily_change_pct DECIMAL(8, 2) DEFAULT 0.00,
      weekly_change_pct DECIMAL(8, 2) DEFAULT 0.00,
      monthly_change_pct DECIMAL(8, 2) DEFAULT 0.00,
      last_alert_date DATE,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE asset_prices ALTER COLUMN current_price TYPE DECIMAL(14, 6);
    ALTER TABLE asset_prices ADD COLUMN IF NOT EXISTS daily_change_pct DECIMAL(8, 2) DEFAULT 0.00;
    ALTER TABLE asset_prices ADD COLUMN IF NOT EXISTS weekly_change_pct DECIMAL(8, 2) DEFAULT 0.00;
    ALTER TABLE asset_prices ADD COLUMN IF NOT EXISTS monthly_change_pct DECIMAL(8, 2) DEFAULT 0.00;
    ALTER TABLE asset_prices ADD COLUMN IF NOT EXISTS last_alert_date DATE;

    CREATE TABLE IF NOT EXISTS portfolio_alerts (
      id SERIAL PRIMARY KEY,
      user_id INT DEFAULT 1,
      fund_code VARCHAR(20) NOT NULL,
      asset_type VARCHAR(30) DEFAULT 'Fon',
      period_label VARCHAR(20) NOT NULL,
      change_pct DECIMAL(8, 2) NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS income_sources (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(100) NOT NULL,
      frequency VARCHAR(20) CHECK (frequency IN ('daily', 'weekly', 'monthly')) NOT NULL,
      amount DECIMAL(12, 2) NOT NULL,
      pay_day INT DEFAULT 1,
      days_per_week INT DEFAULT 5,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS savings_goals (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(100) NOT NULL,
      target_amount DECIMAL(12, 2) NOT NULL,
      current_amount DECIMAL(12, 2) DEFAULT 0.00,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS habit_limits (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id) ON DELETE CASCADE,
      category VARCHAR(50) NOT NULL,
      daily_max_quantity INT,
      weekly_max_amount DECIMAL(10, 2),
      UNIQUE(user_id, category)
    );

    INSERT INTO users (id, name, email, weekly_income, payday_of_week)
    VALUES (1, 'Mesut', 'mesut@vexa.app', 10000.00, 6)
    ON CONFLICT (id) DO NOTHING;

    DELETE FROM asset_prices WHERE fund_code = 'HVT' AND current_price > 15;
    DELETE FROM portfolio_alerts a USING portfolio_alerts b
    WHERE a.id > b.id AND a.user_id = b.user_id AND a.fund_code = b.fund_code AND DATE(a.created_at) = DATE(b.created_at);
  `;

  try {
    await pool.query(queryText);
    console.log('PostgreSQL Vexa şeması güncellendi.');
  } catch (err) {
    console.error('Veritabanı başlatma hatası:', err);
  }
};

module.exports = { pool, initDB };
