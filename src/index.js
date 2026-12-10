const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
require('dotenv').config();

const { initDB } = require('./config/db');
const apiRoutes = require('./routes/api');
const { syncPortfolioMarketData } = require('./services/marketEngine');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.json({ status: 'OK', message: 'Şahsi Finans Asistanı API Çalışıyor' });
});

app.use('/api', apiRoutes);

// Otomatik Piyasa & Fon Fiyat Tarayıcı (Her 2 saatte bir çalışır ve ciddi düşüşlerde bildirim atar)
cron.schedule('15 */2 * * *', async () => {
  console.log('Otomatik piyasa ve fon taraması başlatıldı...');
  try {
    await syncPortfolioMarketData(1);
  } catch (e) {
    console.error('Cron piyasa tarama hatası:', e.message);
  }
});

initDB().then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Sunucu ${PORT} portunda çalışıyor...`);
  });
});
