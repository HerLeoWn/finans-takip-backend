const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { pool } = require('../config/db');
const { calculateSmartPlan, checkHabitAndAlert } = require('../services/financeEngine');
const { syncPortfolioMarketData, fetchPortfolioNews } = require('../services/marketEngine');

const hashPassword = (pw) => crypto.createHash('sha256').update(String(pw)).digest('hex');

const getUserId = (req) => {
  const uid = parseInt(req.headers['x-user-id'], 10);
  return !isNaN(uid) && uid > 0 ? uid : 1;
};

// KAYIT OL
router.post('/auth/register', async (req, res) => {
  const { name, username, email, password, terms_accepted, kvkk_accepted } = req.body;
  if (!name || !username || !email || !password) {
    return res.status(400).json({ error: 'Ad soyad, kullanıcı adı, e-posta ve şifre zorunludur.' });
  }
  if (!terms_accepted || !kvkk_accepted) {
    return res.status(400).json({ error: 'Devam etmek için Kullanıcı Sözleşmesi ve KVKK onaylarını işaretlemelisiniz.' });
  }

  const strongPw = /^(?=.*[a-z])(?=.*[A-Z])(?=.*[^A-Za-z0-9]).{8,}$/;
  if (!strongPw.test(password)) {
    return res.status(400).json({ error: 'Şifreniz en az 8 karakter, 1 büyük harf, 1 küçük harf ve 1 sembol içermelidir.' });
  }

  try {
    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = username.trim().toLowerCase().replace(/\s+/g, '');

    const existing = await pool.query(
      'SELECT id, email, username FROM users WHERE email = $1 OR username = $2',
      [cleanEmail, cleanUsername]
    );
    if (existing.rows.length > 0) {
      const hit = existing.rows[0];
      if (hit.username === cleanUsername) {
        return res.status(409).json({ error: 'Bu kullanıcı adı zaten alınmış. Farklı bir kullanıcı adı deneyin.' });
      }
      return res.status(409).json({ error: 'Bu e-posta adresi zaten kayıtlı.' });
    }

    const userRes = await pool.query(
      `INSERT INTO users (name, username, email, password_hash, weekly_income, payday_of_week)
       VALUES ($1, $2, $3, $4, 10000.00, 6) RETURNING id, name, username, email, weekly_income`,
      [name.trim(), cleanUsername, cleanEmail, hashPassword(password)]
    );
    const user = userRes.rows[0];

    await pool.query(
      `INSERT INTO habit_limits (user_id, category, daily_max_quantity, weekly_max_amount)
       VALUES ($1, 'Sigara', 1, NULL), ($1, 'Yemek', NULL, 2500.00), ($1, 'Ivır Zıvır', NULL, 1000.00)`,
      [user.id]
    );

    res.json({ user, isNewUser: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GİRİŞ YAP
router.post('/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Kullanıcı adı ve şifre gerekli.' });
  }

  try {
    const cleanInput = username.trim().toLowerCase();
    const userRes = await pool.query(
      'SELECT id, name, username, email, password_hash, weekly_income FROM users WHERE LOWER(username) = $1 OR LOWER(email) = $1',
      [cleanInput]
    );

    if (userRes.rows.length === 0) {
      return res.status(401).json({ error: 'Kullanıcı adı bulunamadı. Lütfen kontrol edin veya kayıt olun.' });
    }

    const user = userRes.rows[0];
    if (user.password_hash && user.password_hash !== hashPassword(password)) {
      return res.status(401).json({ error: 'Şifre hatalı.' });
    }

    res.json({
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        weekly_income: user.weekly_income,
      },
      isNewUser: false,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/auth/forgot-username', async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Kayıtlı e-posta adresinizi girin.' });

  try {
    const userRes = await pool.query('SELECT username, name FROM users WHERE LOWER(email) = $1', [
      email.trim().toLowerCase(),
    ]);
    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'Bu e-posta adresiyle eşleşen hesap bulunamadı.' });
    }
    res.json({
      username: userRes.rows[0].username,
      message: `Merhaba ${userRes.rows[0].name}, kayıtlı kullanıcı adın: ${userRes.rows[0].username}`,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/auth/reset-password', async (req, res) => {
  const { email, username, new_password } = req.body;
  if (!email || !username || !new_password) {
    return res.status(400).json({ error: 'E-posta, kullanıcı adı ve yeni şifre alanlarını doldurun.' });
  }

  const strongPw = /^(?=.*[a-z])(?=.*[A-Z])(?=.*[^A-Za-z0-9]).{8,}$/;
  if (!strongPw.test(new_password)) {
    return res.status(400).json({ error: 'Yeni şifreniz en az 8 karakter, 1 büyük harf, 1 küçük harf ve 1 sembol içermelidir.' });
  }

  try {
    const userRes = await pool.query(
      'SELECT id FROM users WHERE LOWER(email) = $1 AND LOWER(username) = $2',
      [email.trim().toLowerCase(), username.trim().toLowerCase()]
    );
    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'E-posta ve kullanıcı adı eşleşmedi.' });
    }

    await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [
      hashPassword(new_password),
      userRes.rows[0].id,
    ]);
    res.json({ success: true, message: 'Şifren başarıyla güncellendi. Yeni şifrenle giriş yapabilirsin.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/push-token', async (req, res) => {
  const userId = getUserId(req);
  const { pushToken } = req.body;
  try {
    await pool.query('UPDATE users SET push_token = $1 WHERE id = $2', [pushToken, userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// HIZLANDIRILMIŞ PARALEL DASHBOARD

// Hızlı Sağlık Kontrolü (Warm-up & 502/Offline Algılama)
router.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

// Uygulama Sürüm ve Güncelleme Kontrolü
router.get('/app-version', (req, res) => {
  res.json({
    latestVersion: '1.2.0',
    minSupportedVersion: '1.0.0',
    forceUpdate: false,
    title: 'VEXA v1.2.0 Yayında!',
    releaseNotes: [
      'Midas canlı fon fiyat çekici ve koyu bildirim kartı eklendi.',
      'Esnek aylık borç planlayıcı (4K-3K-2K-1K) devreye alındı.',
      'Ana ekran ve kilit ekranı Piyasa & Haber widgetları yenilendi.',
    ],
    downloadUrl: 'https://expo.dev',
  });
});

router.get('/dashboard', async (req, res) => {
  const userId = getUserId(req);
  try {
    const [
      balanceRes,
      portfolioValRes,
      incomesRes,
      userRes,
      monthlyStatsRes,
      monthlyBreakdownRes,
      recentTxRes,
      totalTxCountRes,
      limitsRes,
      weeklyHabitSpentRes,
      topAssetRes,
      smartPlan,
    ] = await Promise.all([
      pool.query(
        `SELECT 
          COALESCE(SUM(CASE WHEN type = 'income' AND COALESCE(account_type, 'Banka') != 'Kredi Kartı' THEN amount ELSE 0 END), 0) -
          COALESCE(SUM(CASE WHEN type = 'expense' AND COALESCE(account_type, 'Banka') != 'Kredi Kartı' THEN amount ELSE 0 END), 0) AS current_balance,
          COALESCE(SUM(CASE WHEN type = 'income' AND COALESCE(account_type, 'Banka') = 'Banka' THEN amount ELSE 0 END), 0) -
          COALESCE(SUM(CASE WHEN type = 'expense' AND COALESCE(account_type, 'Banka') = 'Banka' THEN amount ELSE 0 END), 0) AS bank_balance,
          COALESCE(SUM(CASE WHEN type = 'income' AND account_type = 'Nakit' THEN amount ELSE 0 END), 0) -
          COALESCE(SUM(CASE WHEN type = 'expense' AND account_type = 'Nakit' THEN amount ELSE 0 END), 0) AS cash_balance,
          COALESCE(SUM(CASE WHEN type = 'expense' AND account_type = 'Kredi Kartı' THEN amount ELSE 0 END), 0) -
          COALESCE(SUM(CASE WHEN type = 'income' AND account_type = 'Kredi Kartı' THEN amount ELSE 0 END), 0) AS card_spending
        FROM transactions WHERE user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT 
          COALESCE(SUM(net_units * COALESCE(current_price, avg_cost)), 0) AS portfolio_value
        FROM (
          SELECT 
            ft.fund_code,
            SUM(CASE WHEN ft.action_type = 'buy' THEN ft.units ELSE -ft.units END) as net_units,
            CASE WHEN SUM(CASE WHEN ft.action_type = 'buy' THEN ft.units ELSE -ft.units END) > 0
              THEN SUM(CASE WHEN ft.action_type = 'buy' THEN ft.total_amount ELSE -ft.total_amount END) /
                   SUM(CASE WHEN ft.action_type = 'buy' THEN ft.units ELSE -ft.units END)
              ELSE 0 END as avg_cost,
            ap.current_price
          FROM fund_transactions ft
          LEFT JOIN asset_prices ap ON ft.fund_code = ap.fund_code
          WHERE ft.user_id = $1
          GROUP BY ft.fund_code, ap.current_price
          HAVING SUM(CASE WHEN ft.action_type = 'buy' THEN ft.units ELSE -ft.units END) > 0
        ) sub`,
        [userId]
      ),
      pool.query('SELECT * FROM income_sources WHERE user_id = $1 ORDER BY id ASC', [userId]),
      pool.query('SELECT weekly_income FROM users WHERE id = $1', [userId]),
      pool.query(
        `SELECT 
          COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS month_income,
          COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS month_expense
        FROM transactions
        WHERE user_id = $1 AND DATE_TRUNC('month', transaction_date) = DATE_TRUNC('month', CURRENT_DATE)`,
        [userId]
      ),
      pool.query(
        `SELECT category, SUM(amount) AS total, SUM(quantity) AS total_qty
        FROM transactions
        WHERE user_id = $1 AND type = 'expense'
          AND DATE_TRUNC('month', transaction_date) = DATE_TRUNC('month', CURRENT_DATE)
        GROUP BY category ORDER BY total DESC`,
        [userId]
      ),
      pool.query('SELECT * FROM transactions WHERE user_id = $1 ORDER BY transaction_date DESC LIMIT 25', [userId]),
      pool.query('SELECT COUNT(*)::int as cnt FROM transactions WHERE user_id = $1', [userId]),
      pool.query('SELECT COALESCE(SUM(weekly_max_amount), 0) as total_weekly_limit FROM habit_limits WHERE user_id = $1 AND weekly_max_amount IS NOT NULL', [userId]),
      pool.query(
        `SELECT COALESCE(SUM(t.amount), 0) as spent, COUNT(t.id)::int as habit_tx_cnt
        FROM transactions t
        JOIN habit_limits h ON LOWER(t.category) = LOWER(h.category) AND h.user_id = $1
        WHERE t.user_id = $1 AND t.type = 'expense' AND h.weekly_max_amount IS NOT NULL
          AND t.transaction_date >= CURRENT_DATE - INTERVAL '7 days'`,
        [userId]
      ),
      pool.query(
        `SELECT ft.fund_code, COALESCE(ap.current_price, MAX(ft.unit_price)) as ref_price
        FROM fund_transactions ft
        LEFT JOIN asset_prices ap ON ft.fund_code = ap.fund_code
        WHERE ft.user_id = $1
        GROUP BY ft.fund_code, ap.current_price
        HAVING SUM(CASE WHEN ft.action_type = 'buy' THEN ft.units ELSE -ft.units END) > 0
        LIMIT 1`,
        [userId]
      ),
      calculateSmartPlan(userId),
    ]);

    const portfolioValue = parseFloat(portfolioValRes.rows[0]?.portfolio_value || 0);
    const fallbackWeekly = parseFloat(userRes.rows[0]?.weekly_income || 10000);
    const incomeSources = incomesRes.rows;

    let estimatedMonthEndCash = 0;
    if (incomeSources.length === 0) {
      estimatedMonthEndCash = fallbackWeekly * 4;
    } else {
      const now = new Date();
      const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      for (const src of incomeSources) {
        const amt = parseFloat(src.amount);
        if (src.frequency === 'monthly') {
          estimatedMonthEndCash += amt;
        } else if (src.frequency === 'weekly') {
          let occurrences = 0;
          for (let d = 1; d <= daysInMonth; d++) {
            const dt = new Date(now.getFullYear(), now.getMonth(), d);
            if (dt.getDay() === Number(src.pay_day)) occurrences++;
          }
          estimatedMonthEndCash += amt * (occurrences || 4);
        } else if (src.frequency === 'daily') {
          const workDays = Math.round((daysInMonth / 7) * (Number(src.days_per_week) || 5));
          estimatedMonthEndCash += amt * workDays;
        }
      }
    }

    const totalTxCount = totalTxCountRes.rows[0].cnt;
    const totalWeeklyHabitLimit = parseFloat(limitsRes.rows[0].total_weekly_limit);
    const weeklyHabitSpent = parseFloat(weeklyHabitSpentRes.rows[0].spent);
    const habitTxCnt = weeklyHabitSpentRes.rows[0].habit_tx_cnt;
    const habitSavedThisWeek = Math.max(0, Math.round(totalWeeklyHabitLimit - weeklyHabitSpent));

    let habitBridgeTip = null;
    if (totalTxCount === 0) {
      habitBridgeTip = 'Vexa kasan hazır. Sağ üstteki ayarlar ikonundan maaş türünü ve ödeme günlerini tanımlayabilir, ilk işlemini ekleyerek nakit akışını başlatabilirsin.';
    } else if (habitTxCnt > 0 && habitSavedThisWeek > 0) {
      if (topAssetRes.rows.length > 0 && parseFloat(topAssetRes.rows[0].ref_price) > 0) {
        const code = topAssetRes.rows[0].fund_code;
        const price = parseFloat(topAssetRes.rows[0].ref_price);
        const estUnits = (habitSavedThisWeek / price).toFixed(2);
        habitBridgeTip = `Bu hafta alışkanlık limitlerinin ${habitSavedThisWeek.toLocaleString('tr-TR')} TL altında kalarak harika bir disiplin gösterdin. Bu fark ${code} varlığından yaklaşık ${estUnits} adet değerinde.`;
      } else {
        habitBridgeTip = `Bu hafta alışkanlık bütçenden ${habitSavedThisWeek.toLocaleString('tr-TR')} TL tasarruf sağladın. Birikim hedeflerine bir adım daha yaklaştın.`;
      }
    } else {
      habitBridgeTip = 'Düzenli kayıt tutmak finansal özgürlüğün ilk adımıdır. Harcamalarını girdikçe Vexa sana özel tasarruf fırsatları çıkaracak.';
    }

    res.json({
      currentBalance: parseFloat(balanceRes.rows[0].current_balance),
      wallets: {
        bank: parseFloat(balanceRes.rows[0].bank_balance),
        cash: parseFloat(balanceRes.rows[0].cash_balance),
        cardSpending: parseFloat(balanceRes.rows[0].card_spending),
        portfolio: portfolioValue,
      },
      estimatedMonthEndCash: Math.round(estimatedMonthEndCash),
      incomeSourcesCount: incomeSources.length,
      monthIncome: parseFloat(monthlyStatsRes.rows[0].month_income),
      monthExpense: parseFloat(monthlyStatsRes.rows[0].month_expense),
      monthlyBreakdown: monthlyBreakdownRes.rows.map((r) => ({
        category: r.category,
        total: parseFloat(r.total),
        totalQty: parseInt(r.total_qty, 10),
      })),
      habitBridgeTip,
      smartPlan,
      recentTransactions: recentTxRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ayarlar & Çoklu Gelir
router.get('/settings', async (req, res) => {
  const userId = getUserId(req);
  try {
    const [userRes, limitsRes, incomesRes] = await Promise.all([
      pool.query('SELECT weekly_income FROM users WHERE id = $1', [userId]),
      pool.query('SELECT * FROM habit_limits WHERE user_id = $1 ORDER BY id ASC', [userId]),
      pool.query('SELECT * FROM income_sources WHERE user_id = $1 ORDER BY id ASC', [userId]),
    ]);
    res.json({
      weeklyIncome: parseFloat(userRes.rows[0]?.weekly_income || 10000),
      limits: limitsRes.rows,
      incomeSources: incomesRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/settings', async (req, res) => {
  const userId = getUserId(req);
  const { weeklyIncome, limits } = req.body;
  try {
    if (weeklyIncome !== undefined) {
      await pool.query('UPDATE users SET weekly_income = $1 WHERE id = $2', [parseFloat(weeklyIncome), userId]);
    }
    if (Array.isArray(limits)) {
      for (const item of limits) {
        await pool.query(
          `INSERT INTO habit_limits (user_id, category, daily_max_quantity, weekly_max_amount)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, category) DO UPDATE 
           SET daily_max_quantity = EXCLUDED.daily_max_quantity, weekly_max_amount = EXCLUDED.weekly_max_amount`,
          [userId, item.category, item.daily_max_quantity || null, item.weekly_max_amount || null]
        );
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/income-sources', async (req, res) => {
  const userId = getUserId(req);
  const { title, frequency, amount, pay_day = 1, days_per_week = 5 } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO income_sources (user_id, title, frequency, amount, pay_day, days_per_week)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [userId, title || 'Ana Gelir', frequency, parseFloat(amount), parseInt(pay_day, 10) || 1, parseInt(days_per_week, 10) || 5]
    );

    const allRes = await pool.query('SELECT * FROM income_sources WHERE user_id = $1', [userId]);
    let weeklyEq = 0;
    for (const s of allRes.rows) {
      const a = parseFloat(s.amount);
      if (s.frequency === 'weekly') weeklyEq += a;
      else if (s.frequency === 'monthly') weeklyEq += a / 4;
      else if (s.frequency === 'daily') weeklyEq += a * (s.days_per_week || 5);
    }
    if (weeklyEq > 0) {
      await pool.query('UPDATE users SET weekly_income = $1 WHERE id = $2', [Math.round(weeklyEq), userId]);
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/income-sources/:id', async (req, res) => {
  const userId = getUserId(req);
  try {
    await pool.query('DELETE FROM income_sources WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// İşlemler
router.post('/transactions', async (req, res) => {
  const userId = getUserId(req);
  const { type, account_type = 'Banka', category, amount, quantity = 1, note = '' } = req.body;
  try {
    const insertRes = await pool.query(
      `INSERT INTO transactions (user_id, type, account_type, category, amount, quantity, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [userId, type, account_type, category, amount, quantity, note]
    );

    let habitAlert = null;
    if (type === 'expense') {
      habitAlert = await checkHabitAndAlert(userId, category, amount, quantity);
    }

    res.json({ transaction: insertRes.rows[0], habitAlert });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/transactions/:id', async (req, res) => {
  const userId = getUserId(req);
  const { category, amount, quantity = 1, note = '' } = req.body;
  try {
    const result = await pool.query(
      `UPDATE transactions SET category = $1, amount = $2, quantity = $3, note = $4 
       WHERE id = $5 AND user_id = $6 RETURNING *`,
      [category, amount, quantity, note, req.params.id, userId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/transactions/:id', async (req, res) => {
  const userId = getUserId(req);
  try {
    await pool.query('DELETE FROM transactions WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Borçlar (Tam tarih due_date + Düzenleme PUT + Silme DELETE destekli)
router.get('/debts', async (req, res) => {
  const userId = getUserId(req);
  try {
    const smartPlan = await calculateSmartPlan(userId);
    res.json(smartPlan.upcomingList);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/debts', async (req, res) => {
  const userId = getUserId(req);
  const {
    title,
    amount,
    due_day,
    due_date,
    total_installments = 1,
    current_installment = 1,
    is_variable = false,
    monthly_schedule = [],
  } = req.body;
  try {
    let parsedDueDay = parseInt(due_day, 10) || 15;
    let parsedDueDate = null;
    if (due_date) {
      parsedDueDate = due_date;
      const dObj = new Date(due_date);
      if (!isNaN(dObj.getTime())) {
        parsedDueDay = dObj.getDate();
      }
    }

    const scheduleArr = Array.isArray(monthly_schedule) ? monthly_schedule : [];
    const firstAmt = scheduleArr.length > 0 && Number(scheduleArr[0]) > 0 ? Number(scheduleArr[0]) : parseFloat(amount || 0);
    const totalInst = scheduleArr.length > 0 ? scheduleArr.length : parseInt(total_installments, 10) || 1;

    const result = await pool.query(
      `INSERT INTO recurring_debts (user_id, title, amount, paid_amount, due_day, due_date, total_installments, current_installment, is_variable, needs_update, monthly_schedule) 
       VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8, FALSE, $9::jsonb) RETURNING *`,
      [userId, title, firstAmt, parsedDueDay, parsedDueDate, totalInst, parseInt(current_installment, 10) || 1, Boolean(is_variable), JSON.stringify(scheduleArr)]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/debts/:id', async (req, res) => {
  const userId = getUserId(req);
  const {
    title,
    amount,
    due_date,
    total_installments = 1,
    current_installment = 1,
    is_variable = false,
    monthly_schedule = [],
  } = req.body;
  try {
    let parsedDueDay = 15;
    if (due_date) {
      const dObj = new Date(due_date);
      if (!isNaN(dObj.getTime())) parsedDueDay = dObj.getDate();
    }
    const scheduleArr = Array.isArray(monthly_schedule) ? monthly_schedule : [];
    const curIdx = (parseInt(current_installment, 10) || 1) - 1;
    const activeAmt =
      scheduleArr.length > curIdx && Number(scheduleArr[curIdx]) > 0
        ? Number(scheduleArr[curIdx])
        : parseFloat(amount || 0);

    const result = await pool.query(
      `UPDATE recurring_debts
       SET title = $1, amount = $2, due_day = $3, due_date = $4, total_installments = $5, current_installment = $6,
           is_variable = $7, needs_update = FALSE, monthly_schedule = $8::jsonb
       WHERE id = $9 AND user_id = $10 RETURNING *`,
      [
        title,
        activeAmt,
        parsedDueDay,
        due_date || null,
        parseInt(total_installments, 10) || 1,
        parseInt(current_installment, 10) || 1,
        Boolean(is_variable),
        JSON.stringify(scheduleArr),
        req.params.id,
        userId,
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/debts/:id', async (req, res) => {
  const userId = getUserId(req);
  try {
    await pool.query('DELETE FROM recurring_debts WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/debts/:id/partial-pay', async (req, res) => {
  const userId = getUserId(req);
  const { pay_amount } = req.body;
  try {
    const debtRes = await pool.query('SELECT * FROM recurring_debts WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    if (debtRes.rows.length === 0) return res.status(404).json({ error: 'Borç bulunamadı' });

    const debt = debtRes.rows[0];
    const newPaid = parseFloat(debt.paid_amount || 0) + parseFloat(pay_amount);
    const isFullyPaid = newPaid >= parseFloat(debt.amount);

    const result = await pool.query(
      `UPDATE recurring_debts SET paid_amount = $1, is_paid = $2, last_paid_date = CURRENT_DATE WHERE id = $3 RETURNING *`,
      [newPaid, isFullyPaid, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/debts/:id/pay', async (req, res) => {
  const userId = getUserId(req);
  try {
    const debtRes = await pool.query('SELECT * FROM recurring_debts WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    if (debtRes.rows.length === 0) return res.status(404).json({ error: 'Borç bulunamadı' });
    const debt = debtRes.rows[0];

    let nextDueDate = null;
    if (debt.due_date) {
      const cur = new Date(debt.due_date);
      cur.setMonth(cur.getMonth() + 1);
      nextDueDate = cur.toISOString().split('T')[0];
    }

    const scheduleArr = Array.isArray(debt.monthly_schedule) ? debt.monthly_schedule : [];
    const nextInst = (debt.current_installment || 1) + 1;

    // 1. Çok taksitli veya ay ay planlı borçsa bir sonraki aya geç ve varsa o ayın tutarını yükle
    if (debt.total_installments > 1 && debt.current_installment < debt.total_installments) {
      const nextPlannedAmt =
        scheduleArr.length >= nextInst && Number(scheduleArr[nextInst - 1]) > 0
          ? Number(scheduleArr[nextInst - 1])
          : parseFloat(debt.amount);
      const needsUpd = Boolean(debt.is_variable) && !(scheduleArr.length >= nextInst && Number(scheduleArr[nextInst - 1]) > 0);

      const result = await pool.query(
        `UPDATE recurring_debts
         SET current_installment = $1, amount = $2, paid_amount = 0, needs_update = $3,
             due_date = COALESCE($4, due_date), last_paid_date = CURRENT_DATE
         WHERE id = $5 RETURNING *`,
        [nextInst, nextPlannedAmt, needsUpd, nextDueDate, req.params.id]
      );
      return res.json(result.rows[0]);
    }

    // 2. Tek seferlik ama "Değişken Kredi Kartı Borcu" olarak işaretlenmişse gelecek aya devret ve güncelleme uyarısı yak
    if (debt.is_variable) {
      const result = await pool.query(
        `UPDATE recurring_debts
         SET paid_amount = 0, needs_update = TRUE, due_date = COALESCE($1, due_date), last_paid_date = CURRENT_DATE
         WHERE id = $2 RETURNING *`,
        [nextDueDate, req.params.id]
      );
      return res.json(result.rows[0]);
    }

    const result = await pool.query(
      'UPDATE recurring_debts SET paid_amount = amount, is_paid = TRUE, last_paid_date = CURRENT_DATE WHERE id = $1 RETURNING *',
      [req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Portföy & Canlı Fiyatlar & Haberler
router.get('/funds', async (req, res) => {
  const userId = getUserId(req);
  try {
    const [txRes, summaryRes] = await Promise.all([
      pool.query('SELECT * FROM fund_transactions WHERE user_id = $1 ORDER BY transaction_date DESC, id DESC', [userId]),
      pool.query(
        `SELECT 
          ft.asset_type,
          ft.fund_code,
          MAX(ft.fund_name) as fund_name,
          SUM(CASE WHEN ft.action_type = 'buy' THEN ft.units ELSE -ft.units END) as net_units,
          SUM(CASE WHEN ft.action_type = 'buy' THEN ft.total_amount ELSE -ft.total_amount END) as net_invested,
          ap.current_price, ap.daily_change_pct, ap.weekly_change_pct, ap.monthly_change_pct, ap.updated_at
        FROM fund_transactions ft
        LEFT JOIN asset_prices ap ON ft.fund_code = ap.fund_code
        WHERE ft.user_id = $1
        GROUP BY ft.asset_type, ft.fund_code, ap.current_price, ap.daily_change_pct, ap.weekly_change_pct, ap.monthly_change_pct, ap.updated_at
        HAVING SUM(CASE WHEN ft.action_type = 'buy' THEN ft.units ELSE -ft.units END) > 0
        ORDER BY net_invested DESC`,
        [userId]
      ),
    ]);

    let totalCost = 0;
    let totalCurrentValue = 0;

    const portfolio = summaryRes.rows.map((row) => {
      const units = parseFloat(row.net_units);
      const cost = parseFloat(row.net_invested);
      const avgCost = units > 0 ? cost / units : 0;

      let rawCurrentPrice = row.current_price ? parseFloat(row.current_price) : avgCost;
      if (avgCost > 0 && (rawCurrentPrice > avgCost * 2.5 || rawCurrentPrice < avgCost * 0.2)) {
        rawCurrentPrice = avgCost;
        pool.query('DELETE FROM asset_prices WHERE fund_code = $1', [row.fund_code]).catch(() => {});
      }

      const currentPrice = rawCurrentPrice;
      const currentValue = units * currentPrice;
      const pnl = currentValue - cost;
      const pnlPercent = cost > 0 ? (pnl / cost) * 100 : 0;

      totalCost += cost;
      totalCurrentValue += currentValue;

      const firstBuyDate = row.first_buy_date ? new Date(row.first_buy_date) : new Date();
      const daysHeld = Math.max(0, Math.floor((Date.now() - firstBuyDate.getTime()) / (1000 * 60 * 60 * 24)));
      const firstBuyFormatted = firstBuyDate.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' });

      return {
        ...row,
        first_buy_date: row.first_buy_date,
        first_buy_formatted: firstBuyFormatted,
        days_held: daysHeld,
        net_units: units,
        net_invested: cost,
        avg_cost: avgCost,
        current_price: currentPrice,
        current_value: currentValue,
        pnl,
        pnl_percent: pnlPercent,
        daily_change_pct: parseFloat(row.daily_change_pct || 0),
        weekly_change_pct: parseFloat(row.weekly_change_pct || 0),
        monthly_change_pct: parseFloat(row.monthly_change_pct || 0),
        updated_at: row.updated_at,
      };
    });

    res.json({
      summary: {
        totalCost,
        totalCurrentValue,
        totalPnl: totalCurrentValue - totalCost,
        totalPnlPercent: totalCost > 0 ? ((totalCurrentValue - totalCost) / totalCost) * 100 : 0,
      },
      portfolio,
      history: txRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/funds', async (req, res) => {
  const userId = getUserId(req);
  const { asset_type = 'Fon', fund_code, fund_name, action_type, units, unit_price, transaction_date } = req.body;
  const u = parseFloat(String(units).replace(',', '.'));
  const p = parseFloat(String(unit_price).replace(',', '.'));
  const total_amount = u * p;
  const cleanCode = String(fund_code).trim().toUpperCase();
  try {
    // Eski bozuk/demo fiyat kalıntısı varsa sil ki 5K hayalet para oluşmasın
    await pool.query('DELETE FROM asset_prices WHERE fund_code = $1 AND (current_price > $2 * 2.5 OR current_price < $2 * 0.2)', [cleanCode, p]);

    const result = await pool.query(
      `INSERT INTO fund_transactions (user_id, asset_type, fund_code, fund_name, action_type, units, unit_price, total_amount, transaction_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [userId, asset_type, cleanCode, fund_name, action_type, u, p, total_amount, transaction_date]
    );

    // Arka planda TEFAS / piyasa fiyatını hemen senkronize et
    syncPortfolioMarketData(userId).catch(() => {});

    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/funds/:id', async (req, res) => {
  const userId = getUserId(req);
  const { fund_code, asset_type = 'Fon', action_type = 'buy', units, unit_price } = req.body;
  const total_amount = parseFloat(units) * parseFloat(unit_price);
  try {
    const result = await pool.query(
      `UPDATE fund_transactions
       SET fund_code = UPPER($1), asset_type = $2, action_type = $3, units = $4, unit_price = $5, total_amount = $6
       WHERE id = $7 AND user_id = $8 RETURNING *`,
      [fund_code, asset_type, action_type, parseFloat(units), parseFloat(unit_price), total_amount, req.params.id, userId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/funds/:id', async (req, res) => {
  const userId = getUserId(req);
  try {
    await pool.query('DELETE FROM fund_transactions WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/funds/sync', async (req, res) => {
  const userId = getUserId(req);
  try {
    const updated = await syncPortfolioMarketData(userId);
    res.json({ success: true, updatedCount: updated.length, updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/funds/alerts/:id', async (req, res) => {
  const userId = getUserId(req);
  try {
    await pool.query('DELETE FROM portfolio_alerts WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/funds/alerts', async (req, res) => {
  const userId = getUserId(req);
  try {
    await pool.query('DELETE FROM portfolio_alerts WHERE user_id = $1', [userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/funds/news', async (req, res) => {
  const userId = getUserId(req);
  try {
    const [alertsRes, news] = await Promise.all([
      pool.query(
        `SELECT DISTINCT ON (fund_code, title) *
         FROM portfolio_alerts
         WHERE user_id = $1
         ORDER BY fund_code, title, created_at DESC
         LIMIT 20`,
        [userId]
      ),
      fetchPortfolioNews(userId),
    ]);
    res.json({ alerts: alertsRes.rows, news });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/funds/price', async (req, res) => {
  const { fund_code, current_price } = req.body;
  try {
    await pool.query(
      `INSERT INTO asset_prices (fund_code, current_price, updated_at)
       VALUES (UPPER($1), $2, CURRENT_TIMESTAMP)
       ON CONFLICT (fund_code) DO UPDATE SET current_price = EXCLUDED.current_price, updated_at = CURRENT_TIMESTAMP`,
      [fund_code, parseFloat(current_price)]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Hedefler
router.get('/goals', async (req, res) => {
  const userId = getUserId(req);
  try {
    const resGoals = await pool.query('SELECT * FROM savings_goals WHERE user_id = $1 ORDER BY id DESC', [userId]);
    res.json(resGoals.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/goals', async (req, res) => {
  const userId = getUserId(req);
  const { title, target_amount, current_amount = 0 } = req.body;
  try {
    const result = await pool.query(
      'INSERT INTO savings_goals (user_id, title, target_amount, current_amount) VALUES ($1, $2, $3, $4) RETURNING *',
      [userId, title, parseFloat(target_amount), parseFloat(current_amount)]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/goals/:id/contribute', async (req, res) => {
  const userId = getUserId(req);
  const { add_amount } = req.body;
  try {
    const result = await pool.query(
      'UPDATE savings_goals SET current_amount = GREATEST(0, current_amount + $1) WHERE id = $2 AND user_id = $3 RETURNING *',
      [parseFloat(add_amount), req.params.id, userId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/goals/:id', async (req, res) => {
  const userId = getUserId(req);
  try {
    await pool.query('DELETE FROM savings_goals WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Raporlar
router.get('/reports/summary', async (req, res) => {
  const userId = getUserId(req);
  try {
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth();
    const monthName = today.toLocaleDateString('tr-TR', { month: 'long' });
    const lastDayOfMonth = new Date(year, month + 1, 0).getDate();

    const isSunday = today.getDay() === 0;
    const isMonthEnd = today.getDate() === lastDayOfMonth;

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
           WHERE user_id = $1 AND DATE(transaction_date) BETWEEN $2 AND $3
           GROUP BY category, type ORDER BY total DESC`,
          [userId, startOfWeek.toISOString().split('T')[0], dateObj.toISOString().split('T')[0]]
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

    const monthlyRes = await pool.query(
      `SELECT category, type, SUM(amount) as total, SUM(quantity) as count
      FROM transactions
      WHERE user_id = $1 AND DATE_TRUNC('month', transaction_date) = DATE_TRUNC('month', CURRENT_DATE)
      GROUP BY category, type ORDER BY total DESC`,
      [userId]
    );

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
