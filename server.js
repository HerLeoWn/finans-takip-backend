const express = require('express');
const cors = require('cors');
require('dotenv').config();

const { initDB } = require('./src/config/db');
const apiRoutes = require('./src/routes/api');
const { startCronJobs } = require('./src/jobs/cronJobs');

const app = express();
app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'Finans Takip API aktif 🚀' });
});

app.use('/api', apiRoutes);

const PORT = process.env.PORT || 3000;

initDB().then(() => {
  startCronJobs();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Sunucu http://localhost:${PORT} portunda çalışıyor`);
  });
});
