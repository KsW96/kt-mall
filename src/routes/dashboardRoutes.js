const express = require('express');
const router = express.Router();
const dashboardController = require('../controllers/dashboardController');

router.get('/', dashboardController.getDashboard);
router.get('/dashboard', dashboardController.getDashboard);
router.get('/api/dashboard/stats', dashboardController.getDashboardStatsApi);

module.exports = router;
