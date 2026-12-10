const cron = require('node-cron');
const { pool } = require('../config/db');
const { calculateSmartPlan } = require('../services/financeEngine');
const { sendPushNotification } = require('../services/notificationService');

const startCronJobs = () => {
  // Her gün saat 10:00'da yaklaşan borç ve ay sonu kontrolü
  cron.schedule('0 10 * * *', async () => {
    console.log('⏰ Günlük finans kontrolü çalışıyor...');
    const plan = await calculateSmartPlan(1);

    // 3 gün veya 1 gün kalan borçlar için tatlı bildirim
    for (const debt of plan.upcomingList) {
      if (debt.daysLeft === 3 || debt.daysLeft === 1) {
        await sendPushNotification(
          1,
          `📅 Yaklaşan Ödeme: ${debt.title}`,
          `${debt.formattedDate} tarihinde ${debt.amount} TL ödemen var. Unutmaman için hatırlatmak istedim!`
        );
      }
    }

    // Dinamik Ay Sonu Kontrolü (Şubat 28/29, 30 veya 31 otomatik algılanır)
    const today = new Date();
    const lastDayOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    if (today.getDate() === lastDayOfMonth) {
      await sendPushNotification(
        1,
        '🎉 Tebrikler, Ay Sonuna Ulaştın!',
        'Bu ay neye ne kadar harcadığını ve birikim özetini görmek için rapor panelin hazır!'
      );
    }
  }, { timezone: 'Europe/Istanbul' });

  // Her Pazar akşamı 20:00'de Haftalık Özet bildirimi
  cron.schedule('0 20 * * 0', async () => {
    console.log('📊 Pazar haftalık özet bildirimi çalışıyor...');
    const plan = await calculateSmartPlan(1);
    await sendPushNotification(
      1,
      '📊 Haftalık Finans Özetin Hazır!',
      `Bu hafta köşeye ${plan.recommendedWeeklySave} TL ayırman öneriliyor. Detaylı haftalık harcama raporuna göz at!`
    );
  }, { timezone: 'Europe/Istanbul' });
};

module.exports = { startCronJobs };
