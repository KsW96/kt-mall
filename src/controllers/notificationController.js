const db = require('../config/db');
const NotificationModel = require('../models/notificationModel');
const AligoService = require('../services/aligoService');
const SurebizService = require('../services/surebizService');

const mockSmsTemplates = [];
const mockAlimtalkTemplates = [];
const mockHistoryList = [];

/**
 * 단체 발송 수신자 목록을 요청 본문에서 해석합니다.
 * sendAllMatching === true 인 경우 조건에 매칭되는 전체 고객(limit: 0)을 서버에서 직접 조회합니다.
 */
async function resolveBulkReceivers(body = {}) {
  if (body.sendAllMatching === true || body.sendAllMatching === 'true') {
    const { condition = 'AFTER_OVER', days = 183, maxDays = null, appJoinYn = '', keyword = '', targetScope = 'REAL' } = body;
    const parsedDays = days !== undefined && days !== '' ? parseInt(days, 10) : 183;
    const result = await NotificationModel.getTargetRecipients({
      condition,
      days: isNaN(parsedDays) ? 0 : parsedDays,
      maxDays,
      appJoinYn: appJoinYn || '',
      keyword: keyword || '',
      targetScope: targetScope || 'REAL',
      limit: 0
    });
    return (result.items || []).map((r) => ({
      name: r.cust_nm || '',
      phone: r.phone_num || '',
      model: r.model_nm || '',
      date: r.opening_dt || '',
      principal: r.installment_principal || 0,
      price: r.installment_principal || 0,
      plan: r.plan_nm || ''
    }));
  }
  return Array.isArray(body.receiverList) ? body.receiverList : [];
}

const notificationController = {
  /**
   * 문자(SMS/LMS) 관리 화면 렌더링
   */
  async renderSmsPage(req, res) {
    try {
      const templates = await NotificationModel.getTemplates();
      const sendConditions = await NotificationModel.getSendConditions();
      const aligoConfig = await NotificationModel.getAligoConfig();
      const historyStats = await NotificationModel.getHistoryStats('SMS');
      const remainInfo = await AligoService.getRemain();
      const batchLogs = await NotificationModel.getBatchLogs({ channel: 'SMS', limit: 15 });
      let reservedLogs = [];
      if (db.getDbStatus().connected) {
        try {
          const [rRows] = await db.query(`
            SELECT id, msg_type, title, template_code, receiver_name, receiver_phone, reservation_dt, status, status_desc, is_test, sent_at
            FROM sms_log
            WHERE msg_type IN ('SMS', 'LMS', 'MMS')
              AND reservation_dt IS NOT NULL AND reservation_dt != ''
              AND status = 'SUCCESS'
              AND reservation_dt >= DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i')
            ORDER BY reservation_dt ASC
            LIMIT 30
          `);
          reservedLogs = rRows || [];
        } catch (rErr) {
          console.warn('renderSmsPage reservedLogs warning:', rErr.message);
        }
      }

      const initCond = 'D_DAY';
      const initDays = 0;

      const initialRecipientsResult = await NotificationModel.getTargetRecipients({
        condition: initCond,
        days: initDays,
        page: 1,
        limit: 50
      });

      const globalSendLocked = await NotificationModel.getGlobalSendLock();

      res.render('notificationSms', {
        title: '문자 관리 (SMS/LMS)',
        activeMenu: 'notification-sms',
        globalSendLocked,
        templates,
        sendConditions,
        batchLogs,
        reservedLogs,
        aligoConfig,
        remainInfo,
        initialRecipients: initialRecipientsResult.items || [],
        targetCount: initialRecipientsResult.total || 0,
        initialCondition: initCond,
        initialDays: initDays,
        stats: {
          totalTemplates: templates.length,
          activeTemplates: templates.filter(t => t.use_yn === 'Y').length,
          pausedTemplates: templates.filter(t => t.use_yn !== 'Y').length,
          monthlySent: historyStats.totalCount || 0,
          todaySent: historyStats.todayCount || 0,
          successCount: historyStats.successCount || 0,
          failCount: historyStats.failCount || 0,
          successRate: historyStats.successRate || '100.0%'
        },
        dbStatus: db.getDbStatus()
      });
    } catch (err) {
      console.error('renderSmsPage error:', err);
      const globalSendLocked = await NotificationModel.getGlobalSendLock();

      res.render('notificationSms', {
        title: '문자 관리 (SMS/LMS)',
        activeMenu: 'notification-sms',
        globalSendLocked,
        templates: mockSmsTemplates,
        batchLogs: [],
        aligoConfig: { apiKey: '', userId: '', sender: '', testmodeYn: 'Y' },
        remainInfo: { configured: false, SMS_CNT: 0, LMS_CNT: 0, MMS_CNT: 0 },
        initialRecipients: [],
        targetCount: 0,
        initialCondition: 'AFTER_OVER',
        initialDays: 183,
        stats: {
          totalTemplates: 4,
          activeTemplates: 4,
          pausedTemplates: 0,
          monthlySent: 0,
          todaySent: 0,
          successCount: 0,
          failCount: 0,
          successRate: '100.0%'
        },
        dbStatus: db.getDbStatus()
      });
    }
  },

  /**
   * 알림톡(카카오) 관리 화면 렌더링 (슈어비즈 SureBiz API 연동 규격)
   */
  async renderAlimtalkPage(req, res) {
    try {
      let templates = await NotificationModel.getAlimtalkTemplates();
      const surebizConfig = await NotificationModel.getSurebizConfig();
      const activeSecretKey = surebizConfig.secretKey || surebizConfig.deptcode;
      if ((!templates || templates.length === 0) && surebizConfig.usercode && activeSecretKey && surebizConfig.yellowidKey) {
        try {
          const autoSync = await SurebizService.syncApprovedTemplates();
          if (autoSync && autoSync.success) {
            templates = await NotificationModel.getAlimtalkTemplates();
          }
        } catch (syncErr) {
          console.warn('renderAlimtalkPage auto-sync skipped:', syncErr.message);
        }
      }
      const historyStats = await NotificationModel.getHistoryStats('ALIMTALK');
      const sendConditions = await NotificationModel.getSendConditions();
      const batchLogs = await NotificationModel.getBatchLogs({ channel: 'ALIMTALK', limit: 15 });
      let reservedLogs = [];
      if (db.getDbStatus().connected) {
        try {
          const [rRows] = await db.query(`
            SELECT id, title, template_code, receiver_name, receiver_phone, reservation_dt, status, status_desc, is_test, sent_at
            FROM sms_log
            WHERE msg_type = 'ALIMTALK'
              AND reservation_dt IS NOT NULL AND reservation_dt != ''
              AND status = 'SUCCESS'
              AND reservation_dt >= DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i')
            ORDER BY reservation_dt ASC
            LIMIT 30
          `);
          reservedLogs = rRows || [];
        } catch (rErr) {
          console.warn('renderAlimtalkPage reservedLogs warning:', rErr.message);
        }
      }
      const lastSyncDt = await NotificationModel.getAlimtalkLastSyncTime();
      const initCond = 'D_DAY';
      const initDays = 0;
      const initialRecipientsResult = await NotificationModel.getTargetRecipients({
        condition: initCond,
        days: initDays,
        page: 1,
        limit: 50
      });

      const maskedSurebizConfig = {
        ...surebizConfig,
        hasDeptcode: Boolean(surebizConfig.deptcode),
        hasSecretKey: Boolean(surebizConfig.secretKey || surebizConfig.deptcode),
        hasYellowidKey: Boolean(surebizConfig.yellowidKey),
        maskedYellowidKey: surebizConfig.yellowidKey
          ? (surebizConfig.yellowidKey.slice(0, 6) + '••••••••••••••••')
          : '',
        deptcode: '',
        secretKey: '',
        yellowidKey: ''
      };

      const isSurebizConfigured = Boolean(
        surebizConfig.usercode &&
        (surebizConfig.secretKey || surebizConfig.deptcode) &&
        surebizConfig.yellowidKey
      );
      let surebizAuthStatus = { configured: isSurebizConfigured, verified: false, message: '연동 정보 미입력' };
      if (isSurebizConfigured) {
        try {
          await SurebizService.getAccessToken(surebizConfig);
          surebizAuthStatus = { configured: true, verified: true, message: 'SureBiz 실시간 토큰 인증 완료' };
        } catch (authErr) {
          surebizAuthStatus = { configured: true, verified: false, message: authErr.message || '인증 토큰 발급 실패' };
        }
      }

      const globalSendLocked = await NotificationModel.getGlobalSendLock();

      res.render('notificationAlimtalk', {
        title: '알림톡 관리 (카카오)',
        activeMenu: 'notification-alimtalk',
        globalSendLocked,
        templates,
        sendConditions,
        batchLogs,
        reservedLogs,
        surebizConfig: maskedSurebizConfig,
        surebizAuthStatus,
        lastSyncDt,
        initialRecipients: initialRecipientsResult.items || [],
        targetCount: initialRecipientsResult.total || 0,
        initialCondition: initCond,
        initialDays: initDays,
        stats: {
          totalTemplates: templates.length,
          approvedTemplates: templates.filter(t => t.kakao_status === '승인완료').length,
          pendingTemplates: templates.filter(t => t.kakao_status !== '승인완료').length,
          activeTemplates: templates.filter(t => t.use_yn === 'Y' && t.kakao_status === '승인완료').length,
          pausedTemplates: templates.filter(t => t.use_yn !== 'Y' || t.kakao_status !== '승인완료').length,
          monthlySent: historyStats.totalCount || 0,
          todaySent: historyStats.todayCount || 0,
          successCount: historyStats.successCount || 0,
          failCount: historyStats.failCount || 0,
          successRate: historyStats.successRate || '100.0%'
        },
        dbStatus: db.getDbStatus()
      });
    } catch (err) {
      console.error('renderAlimtalkPage error:', err);
      const globalSendLocked = await NotificationModel.getGlobalSendLock();

      res.render('notificationAlimtalk', {
        title: '알림톡 관리 (카카오)',
        activeMenu: 'notification-alimtalk',
        globalSendLocked,
        templates: mockAlimtalkTemplates,
        batchLogs: [],
        surebizConfig: {
          usercode: '',
          deptcode: '',
          yellowidKey: '',
          sender: '02-805-1999',
          endpoint: 'https://api.surem.com/alimtalk/v1/json',
          testmodeYn: 'Y',
          resendYn: 'N'
        },
        initialRecipients: [],
        targetCount: 0,
        initialCondition: 'D_DAY',
        initialDays: 0,
        stats: {
          totalTemplates: mockAlimtalkTemplates.length,
          approvedTemplates: mockAlimtalkTemplates.filter(t => t.kakao_status === '승인완료').length,
          pendingTemplates: mockAlimtalkTemplates.filter(t => t.kakao_status !== '승인완료').length,
          activeTemplates: mockAlimtalkTemplates.filter(t => t.use_yn === 'Y').length,
          pausedTemplates: mockAlimtalkTemplates.filter(t => t.use_yn !== 'Y').length,
          monthlySent: 0,
          todaySent: 0,
          successCount: 0,
          failCount: 0,
          successRate: '100.0%'
        },
        dbStatus: db.getDbStatus()
      });
    }
  },

  /**
   * 메세지 발송 이력 조회 화면 렌더링 (실제 sms_log DB 연동)
   */
  async renderHistoryPage(req, res) {
    const { startDate = '', endDate = '', msgType = '', status = '', keyword = '', page = 1, limit = 50 } = req.query;
    const parsedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));

    try {
      // 이력 페이지 진입 시 대기 중인 SureBiz 알림톡 최종 전송 결과를 자동 동기화
      await SurebizService.pollDeliveryReports().catch(() => {});

      const historyResult = await NotificationModel.getHistoryList({
        page: parseInt(page, 10) || 1,
        limit: parsedLimit,
        startDate,
        endDate,
        msgType,
        status,
        keyword
      });

      const stats = await NotificationModel.getHistoryStats();

      res.render('notificationHistory', {
        title: '메세지 발송 이력',
        activeMenu: 'notification-history',
        historyList: historyResult.items || [],
        pagination: {
          page: historyResult.page,
          totalPages: historyResult.totalPages,
          total: historyResult.total,
          limit: historyResult.limit
        },
        filters: { startDate, endDate, msgType, status, keyword },
        stats,
        dbStatus: db.getDbStatus()
      });
    } catch (err) {
      console.error('renderHistoryPage error:', err);
      res.render('notificationHistory', {
        title: '메세지 발송 이력',
        activeMenu: 'notification-history',
        historyList: mockHistoryList,
        pagination: { page: 1, totalPages: 1, total: mockHistoryList.length, limit: 50 },
        filters: { startDate, endDate, msgType, status, keyword },
        stats: { totalCount: mockHistoryList.length, todayCount: 0, successCount: mockHistoryList.length, failCount: 0, successRate: '100%' },
        dbStatus: db.getDbStatus()
      });
    }
  },

  /**
   * API: 발송 이력 엑셀(CSV) 다운로드 (기간/채널/상태/키워드 필터 적용)
   */
  async exportHistoryExcel(req, res) {
    try {
      const { startDate = '', endDate = '', msgType = '', status = '', keyword = '', countOnly = '' } = req.query;
      if (countOnly === '1' || countOnly === 'true') {
        const cntRes = await NotificationModel.getHistoryList({
          page: 1,
          limit: 1,
          startDate,
          endDate,
          msgType,
          status,
          keyword
        });
        return res.json({ success: true, total: Number(cntRes.total) || 0 });
      }
      const result = await NotificationModel.getHistoryList({
        page: 1,
        limit: 0,
        startDate,
        endDate,
        msgType,
        status,
        keyword
      });
      const rows = result.items || [];
      const csvEsc = (v) => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`;
      const header = ['번호(ID)', '채널', '구분', '수신자명', '수신번호', '발신번호', '템플릿코드', '발송상태', '결과코드', '상세메시지', '제목', '내용', '발송시각'];
      const lines = [header.map(csvEsc).join(',')];
      for (const r of rows) {
        lines.push([
          r.id,
          r.msg_type,
          r.is_test === 'Y' ? '테스트' : '실발송',
          r.receiver_name || '',
          r.receiver_phone || '',
          r.sender_phone || '',
          r.template_code || '',
          r.status || '',
          r.result_code || '',
          r.status_desc || '',
          r.title || '',
          r.content || '',
          r.sent_dt || ''
        ].map(csvEsc).join(','));
      }

      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
      const filename = `notification_history_${stamp}.csv`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send('\uFEFF' + lines.join('\r\n'));
    } catch (err) {
      console.error('exportHistoryExcel error:', err);
      return res.status(500).send('엑셀 다운로드 중 오류가 발생했습니다: ' + err.message);
    }
  },

  /**
   * API: 단일 테스트 문자 즉시 발송
   */
  async sendTestSms(req, res) {
    try {
      const { receiver, receiverName, title, content, templateCode, destination, rdate, rtime, testmode } = req.body;

      if (!receiver) {
        return res.status(400).json({ success: false, message: '수신 번호는 필수 입력입니다.' });
      }
      if (!content) {
        return res.status(400).json({ success: false, message: '문자 메시지 본문은 필수 입력입니다.' });
      }

      const result = await AligoService.sendSingle({
        receiver,
        receiverName: receiverName || '테스트수신자',
        title,
        content,
        templateCode,
        isTest: true,
        destination,
        rdate,
        rtime,
        testmode
      });

      return res.json(result);
    } catch (err) {
      console.error('sendTestSms error:', err);
      return res.status(500).json({
        success: false,
        message: '문자 발송 처리 중 오류가 발생했습니다: ' + err.message
      });
    }
  },

  /**
   * API: 템플릿 저장 (문자 또는 알림톡)
   */
  async saveTemplate(req, res) {
    try {
      const channel = req.body.channel || 'SMS';
      const result = channel === 'ALIMTALK'
        ? await NotificationModel.saveAlimtalkTemplate(req.body)
        : await NotificationModel.saveTemplate(req.body);
      return res.json({ success: true, message: '템플릿 및 스케줄 설정이 성공적으로 저장되었습니다.', ...result });
    } catch (err) {
      console.error('saveTemplate error:', err);
      return res.status(500).json({ success: false, message: '템플릿 저장 중 오류: ' + err.message });
    }
  },

  /**
   * API: 템플릿 상태(USE/HIDE) 토글
   */
  async toggleTemplateStatus(req, res) {
    try {
      const { id } = req.params;
      const channel = req.body.channel || req.query.channel || 'SMS';
      const result = await NotificationModel.toggleTemplateStatus(id, channel);
      return res.json({ success: true, message: `스케줄 가동 상태가 ${result.use_yn === 'Y' ? '가동중(USE)' : '일시중지(HIDE)'}(으)로 변경되었습니다.`, ...result });
    } catch (err) {
      console.error('toggleTemplateStatus error:', err);
      return res.status(500).json({ success: false, message: '상태 변경 중 오류: ' + err.message });
    }
  },

  /**
   * API: 스케줄 발송모드(테스트 시뮬레이션 Y / 실제 발송 N) 토글
   */
  async toggleScheduleTestmode(req, res) {
    try {
      const { id } = req.params;
      const channel = req.body.channel || req.query.channel || 'SMS';
      const result = await NotificationModel.toggleScheduleTestmode(id, channel);
      return res.json({
        success: true,
        message: `배치 발송 모드가 ${result.testmode_yn === 'Y' ? '테스트 시뮬레이션(미차감)' : '실제 발송(차감)'} 모드로 변경되었습니다.`,
        ...result
      });
    } catch (err) {
      console.error('toggleScheduleTestmode error:', err);
      return res.status(500).json({ success: false, message: '발송 모드 변경 중 오류: ' + err.message });
    }
  },

  _batchDaemonTimer: null,
  _batchRunningLock: false,

  /**
   * 정기 배치 스케줄러 백그라운드 워커 (20초 간격으로 정시/30분 슬롯 체크 및 실행)
   */
  startBatchSchedulerDaemon() {
    if (this._batchDaemonTimer) return;

    const checkAndRunDueSchedules = async () => {
      if (this._batchRunningLock) return;
      if (await NotificationModel.getGlobalSendLock()) return;
      this._batchRunningLock = true;
      try {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        const curMin = now.getMinutes();
        // 15분 단위 슬롯 판별 (00, 15, 30, 45분 / 각 5분 윈도우)
        let slotMm = null;
        if (curMin >= 0 && curMin <= 4) slotMm = '00';
        else if (curMin >= 15 && curMin <= 19) slotMm = '15';
        else if (curMin >= 30 && curMin <= 34) slotMm = '30';
        else if (curMin >= 45 && curMin <= 49) slotMm = '45';
        if (!slotMm) return;

        const currentSlotTime = `${pad(now.getHours())}:${slotMm}`;
        const slotKey = `${todayStr}_${currentSlotTime}`;
        const weekdays = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
        const todayWeekday = weekdays[now.getDay()];
        const todayDay = now.getDate();
        const todayMonth = now.getMonth() + 1;
        const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

        const isCycleMatchToday = (tpl) => {
          if (tpl.use_yn !== 'Y') return false;
          if (tpl.start_date && tpl.start_date > todayStr) return false;
          if (tpl.end_date && tpl.end_date < todayStr) return false;
          const timeList = String(tpl.send_time || '').split(',').map(s => s.trim());
          if (!timeList.includes(currentSlotTime)) return false;

          const cycle = tpl.send_cycle || 'DAILY';
          const detail = String(tpl.cycle_detail || '');
          if (cycle === 'DAILY') return true;
          if (cycle === 'WEEKLY') return detail.includes(todayWeekday);
          if (cycle === 'MONTHLY') {
            if (detail.includes('말일') || detail.includes('LAST')) return todayDay === lastDayOfMonth;
            const m = detail.match(/(\d+)일/);
            return m ? Math.min(parseInt(m[1], 10), lastDayOfMonth) === todayDay : false;
          }
          if (cycle === 'YEARLY') {
            const mmMatch = detail.match(/(\d+)월/);
            const ddMatch = detail.match(/(\d+)일/);
            const isLast = detail.includes('말일') || detail.includes('LAST');
            if (!mmMatch || parseInt(mmMatch[1], 10) !== todayMonth) return false;
            return isLast ? todayDay === lastDayOfMonth : (ddMatch ? Math.min(parseInt(ddMatch[1], 10), lastDayOfMonth) === todayDay : false);
          }
          return false;
        };

        // 1. 알림톡 가동 스케줄 체크
        const alimtalkList = await NotificationModel.getAlimtalkTemplates();
        for (const tpl of alimtalkList) {
          if (tpl.kakao_status !== '승인완료' || !isCycleMatchToday(tpl)) continue;
          const alreadyDone = await NotificationModel.hasBatchSlotExecuted(tpl.id, slotKey, 'ALIMTALK');
          if (alreadyDone) continue;
          console.log(`⏰ [BatchScheduler] 알림톡 정기 스케줄 자동 실행: ${tpl.template_name} (${slotKey})`);
          await this.executeScheduleSlot({ id: tpl.id, channel: 'ALIMTALK', triggerType: 'AUTO', slotKey });
        }

        // 2. 문자 가동 스케줄 체크
        const smsList = await NotificationModel.getTemplates();
        for (const tpl of smsList) {
          if (!isCycleMatchToday(tpl)) continue;
          const chType = tpl.msg_type || 'SMS';
          const alreadyDone = await NotificationModel.hasBatchSlotExecuted(tpl.id, slotKey, chType);
          if (alreadyDone) continue;
          console.log(`⏰ [BatchScheduler] 문자 정기 스케줄 자동 실행: ${tpl.template_name} (${slotKey})`);
          await this.executeScheduleSlot({ id: tpl.id, channel: 'SMS', triggerType: 'AUTO', slotKey });
        }
      } catch (err) {
        console.error('[BatchScheduler] 체크 중 오류:', err.message);
      } finally {
        this._batchRunningLock = false;
      }
    };

    // 기동 즉시 1회 체크 후 20초 간격 반복
    setTimeout(checkAndRunDueSchedules, 2000);
    this._batchDaemonTimer = setInterval(checkAndRunDueSchedules, 20 * 1000);
    if (typeof this._batchDaemonTimer.unref === 'function') {
      this._batchDaemonTimer.unref();
    }
  },

  /**
   * 스케줄 1회 실행 코어 로직 (자동 스케줄러 & 수동 즉시 실행 공용)
   */
  async executeScheduleSlot({ id, channel = 'SMS', triggerType = 'MANUAL', slotKey = null, overrideTestmode = null }) {
    if (await NotificationModel.getGlobalSendLock()) {
      return {
        success: false,
        status: 423,
        message: '🚨 [긴급 발송 중단] 현재 전체 발송 차단 상태이므로 배치 실행이 중단되었습니다.'
      };
    }
    const tpl = await NotificationModel.getTemplateById(id, channel);
    if (!tpl) {
      return { success: false, status: 404, message: '해당 스케줄(템플릿)을 찾을 수 없습니다.' };
    }

    if (channel === 'ALIMTALK' && tpl.kakao_status !== '승인완료') {
      return {
        success: false,
        status: 400,
        message: `[${tpl.template_name}] 템플릿은 현재 '${tpl.kakao_status}' 상태입니다. 카카오 검수 '승인완료'된 템플릿만 배치 실행이 가능합니다.`
      };
    }

    const activeTestmode = String(overrideTestmode || tpl.testmode_yn || 'Y').toUpperCase() === 'N' ? 'N' : 'Y';
    let parsedFilter = {};
    try {
      parsedFilter = typeof tpl.filter_json === 'string' ? JSON.parse(tpl.filter_json || '{}') : (tpl.filter_json || {});
    } catch (e) {}
    const targetScope = tpl.condition_type === 'TEST_ACCOUNTS' ? 'TEST_ONLY' : (parsedFilter.targetScope || 'REAL');
    const resolvedCondition = tpl.condition_type === 'TEST_ACCOUNTS' ? 'ALL' : (tpl.condition_type || 'D_DAY');

    let rawTargetList = [];
    if (tpl.condition_type === 'DIRECT_TEST') {
      const directList = Array.isArray(parsedFilter.directReceivers) ? parsedFilter.directReceivers : [];
      const pad = n => String(n).padStart(2, '0');
      const now = new Date();
      const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      rawTargetList = directList
        .filter(item => item && item.phone)
        .map(item => ({
          cust_nm: item.name || '테스트 고객',
          phone_num: item.phone,
          model_nm: '테스트 단말기',
          opening_dt: todayStr,
          installment_principal: 0,
          plan_nm: ''
        }));
    } else {
      const recipientsResult = await NotificationModel.getTargetRecipients({
        condition: resolvedCondition,
        days: tpl.condition_days || 0,
        maxDays: tpl.condition_days_max || null,
        targetScope,
        limit: 0
      });
      rawTargetList = recipientsResult.items || [];
    }

    // dup_prevent_days < 0(중복 허용) 또는 DIRECT_TEST 또는 TEST_ONLY(테스트 계정 검증) 또는 테스트모드 실행 시 중복 제외 생략
    const allowRepeat = Number(tpl.dup_prevent_days) < 0 || tpl.condition_type === 'DIRECT_TEST' || targetScope === 'TEST_ONLY' || activeTestmode === 'Y';
    const recentlySentSet = allowRepeat
      ? new Set()
      : await NotificationModel.getRecentlySentPhones(tpl.template_code, tpl.dup_prevent_days ?? 0, tpl.id);
    const targetList = rawTargetList.filter(item => {
      const cleanPhone = String(item.phone_num || '').replace(/[^0-9]/g, '');
      return cleanPhone && !recentlySentSet.has(cleanPhone);
    });
    const skippedDupCount = rawTargetList.length - targetList.length;

    if (targetList.length === 0) {
      const emptyMsg = skippedDupCount > 0
        ? `조건 매칭 ${rawTargetList.length}명 전원 동일 템플릿 기발송 이력으로 중복 제외됨`
        : '조건 매칭 대상자 없음 (0명)';
      await NotificationModel.recordBatchExecution({
        schedule_id: tpl.id,
        slot_key: slotKey,
        channel_type: channel === 'ALIMTALK' ? 'ALIMTALK' : (tpl.msg_type || 'SMS'),
        template_code: tpl.template_code,
        template_name: tpl.template_name,
        trigger_type: triggerType,
        condition_summary: tpl.condition_desc,
        target_count: 0,
        success_count: 0,
        fail_count: 0,
        is_test: activeTestmode,
        status: 'EMPTY',
        result_summary: emptyMsg
      });
      return {
        success: true,
        targetCount: 0,
        skippedDupCount,
        successCount: 0,
        message: skippedDupCount > 0
          ? `[${tpl.template_name}] 조건 매칭 ${rawTargetList.length}명 중 ${skippedDupCount}명이 이미 동일 템플릿 발송 이력이 있어 중복 제외되었습니다. (신규 발송 대상 0명)`
          : `[${tpl.template_name}] 현재 조건(${tpl.condition_desc})에 매칭되는 발송 대상자가 0명입니다.`
      };
    }

    let successCount = 0;
    let failCount = 0;
    const effectiveSendSource = (targetScope === 'TEST_ONLY' || tpl.condition_type === 'DIRECT_TEST') ? 'TEST_BATCH' : 'BATCH';

    if (channel === 'ALIMTALK') {
      for (const item of targetList) {
        const res = await SurebizService.sendSingle({
          templateId: tpl.id,
          templateCode: tpl.template_code,
          receiver: item.phone_num,
          receiverName: item.cust_nm || '고객',
          params: {
            cust_nm: item.cust_nm || '고객',
            phone_num: item.phone_num || '',
            model_nm: item.model_nm || '',
            opening_dt: item.opening_dt || '',
            installment_principal: item.installment_principal || 0
          },
          testmode: activeTestmode,
          resendYn: tpl.fallback_sms_yn || 'N',
          scheduleId: tpl.id,
          sendSource: effectiveSendSource
        });
        if (res && res.blockedByGlobalLock) {
          failCount++;
          break;
        }
        if (res.success) successCount++;
        else failCount++;
      }
    } else {
      for (const item of targetList) {
        const personalizedBody = (tpl.content || '')
          .replace(/#\{고객명\}|\{NAME\}|\{고객명\}/gi, item.cust_nm || '고객')
          .replace(/#\{개통번호\}|\{PHONE\}|\{개통번호\}/gi, item.phone_num || '')
          .replace(/#\{단말기명\}|\{MODEL\}|\{단말기명\}/gi, item.model_nm || '')
          .replace(/#\{개통일자\}|\{DATE\}|\{개통일자\}/gi, item.opening_dt || '')
          .replace(/#\{할부원금\}|\{PRICE\}|\{할부원금\}/gi, Number(item.installment_principal || 0).toLocaleString());
        const fullContent = `(광고)KT몰_화인지에스티\n\n${personalizedBody}\n\n무료거부 080-****-****`;
        const res = await AligoService.sendSingle({
          receiver: item.phone_num,
          receiverName: item.cust_nm || '고객',
          title: tpl.title || '[KT몰] 안내',
          content: fullContent,
          templateCode: tpl.template_code,
          isTest: activeTestmode === 'Y',
          testmode: activeTestmode,
          scheduleId: tpl.id,
          sendSource: effectiveSendSource
        });
        if (res && res.blockedByGlobalLock) {
          failCount++;
          break;
        }
        if (res.success) successCount++;
        else failCount++;
      }
    }

    await NotificationModel.recordBatchExecution({
      schedule_id: tpl.id,
      slot_key: slotKey,
      channel_type: channel === 'ALIMTALK' ? 'ALIMTALK' : (tpl.msg_type || 'SMS'),
      template_code: tpl.template_code,
      template_name: tpl.template_name,
      trigger_type: triggerType,
      condition_summary: tpl.condition_desc,
      target_count: targetList.length,
      success_count: successCount,
      fail_count: failCount,
      is_test: activeTestmode,
      status: successCount > 0 ? 'SUCCESS' : 'FAIL',
      result_summary: `${channel === 'ALIMTALK' ? '알림톡' : '문자'} 배치 ${activeTestmode === 'N' ? '실발송' : '시뮬레이션'} 완료 (성공 ${successCount}건 / 실패 ${failCount}건)`
    });

    return {
      success: true,
      targetCount: targetList.length,
      skippedDupCount,
      successCount,
      failCount,
      testmode: activeTestmode,
      message: `[${tpl.template_name}] 배치 실행 완료! (대상 ${targetList.length}명 / 성공 ${successCount}건${skippedDupCount > 0 ? ` · 중복 제외 ${skippedDupCount}명` : ''})`
    };
  },

  /**
   * API: 배치 스케줄 즉시 1회 실행 (문자 & 알림톡 공용)
   */
  async runScheduleBatchNow(req, res) {
    try {
      const { id } = req.params;
      const channel = req.body.channel || 'SMS';
      const result = await notificationController.executeScheduleSlot({
        id,
        channel,
        triggerType: 'MANUAL',
        overrideTestmode: req.body.testmode || null
      });
      if (!result.success && result.status) {
        return res.status(result.status).json(result);
      }
      return res.json(result);
    } catch (err) {
      console.error('runScheduleBatchNow error:', err);
      return res.status(500).json({ success: false, message: '배치 즉시 실행 중 오류: ' + err.message });
    }
  },

  /**
   * API: 템플릿 삭제
   */
  async deleteTemplate(req, res) {
    try {
      const { id } = req.params;
      const channel = req.body?.channel || req.query?.channel || 'SMS';
      await NotificationModel.deleteTemplate(id, channel);
      return res.json({ success: true, message: '템플릿이 삭제되었습니다.' });
    } catch (err) {
      console.error('deleteTemplate error:', err);
      return res.status(500).json({ success: false, message: '템플릿 삭제 중 오류: ' + err.message });
    }
  },

  /**
   * API: 기간/대량 발송
   */
  async sendBulkSms(req, res) {
    try {
      const { title, templateContent, templateCode, rdate, rtime, testmode } = req.body;
      if (req.body.sendAllMatching === true && String(testmode || 'Y').toUpperCase() === 'N' && req.body.confirmRealBulk !== true) {
        return res.status(400).json({ success: false, message: '대량 실발송 2차 안전 확인이 누락되었습니다. 페이지를 새로고침(Ctrl+F5) 후 다시 시도해 주세요.' });
      }
      const receiverList = await resolveBulkReceivers(req.body);

      if (!receiverList || receiverList.length === 0) {
        return res.status(400).json({ success: false, message: '발송할 수신자 목록이 비어있습니다.' });
      }

      const result = await AligoService.sendBulk({
        receiverList,
        title,
        templateContent,
        templateCode,
        rdate,
        rtime,
        testmode
      });

      if (result.blockedByGlobalLock) {
        return res.status(423).json({ success: false, ...result });
      }
      return res.json({ success: true, ...result });
    } catch (err) {
      console.error('sendBulkSms error:', err);
      return res.status(500).json({ success: false, message: '대량 발송 처리 중 오류 발생: ' + err.message });
    }
  },

  /**
   * API: Aligo 연동 설정 저장
   */
  async saveConfig(req, res) {
    try {
      const { apiKey, userId, sender, testmodeYn } = req.body;
      await NotificationModel.saveAligoConfig({ apiKey, userId, sender, testmodeYn });
      return res.json({ success: true, message: 'Aligo 연동 설정이 성공적으로 저장되었습니다.' });
    } catch (err) {
      console.error('saveConfig error:', err);
      return res.status(500).json({ success: false, message: '설정 저장 중 오류: ' + err.message });
    }
  },

  /**
   * API: 슈어비즈(SureBiz / SureM) 알림톡 연동 설정 저장
   */
  async saveSurebizConfig(req, res) {
    try {
      const { usercode, deptcode, secretKey, yellowidKey, sender, endpoint, endpointBackup, testmodeYn, resendYn, customerSafetyLock } = req.body;
      await NotificationModel.saveSurebizConfig({
        usercode,
        deptcode,
        secretKey,
        yellowidKey,
        sender,
        endpoint,
        endpointBackup,
        testmodeYn,
        resendYn,
        customerSafetyLock
      });

      // 계정 정보가 모두 입력되어 있으면 저장 직후 승인 템플릿까지 즉시 자동 동기화
      let syncMessage = '';
      try {
        const syncResult = await SurebizService.syncApprovedTemplates();
        if (syncResult && syncResult.success) {
          syncMessage = `\n• 템플릿 자동 연동 완료: ${syncResult.syncedCount || 0}건`;
        } else if (syncResult && !syncResult.needConfig && syncResult.message) {
          syncMessage = `\n• 템플릿 자동 연동 참고: ${syncResult.message}`;
        }
      } catch (syncErr) {
        syncMessage = `\n• 템플릿 자동 연동 참고: ${syncErr.message}`;
      }

      return res.json({
        success: true,
        message: `SureBiz 알림톡 API 연동 설정이 저장되었습니다.${syncMessage}`
      });
    } catch (err) {
      console.error('saveSurebizConfig error:', err);
      return res.status(500).json({ success: false, message: 'SureBiz 설정 저장 중 오류: ' + err.message });
    }
  },

  /**
   * API: 슈어비즈 단일/개별 알림톡 발송 (승인된 템플릿 원문 기반)
   */
  async sendTestAlimtalk(req, res) {
    try {
      const { templateId, templateCode, receiver, receiverName, params, rdate, rtime, testmode, resendYn } = req.body;
      if (!receiver) {
        return res.status(400).json({ success: false, message: '수신자 휴대폰 번호는 필수 입력입니다.' });
      }
      if (!templateId && !templateCode) {
        return res.status(400).json({ success: false, message: '발송할 승인된 알림톡 템플릿을 선택해 주세요.' });
      }

      const result = await SurebizService.sendSingle({
        templateId,
        templateCode,
        receiver,
        receiverName: receiverName || '고객',
        params: params || {},
        rdate,
        rtime,
        testmode,
        resendYn
      });

      if (!result.success) {
        return res.status(400).json(result);
      }
      return res.json(result);
    } catch (err) {
      console.error('sendTestAlimtalk error:', err);
      return res.status(500).json({
        success: false,
        message: 'SureBiz 알림톡 발송 처리 중 오류가 발생했습니다: ' + err.message
      });
    }
  },

  /**
   * API: 슈어비즈 다건/단체 알림톡 발송 (타겟 조건 매칭 고객 일괄 발송)
   */
  async sendBulkAlimtalk(req, res) {
    try {
      const { templateId, templateCode, rdate, rtime, testmode, resendYn } = req.body;
      if (!templateId && !templateCode) {
        return res.status(400).json({ success: false, message: '발송할 승인된 알림톡 템플릿을 선택해 주세요.' });
      }
      if (req.body.sendAllMatching === true && String(testmode || 'Y').toUpperCase() === 'N' && req.body.confirmRealBulk !== true) {
        return res.status(400).json({ success: false, message: '대량 실발송 2차 안전 확인이 누락되었습니다. 페이지를 새로고침(Ctrl+F5) 후 다시 시도해 주세요.' });
      }
      const receiverList = await resolveBulkReceivers(req.body);
      if (!receiverList || receiverList.length === 0) {
        return res.status(400).json({ success: false, message: '발송할 수신자 목록이 비어 있습니다.' });
      }

      const result = await SurebizService.sendBulk({
        templateId,
        templateCode,
        receiverList,
        rdate,
        rtime,
        testmode,
        resendYn
      });

      if (!result.success) {
        return res.status(400).json(result);
      }
      return res.json(result);
    } catch (err) {
      console.error('sendBulkAlimtalk error:', err);
      return res.status(500).json({
        success: false,
        message: 'SureBiz 알림톡 단체 발송 처리 중 오류 발생: ' + err.message
      });
    }
  },

  /**
   * API: 슈어비즈 카카오 승인완료 템플릿 목록 연동 및 동기화
   * - 알림톡은 카카오 사전 검수 승인된 원문만 발송 가능하므로 슈어비즈로부터 승인 템플릿을 연동 동기화합니다.
   */
  async syncAlimtalkTemplates(req, res) {
    try {
      const syncResult = await SurebizService.syncApprovedTemplates();
      const templates = await NotificationModel.getAlimtalkTemplates();
      if (!syncResult.success) {
        return res.json({
          success: false,
          needConfig: Boolean(syncResult.needConfig),
          syncedCount: 0,
          isLiveApi: Boolean(syncResult.isLiveApi),
          templates,
          message: syncResult.message || 'SureBiz 승인 템플릿 동기화에 실패했습니다.'
        });
      }
      return res.json({
        success: true,
        syncedCount: syncResult.syncedCount || 0,
        isLiveApi: syncResult.isLiveApi || false,
        templates,
        message: syncResult.message || `SureBiz 승인 템플릿 ${syncResult.syncedCount || 0}건이 성공적으로 동기화되었습니다.`
      });
    } catch (err) {
      console.error('syncAlimtalkTemplates error:', err);
      return res.status(500).json({
        success: false,
        message: 'SureBiz 승인 템플릿 연동 중 오류 발생: ' + err.message
      });
    }
  },

  /**
   * API: 슈어비즈(SureM) 알림톡 최종 전송 결과(Polling) 동기화
   */
  async syncAlimtalkReports(req, res) {
    try {
      const result = await SurebizService.pollDeliveryReports();
      return res.json(result);
    } catch (err) {
      console.error('syncAlimtalkReports error:', err);
      return res.status(500).json({
        success: false,
        updatedCount: 0,
        message: '알림톡 결과 동기화 중 오류 발생: ' + err.message
      });
    }
  },

  /**
   * API: 알림톡 자동 발송 조건 및 주기 스케줄 설정 저장
   * - 카카오 알림톡은 원문/버튼 수정이 불가하므로 템플릿 원문은 보존하고
   *   발송 대상 조건(condition_type/days) 및 주기/시간/기간(send_cycle/time/date)만 저장합니다.
   */
  async saveAlimtalkSchedule(req, res) {
    try {
      const result = await NotificationModel.saveAlimtalkSchedule(req.body);
      if (!result.success) {
        return res.status(400).json(result);
      }
      return res.json({
        success: true,
        data: result,
        message: '알림톡 발송 조건 및 주기 설정이 저장되었습니다.'
      });
    } catch (err) {
      console.error('saveAlimtalkSchedule error:', err);
      return res.status(500).json({
        success: false,
        message: '알림톡 스케줄 설정 저장 중 오류 발생: ' + err.message
      });
    }
  },

  /**
   * API: Aligo 실시간 잔여 건수 조회
   */
  async getRemain(req, res) {
    try {
      const remain = await AligoService.getRemain();
      return res.json(remain);
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  },

  /**
   * API: 개통일 및 6종 조건 기준 단체 발송 대상 고객 목록 조회
   */
  async getTargetRecipients(req, res) {
    try {
      const { condition = 'AFTER_OVER', days = 183, maxDays = null, appJoinYn = '', keyword = '', targetScope = 'REAL', page = 1, limit = 50 } = req.query;
      const parsedDays = days !== undefined && days !== '' ? parseInt(days, 10) : 183;
      const parsedPage = Math.max(1, parseInt(page, 10) || 1);
      const parsedLimit = (String(limit) === '0' || String(limit).toLowerCase() === 'all') ? 0 : (parseInt(limit, 10) || 50);
      const result = await NotificationModel.getTargetRecipients({
        condition,
        days: isNaN(parsedDays) ? 0 : parsedDays,
        maxDays,
        appJoinYn,
        keyword,
        targetScope,
        page: parsedPage,
        limit: parsedLimit
      });
      return res.json({
        success: true,
        ...result
      });
    } catch (err) {
      console.error('getTargetRecipients error:', err);
      return res.status(500).json({ success: false, message: '발송 대상 고객 조회 중 오류: ' + err.message });
    }
  },

  /**
   * 테스트 계정 등록 페이지 렌더링
   */
  async renderTestAccountsPage(req, res) {
    try {
      const testAccounts = await NotificationModel.getTestAccounts();
      res.render('notificationTestAccounts', {
        title: '테스트 계정 등록',
        activeMenu: 'notification-test-accounts',
        testAccounts,
        dbStatus: db.getDbStatus()
      });
    } catch (err) {
      console.error('renderTestAccountsPage error:', err);
      res.status(500).send('테스트 계정 페이지 로드 중 오류가 발생했습니다.');
    }
  },

  /**
   * API: 테스트 계정 추가
   */
  async saveTestAccount(req, res) {
    try {
      const result = await NotificationModel.saveTestAccount(req.body || {});
      return res.status(result.success ? 200 : 400).json(result);
    } catch (err) {
      console.error('saveTestAccount error:', err);
      return res.status(500).json({ success: false, message: '테스트 계정 등록 중 오류: ' + err.message });
    }
  },

  /**
   * API: 테스트 계정 삭제
   */
  async deleteTestAccount(req, res) {
    try {
      const result = await NotificationModel.deleteTestAccount(req.params.id);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (err) {
      console.error('deleteTestAccount error:', err);
      return res.status(500).json({ success: false, message: '테스트 계정 삭제 중 오류: ' + err.message });
    }
  },

  /**
   * API: 채널별 가동 중 스케줄 전체 일시 중지
   */
  async pauseAllSchedules(req, res) {
    try {
      const channel = String(req.body?.channel || 'SMS').toUpperCase() === 'ALIMTALK' ? 'ALIMTALK' : 'SMS';
      const result = await NotificationModel.pauseAllSchedules(channel);
      const label = channel === 'ALIMTALK' ? '알림톡' : '문자';
      return res.json({
        success: true,
        pausedCount: result.pausedCount,
        message: result.pausedCount > 0
          ? `${label} 가동 중 스케줄 ${result.pausedCount}건이 모두 일시 중지되었습니다. (설정 및 데이터는 그대로 유지됩니다.)`
          : `현재 가동 중인 ${label} 스케줄이 없습니다.`
      });
    } catch (err) {
      console.error('pauseAllSchedules error:', err);
      return res.status(500).json({ success: false, message: '전체 스케줄 일시 중지 오류: ' + err.message });
    }
  },

  /**
   * API: 전역 긴급 발송 중단(Kill Switch) 토글
   */
  async toggleGlobalSendLock(req, res) {
    try {
      const current = await NotificationModel.getGlobalSendLock();
      const next = (typeof req.body?.locked === 'boolean') ? req.body.locked : !current;
      const locked = await NotificationModel.setGlobalSendLock(next);
      return res.json({
        success: true,
        locked,
        message: locked
          ? '🚨 긴급 발송 전체 중단이 즉시 가동되었습니다. 진행 중이던 발송 및 모든 신규·자동 발송이 차단됩니다.'
          : '✅ 긴급 발송 차단이 해제되었습니다. 정상 발송이 가능합니다.'
      });
    } catch (err) {
      console.error('toggleGlobalSendLock error:', err);
      return res.status(500).json({ success: false, message: '긴급 중단 설정 변경 오류: ' + err.message });
    }
  }
};

module.exports = notificationController;

