const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const { calculateSmartPlan, checkHabitAndAlert } = require('../services/financeEngine');

router.post('/push-token', async (req, res) => {
  const { pushToken } = req.body;
  try {
    await pool.query('UPDATE users SET push_token = $1 WHERE id = 1', [pushToken]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dashboard + Aylık Grafik Verisi + Bütçe Sağlığı
router.get('/dashboard', async (req, res) => {
  try {
    const balanceRes = await pool.query(`
      SELECT 
        COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) -
        COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS current_balance
      FROM transactions WHERE user_id = 1
    `);

    const monthlyStatsRes = await pool.query(`
      SELECT 
        COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS month_income,
        COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS month_expense
      FROM transactions
      WHERE user_id = 1 
        AND DATE_TRUNC('month', transaction_date) = DATE_TRUNC('month', CURRENT_DATE)
    `);

    const monthlyBreakdownRes = await pool.query(`
      SELECT category, SUM(amount) AS total, SUM(quantity) AS total_qty
      FROM transactions
      WHERE user_id = 1 
        AND type = 'expense'
        AND DATE_TRUNC('month', transaction_date) = DATE_TRUNC('month', CURRENT_DATE)
      GROUP BY category
      ORDER BY total DESC
    `);

    const recentTxRes = await pool.query(
      'SELECT * FROM transactions WHERE user_id = 1 ORDER BY transaction_date DESC LIMIT 10'
    );

    const smartPlan = await calculateSmartPlan(1);
    const monthIncome = parseFloat(monthlyStatsRes.rows[0].month_income);
    const monthExpense = parseFloat(monthlyStatsRes.rows[0].month_expense);

    res.json({
      currentBalance: parseFloat(balanceRes.rows[0].current_balance),
      monthIncome,
      monthExpense,
      monthlyBreakdown: monthlyBreakdownRes.rows.map((r) => ({
        category: r.category,
        total: parseFloat(r.total),
        totalQty: parseInt(r.total_qty, 10),
      })),
      smartPlan,
      recentTransactions: recentTxRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ayarlar & Alışkanlık Limitleri
router.get('/settings', async (req, res) => {
  try {
    const userRes = await pool.query('SELECT weekly_income FROM users WHERE id = 1');
    const limitsRes = await pool.query('SELECT * FROM habit_limits WHERE user_id = 1 ORDER BY id ASC');
    res.json({
      weeklyIncome: parseFloat(userRes.rows[0]?.weekly_income || 10000),
      limits: limitsRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/settings', async (req, res) => {
  const { weeklyIncome, limits } = req.body;
  try {
    if (weeklyIncome !== undefined) {
      await pool.query('UPDATE users SET weekly_income = $1 WHERE id = 1', [parseFloat(weeklyIncome)]);
    }
    if (Array.isArray(limits)) {
      for (const item of limits) {
        await pool.query(
          `INSERT INTO habit_limits (user_id, category, daily_max_quantity, weekly_max_amount)
           VALUES (1, $1, $2, $3)
           ON CONFLICT (category) DO UPDATE 
           SET daily_max_quantity = EXCLUDED.daily_max_quantity, weekly_max_amount = EXCLUDED.weekly_max_amount`,
          [item.category, item.daily_max_quantity || null, item.weekly_max_amount || null]
        );
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Günlük Gelir / Gider Ekleme
router.post('/transactions', async (req, res) => {
  const { type, category, amount, quantity = 1, note = '' } = req.body;
  try {
    const insertRes = await pool.query(
      `INSERT INTO transactions (user_id, type, category, amount, quantity, note)
       VALUES (1, $1, $2, $3, $4, $5) RETURNING *`,
      [type, category, amount, quantity, note]
    );

    let habitAlert = null;
    if (type === 'expense') {
      habitAlert = await checkHabitAndAlert(1, category, amount, quantity);
    }

    res.json({
      transaction: insertRes.rows[0],
      habitAlert,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tekrarlayan Borçlar
router.get('/debts', async (req, res) => {
  try {
    const smartPlan = await calculateSmartPlan(1);
    res.json(smartPlan.upcomingList);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/debts', async (req, res) => {
  const { title, amount, due_day } = req.body;
  try {
    const result = await pool.query(
      'INSERT INTO recurring_debts (user_id, title, amount, due_day) VALUES (1, $1, $2, $3) RETURNING *',
      [title, amount, due_day]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/debts/:id/pay', async (req, res) => {
  try {
    const result = await pool.query(
      'UPDATE recurring_debts SET is_paid = TRUE, last_paid_date = CURRENT_DATE WHERE id = $1 RETURNING *',
      [req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Genel Yatırım Portföyü (Fon, Hisse, Altın, Döviz, Eurobond, VİOP, Kripto)
router.get('/funds', async (req, res) => {
  try {
    const txRes = await pool.query(
      'SELECT * FROM fund_transactions WHERE user_id = 1 ORDER BY transaction_date DESC, id DESC'
    );

    const summaryRes = await pool.query(`
      SELECT 
        asset_type,
        fund_code,
        MAX(fund_name) as fund_name,
        SUM(CASE WHEN action_type = 'buy' THEN units ELSE -units END) as net_units,
        SUM(CASE WHEN action_type = 'buy' THEN total_amount ELSE -total_amount END) as net_invested
      FROM fund_transactions
      WHERE user_id = 1
      GROUP BY asset_type, fund_code
      HAVING SUM(CASE WHEN action_type = 'buy' THEN units ELSE -units END) > 0
      ORDER BY net_invested DESC
    `);

    res.json({
      portfolio: summaryRes.rows,
      history: txRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/funds', async (req, res) => {
  const { asset_type = 'Fon', fund_code, fund_name, action_type, units, unit_price, transaction_date } = req.body;
  const total_amount = parseFloat(units) * parseFloat(unit_price);
  try {
    const result = await pool.query(
      `INSERT INTO fund_transactions (user_id, asset_type, fund_code, fund_name, action_type, units, unit_price, total_amount, transaction_date)
       VALUES (1, $1, UPPER($2), $3, $4, $5, $6, $7, $8) RETURNING *`,
      [asset_type, fund_code, fund_name, action_type, units, unit_price, total_amount, transaction_date]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Pazar Günleri Kutuları ve Ay Sonu Raporları
router.get('/reports/summary', async (req, res) => {
  try {
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth();
    const monthName = today.toLocaleDateString('tr-TR', { month: 'long' });
    const lastDayOfMonth = new Date(year, month + 1, 0).getDate();

    const isSunday = today.getDay() === 0;
    const isMonthEnd = today.getDate() === lastDayOfMonth;

    // O ayın tüm Pazar günlerini hesapla (1. Pazar, 2. Pazar, 3. Pazar...)
    const sundays = [];
    let sundayCount = 0;
    for (let d = 1; d <= lastDayOfMonth; d++) {
      const dateObj = new Date(year, month, d);
      if (dateObj.getDay() === 0) {
        sundayCount++;
        const startOfWeek = new Date(year, month, Math.max(1, d - 6));
        const txRes = await pool.query(
          `SELECT category, type, SUM(amount) as total, SUM(quantity) as count
           FROM transactions
           WHERE user_id = 1 AND DATE(transaction_date) BETWEEN $1 AND $2
           GROUP BY category, type
           ORDER BY total DESC`,
          [startOfWeek.toISOString().split('T')[0], dateObj.toISOString().split('T')[0]]
        );

        sundays.push({
          weekNumber: sundayCount,
          label: `${monthName} ${sundayCount}. Pazar`,
          dateStr: dateObj.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' }),
          isPassedOrToday: d <= today.getDate(),
          breakdown: txRes.rows,
        });
      }
    }

    const monthlyRes = await pool.query(`
      SELECT category, type, SUM(amount) as total, SUM(quantity) as count
      FROM transactions
      WHERE user_id = 1 AND DATE_TRUNC('month', transaction_date) = DATE_TRUNC('month', CURRENT_DATE)
      GROUP BY category, type
      ORDER BY total DESC
    `);

    res.json({
      monthName,
      isSunday,
      isMonthEnd,
      lastDayOfMonth,
      sundays,
      monthlyBreakdown: monthlyRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
