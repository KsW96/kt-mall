const express = require('express');
const router = express.Router();
const notificationController = require('../controllers/notificationController');

// 상위 메뉴 URL 접근 시 하위 메뉴 첫 번째(문자 관리)로 자동 리다이렉트
router.get('/notifications', (req, res) => res.redirect('/notifications/sms'));

// 하위 메뉴 개별 페이지
router.get('/notifications/sms', notificationController.renderSmsPage);
router.get('/notifications/alimtalk', notificationController.renderAlimtalkPage);
router.get('/notifications/history', notificationController.renderHistoryPage);
router.get('/api/notifications/history/export', notificationController.exportHistoryExcel);
router.get('/notifications/test-accounts', notificationController.renderTestAccountsPage);
router.post('/api/notifications/test-accounts/save', notificationController.saveTestAccount);
router.delete('/api/notifications/test-accounts/:id', notificationController.deleteTestAccount);

// Aligo SMS 연동 API
router.post('/api/notifications/sms/send-test', notificationController.sendTestSms);
router.post('/api/notifications/sms/send-bulk', notificationController.sendBulkSms);
router.post('/api/notifications/sms/config', notificationController.saveConfig);
router.get('/api/notifications/sms/remain', notificationController.getRemain);
router.get('/api/notifications/sms/target-recipients', notificationController.getTargetRecipients);

// 슈어비즈(SureBiz / SureM) 카카오 알림톡 연동 API
router.post('/api/notifications/alimtalk/config', notificationController.saveSurebizConfig);
router.post('/api/notifications/alimtalk/sync-templates', notificationController.syncAlimtalkTemplates);
router.post('/api/notifications/alimtalk/schedule/save', notificationController.saveAlimtalkSchedule);
router.post('/api/notifications/alimtalk/send-test', notificationController.sendTestAlimtalk);
router.post('/api/notifications/alimtalk/send-bulk', notificationController.sendBulkAlimtalk);
router.post('/api/notifications/alimtalk/sync-reports', notificationController.syncAlimtalkReports);

// 템플릿 및 배치 스케줄 관리 API (문자 & 알림톡 공용)
router.post('/api/notifications/templates/save', notificationController.saveTemplate);
router.post('/api/notifications/templates/:id/toggle', notificationController.toggleTemplateStatus);
router.delete('/api/notifications/templates/:id', notificationController.deleteTemplate);
router.post('/api/notifications/schedules/:id/run-now', notificationController.runScheduleBatchNow);
router.post('/api/notifications/schedules/:id/toggle-testmode', notificationController.toggleScheduleTestmode);
router.post('/api/notifications/schedules/pause-all', notificationController.pauseAllSchedules);
router.post('/api/notifications/global-lock/toggle', notificationController.toggleGlobalSendLock);

module.exports = router;

