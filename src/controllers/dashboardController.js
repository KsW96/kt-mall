const StatsModel = require('../models/statsModel');
const db = require('../config/db');

const dashboardController = {
  async getDashboard(req, res) {
    try {
      const period = req.query.period || '30d';
      const startDate = req.query.startDate || '';
      const endDate = req.query.endDate || '';
      const excludeTest = req.query.excludeTest !== 'N';

      const dashboardStats = await StatsModel.getPortalDashboardStats({
        period,
        startDate,
        endDate,
        excludeTest
      });
      const dbStatus = db.getDbStatus();

      res.render('dashboard', {
        title: '통합 운영 대시보드',
        activeMenu: 'dashboard',
        dashboardStats,
        filter: { period, startDate, endDate, excludeTest },
        dbStatus
      });
    } catch (err) {
      console.error('대시보드 렌더링 에러:', err);
      res.status(500).send('대시보드 로드 중 오류가 발생했습니다.');
    }
  },

  async getDashboardStatsApi(req, res) {
    try {
      const period = req.query.period || '30d';
      const startDate = req.query.startDate || '';
      const endDate = req.query.endDate || '';
      const excludeTest = req.query.excludeTest !== 'N';

      const dashboardStats = await StatsModel.getPortalDashboardStats({
        period,
        startDate,
        endDate,
        excludeTest
      });

      res.json({ success: true, data: dashboardStats });
    } catch (err) {
      console.error('대시보드 통계 API 에러:', err);
      res.status(500).json({ success: false, message: err.message });
    }
  }
};

module.exports = dashboardController;
