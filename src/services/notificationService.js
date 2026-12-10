const axios = require('axios');
const { pool } = require('../config/db');

const sendPushNotification = async (userId, title, body, data = {}) => {
  try {
    const res = await pool.query('SELECT push_token FROM users WHERE id = $1', [userId]);
    const pushToken = res.rows[0]?.push_token;

    if (!pushToken || !pushToken.startsWith('ExponentPushToken')) {
      console.log(`⚠️ Geçerli Push Token yok (Bildirim simülasyonu): [${title}] - ${body}`);
      return;
    }

    await axios.post('https://exp.host/--/api/v2/push/send', {
      to: pushToken,
      sound: 'default',
      title,
      body,
      data,
      priority: 'high',
    });

    console.log(`📲 Bildirim gönderildi: ${title}`);
  } catch (error) {
    console.error('❌ Push bildirim hatası:', error.message);
  }
};

module.exports = { sendPushNotification };
