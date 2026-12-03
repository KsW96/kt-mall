const db = require('../config/db');

const calculatorController = {
  /**
   * 통신비 통합 계산기 페이지 렌더링
   */
  getCalculatorPage(req, res) {
    try {
      const dbStatus = db.getDbStatus();
      res.render('calculator', {
        title: '통신비 통합 계산기',
        activeMenu: 'calculator',
        dbStatus
      });
    } catch (err) {
      console.error('계산기 페이지 렌더링 에러:', err);
      res.status(500).send('계산기 페이지 로드 중 오류가 발생했습니다.');
    }
  }
};

module.exports = calculatorController;
