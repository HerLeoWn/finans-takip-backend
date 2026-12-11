const { pool } = require('../config/db');
const { sendPushNotification } = require('./notificationService');

const calculateSmartPlan = async (userId = 1) => {
  const userRes = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
  const user = userRes.rows[0];
  const weeklyIncome = parseFloat(user.weekly_income);

  const debtsRes = await pool.query(
    'SELECT * FROM recurring_debts WHERE user_id = $1 AND is_paid = FALSE ORDER BY COALESCE(due_date, CURRENT_DATE) ASC, due_day ASC',
    [userId]
  );

  const today = new Date();
  const currentDay = today.getDate();
  const currentMonth = today.getMonth();
  const currentYear = today.getFullYear();

  let totalUpcomingDebt = 0;
  let recommendedWeeklySave = 0;
  const startOfToday = new Date(currentYear, currentMonth, currentDay);

  const upcomingList = debtsRes.rows.map((debt) => {
    let targetDate;
    if (debt.due_date) {
      const iso = debt.due_date instanceof Date
        ? debt.due_date.toISOString().split('T')[0]
        : String(debt.due_date).split('T')[0];
      const [y, m, d] = iso.split('-').map(Number);
      targetDate = new Date(y, m - 1, d);
    } else {
      targetDate = new Date(currentYear, currentMonth, debt.due_day || currentDay);
      if ((debt.due_day || currentDay) < currentDay) {
        targetDate = new Date(currentYear, currentMonth + 1, debt.due_day || currentDay);
      }
    }

    const diffTime = targetDate.getTime() - startOfToday.getTime();
    const daysLeft = Math.max(0, Math.round(diffTime / (1000 * 60 * 60 * 24)));
    const paydaysLeft = Math.max(1, Math.ceil(daysLeft / 7));

    const totalAmt = parseFloat(debt.amount);
    const paidAmt = parseFloat(debt.paid_amount || 0);
    const remainingAmt = Math.max(0, totalAmt - paidAmt);
    const weeklyAllocation = remainingAmt / paydaysLeft;

    totalUpcomingDebt += remainingAmt;
    recommendedWeeklySave += weeklyAllocation;

    return {
      ...debt,
      remainingAmount: remainingAmt,
      daysLeft,
      paydaysLeft,
      weeklyAllocation: Math.round(weeklyAllocation),
      formattedDate: targetDate.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }),
    };
  });

  recommendedWeeklySave = Math.round(recommendedWeeklySave);
  const safeToSpendWeekly = Math.max(0, Math.round(weeklyIncome - recommendedWeeklySave));

  const nextDebt = upcomingList.sort((a, b) => a.daysLeft - b.daysLeft)[0] || null;
  const widgetMessage = nextDebt
    ? `${nextDebt.title} için ${nextDebt.formattedDate} tarihinde kalan ${nextDebt.remainingAmount.toLocaleString('tr-TR')} TL ödemen var. Bu hafta kenara ${recommendedWeeklySave.toLocaleString('tr-TR')} TL ayırırsan kalan ${safeToSpendWeekly.toLocaleString('tr-TR')} TL bütçeni rahatça yönetebilirsin.`
    : `Yaklaşan ödenmemiş borç kaydın bulunmuyor. Bu hafta ${weeklyIncome.toLocaleString('tr-TR')} TL bütçenin tamamı senin kontrolünde.`;

  return {
    weeklyIncome,
    totalUpcomingDebt,
    recommendedWeeklySave,
    safeToSpendWeekly,
    nextDebt,
    upcomingList,
    widgetMessage,
  };
};

const checkHabitAndAlert = async (userId, category, amount, quantity) => {
  const limitRes = await pool.query(
    'SELECT * FROM habit_limits WHERE user_id = $1 AND LOWER(category) = LOWER($2)',
    [userId, category]
  );

  if (limitRes.rows.length === 0) return null;
  const limit = limitRes.rows[0];
  let alertMsg = null;

  if (limit.daily_max_quantity) {
    const todayRes = await pool.query(
      `SELECT COALESCE(SUM(quantity), 0) as total_qty 
       FROM transactions 
       WHERE user_id = $1 AND LOWER(category) = LOWER($2) 
       AND DATE(transaction_date) = CURRENT_DATE`,
      [userId, category]
    );
    const todayQty = parseInt(todayRes.rows[0].total_qty, 10);

    if (todayQty > limit.daily_max_quantity) {
      alertMsg = `Bugün ${todayQty} adet ${category} harcaması girdin; günlük hedef limitin (${limit.daily_max_quantity} adet) aşıldı.`;
    } else {
      const streakRes = await pool.query(
        `SELECT COUNT(DISTINCT DATE(transaction_date)) as active_days
         FROM transactions
         WHERE user_id = $1 AND LOWER(category) = LOWER($2)
         AND transaction_date >= CURRENT_DATE - INTERVAL '6 days'`,
        [userId, category]
      );
      if (parseInt(streakRes.rows[0].active_days, 10) >= 7) {
        alertMsg = `Son 7 gündür her gün ${category} harcaması yaptın. Tüketimi dengelemeyi düşünebilirsin.`;
      }
    }
  }

  if (!alertMsg && limit.weekly_max_amount) {
    const weekRes = await pool.query(
      `SELECT COALESCE(SUM(amount), 0) as total_spent
       FROM transactions
       WHERE user_id = $1 AND LOWER(category) = LOWER($2)
       AND transaction_date >= CURRENT_DATE - INTERVAL '7 days'`,
      [userId, category]
    );
    const totalSpent = parseFloat(weekRes.rows[0].total_spent);
    if (totalSpent > parseFloat(limit.weekly_max_amount)) {
      alertMsg = `Bu hafta ${category} harcamaların ${totalSpent} TL seviyesine ulaştı (Haftalık limit: ${limit.weekly_max_amount} TL).`;
    }
  }

  if (alertMsg) {
    await sendPushNotification(userId, `Harcama Limiti Uyarısı: ${category}`, alertMsg);
  }

  return alertMsg;
};

module.exports = { calculateSmartPlan, checkHabitAndAlert };
