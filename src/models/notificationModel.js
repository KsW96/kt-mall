const fs = require('fs');
const path = require('path');
const db = require('../config/db');

// 인메모리 Fallback 문자 템플릿 목록 (DB 미연결 시)
let mockSmsTemplates = [];

// 인메모리 Fallback 알림톡 템플릿 목록
let mockAlimtalkTemplates = [];

// 인메모리 Fallback 배치 실행 로그
let mockBatchLogs = [];

// 인메모리 Fallback 타겟팅 고객 목록
const mockTargetRecipients = [];

// 인메모리 Fallback 발송 이력 목록 (DB 미연결 시)
let mockSmsLogs = [];

let tablesInitialized = false;

const NotificationModel = {
  _lastAlimtalkSyncDt: null,

  /**
   * 알림톡 승인 템플릿 마지막 동기화(업데이트) 일시 기록 및 조회
   */
  async recordAlimtalkSyncTime() {
    const pad = (n) => String(n).padStart(2, '0');
    const now = new Date();
    const dtStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    this._lastAlimtalkSyncDt = dtStr;
    if (db.getDbStatus().connected) {
      try {
        await db.query(`
          INSERT INTO sys_config (group_code, item_code, item_name, item_value, description, sort_order, use_yn)
          VALUES ('UPLOAD_META', 'ALIMTALK_SYNC', '알림톡 템플릿 최근 동기화 일시', ?, 'SureBiz 승인 템플릿 최근 동기화 완료 일시', 3, 'Y')
          ON DUPLICATE KEY UPDATE item_value = VALUES(item_value), updated_at = NOW()
        `, [dtStr]);
      } catch (e) {}
    }
    return dtStr;
  },

  async getAlimtalkLastSyncTime() {
    await this.initTables();
    if (db.getDbStatus().connected) {
      try {
        const [cfgRows] = await db.query(
          "SELECT item_value FROM sys_config WHERE group_code = 'UPLOAD_META' AND item_code = 'ALIMTALK_SYNC' LIMIT 1"
        );
        if (cfgRows && cfgRows.length > 0 && cfgRows[0].item_value && cfgRows[0].item_value !== '-') {
          return cfgRows[0].item_value;
        }
        const [maxRows] = await db.query(
          "SELECT DATE_FORMAT(MAX(updated_at), '%Y-%m-%d %H:%i:%s') AS maxDt FROM alimtalk_template"
        );
        if (maxRows && maxRows.length > 0 && maxRows[0].maxDt) {
          return maxRows[0].maxDt;
        }
      } catch (e) {}
    }
    return this._lastAlimtalkSyncDt || '-';
  },

  _condMap: {},

  /**
   * 공통 설정(sys_config)의 SEND_CONDITION 그룹 목록 조회 및 캐시 갱신
   */
  async getSendConditions() {
    try {
      const SystemModel = require('./systemModel');
      const rows = await SystemModel.getAllConfigs({ group_code: 'SEND_CONDITION' });
      const activeRows = (rows || []).filter(r => r.use_yn !== 'N');
      const map = {};
      activeRows.forEach(r => {
        map[r.item_code] = r;
      });
      this._condMap = map;
      return activeRows;
    } catch (e) {
      return [];
    }
  },

  /**
   * 발송 조건 기준 한글 요약문 생성 헬퍼 (공통코드 SEND_CONDITION 연동)
   */
  formatConditionDesc(conditionType = 'D_DAY', conditionDays = 0, conditionDaysMax = null, directCount = 0) {
    const days = parseInt(conditionDays, 10) || 0;
    const maxDaysRaw = (conditionDaysMax !== null && conditionDaysMax !== undefined && conditionDaysMax !== '') ? parseInt(conditionDaysMax, 10) : null;
    const maxDays = (maxDaysRaw !== null && !isNaN(maxDaysRaw) && maxDaysRaw > 0) ? maxDaysRaw : null;
    if (conditionType === 'TEST_ACCOUNTS') {
      return '테스트 계정 전용';
    }
    if (conditionType === 'DIRECT_TEST') {
      return directCount > 0 ? `직접 입력 테스트 (${directCount}명)` : '직접 입력 (테스트용)';
    }
    if (conditionType === 'AFTER_RANGE') {
      return maxDays !== null ? `개통 후 ${days}일 ~ ${maxDays}일 경과` : `개통 후 ${days}일 이상 경과`;
    }
    const customCfg = this._condMap && this._condMap[conditionType];
    if (customCfg && customCfg.item_name) {
      const rawName = String(customCfg.item_name);
      const effectiveDays = days > 0 ? days : (parseInt(customCfg.item_value, 10) || 0);
      if (rawName.includes('N')) {
        return rawName.replace(/D\+N|D-N|N/g, String(effectiveDays));
      }
      if (conditionType === 'APP_UNJOINED' && days > 0) {
        return `${rawName} (개통 ${days}일 경과)`;
      }
      return rawName;
    }
    switch (conditionType) {
      case 'D_DAY':
        return '개통 당일';
      case 'AFTER_D':
        return `개통 후 ${days}일차`;
      case 'AFTER_OVER':
      case 'AFTER_183D':
        return `개통 후 ${days || 183}일 이상 경과`;
      case 'BEFORE_D':
        return `약정 만료 ${days || 30}일 전`;
      case 'APP_UNJOINED':
        return days > 0 ? `어플 미가입 (개통 ${days}일 경과)` : '어플 미가입 고객 전체';
      case 'ALL':
        return '전체 개통 고객';
      default:
        return conditionType || '개통 조건 지정';
    }
  },

  /**
   * 스케줄 아이템의 다음 실행 예정 일시, 가동 상태, 야간 발송 경고 여부 등 계산
   * (말일 28/29/30/31일 보정 포함)
   */
  computeScheduleMeta(item) {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    const startDate = item.start_date || todayStr;
    const endDate = item.end_date || null;
    const sendCycle = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(item.send_cycle) ? item.send_cycle : 'DAILY';
    const rawTimeStr = String(item.send_time || '10:00');
    const timeSlots = rawTimeStr
      .split(',')
      .map(s => s.trim())
      .filter(s => /^\d{2}:(00|30)$/.test(s))
      .sort();
    if (timeSlots.length === 0) timeSlots.push('10:00');
    const sendTime = timeSlots.join(', ');
    const [hh, mm] = timeSlots[0].split(':').map(Number);

    // 야간 광고성 문자 제한 시간대 체크 (21:00 ~ 익일 07:30)
    const isNightTime = timeSlots.some(ts => {
      const h = Number(ts.split(':')[0]);
      return h >= 21 || h < 8;
    });

    // 상태 판별: PAUSED(중지), EXPIRED(기간만료), UPCOMING(시작대기), ACTIVE(가동중)
    let scheduleStatus = 'ACTIVE';
    if (item.use_yn !== 'Y') {
      scheduleStatus = 'PAUSED';
    } else if (endDate && endDate < todayStr) {
      scheduleStatus = 'EXPIRED';
    } else if (startDate > todayStr) {
      scheduleStatus = 'UPCOMING';
    }

    // 다음 실행 예정 시각 계산 (다중 시각 슬롯 및 윤년/말일 보정 포함)
    let nextRunStr = '-';
    if (scheduleStatus === 'ACTIVE' || scheduleStatus === 'UPCOMING') {
      const baseDate = startDate > todayStr ? new Date(`${startDate}T00:00:00`) : new Date(now);
      const getLastDayOfMonth = (y, mZero) => new Date(y, mZero + 1, 0).getDate();
      const weekdays = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
      const detail = item.cycle_detail || '';

      const calcNextForSlot = (slotHh, slotMm) => {
        let cand = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), slotHh, slotMm, 0, 0);
        if (sendCycle === 'DAILY') {
          if (cand <= now) cand.setDate(cand.getDate() + 1);
        } else if (sendCycle === 'WEEKLY') {
          const wMatch = detail.match(/(일요일|월요일|화요일|수요일|목요일|금요일|토요일)/);
          const targetDow = wMatch ? weekdays.indexOf(wMatch[1]) : 1;
          while (cand.getDay() !== targetDow || cand <= now) {
            cand.setDate(cand.getDate() + 1);
          }
        } else if (sendCycle === 'MONTHLY') {
          const isLast = detail.includes('말일') || detail.includes('LAST');
          const dMatch = detail.match(/(\d+)일/);
          const reqDay = dMatch ? parseInt(dMatch[1], 10) : 1;
          for (let offset = 0; offset < 14; offset++) {
            const y = baseDate.getFullYear();
            const m = baseDate.getMonth() + offset;
            const actualYear = new Date(y, m, 1).getFullYear();
            const actualMonth = new Date(y, m, 1).getMonth();
            const maxDay = getLastDayOfMonth(actualYear, actualMonth);
            const clampedDay = isLast ? maxDay : Math.min(reqDay, maxDay);
            const testDt = new Date(actualYear, actualMonth, clampedDay, slotHh, slotMm, 0, 0);
            if (testDt > now) {
              cand = testDt;
              break;
            }
          }
        } else if (sendCycle === 'YEARLY') {
          const mMatch = detail.match(/(\d+)월/);
          const dMatch = detail.match(/(\d+)일/);
          const isLast = detail.includes('말일') || detail.includes('LAST');
          const reqMonthZero = mMatch ? Math.max(0, Math.min(11, parseInt(mMatch[1], 10) - 1)) : 0;
          const reqDay = dMatch ? parseInt(dMatch[1], 10) : 1;
          for (let yOffset = 0; yOffset < 3; yOffset++) {
            const targetYear = baseDate.getFullYear() + yOffset;
            const maxDay = getLastDayOfMonth(targetYear, reqMonthZero);
            const clampedDay = isLast ? maxDay : Math.min(reqDay, maxDay);
            const testDt = new Date(targetYear, reqMonthZero, clampedDay, slotHh, slotMm, 0, 0);
            if (testDt > now) {
              cand = testDt;
              break;
            }
          }
        }
        return cand;
      };

      const candidates = timeSlots.map(ts => {
        const [sHh, sMm] = ts.split(':').map(Number);
        return calcNextForSlot(sHh, sMm);
      }).sort((a, b) => a.getTime() - b.getTime());

      const candidate = candidates[0];
      const candDateStr = `${candidate.getFullYear()}-${pad(candidate.getMonth() + 1)}-${pad(candidate.getDate())}`;
      if (endDate && candDateStr > endDate) {
        nextRunStr = '기간 만료 예정';
      } else {
        nextRunStr = `${candDateStr} ${pad(candidate.getHours())}:${pad(candidate.getMinutes())}`;
      }
    }

    // 주기 라벨
    let cycleBadge = '매일';
    if (sendCycle === 'WEEKLY') {
      cycleBadge = `매주 ${item.cycle_detail || '월요일'}`;
    } else if (sendCycle === 'MONTHLY') {
      cycleBadge = `매월 ${item.cycle_detail || '1일'}`;
    } else if (sendCycle === 'YEARLY') {
      cycleBadge = `매년 ${item.cycle_detail || '1월 1일'}`;
    }

    return {
      ...item,
      send_cycle: sendCycle,
      send_time: sendTime,
      condition_desc: item.condition_desc || this.formatConditionDesc(item.condition_type, item.condition_days),
      cycle_badge: cycleBadge,
      period_badge: `${startDate} ~ ${endDate || '무기한'}`,
      schedule_status: scheduleStatus,
      next_run_at: nextRunStr,
      is_night_time: isNightTime,
      testmode_yn: item.testmode_yn || 'Y',
      dup_prevent_days: item.dup_prevent_days !== undefined ? item.dup_prevent_days : 30
    };
  },

  /**
   * sms_log, sms_template, alimtalk_template, notification_schedule, notification_batch_log 초기화
   */
  async initTables() {
    if (tablesInitialized) return;
    if (!db.getDbStatus().connected) return;

    try {
      // 1. sms_log 테이블 생성
      await db.query(`
        CREATE TABLE IF NOT EXISTS sms_log (
          id INT AUTO_INCREMENT PRIMARY KEY,
          msg_type VARCHAR(30) NOT NULL DEFAULT 'SMS',
          sender_phone VARCHAR(30) NOT NULL,
          receiver_name VARCHAR(100) DEFAULT NULL,
          receiver_phone VARCHAR(30) NOT NULL,
          title VARCHAR(255) DEFAULT NULL,
          content TEXT NOT NULL,
          template_code VARCHAR(100) DEFAULT NULL,
          reservation_dt VARCHAR(30) DEFAULT NULL,
          status VARCHAR(30) NOT NULL DEFAULT 'SUCCESS',
          status_desc TEXT DEFAULT NULL,
          result_code VARCHAR(50) DEFAULT NULL,
          msg_id VARCHAR(120) DEFAULT NULL,
          carrier VARCHAR(30) DEFAULT NULL,
          is_test CHAR(1) DEFAULT 'N',
          send_source VARCHAR(30) DEFAULT 'MANUAL',
          schedule_id INT DEFAULT NULL,
          sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_sent_at (sent_at),
          INDEX idx_receiver_phone (receiver_phone),
          INDEX idx_status (status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      // sms_log 추가 컬럼 무중단 마이그레이션
      const logExtraCols = [
        { name: 'send_source', ddl: "VARCHAR(20) DEFAULT 'MANUAL' AFTER is_test" },
        { name: 'schedule_id', ddl: 'INT DEFAULT NULL AFTER send_source' }
      ];
      for (const col of logExtraCols) {
        try {
          const [colRows] = await db.query(`SHOW COLUMNS FROM sms_log LIKE '${col.name}'`);
          if (colRows.length === 0) {
            await db.query(`ALTER TABLE sms_log ADD COLUMN ${col.name} ${col.ddl}`);
          }
        } catch (e) {}
      }

      // 2. sms_template 테이블 생성
      await db.query(`
        CREATE TABLE IF NOT EXISTS sms_template (
          id INT AUTO_INCREMENT PRIMARY KEY,
          template_code VARCHAR(100) NOT NULL UNIQUE,
          template_name VARCHAR(200) NOT NULL,
          msg_type VARCHAR(30) NOT NULL DEFAULT 'SMS',
          condition_type VARCHAR(30) DEFAULT 'D_DAY',
          condition_days INT DEFAULT 0,
          condition_desc VARCHAR(255) DEFAULT NULL,
          start_date VARCHAR(20) DEFAULT NULL,
          end_date VARCHAR(20) DEFAULT NULL,
          send_cycle VARCHAR(30) DEFAULT 'DAILY',
          cycle_detail VARCHAR(100) DEFAULT NULL,
          send_cycle_desc VARCHAR(255) DEFAULT NULL,
          send_time VARCHAR(500) DEFAULT '10:00',
          target_category VARCHAR(100) DEFAULT '전체',
          title VARCHAR(255) DEFAULT '',
          content TEXT NOT NULL,
          variables JSON DEFAULT NULL,
          filter_json JSON DEFAULT NULL,
          testmode_yn CHAR(1) NOT NULL DEFAULT 'Y',
          dup_prevent_days INT DEFAULT 0,
          last_run_at DATETIME DEFAULT NULL,
          last_run_status VARCHAR(255) DEFAULT NULL,
          use_yn CHAR(1) NOT NULL DEFAULT 'Y',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          INDEX idx_code (template_code),
          INDEX idx_use_yn (use_yn)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      // 기존 sms_template 테이블에 발송 기간, 주기 상세, 배치 상태 컬럼 무중단 추가
      const extraCols = [
        { name: 'condition_days_max', ddl: 'INT DEFAULT NULL AFTER condition_days' },
        { name: 'start_date', ddl: 'VARCHAR(20) DEFAULT NULL AFTER condition_desc' },
        { name: 'end_date', ddl: 'VARCHAR(20) DEFAULT NULL AFTER start_date' },
        { name: 'cycle_detail', ddl: 'VARCHAR(50) DEFAULT NULL AFTER send_cycle' },
        { name: 'filter_json', ddl: 'JSON DEFAULT NULL AFTER variables' },
        { name: 'testmode_yn', ddl: "CHAR(1) NOT NULL DEFAULT 'Y' AFTER filter_json" },
        { name: 'dup_prevent_days', ddl: 'INT DEFAULT 30 AFTER testmode_yn' },
        { name: 'last_run_at', ddl: 'DATETIME DEFAULT NULL AFTER dup_prevent_days' },
        { name: 'last_run_status', ddl: 'VARCHAR(100) DEFAULT NULL AFTER last_run_at' }
      ];
      for (const col of extraCols) {
        try {
          const [colRows] = await db.query(`SHOW COLUMNS FROM sms_template LIKE '${col.name}'`);
          if (colRows.length === 0) {
            await db.query(`ALTER TABLE sms_template ADD COLUMN ${col.name} ${col.ddl}`);
          }
        } catch (e) {}
      }

      // 3. alimtalk_template 테이블 생성 (알림톡 템플릿 및 배치 연동)
      await db.query(`
        CREATE TABLE IF NOT EXISTS alimtalk_template (
          id INT AUTO_INCREMENT PRIMARY KEY,
          template_code VARCHAR(100) NOT NULL UNIQUE,
          template_name VARCHAR(200) NOT NULL,
          kakao_code VARCHAR(100) DEFAULT NULL,
          kakao_status VARCHAR(30) DEFAULT '승인완료',
          condition_type VARCHAR(30) DEFAULT 'D_DAY',
          condition_days INT DEFAULT 0,
          condition_desc VARCHAR(255) DEFAULT NULL,
          start_date VARCHAR(20) DEFAULT NULL,
          end_date VARCHAR(20) DEFAULT NULL,
          send_cycle VARCHAR(30) DEFAULT 'DAILY',
          cycle_detail VARCHAR(100) DEFAULT '매일',
          send_cycle_desc VARCHAR(255) DEFAULT NULL,
          send_time VARCHAR(500) DEFAULT '10:00',
          target_category VARCHAR(100) DEFAULT '전체',
          title VARCHAR(255) DEFAULT '',
          content TEXT NOT NULL,
          buttons JSON DEFAULT NULL,
          variables JSON DEFAULT NULL,
          filter_json JSON DEFAULT NULL,
          testmode_yn CHAR(1) NOT NULL DEFAULT 'Y',
          fallback_sms_yn CHAR(1) NOT NULL DEFAULT 'N',
          dup_prevent_days INT DEFAULT 0,
          last_run_at DATETIME DEFAULT NULL,
          last_run_status VARCHAR(255) DEFAULT NULL,
          use_yn CHAR(1) NOT NULL DEFAULT 'Y',
          source_created_at VARCHAR(30) DEFAULT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          INDEX idx_kat_code (template_code),
          INDEX idx_kat_use (use_yn)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      // alimtalk_template 무중단 마이그레이션 (source_created_at, condition_days_max, send_time 길이 확장)
      try {
        const [colRows] = await db.query("SHOW COLUMNS FROM alimtalk_template LIKE 'source_created_at'");
        if (colRows.length === 0) {
          await db.query('ALTER TABLE alimtalk_template ADD COLUMN source_created_at VARCHAR(30) DEFAULT NULL AFTER use_yn');
        }
        const [maxColRows] = await db.query("SHOW COLUMNS FROM alimtalk_template LIKE 'condition_days_max'");
        if (maxColRows.length === 0) {
          await db.query('ALTER TABLE alimtalk_template ADD COLUMN condition_days_max INT DEFAULT NULL AFTER condition_days');
        }
        const alterWidens = [
          "ALTER TABLE sms_log MODIFY COLUMN msg_type VARCHAR(30) NOT NULL DEFAULT 'SMS'",
          "ALTER TABLE sms_log MODIFY COLUMN receiver_name VARCHAR(100) DEFAULT NULL",
          "ALTER TABLE sms_log MODIFY COLUMN title VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE sms_log MODIFY COLUMN template_code VARCHAR(100) DEFAULT NULL",
          "ALTER TABLE sms_log MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'SUCCESS'",
          "ALTER TABLE sms_log MODIFY COLUMN status_desc TEXT DEFAULT NULL",
          "ALTER TABLE sms_log MODIFY COLUMN msg_id VARCHAR(120) DEFAULT NULL",
          "ALTER TABLE sms_log MODIFY COLUMN send_source VARCHAR(30) DEFAULT 'MANUAL'",
          "ALTER TABLE sms_template MODIFY COLUMN template_code VARCHAR(100) NOT NULL",
          "ALTER TABLE sms_template MODIFY COLUMN template_name VARCHAR(200) NOT NULL",
          "ALTER TABLE sms_template MODIFY COLUMN msg_type VARCHAR(30) NOT NULL DEFAULT 'SMS'",
          "ALTER TABLE sms_template MODIFY COLUMN condition_desc VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE sms_template MODIFY COLUMN cycle_detail VARCHAR(100) DEFAULT NULL",
          "ALTER TABLE sms_template MODIFY COLUMN send_cycle_desc VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE sms_template MODIFY COLUMN send_time VARCHAR(500) DEFAULT '10:00'",
          "ALTER TABLE sms_template MODIFY COLUMN title VARCHAR(255) DEFAULT ''",
          "ALTER TABLE sms_template MODIFY COLUMN last_run_status VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE alimtalk_template MODIFY COLUMN template_code VARCHAR(100) NOT NULL",
          "ALTER TABLE alimtalk_template MODIFY COLUMN template_name VARCHAR(200) NOT NULL",
          "ALTER TABLE alimtalk_template MODIFY COLUMN kakao_code VARCHAR(100) DEFAULT NULL",
          "ALTER TABLE alimtalk_template MODIFY COLUMN condition_desc VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE alimtalk_template MODIFY COLUMN cycle_detail VARCHAR(100) DEFAULT '매일'",
          "ALTER TABLE alimtalk_template MODIFY COLUMN send_cycle_desc VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE alimtalk_template MODIFY COLUMN send_time VARCHAR(500) DEFAULT '10:00'",
          "ALTER TABLE alimtalk_template MODIFY COLUMN title VARCHAR(255) DEFAULT ''",
          "ALTER TABLE alimtalk_template MODIFY COLUMN last_run_status VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE notification_schedule MODIFY COLUMN template_code VARCHAR(100) NOT NULL",
          "ALTER TABLE notification_schedule MODIFY COLUMN schedule_name VARCHAR(200) NOT NULL",
          "ALTER TABLE notification_schedule MODIFY COLUMN condition_desc VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE notification_schedule MODIFY COLUMN cycle_detail VARCHAR(100) DEFAULT '매일'",
          "ALTER TABLE notification_schedule MODIFY COLUMN send_cycle_desc VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE notification_schedule MODIFY COLUMN send_time VARCHAR(500) DEFAULT '10:00'",
          "ALTER TABLE notification_schedule MODIFY COLUMN last_run_status VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE notification_batch_log MODIFY COLUMN slot_key VARCHAR(100) DEFAULT NULL",
          "ALTER TABLE notification_batch_log MODIFY COLUMN template_code VARCHAR(100) DEFAULT NULL",
          "ALTER TABLE notification_batch_log MODIFY COLUMN template_name VARCHAR(200) DEFAULT NULL",
          "ALTER TABLE notification_batch_log MODIFY COLUMN condition_summary VARCHAR(255) DEFAULT NULL",
          "ALTER TABLE notification_batch_log MODIFY COLUMN result_summary TEXT DEFAULT NULL"
        ];
        for (const ddl of alterWidens) {
          await db.query(ddl).catch(() => {});
        }
      } catch (e) {}

      // 4. notification_schedule 통합 스케줄 마스터 테이블 생성
      await db.query(`
        CREATE TABLE IF NOT EXISTS notification_schedule (
          id INT AUTO_INCREMENT PRIMARY KEY,
          channel_type VARCHAR(20) NOT NULL DEFAULT 'SMS',
          template_id INT NOT NULL,
          template_code VARCHAR(100) NOT NULL,
          schedule_name VARCHAR(200) NOT NULL,
          condition_type VARCHAR(30) DEFAULT 'D_DAY',
          condition_days INT DEFAULT 0,
          condition_desc VARCHAR(255) DEFAULT NULL,
          filter_json JSON DEFAULT NULL,
          start_date VARCHAR(20) DEFAULT NULL,
          end_date VARCHAR(20) DEFAULT NULL,
          send_cycle VARCHAR(30) DEFAULT 'DAILY',
          cycle_detail VARCHAR(100) DEFAULT '매일',
          send_cycle_desc VARCHAR(255) DEFAULT NULL,
          send_time VARCHAR(500) DEFAULT '10:00',
          dup_prevent_days INT DEFAULT 0,
          testmode_yn CHAR(1) NOT NULL DEFAULT 'Y',
          fallback_sms_yn CHAR(1) NOT NULL DEFAULT 'N',
          use_yn CHAR(1) NOT NULL DEFAULT 'Y',
          last_run_at DATETIME DEFAULT NULL,
          last_run_status VARCHAR(255) DEFAULT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          UNIQUE KEY uq_channel_tpl (channel_type, template_code),
          INDEX idx_sched_use (use_yn, send_time)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      // 5. notification_batch_log 배치 실행 이력 테이블 생성
      await db.query(`
        CREATE TABLE IF NOT EXISTS notification_batch_log (
          id INT AUTO_INCREMENT PRIMARY KEY,
          schedule_id INT DEFAULT NULL,
          slot_key VARCHAR(100) DEFAULT NULL,
          channel_type VARCHAR(20) NOT NULL DEFAULT 'SMS',
          template_code VARCHAR(100) DEFAULT NULL,
          template_name VARCHAR(200) DEFAULT NULL,
          trigger_type VARCHAR(20) NOT NULL DEFAULT 'AUTO',
          condition_summary VARCHAR(255) DEFAULT NULL,
          target_count INT DEFAULT 0,
          success_count INT DEFAULT 0,
          fail_count INT DEFAULT 0,
          is_test CHAR(1) DEFAULT 'Y',
          status VARCHAR(20) DEFAULT 'SUCCESS',
          result_summary TEXT DEFAULT NULL,
          executed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_batch_exec (executed_at),
          INDEX idx_slot_key (schedule_id, slot_key)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      // 6. 기존 더미 알림톡/문자 템플릿 시딩 제거 (실제 등록/동기화 데이터만 유지)
      await db.query("DELETE FROM alimtalk_template WHERE kakao_code LIKE 'KT_ALIM_2026_%'");

      // 9. 기존 sys_config 에 저장되어 있던 Aligo / SureBiz 설정을 .env 로 1회 안전 이관 후 DB 내 민감 정보 정리
      const envMigrationMap = {
        ALIGO_CONFIG: {
          API_KEY: 'ALIGO_API_KEY',
          USER_ID: 'ALIGO_USER_ID',
          SENDER: 'ALIGO_SENDER',
          TESTMODE_YN: 'ALIGO_TESTMODE'
        },
        SUREBIZ_CONFIG: {
          USERCODE: 'SUREBIZ_USERCODE',
          DEPTCODE: 'SUREBIZ_DEPTCODE',
          SECRET_KEY: 'SUREBIZ_SECRET_KEY',
          YELLOWID_KEY: 'SUREBIZ_YELLOWID_KEY',
          SENDER: 'SUREBIZ_SENDER',
          ENDPOINT: 'SUREBIZ_ENDPOINT',
          ENDPOINT_BACKUP: 'SUREBIZ_ENDPOINT_BACKUP',
          TESTMODE_YN: 'SUREBIZ_TESTMODE',
          RESEND_YN: 'SUREBIZ_RESEND_YN',
          SAFETY_LOCK: 'SUREBIZ_SAFETY_LOCK'
        }
      };

      const [legacyRows] = await db.query(
        "SELECT group_code, item_code, item_value FROM sys_config WHERE group_code IN ('ALIGO_CONFIG', 'SUREBIZ_CONFIG')"
      );
      if (legacyRows && legacyRows.length > 0) {
        const migratedEnv = {};
        for (const r of legacyRows) {
          const envKey = envMigrationMap[r.group_code]?.[r.item_code];
          const val = String(r.item_value || '').replace(/[\r\n]/g, '').trim();
          if (envKey && val && !process.env[envKey]) {
            migratedEnv[envKey] = val;
          }
        }
        if (Object.keys(migratedEnv).length > 0) {
          this._persistEnvVars(migratedEnv);
        }
        await db.query("DELETE FROM sys_config WHERE group_code IN ('ALIGO_CONFIG', 'SUREBIZ_CONFIG')");
      }

      tablesInitialized = true;
    } catch (err) {
      console.error('NotificationModel.initTables Error:', err.message);
    }
  },

  /**
   * Aligo 연동 설정 조회 (.env / process.env 단일 소스)
   */
  async getAligoConfig() {
    await this.initTables();

    return {
      apiKey: process.env.ALIGO_API_KEY || '',
      userId: process.env.ALIGO_USER_ID || '',
      sender: process.env.ALIGO_SENDER || '',
      testmodeYn: process.env.ALIGO_TESTMODE || 'Y'
    };
  },

  /**
   * .env 파일 및 process.env 동기화 공용 헬퍼
   */
  _persistEnvVars(envMap = {}) {
    try {
      const envPath = path.join(__dirname, '../../.env');
      let envText = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf-8') : '';
      for (const [k, v] of Object.entries(envMap)) {
        const cleanVal = String(v || '').replace(/[\r\n]/g, '').trim();
        process.env[k] = cleanVal;
        const regex = new RegExp(`^${k}=.*$`, 'm');
        if (regex.test(envText)) {
          envText = envText.replace(regex, `${k}=${cleanVal}`);
        } else {
          envText += (envText.endsWith('\n') || envText === '' ? '' : '\n') + `${k}=${cleanVal}\n`;
        }
      }
      fs.writeFileSync(envPath, envText, 'utf-8');
    } catch (envErr) {
      console.warn('.env 파일 업데이트 실패:', envErr.message);
    }
  },

  /**
   * Aligo 연동 설정 저장 (.env + process.env 단일 소스)
   */
  async saveAligoConfig({ apiKey, userId, sender, testmodeYn }) {
    await this.initTables();
    const existing = await this.getAligoConfig();
    const sanitizeEnv = (v) => String(v || '').replace(/[\r\n]/g, '').trim();

    const cleanApiKey = sanitizeEnv(apiKey) || existing.apiKey || '';
    const cleanUserId = sanitizeEnv(userId) || existing.userId || '';
    const cleanSender = sanitizeEnv(sender) || existing.sender || '';
    const cleanTestmode = sanitizeEnv(testmodeYn || existing.testmodeYn || 'Y').toUpperCase();

    this._persistEnvVars({
      ALIGO_API_KEY: cleanApiKey,
      ALIGO_USER_ID: cleanUserId,
      ALIGO_SENDER: cleanSender,
      ALIGO_TESTMODE: cleanTestmode
    });

    return { success: true };
  },

  /**
   * 슈어비즈(SureBiz / SureM) 알림톡 연동 설정 조회 (.env / process.env 단일 소스)
   */
  async getSurebizConfig() {
    await this.initTables();

    return {
      usercode: process.env.SUREBIZ_USERCODE || '',
      deptcode: process.env.SUREBIZ_DEPTCODE || '',
      secretKey: process.env.SUREBIZ_SECRET_KEY || process.env.SUREBIZ_DEPTCODE || '',
      yellowidKey: process.env.SUREBIZ_YELLOWID_KEY || '',
      sender: process.env.SUREBIZ_SENDER || '02-805-1999',
      endpoint: process.env.SUREBIZ_ENDPOINT || 'https://rest.surem.com',
      endpointBackup: process.env.SUREBIZ_ENDPOINT_BACKUP || 'https://gw.surem.com',
      testmodeYn: process.env.SUREBIZ_TESTMODE || 'Y',
      resendYn: process.env.SUREBIZ_RESEND_YN || 'N',
      customerSafetyLock: process.env.SUREBIZ_SAFETY_LOCK || 'ON' // 고객 대상 실발송 차단 안전 가드 (기본 활성화)
    };
  },

  /**
   * 슈어비즈(SureBiz / SureM) 알림톡 연동 설정 저장 (.env + process.env 단일 소스)
   */
  async saveSurebizConfig({ usercode, deptcode, secretKey, yellowidKey, sender, endpoint, endpointBackup, testmodeYn, resendYn, customerSafetyLock }) {
    await this.initTables();
    const existing = await this.getSurebizConfig();
    const sanitizeEnv = (v) => String(v || '').replace(/[\r\n]/g, '').trim();

    const cleanUsercode = sanitizeEnv(usercode) || existing.usercode || '';
    const cleanDeptcode = sanitizeEnv(deptcode) || existing.deptcode || '';
    const cleanSecretKey = sanitizeEnv(secretKey) || existing.secretKey || cleanDeptcode || '';
    const cleanYellowid = sanitizeEnv(yellowidKey) || existing.yellowidKey || '';
    const cleanSender = sanitizeEnv(sender || existing.sender || '02-805-1999');
    const cleanEndpoint = sanitizeEnv(endpoint || existing.endpoint || 'https://rest.surem.com');
    const cleanEndpointBackup = sanitizeEnv(endpointBackup || existing.endpointBackup || 'https://gw.surem.com');
    const cleanTestmode = sanitizeEnv(testmodeYn || existing.testmodeYn || 'Y').toUpperCase();
    const cleanResend = sanitizeEnv(resendYn || existing.resendYn || 'N').toUpperCase();
    const cleanSafetyLock = sanitizeEnv(customerSafetyLock || existing.customerSafetyLock || 'ON').toUpperCase();

    this._persistEnvVars({
      SUREBIZ_USERCODE: cleanUsercode,
      SUREBIZ_DEPTCODE: cleanDeptcode,
      SUREBIZ_SECRET_KEY: cleanSecretKey,
      SUREBIZ_YELLOWID_KEY: cleanYellowid,
      SUREBIZ_SENDER: cleanSender,
      SUREBIZ_ENDPOINT: cleanEndpoint,
      SUREBIZ_ENDPOINT_BACKUP: cleanEndpointBackup,
      SUREBIZ_TESTMODE: cleanTestmode,
      SUREBIZ_RESEND_YN: cleanResend,
      SUREBIZ_SAFETY_LOCK: cleanSafetyLock
    });

    return { success: true };
  },

  /**
   * 템플릿/스케줄 목록에 현재 조건 기준 예상 발송 인원 수(target_count) 부여
   */
  async attachTargetCounts(list) {
    if (!Array.isArray(list) || list.length === 0) return list;
    const countCache = new Map();
    for (const item of list) {
      let parsedFilter = {};
      try {
        parsedFilter = typeof item.filter_json === 'string' ? JSON.parse(item.filter_json || '{}') : (item.filter_json || {});
      } catch (e) {}
      const rawCond = String(item.condition_type || 'D_DAY').toUpperCase();
      if (rawCond === 'DIRECT_TEST') {
        item.target_count = Array.isArray(parsedFilter.directReceivers) ? parsedFilter.directReceivers.filter(r => r && r.phone).length : 0;
        item.target_scope = 'DIRECT_TEST';
        continue;
      }
      const targetScope = rawCond === 'TEST_ACCOUNTS' ? 'TEST_ONLY' : (parsedFilter.targetScope || 'REAL');
      const cond = rawCond === 'TEST_ACCOUNTS' ? 'ALL' : rawCond;
      item.target_scope = targetScope;
      const days = parseInt(item.condition_days, 10) || 0;
      const maxDays = (item.condition_days_max !== null && item.condition_days_max !== undefined && item.condition_days_max !== '')
        ? parseInt(item.condition_days_max, 10)
        : null;
      const cacheKey = `${cond}|${days}|${maxDays ?? ''}|${targetScope}`;
      if (!countCache.has(cacheKey)) {
        try {
          const res = await this.getTargetRecipients({ condition: cond, days, maxDays, targetScope, page: 1, limit: 1 });
          countCache.set(cacheKey, Number(res?.total) || 0);
        } catch (e) {
          countCache.set(cacheKey, 0);
        }
      }
      item.target_count = countCache.get(cacheKey);
    }
    return list;
  },

  /**
   * 문자 템플릿 목록 조회 (스케줄 메타 정보 포함)
   */
  async getTemplates() {
    await this.initTables();
    await this.getSendConditions();

    if (db.getDbStatus().connected) {
      try {
        const [rows] = await db.query(`
          SELECT 
            id, template_code, template_name, msg_type, condition_type, condition_days, condition_days_max, condition_desc,
            start_date, end_date, send_cycle, cycle_detail, send_cycle_desc, send_time, target_category,
            title, content, variables, filter_json, testmode_yn, dup_prevent_days,
            DATE_FORMAT(last_run_at, '%Y-%m-%d %H:%i:%s') as last_run_at, last_run_status, use_yn,
            DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') as updated_at
          FROM sms_template
          ORDER BY id ASC
        `);
        const mapped = rows.map(r => this.computeScheduleMeta({
          ...r,
          channel_type: r.msg_type || 'SMS',
          variables: typeof r.variables === 'string' ? JSON.parse(r.variables || '[]') : (r.variables || [])
        }));
        return await this.attachTargetCounts(mapped);
      } catch (err) {
        console.error('getTemplates Error:', err.message);
      }
    }

    const mappedMock = mockSmsTemplates.map(r => this.computeScheduleMeta({
      ...r,
      channel_type: r.msg_type || 'SMS'
    }));
    return await this.attachTargetCounts(mappedMock);
  },

  /**
   * 알림톡 템플릿 목록 조회 (스케줄 메타 정보 포함)
   */
  async getAlimtalkTemplates() {
    await this.initTables();
    await this.getSendConditions();

    if (db.getDbStatus().connected) {
      try {
        const [rows] = await db.query(`
          SELECT
            id, template_code, template_name, kakao_code, kakao_status,
            condition_type, condition_days, condition_days_max, condition_desc,
            start_date, end_date, send_cycle, cycle_detail, send_cycle_desc, send_time, target_category,
            title, content, buttons, variables, filter_json, testmode_yn, fallback_sms_yn, dup_prevent_days,
            DATE_FORMAT(last_run_at, '%Y-%m-%d %H:%i:%s') as last_run_at, last_run_status, use_yn,
            source_created_at,
            DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') as updated_at
          FROM alimtalk_template
          ORDER BY COALESCE(source_created_at, '') DESC, id ASC
        `);
        const mapped = rows.map(r => this.computeScheduleMeta({
          ...r,
          channel_type: 'ALIMTALK',
          buttons: typeof r.buttons === 'string' ? JSON.parse(r.buttons || '[]') : (r.buttons || []),
          variables: typeof r.variables === 'string' ? JSON.parse(r.variables || '[]') : (r.variables || [])
        }));
        return await this.attachTargetCounts(mapped);
      } catch (err) {
        console.error('getAlimtalkTemplates Error:', err.message);
      }
    }

    const mappedMock = [...mockAlimtalkTemplates]
      .sort((a, b) => String(b.source_created_at || '').localeCompare(String(a.source_created_at || '')))
      .map(r => this.computeScheduleMeta({
        ...r,
        channel_type: 'ALIMTALK'
      }));
    return await this.attachTargetCounts(mappedMock);
  },

  /**
   * 템플릿 단건 조회
   */
  async getTemplateById(id, channel = 'SMS') {
    await this.initTables();
    const isAlimtalk = channel === 'ALIMTALK';

    if (db.getDbStatus().connected) {
      const table = isAlimtalk ? 'alimtalk_template' : 'sms_template';
      const [rows] = await db.query(`SELECT * FROM ${table} WHERE id = ?`, [id]);
      if (rows && rows.length > 0) {
        const r = rows[0];
        return this.computeScheduleMeta({
          ...r,
          channel_type: isAlimtalk ? 'ALIMTALK' : (r.msg_type || 'SMS'),
          buttons: typeof r.buttons === 'string' ? JSON.parse(r.buttons || '[]') : (r.buttons || []),
          variables: typeof r.variables === 'string' ? JSON.parse(r.variables || '[]') : (r.variables || [])
        });
      }
      return null;
    }

    const list = isAlimtalk ? mockAlimtalkTemplates : mockSmsTemplates;
    const found = list.find(t => t.id === parseInt(id, 10));
    return found ? this.computeScheduleMeta({ ...found, channel_type: isAlimtalk ? 'ALIMTALK' : (found.msg_type || 'SMS') }) : null;
  },

  /**
   * 알림톡 템플릿 단건 조회 (ID, template_code, 또는 kakao_code 기준)
   */
  async getAlimtalkTemplateByCodeOrId({ id = null, templateCode = '' } = {}) {
    await this.initTables();

    if (db.getDbStatus().connected) {
      try {
        let rows = [];
        if (id) {
          const [r] = await db.query('SELECT * FROM alimtalk_template WHERE id = ?', [id]);
          rows = r;
        }
        if ((!rows || rows.length === 0) && templateCode) {
          const [r] = await db.query(
            'SELECT * FROM alimtalk_template WHERE template_code = ? OR kakao_code = ? LIMIT 1',
            [templateCode, templateCode]
          );
          rows = r;
        }
        if (rows && rows.length > 0) {
          const r = rows[0];
          return this.computeScheduleMeta({
            ...r,
            channel_type: 'ALIMTALK',
            buttons: typeof r.buttons === 'string' ? JSON.parse(r.buttons || '[]') : (r.buttons || []),
            variables: typeof r.variables === 'string' ? JSON.parse(r.variables || '[]') : (r.variables || [])
          });
        }
      } catch (err) {
        console.error('getAlimtalkTemplateByCodeOrId Error:', err.message);
      }
    }

    let found = null;
    if (id) {
      found = mockAlimtalkTemplates.find(t => t.id === parseInt(id, 10));
    }
    if (!found && templateCode) {
      found = mockAlimtalkTemplates.find(t => t.template_code === templateCode || t.kakao_code === templateCode);
    }
    return found ? this.computeScheduleMeta({ ...found, channel_type: 'ALIMTALK' }) : null;
  },

  /**
   * 문자 템플릿 저장 (신규 등록 또는 수정)
   */
  async saveTemplate(data) {
    await this.initTables();
    const {
      id,
      template_code,
      template_name,
      msg_type = 'SMS',
      condition_type = 'D_DAY',
      condition_days = 0,
      condition_days_max = null,
      condition_desc = '',
      start_date = null,
      end_date = null,
      send_cycle = 'DAILY',
      cycle_detail = '매일',
      send_cycle_desc = '',
      send_time = '10:00',
      target_category = '전체',
      title = '',
      content = '',
      variables = [],
      direct_receivers = null,
      target_scope = 'REAL',
      testmode_yn = 'Y',
      dup_prevent_days = 0,
      use_yn = 'Y'
    } = data;

    const parsedMaxDays = (condition_days_max !== null && condition_days_max !== undefined && condition_days_max !== '')
      ? (parseInt(condition_days_max, 10) || null)
      : null;
    const directList = Array.isArray(direct_receivers) ? direct_receivers.filter(r => r && r.phone) : [];
    if (condition_type === 'DIRECT_TEST' && directList.length === 0) {
      return { success: false, message: '직접 입력 (테스트용) 수신 번호가 비어 있어 저장할 수 없습니다.' };
    }
    const cleanScope = ['REAL', 'TEST_ONLY', 'ALL_INCL_TEST'].includes(String(target_scope || '').toUpperCase())
      ? String(target_scope).toUpperCase()
      : 'REAL';
    const filterObj = condition_type === 'DIRECT_TEST'
      ? { directReceivers: directList, targetScope: 'DIRECT_TEST' }
      : { targetScope: cleanScope };
    const filterJson = JSON.stringify(filterObj);
    const parsedDupDays = (dup_prevent_days !== undefined && dup_prevent_days !== null && String(dup_prevent_days).trim() !== '' && !isNaN(Number(dup_prevent_days)))
      ? parseInt(dup_prevent_days, 10)
      : 0;
    const finalCondDesc = condition_desc || this.formatConditionDesc(condition_type, condition_days, parsedMaxDays, directList.length);
    const varsJson = JSON.stringify(Array.isArray(variables) ? variables : []);

    if (db.getDbStatus().connected) {
      if (id) {
        await db.query(`
          UPDATE sms_template SET
            template_code = ?, template_name = ?, msg_type = ?,
            condition_type = ?, condition_days = ?, condition_days_max = ?, condition_desc = ?,
            start_date = ?, end_date = ?,
            send_cycle = ?, cycle_detail = ?, send_cycle_desc = ?, send_time = ?,
            target_category = ?, title = ?, content = ?, variables = ?, filter_json = ?,
            testmode_yn = ?, dup_prevent_days = ?, use_yn = ?, updated_at = NOW()
          WHERE id = ?
        `, [
          template_code, template_name, msg_type,
          condition_type, parseInt(condition_days, 10) || 0, parsedMaxDays, finalCondDesc,
          start_date || null, end_date || null,
          send_cycle, cycle_detail || '매일', send_cycle_desc, send_time,
          target_category, title, content, varsJson, filterJson,
          testmode_yn || 'Y', parsedDupDays, use_yn, id
        ]);
        return { success: true, id: parseInt(id, 10) };
      } else {
        const [res] = await db.query(`
          INSERT INTO sms_template (
            template_code, template_name, msg_type, condition_type, condition_days, condition_days_max, condition_desc,
            start_date, end_date, send_cycle, cycle_detail, send_cycle_desc, send_time,
            target_category, title, content, variables, filter_json, testmode_yn, dup_prevent_days, use_yn
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          template_code || ('SMS_CUSTOM_' + Date.now().toString().slice(-4)),
          template_name, msg_type, condition_type, parseInt(condition_days, 10) || 0, parsedMaxDays, finalCondDesc,
          start_date || null, end_date || null, send_cycle, cycle_detail || '매일', send_cycle_desc, send_time,
          target_category, title, content, varsJson, filterJson, testmode_yn || 'Y', parsedDupDays, use_yn
        ]);
        return { success: true, id: res.insertId };
      }
    } else {
      if (id) {
        const idx = mockSmsTemplates.findIndex(t => t.id === parseInt(id, 10));
        if (idx !== -1) {
          mockSmsTemplates[idx] = {
            ...mockSmsTemplates[idx],
            ...data,
            condition_days: parseInt(condition_days, 10) || 0,
            condition_desc: finalCondDesc,
            updated_at: new Date().toISOString().replace('T', ' ').substring(0, 19)
          };
          return { success: true, id: parseInt(id, 10) };
        }
      } else {
        const newId = (mockSmsTemplates.length > 0 ? Math.max(...mockSmsTemplates.map(t => t.id)) : 0) + 1;
        const newTpl = {
          id: newId,
          template_code: template_code || ('SMS_CUSTOM_' + Date.now().toString().slice(-4)),
          template_name, msg_type, condition_type,
          condition_days: parseInt(condition_days, 10) || 0,
          condition_desc: finalCondDesc,
          start_date: start_date || null, end_date: end_date || null,
          send_cycle, cycle_detail: cycle_detail || '매일', send_cycle_desc, send_time,
          target_category, title, content,
          variables: Array.isArray(variables) ? variables : [],
          testmode_yn: testmode_yn || 'Y',
          dup_prevent_days: parseInt(dup_prevent_days, 10) || 30,
          use_yn,
          updated_at: new Date().toISOString().replace('T', ' ').substring(0, 19)
        };
        mockSmsTemplates.push(newTpl);
        return { success: true, id: newId };
      }
    }
  },

  /**
   * 알림톡 템플릿 저장 (신규 등록 또는 수정)
   */
  async saveAlimtalkTemplate(data) {
    await this.initTables();
    const {
      id,
      template_code,
      template_name,
      kakao_code = '',
      kakao_status = '승인완료',
      condition_type = 'D_DAY',
      condition_days = 0,
      condition_days_max = null,
      condition_desc = '',
      start_date = null,
      end_date = null,
      send_cycle = 'DAILY',
      cycle_detail = '매일',
      send_cycle_desc = '',
      send_time = '10:00',
      target_category = '전체',
      title = '',
      content = '',
      buttons = [],
      variables = [],
      testmode_yn = 'Y',
      fallback_sms_yn = 'N',
      dup_prevent_days = 30,
      use_yn = 'Y'
    } = data;

    const finalCondDesc = condition_desc || this.formatConditionDesc(condition_type, condition_days);
    const buttonsJson = JSON.stringify(Array.isArray(buttons) ? buttons : []);
    // 본문에서 #{변수} 자동 추출하여 variables 동기화
    const extractedVars = Array.from(new Set(String(content || '').match(/#\{[^}]+\}/g) || []));
    const finalVars = extractedVars.length > 0 ? extractedVars : (Array.isArray(variables) ? variables : []);
    const varsJson = JSON.stringify(finalVars);
    const finalTplCode = template_code || kakao_code || ('KAT_CUSTOM_' + Date.now().toString().slice(-4));
    // 카카오 검수 상태가 '승인완료'가 아닌 경우 가동(USE) 불가 -> 강제 'N'(일시중지)
    const allowedUseYn = kakao_status === '승인완료' ? (use_yn || 'Y') : 'N';

    if (db.getDbStatus().connected) {
      if (id) {
        await db.query(`
          UPDATE alimtalk_template SET
            template_code = ?, template_name = ?, kakao_code = ?, kakao_status = ?,
            condition_type = ?, condition_days = ?, condition_desc = ?,
            start_date = ?, end_date = ?,
            send_cycle = ?, cycle_detail = ?, send_cycle_desc = ?, send_time = ?,
            target_category = ?, title = ?, content = ?, buttons = ?, variables = ?,
            testmode_yn = ?, fallback_sms_yn = ?, dup_prevent_days = ?, use_yn = ?, updated_at = NOW()
          WHERE id = ?
        `, [
          finalTplCode, template_name, kakao_code || finalTplCode, kakao_status,
          condition_type, parseInt(condition_days, 10) || 0, finalCondDesc,
          start_date || null, end_date || null,
          send_cycle, cycle_detail || '매일', send_cycle_desc, send_time,
          target_category, title, content, buttonsJson, varsJson,
          testmode_yn || 'Y', fallback_sms_yn || 'N', parseInt(dup_prevent_days, 10) || 30, allowedUseYn, id
        ]);
        return { success: true, id: parseInt(id, 10), kakao_status, use_yn: allowedUseYn };
      } else {
        const [res] = await db.query(`
          INSERT INTO alimtalk_template (
            template_code, template_name, kakao_code, kakao_status,
            condition_type, condition_days, condition_desc,
            start_date, end_date, send_cycle, cycle_detail, send_cycle_desc, send_time,
            target_category, title, content, buttons, variables,
            testmode_yn, fallback_sms_yn, dup_prevent_days, use_yn
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          finalTplCode, template_name, kakao_code || finalTplCode, kakao_status,
          condition_type, parseInt(condition_days, 10) || 0, finalCondDesc,
          start_date || null, end_date || null,
          send_cycle, cycle_detail || '매일', send_cycle_desc, send_time,
          target_category, title, content, buttonsJson, varsJson,
          testmode_yn || 'Y', fallback_sms_yn || 'N', parseInt(dup_prevent_days, 10) || 30, allowedUseYn
        ]);
        return { success: true, id: res.insertId, kakao_status, use_yn: allowedUseYn };
      }
    } else {
      if (id) {
        const idx = mockAlimtalkTemplates.findIndex(t => t.id === parseInt(id, 10));
        if (idx !== -1) {
          mockAlimtalkTemplates[idx] = {
            ...mockAlimtalkTemplates[idx],
            ...data,
            template_code: finalTplCode,
            kakao_status,
            variables: finalVars,
            use_yn: allowedUseYn,
            condition_days: parseInt(condition_days, 10) || 0,
            condition_desc: finalCondDesc,
            updated_at: new Date().toISOString().replace('T', ' ').substring(0, 19)
          };
          return { success: true, id: parseInt(id, 10), kakao_status, use_yn: allowedUseYn };
        }
      } else {
        const newId = (mockAlimtalkTemplates.length > 0 ? Math.max(...mockAlimtalkTemplates.map(t => t.id)) : 0) + 1;
        mockAlimtalkTemplates.push({
          id: newId,
          template_code: finalTplCode,
          template_name,
          kakao_code: kakao_code || finalTplCode,
          kakao_status,
          condition_type,
          condition_days: parseInt(condition_days, 10) || 0,
          condition_desc: finalCondDesc,
          start_date: start_date || null,
          end_date: end_date || null,
          send_cycle,
          cycle_detail: cycle_detail || '매일',
          send_cycle_desc,
          send_time,
          target_category,
          title,
          content,
          buttons: Array.isArray(buttons) ? buttons : [],
          variables: finalVars,
          testmode_yn: testmode_yn || 'Y',
          fallback_sms_yn: fallback_sms_yn || 'N',
          dup_prevent_days: parseInt(dup_prevent_days, 10) || 30,
          use_yn: allowedUseYn,
          updated_at: new Date().toISOString().replace('T', ' ').substring(0, 19)
        });
        return { success: true, id: newId, kakao_status, use_yn: allowedUseYn };
      }
    }
  },

  /**
   * 알림톡 자동 발송 스케줄 및 주기 설정 저장
   * - 카카오 알림톡은 승인 원문 수정이 불가하므로 본문/버튼은 보존하고,
   *   관리자가 설정한 발송 조건(condition_type/days)과 발송 기간/주기(send_cycle/time/date) 및 가동 여부만 업데이트합니다.
   */
  async saveAlimtalkSchedule(data) {
    await this.initTables();
    const {
      id,
      condition_type = 'D_DAY',
      condition_days = 0,
      condition_days_max = null,
      condition_desc = '',
      start_date = null,
      end_date = null,
      send_cycle = 'DAILY',
      cycle_detail = '매일',
      send_cycle_desc = '',
      send_time = '10:00',
      target_category = '전체',
      direct_receivers = null,
      testmode_yn = 'Y',
      fallback_sms_yn = 'N',
      dup_prevent_days = 0,
      target_scope = 'REAL',
      use_yn = 'Y'
    } = data;

    const parsedMaxDays = (condition_days_max !== null && condition_days_max !== undefined && condition_days_max !== '')
      ? (parseInt(condition_days_max, 10) || null)
      : null;
    const directList = Array.isArray(direct_receivers) ? direct_receivers.filter(r => r && r.phone) : [];
    if (condition_type === 'DIRECT_TEST' && directList.length === 0) {
      return { success: false, message: '직접 입력 (테스트용) 수신 번호가 비어 있어 저장할 수 없습니다.' };
    }
    const cleanScope = ['REAL', 'TEST_ONLY', 'ALL_INCL_TEST'].includes(String(target_scope || '').toUpperCase())
      ? String(target_scope).toUpperCase()
      : 'REAL';
    const filterJson = JSON.stringify(
      condition_type === 'DIRECT_TEST'
        ? { directReceivers: directList, targetScope: 'DIRECT_TEST' }
        : { targetScope: cleanScope }
    );
    const parsedDupDays = (dup_prevent_days !== undefined && dup_prevent_days !== null && String(dup_prevent_days).trim() !== '' && !isNaN(Number(dup_prevent_days)))
      ? parseInt(dup_prevent_days, 10)
      : 0;
    const finalCondDesc = condition_desc || this.formatConditionDesc(condition_type, condition_days, parsedMaxDays, directList.length);

    if (db.getDbStatus().connected) {
      const [cur] = await db.query('SELECT kakao_status FROM alimtalk_template WHERE id = ?', [id]);
      const kakaoStatus = (cur && cur.length > 0) ? cur[0].kakao_status : '승인완료';
      const allowedUseYn = kakaoStatus === '승인완료' ? (use_yn || 'Y') : 'N';

      await db.query(`
        UPDATE alimtalk_template SET
          condition_type = ?, condition_days = ?, condition_days_max = ?, condition_desc = ?,
          start_date = ?, end_date = ?,
          send_cycle = ?, cycle_detail = ?, send_cycle_desc = ?, send_time = ?,
          target_category = ?, filter_json = ?, testmode_yn = ?, fallback_sms_yn = ?, dup_prevent_days = ?,
          use_yn = ?, updated_at = NOW()
        WHERE id = ?
      `, [
        condition_type, parseInt(condition_days, 10) || 0, parsedMaxDays, finalCondDesc,
        start_date || null, end_date || null,
        send_cycle, cycle_detail || '매일', send_cycle_desc, send_time,
        target_category, filterJson, testmode_yn || 'Y', fallback_sms_yn || 'N', parsedDupDays,
        allowedUseYn, id
      ]);

      return { success: true, id: parseInt(id, 10), use_yn: allowedUseYn, condition_desc: finalCondDesc };
    } else {
      const idx = mockAlimtalkTemplates.findIndex(t => t.id === parseInt(id, 10));
      if (idx !== -1) {
        const t = mockAlimtalkTemplates[idx];
        const allowedUseYn = t.kakao_status === '승인완료' ? (use_yn || 'Y') : 'N';
        mockAlimtalkTemplates[idx] = {
          ...t,
          condition_type,
          condition_days: parseInt(condition_days, 10) || 0,
          condition_days_max: parsedMaxDays,
          condition_desc: finalCondDesc,
          filter_json: filterJson,
          start_date: start_date || null,
          end_date: end_date || null,
          send_cycle,
          cycle_detail: cycle_detail || '매일',
          send_cycle_desc,
          send_time,
          target_category,
          testmode_yn: testmode_yn || 'Y',
          fallback_sms_yn: fallback_sms_yn || 'N',
          use_yn: allowedUseYn,
          updated_at: new Date().toISOString().replace('T', ' ').substring(0, 19)
        };
        return { success: true, id: parseInt(id, 10), use_yn: allowedUseYn, condition_desc: finalCondDesc };
      }
      return { success: false, message: '스케줄을 찾을 수 없습니다.' };
    }
  },

  /**
   * 슈어비즈(SureBiz) 카카오 승인완료 템플릿 목록 동기화 (UPSERT)
   * - 슈어비즈로부터 승인완료 템플릿을 연동하여 가져와 동기화합니다.
   * - 기존에 관리자가 설정한 스케줄/주기(send_cycle, send_time 등)는 안전하게 보존합니다.
   */
  async syncApprovedAlimtalkTemplates(remoteTemplates = []) {
    await this.initTables();
    let syncedCount = 0;

    if (db.getDbStatus().connected) {
      for (const tpl of remoteTemplates) {
        const finalTplCode = tpl.template_code || tpl.kakao_code;
        const kakaoCode = tpl.kakao_code || finalTplCode;
        const buttonsJson = JSON.stringify(Array.isArray(tpl.buttons) ? tpl.buttons : []);
        const extractedVars = Array.from(new Set(String(tpl.content || '').match(/#\{[^}]+\}/g) || []));
        const varsJson = JSON.stringify(extractedVars.length > 0 ? extractedVars : (tpl.variables || []));
        const condDesc = tpl.condition_desc || this.formatConditionDesc(tpl.condition_type || 'D_DAY', tpl.condition_days || 0);

        const [exists] = await db.query(
          'SELECT id, condition_type, condition_days, send_cycle, send_time, use_yn FROM alimtalk_template WHERE kakao_code = ? OR template_code = ? LIMIT 1',
          [kakaoCode, finalTplCode]
        );

        if (exists && exists.length > 0) {
          // 기존 스케줄 설정은 보존하고, 승인 템플릿 정보만 최신으로 동기화
          await db.query(`
            UPDATE alimtalk_template SET
              template_name = ?, kakao_code = ?, kakao_status = ?,
              title = ?, content = ?, buttons = ?, variables = ?,
              source_created_at = COALESCE(?, source_created_at), updated_at = NOW()
            WHERE id = ?
          `, [
            tpl.template_name, kakaoCode, tpl.kakao_status || '승인완료',
            tpl.title || '', tpl.content, buttonsJson, varsJson,
            tpl.source_created_at || null, exists[0].id
          ]);
        } else {
          // 신규 승인 템플릿 추가
          await db.query(`
            INSERT INTO alimtalk_template (
              template_code, template_name, kakao_code, kakao_status,
              condition_type, condition_days, condition_desc,
              start_date, end_date, send_cycle, cycle_detail, send_cycle_desc, send_time,
              target_category, title, content, buttons, variables,
              testmode_yn, fallback_sms_yn, dup_prevent_days, use_yn, source_created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'N', ?)
          `, [
            finalTplCode, tpl.template_name, kakaoCode, tpl.kakao_status || '승인완료',
            tpl.condition_type || 'D_DAY', parseInt(tpl.condition_days, 10) || 0, condDesc,
            tpl.start_date || null, tpl.end_date || null,
            tpl.send_cycle || 'DAILY', tpl.cycle_detail || '매일', tpl.send_cycle_desc || '매일 | 상시',
            tpl.send_time || '10:00', tpl.target_category || '전체', tpl.title || '',
            tpl.content, buttonsJson, varsJson,
            'Y', tpl.fallback_sms_yn || 'N', 30, tpl.source_created_at || null
          ]);
        }
        syncedCount++;
      }
    } else {
      for (const tpl of remoteTemplates) {
        const finalTplCode = tpl.template_code || tpl.kakao_code;
        const kakaoCode = tpl.kakao_code || finalTplCode;
        const condDesc = tpl.condition_desc || this.formatConditionDesc(tpl.condition_type || 'D_DAY', tpl.condition_days || 0);
        const idx = mockAlimtalkTemplates.findIndex(m => m.kakao_code === kakaoCode || m.template_code === finalTplCode);

        if (idx !== -1) {
          mockAlimtalkTemplates[idx] = {
            ...mockAlimtalkTemplates[idx],
            template_name: tpl.template_name,
            kakao_code: kakaoCode,
            kakao_status: tpl.kakao_status || '승인완료',
            title: tpl.title || mockAlimtalkTemplates[idx].title,
            content: tpl.content,
            buttons: tpl.buttons || mockAlimtalkTemplates[idx].buttons,
            variables: tpl.variables || mockAlimtalkTemplates[idx].variables,
            source_created_at: tpl.source_created_at || mockAlimtalkTemplates[idx].source_created_at || null,
            updated_at: new Date().toISOString().replace('T', ' ').substring(0, 19)
          };
        } else {
          const newId = (mockAlimtalkTemplates.length > 0 ? Math.max(...mockAlimtalkTemplates.map(m => m.id)) : 0) + 1;
          mockAlimtalkTemplates.push({
            id: newId,
            template_code: finalTplCode,
            template_name: tpl.template_name,
            kakao_code: kakaoCode,
            kakao_status: '승인완료',
            condition_type: tpl.condition_type || 'D_DAY',
            condition_days: parseInt(tpl.condition_days, 10) || 0,
            condition_desc: condDesc,
            start_date: tpl.start_date || '2026-11-01',
            end_date: tpl.end_date || null,
            send_cycle: tpl.send_cycle || 'DAILY',
            cycle_detail: tpl.cycle_detail || '매일',
            send_cycle_desc: tpl.send_cycle_desc || '매일 | 2026-11-01 ~ 무기한',
            send_time: tpl.send_time || '10:00',
            target_category: tpl.target_category || '전체',
            title: tpl.title || '',
            content: tpl.content,
            buttons: tpl.buttons || [],
            variables: tpl.variables || [],
            testmode_yn: 'Y',
            fallback_sms_yn: tpl.fallback_sms_yn || 'N',
            dup_prevent_days: 30,
            last_run_at: null,
            last_run_status: '가동 준비 완료 (승인완료)',
            use_yn: 'Y',
            source_created_at: tpl.source_created_at || null,
            updated_at: new Date().toISOString().replace('T', ' ').substring(0, 19)
          });
        }
        syncedCount++;
      }
    }

    const updatedList = await this.getAlimtalkTemplates();
    return { syncedCount, templates: updatedList };
  },

  /**
   * 템플릿/스케줄 상태(USE / HIDE) 토글 (문자 및 알림톡 공용)
   * 알림톡의 경우 kakao_status === '승인완료'인 템플릿만 USE(가동) 허용
   */
  async toggleTemplateStatus(id, channel = 'SMS') {
    await this.initTables();
    const isAlimtalk = channel === 'ALIMTALK';
    const table = isAlimtalk ? 'alimtalk_template' : 'sms_template';

    if (db.getDbStatus().connected) {
      const cols = isAlimtalk ? 'use_yn, kakao_status' : 'use_yn';
      const [rows] = await db.query(`SELECT ${cols} FROM ${table} WHERE id = ?`, [id]);
      if (rows && rows.length > 0) {
        if (isAlimtalk && rows[0].use_yn !== 'Y' && rows[0].kakao_status !== '승인완료') {
          throw new Error(`카카오 검수 상태가 [${rows[0].kakao_status}]인 템플릿은 스케줄 가동(USE)이 불가합니다. '승인완료'된 템플릿만 발송할 수 있습니다.`);
        }
        const nextStatus = rows[0].use_yn === 'Y' ? 'N' : 'Y';
        await db.query(`UPDATE ${table} SET use_yn = ?, updated_at = NOW() WHERE id = ?`, [nextStatus, id]);
        return { success: true, use_yn: nextStatus };
      }
      throw new Error('해당 템플릿을 찾을 수 없습니다.');
    } else {
      const list = isAlimtalk ? mockAlimtalkTemplates : mockSmsTemplates;
      const t = list.find(item => item.id === parseInt(id, 10));
      if (t) {
        if (isAlimtalk && t.use_yn !== 'Y' && t.kakao_status !== '승인완료') {
          throw new Error(`카카오 검수 상태가 [${t.kakao_status}]인 템플릿은 스케줄 가동(USE)이 불가합니다. '승인완료'된 템플릿만 발송할 수 있습니다.`);
        }
        t.use_yn = t.use_yn === 'Y' ? 'N' : 'Y';
        return { success: true, use_yn: t.use_yn };
      }
      throw new Error('해당 템플릿을 찾을 수 없습니다.');
    }
  },

  /**
   * 스케줄 테스트모드(Y: 테스트 시뮬레이션 / N: 실제 발송) 토글
   */
  async toggleScheduleTestmode(id, channel = 'SMS') {
    await this.initTables();
    const isAlimtalk = channel === 'ALIMTALK';
    const table = isAlimtalk ? 'alimtalk_template' : 'sms_template';

    if (db.getDbStatus().connected) {
      const [rows] = await db.query(`SELECT testmode_yn FROM ${table} WHERE id = ?`, [id]);
      if (rows && rows.length > 0) {
        const nextMode = rows[0].testmode_yn === 'N' ? 'Y' : 'N';
        await db.query(`UPDATE ${table} SET testmode_yn = ?, updated_at = NOW() WHERE id = ?`, [nextMode, id]);
        return { success: true, testmode_yn: nextMode };
      }
      throw new Error('해당 스케줄을 찾을 수 없습니다.');
    } else {
      const list = isAlimtalk ? mockAlimtalkTemplates : mockSmsTemplates;
      const t = list.find(item => item.id === parseInt(id, 10));
      if (t) {
        t.testmode_yn = t.testmode_yn === 'N' ? 'Y' : 'N';
        return { success: true, testmode_yn: t.testmode_yn };
      }
      throw new Error('해당 스케줄을 찾을 수 없습니다.');
    }
  },

  /**
   * 템플릿 삭제 (문자 및 알림톡 공용)
   */
  async deleteTemplate(id, channel = 'SMS') {
    await this.initTables();
    const isAlimtalk = channel === 'ALIMTALK';
    const table = isAlimtalk ? 'alimtalk_template' : 'sms_template';

    if (db.getDbStatus().connected) {
      await db.query(`DELETE FROM ${table} WHERE id = ?`, [id]);
      return { success: true };
    } else {
      const list = isAlimtalk ? mockAlimtalkTemplates : mockSmsTemplates;
      const idx = list.findIndex(item => item.id === parseInt(id, 10));
      if (idx !== -1) {
        list.splice(idx, 1);
        return { success: true };
      }
      throw new Error('해당 템플릿을 찾을 수 없습니다.');
    }
  },

  /**
   * 배치 실행 결과 기록 및 스케줄 최근 실행 상태 업데이트
   */
  async recordBatchExecution({
    schedule_id,
    slot_key = null,
    channel_type = 'SMS',
    template_code = '',
    template_name = '',
    trigger_type = 'MANUAL',
    condition_summary = '',
    target_count = 0,
    success_count = 0,
    fail_count = 0,
    is_test = 'Y',
    status = 'SUCCESS',
    result_summary = ''
  }) {
    await this.initTables();
    const nowStr = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const lastStatusStr = `성공 ${success_count}건 / 실패 ${fail_count}건 (${is_test === 'Y' ? '테스트' : '실제'})`;

    if (db.getDbStatus().connected) {
      try {
        await db.query(`
          INSERT INTO notification_batch_log
            (schedule_id, slot_key, channel_type, template_code, template_name, trigger_type, condition_summary, target_count, success_count, fail_count, is_test, status, result_summary, executed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
        `, [
          schedule_id, slot_key, channel_type, template_code, template_name,
          trigger_type, condition_summary, target_count, success_count, fail_count,
          is_test, status, result_summary
        ]);

        const table = channel_type === 'ALIMTALK' ? 'alimtalk_template' : 'sms_template';
        await db.query(`
          UPDATE ${table}
          SET last_run_at = NOW(), last_run_status = ?
          WHERE id = ?
        `, [lastStatusStr, schedule_id]);
      } catch (err) {
        console.error('recordBatchExecution DB Error:', err.message);
      }
    }

    // In-memory 업데이트
    const list = channel_type === 'ALIMTALK' ? mockAlimtalkTemplates : mockSmsTemplates;
    const targetTpl = list.find(t => t.id === parseInt(schedule_id, 10));
    if (targetTpl) {
      targetTpl.last_run_at = nowStr;
      targetTpl.last_run_status = lastStatusStr;
    }

    mockBatchLogs.unshift({
      id: (mockBatchLogs.length > 0 ? Math.max(...mockBatchLogs.map(b => b.id)) : 0) + 1,
      schedule_id,
      slot_key,
      channel_type,
      template_code,
      template_name,
      trigger_type,
      condition_summary,
      target_count,
      success_count,
      fail_count,
      is_test,
      status,
      result_summary,
      executed_at: nowStr
    });
  },

  /**
   * 최근 배치 실행 로그 목록 조회
   */
  async getBatchLogs({ channel = '', limit = 15 } = {}) {
    await this.initTables();

    if (db.getDbStatus().connected) {
      try {
        let whereSql = '';
        let params = [];
        if (channel === 'SMS') {
          whereSql = "WHERE channel_type IN ('SMS', 'LMS')";
        } else if (channel === 'ALIMTALK') {
          whereSql = "WHERE channel_type = 'ALIMTALK'";
        }
        params.push(parseInt(limit, 10) || 15);

        const [rows] = await db.query(`
          SELECT
            id, schedule_id, slot_key, channel_type, template_code, template_name,
            trigger_type, condition_summary, target_count, success_count, fail_count,
            is_test, status, result_summary,
            DATE_FORMAT(executed_at, '%Y-%m-%d %H:%i:%s') as executed_at
          FROM notification_batch_log
          ${whereSql}
          ORDER BY id DESC
          LIMIT ?
        `, params);
        return rows;
      } catch (err) {
        console.error('getBatchLogs Error:', err.message);
      }
    }

    let logs = [...mockBatchLogs];
    if (channel === 'SMS') {
      logs = logs.filter(l => l.channel_type === 'SMS' || l.channel_type === 'LMS');
    } else if (channel === 'ALIMTALK') {
      logs = logs.filter(l => l.channel_type === 'ALIMTALK');
    }
    return logs.slice(0, limit);
  },

  /**
   * 발송 이력 기록 (sms_log)
   */
  async createLog({
    msg_type = 'SMS',
    sender_phone = '',
    receiver_name = '',
    receiver_phone = '',
    title = '',
    content = '',
    template_code = null,
    reservation_dt = null,
    status = 'SUCCESS',
    status_desc = '성공',
    result_code = '1',
    msg_id = null,
    carrier = null,
    is_test = 'N',
    send_source = 'MANUAL',
    schedule_id = null
  }) {
    await this.initTables();

    if (db.getDbStatus().connected) {
      try {
        const sql = `
          INSERT INTO sms_log (
            msg_type, sender_phone, receiver_name, receiver_phone, title, content,
            template_code, reservation_dt, status, status_desc, result_code, msg_id, carrier, is_test, send_source, schedule_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;
        const [result] = await db.query(sql, [
          msg_type,
          sender_phone,
          receiver_name,
          receiver_phone,
          title || '',
          content,
          template_code,
          reservation_dt,
          status,
          status_desc,
          result_code,
          msg_id,
          carrier,
          is_test,
          send_source,
          schedule_id
        ]);
        return { log_id: result.insertId };
      } catch (err) {
        console.error('createLog Error:', err.message);
      }
    }

    // Mock Fallback
    const newId = (mockSmsLogs.length > 0 ? Math.max(...mockSmsLogs.map(l => l.id)) : 0) + 1;
    const nowStr = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const logItem = {
      id: newId,
      msg_type,
      sender_phone,
      receiver_name,
      receiver_phone,
      title: title || '-',
      content,
      template_code,
      reservation_dt,
      status,
      status_desc,
      result_code,
      msg_id: msg_id || `MOCK_${Date.now()}`,
      carrier: carrier || 'KT',
      is_test,
      send_source,
      schedule_id,
      sent_at: nowStr,
      created_at: nowStr
    };
    mockSmsLogs.unshift(logItem);
    return { log_id: newId };
  },

  /**
   * 외부 API Polling 결과로 발송 이력 최종 수신 상태/에러코드 갱신 (msg_id 매칭)
   */
  async updateLogDeliveryResult(msgId, { status, result_code, status_desc, carrier } = {}) {
    if (!msgId) return { updated: false };
    await this.initTables();

    if (db.getDbStatus().connected) {
      try {
        const fields = [];
        const params = [];
        if (status) {
          fields.push('status = ?');
          params.push(status);
        }
        if (result_code !== undefined) {
          fields.push('result_code = ?');
          params.push(String(result_code));
        }
        if (status_desc !== undefined) {
          fields.push('status_desc = ?');
          params.push(String(status_desc).slice(0, 255));
        }
        if (carrier) {
          fields.push('carrier = ?');
          params.push(String(carrier).slice(0, 30));
        }
        if (fields.length === 0) return { updated: false };
        params.push(String(msgId));
        const [result] = await db.query(
          `UPDATE sms_log SET ${fields.join(', ')} WHERE msg_id = ?`,
          params
        );
        return { updated: (result.affectedRows || 0) > 0 };
      } catch (err) {
        console.error('updateLogDeliveryResult Error:', err.message);
        return { updated: false };
      }
    }

    const target = mockSmsLogs.find(l => String(l.msg_id) === String(msgId));
    if (target) {
      if (status) target.status = status;
      if (result_code !== undefined) target.result_code = String(result_code);
      if (status_desc !== undefined) target.status_desc = String(status_desc);
      if (carrier) target.carrier = String(carrier);
      return { updated: true };
    }
    return { updated: false };
  },

  /**
   * 발송 이력 목록 조회 (페이징 및 필터링)
   */
  async getHistoryList({ page = 1, limit = 50, startDate = '', endDate = '', msgType = '', status = '', keyword = '' }) {
    await this.initTables();
    const parsedLimit = parseInt(limit, 10);
    const useLimit = isNaN(parsedLimit) ? 50 : parsedLimit;
    const offset = useLimit > 0 ? (Math.max(1, parseInt(page, 10) || 1) - 1) * useLimit : 0;

    if (db.getDbStatus().connected) {
      try {
        let where = [];
        let params = [];

        if (msgType) {
          where.push('msg_type = ?');
          params.push(msgType);
        }
        if (status) {
          where.push('status = ?');
          params.push(status);
        }
        if (startDate) {
          where.push('sent_at >= ?');
          params.push(`${startDate} 00:00:00`);
        }
        if (endDate) {
          where.push('sent_at <= ?');
          params.push(`${endDate} 23:59:59`);
        }
        if (keyword) {
          const pattern = `%${keyword}%`;
          const digits = String(keyword).replace(/[^0-9]/g, '');
          if (digits) {
            where.push("(receiver_name LIKE ? OR receiver_phone LIKE ? OR REPLACE(receiver_phone, '-', '') LIKE ? OR title LIKE ? OR content LIKE ?)");
            params.push(pattern, pattern, `%${digits}%`, pattern, pattern);
          } else {
            where.push('(receiver_name LIKE ? OR receiver_phone LIKE ? OR title LIKE ? OR content LIKE ?)');
            params.push(pattern, pattern, pattern, pattern);
          }
        }

        const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

        const [countRows] = await db.query(`SELECT COUNT(*) as total FROM sms_log ${whereSql}`, params);
        const total = countRows[0]?.total || 0;

        const limitClause = useLimit > 0 ? 'LIMIT ? OFFSET ?' : '';
        const queryParams = useLimit > 0 ? [...params, useLimit, parseInt(offset, 10)] : params;
        const [rows] = await db.query(`
          SELECT 
            id, msg_type, sender_phone, receiver_name, receiver_phone, title, content,
            template_code, reservation_dt, status, status_desc, result_code, msg_id, carrier, is_test, send_source,
            DATE_FORMAT(sent_at, '%Y-%m-%d %H:%i:%s') as sent_dt
          FROM sms_log
          ${whereSql}
          ORDER BY id DESC
          ${limitClause}
        `, queryParams);

        return {
          items: rows,
          total,
          page: parseInt(page, 10) || 1,
          limit: useLimit,
          totalPages: useLimit > 0 ? Math.max(1, Math.ceil(total / useLimit)) : 1
        };
      } catch (err) {
        console.error('getHistoryList Error:', err.message);
      }
    }

    // Mock Fallback
    let filtered = [...mockSmsLogs];
    if (msgType) filtered = filtered.filter(l => l.msg_type === msgType);
    if (status) filtered = filtered.filter(l => l.status === status);
    if (startDate) filtered = filtered.filter(l => l.sent_at >= `${startDate} 00:00:00`);
    if (endDate) filtered = filtered.filter(l => l.sent_at <= `${endDate} 23:59:59`);
    if (keyword) {
      const kw = keyword.toLowerCase();
      filtered = filtered.filter(l =>
        (l.receiver_name && l.receiver_name.toLowerCase().includes(kw)) ||
        (l.receiver_phone && l.receiver_phone.includes(kw)) ||
        (l.title && l.title.toLowerCase().includes(kw)) ||
        (l.content && l.content.toLowerCase().includes(kw))
      );
    }

    const total = filtered.length;
    const items = filtered.slice(offset, offset + parseInt(limit, 10));

    return {
      items,
      total,
      page: parseInt(page, 10),
      limit: parseInt(limit, 10),
      totalPages: Math.ceil(total / limit)
    };
  },

  /**
   * 발송 통계 집계 (channel 지정 시 'SMS'는 SMS/LMS만, 'ALIMTALK'은 알림톡만, 미지정 시 전체 집계)
   */
  async getHistoryStats(channel = '') {
    await this.initTables();
    const normChannel = (channel || '').toUpperCase();

    if (db.getDbStatus().connected) {
      try {
        let whereClause = '';
        if (normChannel === 'SMS') {
          whereClause = "WHERE msg_type IN ('SMS', 'LMS')";
        } else if (normChannel === 'ALIMTALK') {
          whereClause = "WHERE msg_type = 'ALIMTALK'";
        }

        const [rows] = await db.query(`
          SELECT 
            COUNT(*) as totalCount,
            COUNT(CASE WHEN DATE(sent_at) = CURDATE() THEN 1 END) as todayCount,
            COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) as successCount,
            COUNT(CASE WHEN status = 'FAIL' THEN 1 END) as failCount,
            COUNT(CASE WHEN msg_type = 'SMS' THEN 1 END) as smsCount,
            COUNT(CASE WHEN msg_type = 'LMS' THEN 1 END) as lmsCount,
            COUNT(CASE WHEN msg_type = 'ALIMTALK' THEN 1 END) as alimtalkCount
          FROM sms_log
          ${whereClause}
        `);
        const s = rows[0] || {};
        const total = Number(s.totalCount) || 0;
        const success = Number(s.successCount) || 0;
        const rate = total > 0 ? ((success / total) * 100).toFixed(1) + '%' : '100.0%';

        return {
          totalCount: total,
          todayCount: Number(s.todayCount) || 0,
          successCount: success,
          failCount: Number(s.failCount) || 0,
          smsCount: Number(s.smsCount) || 0,
          lmsCount: Number(s.lmsCount) || 0,
          alimtalkCount: Number(s.alimtalkCount) || 0,
          successRate: rate
        };
      } catch (err) {
        console.error('getHistoryStats Error:', err.message);
      }
    }

    let targetLogs = mockSmsLogs;
    if (normChannel === 'SMS') {
      targetLogs = mockSmsLogs.filter(l => l.msg_type === 'SMS' || l.msg_type === 'LMS');
    } else if (normChannel === 'ALIMTALK') {
      targetLogs = mockSmsLogs.filter(l => l.msg_type === 'ALIMTALK');
    }

    const total = targetLogs.length;
    const success = targetLogs.filter(l => l.status === 'SUCCESS').length;
    const rate = total > 0 ? ((success / total) * 100).toFixed(1) + '%' : '100.0%';

    return {
      totalCount: total,
      todayCount: targetLogs.filter(l => l.sent_at && l.sent_at.startsWith('2026-11-12')).length,
      successCount: success,
      failCount: targetLogs.filter(l => l.status === 'FAIL').length,
      smsCount: targetLogs.filter(l => l.msg_type === 'SMS').length,
      lmsCount: targetLogs.filter(l => l.msg_type === 'LMS').length,
      alimtalkCount: targetLogs.filter(l => l.msg_type === 'ALIMTALK').length,
      successRate: rate
    };
  },

  /**
   * 동일 템플릿 중복 발송 방지: 기발송(성공 실발송)된 수신번호(숫자 정규화) Set 조회
   * - dupPreventDays < 0: 중복 발송 허용 (빈 Set 반환)
   * - dupPreventDays === 0 (기본값): 기간 제한 없이 영구 1회 발송으로 중복 차단
   * - 테스트 발송 이력(is_test = 'Y')은 실발송 중복 판정에서 제외
   */
  async getRecentlySentPhones(templateCode, dupPreventDays = 0, scheduleId = null) {
    const parsed = (dupPreventDays !== undefined && dupPreventDays !== null && String(dupPreventDays).trim() !== '')
      ? parseInt(dupPreventDays, 10)
      : 0;
    const days = isNaN(parsed) ? 0 : parsed;
    const sentSet = new Set();
    if ((!templateCode && !scheduleId) || days < 0) return sentSet;

    await this.initTables();
    const normPhone = (p) => String(p || '').replace(/[^0-9]/g, '');

    if (db.getDbStatus().connected) {
      try {
        const dateFilter = days > 0 ? 'AND sent_at >= DATE_SUB(NOW(), INTERVAL ? DAY)' : '';
        const matchCond = (scheduleId && templateCode)
          ? '(schedule_id = ? OR template_code = ?)'
          : (scheduleId ? 'schedule_id = ?' : 'template_code = ?');
        const params = [];
        if (scheduleId && templateCode) params.push(scheduleId, templateCode);
        else if (scheduleId) params.push(scheduleId);
        else params.push(templateCode);
        if (days > 0) params.push(days);

        const [rows] = await db.query(`
          SELECT DISTINCT receiver_phone
          FROM sms_log
          WHERE ${matchCond}
            AND status = 'SUCCESS'
            AND is_test = 'N'
            AND IFNULL(send_source, 'MANUAL') != 'TEST_BATCH'
            ${dateFilter}
        `, params);
        for (const r of rows) {
          const clean = normPhone(r.receiver_phone);
          if (clean) sentSet.add(clean);
        }
        return sentSet;
      } catch (err) {
        console.error('getRecentlySentPhones Error:', err.message);
      }
    }

    const cutoff = days > 0 ? Date.now() - days * 86400 * 1000 : 0;
    for (const l of mockSmsLogs) {
      const idMatch = scheduleId && Number(l.schedule_id) === Number(scheduleId);
      const codeMatch = templateCode && l.template_code === templateCode;
      if ((!idMatch && !codeMatch) || l.status !== 'SUCCESS') continue;
      if (l.is_test === 'Y' || l.send_source === 'TEST_BATCH') continue;
      if (cutoff > 0) {
        const t = l.sent_at ? new Date(String(l.sent_at).replace(' ', 'T')).getTime() : Date.now();
        if (isNaN(t) || t < cutoff) continue;
      }
      const clean = normPhone(l.receiver_phone);
      if (clean) sentSet.add(clean);
    }
    return sentSet;
  },

  /**
   * 특정 스케줄 ID + 슬롯 키(YYYY-MM-DD_HH:MM)가 이미 실행되었는지 확인
   */
  async hasBatchSlotExecuted(scheduleId, slotKey, channelType = 'ALIMTALK') {
    await this.initTables();
    if (db.getDbStatus().connected) {
      try {
        const [rows] = await db.query(
          'SELECT id FROM notification_batch_log WHERE schedule_id = ? AND slot_key = ? AND channel_type = ? LIMIT 1',
          [scheduleId, slotKey, channelType]
        );
        return rows && rows.length > 0;
      } catch (e) {
        return false;
      }
    }
    return mockBatchLogs.some(b => Number(b.schedule_id) === Number(scheduleId) && b.slot_key === slotKey && b.channel_type === channelType);
  },

  /**
   * 6종 발송 조건 기준 대상 고객 목록 조회 (activation_log + app_user 연동)
   * @param {Object} options
   * @param {string} options.condition - 'D_DAY' | 'AFTER_D' | 'AFTER_OVER' | 'BEFORE_D' | 'APP_UNJOINED' | 'ALL'
   * @param {number} options.days - 기준 일수 (예: 0, 3, 30, 100, 183)
   * @param {string} options.appJoinYn - 추가 회원구분 필터 ('Y' 어플 가입 회원 / 'N' 어플 미가입 고객 / '' 전체)
   * @param {string} options.keyword - 고객명/번호/단말기 검색어
   * @param {number} options.limit - 최대 조회 건수 (기본: 100)
   */
  async getTargetRecipients({ condition = 'AFTER_OVER', days = 183, maxDays = null, appJoinYn = '', keyword = '', targetScope = 'REAL', page = 1, limit = 50 } = {}) {
    await this.initTables();
    await this.getSendConditions();

    // 레거시 및 공통코드(SEND_CONDITION) 조건 호환 매핑
    const origCond = condition || 'AFTER_OVER';
    let normCond = origCond;
    let normScope = ['REAL', 'TEST_ONLY', 'ALL_INCL_TEST'].includes(String(targetScope || '').toUpperCase())
      ? String(targetScope).toUpperCase()
      : 'REAL';
    if (normCond === 'TEST_ACCOUNTS') {
      normCond = 'ALL';
      normScope = 'TEST_ONLY';
    }
    let targetDays = days !== undefined && days !== '' ? parseInt(days, 10) : 183;
    if (isNaN(targetDays)) targetDays = 0;
    const rawMax = (maxDays !== null && maxDays !== undefined && maxDays !== '') ? parseInt(maxDays, 10) : null;
    const parsedMaxDays = (rawMax !== null && !isNaN(rawMax) && rawMax > 0) ? rawMax : null;

    let customKeywordFilter = '';
    const customCfg = this._condMap && this._condMap[origCond];
    if (customCfg && !['D_DAY', 'AFTER_D', 'AFTER_OVER', 'AFTER_RANGE', 'BEFORE_D', 'APP_UNJOINED', 'ALL'].includes(origCond)) {
      const valStr = String(customCfg.item_value || '').trim();
      if (/^\d+$/.test(valStr)) {
        if (!days || targetDays === 0) targetDays = parseInt(valStr, 10);
        normCond = origCond.includes('OVER') ? 'AFTER_OVER' : (origCond.includes('BEFORE') ? 'BEFORE_D' : 'AFTER_D');
      } else if (valStr.includes(':')) {
        const [ruleKey, ruleVal] = valStr.split(':').map(s => s.trim());
        if (['D_DAY', 'AFTER_D', 'AFTER_OVER', 'BEFORE_D', 'APP_UNJOINED', 'ALL'].includes(ruleKey.toUpperCase())) {
          normCond = ruleKey.toUpperCase();
          if ((!days || targetDays === 0) && /^\d+$/.test(ruleVal)) targetDays = parseInt(ruleVal, 10);
        } else {
          normCond = 'CUSTOM_FILTER';
          customKeywordFilter = ruleVal || valStr;
        }
      } else if (valStr && valStr !== '-') {
        normCond = 'CUSTOM_FILTER';
        customKeywordFilter = valStr;
      } else {
        normCond = 'INVALID_COND';
      }
    }

    if (normCond === 'AFTER_183D') {
      normCond = 'AFTER_OVER';
      if (!days || targetDays === 0) targetDays = 183;
    } else if (normCond === 'AFTER_3D') {
      normCond = 'AFTER_D';
      targetDays = 3;
    } else if (normCond === 'AFTER_100D') {
      normCond = 'AFTER_D';
      targetDays = 100;
    } else if (normCond === 'D_DAY') {
      targetDays = 0;
    }

    // 안전 가드: 인식되지 않은 조건이나 DIRECT_TEST가 getTargetRecipients로 넘어와 전체 고객이 조회되는 사고 원천 차단
    const ALLOWED_TARGET_CONDS = ['D_DAY', 'AFTER_D', 'AFTER_OVER', 'AFTER_RANGE', 'BEFORE_D', 'APP_UNJOINED', 'ALL', 'CUSTOM_FILTER', 'TEST_ACCOUNTS'];
    if (!ALLOWED_TARGET_CONDS.includes(normCond)) {
      return {
        condition: origCond,
        days: 0,
        maxDays: null,
        condition_desc: this.formatConditionDesc(origCond, 0),
        total: 0,
        page: 1,
        limit: parseInt(limit, 10) || 50,
        totalPages: 1,
        items: []
      };
    }

    // 1. 실제 MySQL 연결 시 DB 쿼리 (activation_log 와 app_user 연동)
    if (db.getDbStatus().connected) {
      try {
        let whereClauses = ["a.opening_dt IS NOT NULL AND a.opening_dt != ''"];
        if (normScope === 'TEST_ONLY') {
          whereClauses.push("IFNULL(a.test_yn, 'N') = 'Y'");
        } else if (normScope === 'REAL') {
          whereClauses.push("IFNULL(a.test_yn, 'N') = 'N'");
        }
        let params = [];

        if (normCond === 'D_DAY') {
          whereClauses.push('DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, "%Y-%m-%d")) = 0');
        } else if (normCond === 'AFTER_D') {
          whereClauses.push('DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, "%Y-%m-%d")) = ?');
          params.push(targetDays);
        } else if (normCond === 'AFTER_OVER') {
          whereClauses.push('DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, "%Y-%m-%d")) >= ?');
          params.push(targetDays);
        } else if (normCond === 'AFTER_RANGE') {
          if (parsedMaxDays !== null) {
            const minD = Math.min(targetDays, parsedMaxDays);
            const maxD = Math.max(targetDays, parsedMaxDays);
            whereClauses.push('DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, "%Y-%m-%d")) BETWEEN ? AND ?');
            params.push(minD, maxD);
          } else {
            whereClauses.push('DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, "%Y-%m-%d")) >= ?');
            params.push(targetDays);
          }
        } else if (normCond === 'BEFORE_D') {
          // 24개월(730일) 약정 기준 만료 N일 전 (730 - N일 이상 ~ 730일 이하 도래자)
          const expireElapsed = Math.max(0, 730 - (targetDays || 30));
          whereClauses.push('DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, "%Y-%m-%d")) BETWEEN ? AND 730');
          params.push(expireElapsed);
        } else if (normCond === 'APP_UNJOINED') {
          whereClauses.push("IFNULL(u.app_join_yn, 'N') = 'N'");
          if (targetDays > 0) {
            whereClauses.push('DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, "%Y-%m-%d")) >= ?');
            params.push(targetDays);
          }
        } else if (normCond === 'CUSTOM_FILTER' && customKeywordFilter) {
          whereClauses.push('(a.join_category LIKE ? OR a.model_nm LIKE ? OR a.plan_nm LIKE ? OR a.agreement_opt LIKE ?)');
          const pat = `%${customKeywordFilter}%`;
          params.push(pat, pat, pat, pat);
          if (targetDays > 0) {
            whereClauses.push('DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, "%Y-%m-%d")) >= ?');
            params.push(targetDays);
          }
        }

        if (appJoinYn === 'Y' || appJoinYn === 'N') {
          whereClauses.push("IFNULL(u.app_join_yn, 'N') = ?");
          params.push(appJoinYn);
        }

        if (keyword) {
          whereClauses.push('(a.cust_nm LIKE ? OR a.phone_num LIKE ? OR a.model_nm LIKE ?)');
          params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
        }

        const whereSql = whereClauses.join(' AND ');
        const joinSql = `
          FROM activation_log a
          LEFT JOIN app_user u
            ON REPLACE(IFNULL(a.phone_num, ''), '-', '') = REPLACE(IFNULL(u.phone, ''), '-', '')
           AND REPLACE(IFNULL(a.birth_dt, ''), '-', '') = REPLACE(IFNULL(u.birth_dt, ''), '-', '')
           AND IFNULL(u.test_yn, 'N') = IFNULL(a.test_yn, 'N')
          WHERE ${whereSql}
        `;
        const [countRows] = await db.query(`SELECT COUNT(*) AS total ${joinSql}`, params);
        const totalMatched = Number(countRows[0]?.total) || 0;

        const currentPage = Math.max(1, parseInt(page, 10) || 1);
        const parsedLimit = (limit === null || limit === undefined || limit === '' || String(limit).toLowerCase() === 'all' || Number(limit) === 0)
          ? 0
          : Math.max(1, parseInt(limit, 10) || 50);
        const offset = (currentPage - 1) * parsedLimit;
        const limitSql = parsedLimit > 0 ? 'LIMIT ? OFFSET ?' : '';
        const queryParams = parsedLimit > 0 ? [...params, parsedLimit, offset] : [...params];

        const sql = `
          SELECT 
            a.id,
            a.cust_nm,
            a.phone_num,
            a.opening_dt,
            DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, '%Y-%m-%d')) AS elapsed_days,
            a.model_nm,
            a.plan_nm,
            a.installment_principal,
            a.join_category,
            a.agency_cd,
            IFNULL(u.app_join_yn, 'N') AS app_join_yn
          ${joinSql}
          ORDER BY a.opening_dt DESC
          ${limitSql}
        `;

        const [rows] = await db.query(sql, queryParams);
        return {
          condition: origCond,
          days: targetDays,
          maxDays: parsedMaxDays,
          condition_desc: this.formatConditionDesc(origCond, targetDays, parsedMaxDays),
          total: totalMatched,
          page: currentPage,
          limit: parsedLimit,
          totalPages: parsedLimit > 0 ? Math.max(1, Math.ceil(totalMatched / parsedLimit)) : 1,
          items: rows || []
        };
      } catch (err) {
        console.warn('getTargetRecipients DB query warning, falling back to mock:', err.message);
      }
    }

    // 2. Mock Fallback 데이터셋 (6종 조건 모두 대응)
    let filtered = [...mockTargetRecipients];

    if (normCond === 'D_DAY') {
      filtered = filtered.filter(item => item.elapsed_days === 0);
    } else if (normCond === 'AFTER_D') {
      const exactMatches = filtered.filter(item => item.elapsed_days === targetDays);
      filtered = exactMatches.length > 0 ? exactMatches : filtered.filter(item => item.elapsed_days >= targetDays);
    } else if (normCond === 'AFTER_OVER') {
      filtered = filtered.filter(item => item.elapsed_days >= targetDays);
    } else if (normCond === 'AFTER_RANGE') {
      if (parsedMaxDays !== null) {
        const minD = Math.min(targetDays, parsedMaxDays);
        const maxD = Math.max(targetDays, parsedMaxDays);
        filtered = filtered.filter(item => item.elapsed_days >= minD && item.elapsed_days <= maxD);
      } else {
        filtered = filtered.filter(item => item.elapsed_days >= targetDays);
      }
    } else if (normCond === 'BEFORE_D') {
      const expireElapsed = Math.max(0, 730 - (targetDays || 30));
      const expireMatches = filtered.filter(item => item.elapsed_days >= expireElapsed);
      filtered = expireMatches.length > 0 ? expireMatches : filtered.slice(-3);
    } else if (normCond === 'APP_UNJOINED') {
      filtered = filtered.filter(item => item.app_join_yn === 'N' && (targetDays <= 0 || item.elapsed_days >= targetDays));
    }

    if (appJoinYn === 'Y' || appJoinYn === 'N') {
      filtered = filtered.filter(item => (item.app_join_yn || 'N') === appJoinYn);
    }

    if (keyword) {
      const q = keyword.toLowerCase();
      filtered = filtered.filter(item =>
        (item.cust_nm && item.cust_nm.toLowerCase().includes(q)) ||
        (item.phone_num && item.phone_num.includes(q)) ||
        (item.model_nm && item.model_nm.toLowerCase().includes(q))
      );
    }

    return {
      condition: normCond,
      days: targetDays,
      maxDays: parsedMaxDays,
      condition_desc: this.formatConditionDesc(normCond, targetDays, parsedMaxDays),
      total: filtered.length,
      items: filtered.slice(0, limit)
    };
  },

  /**
   * 테스트 전용 개통 고객 목록 조회 (activation_log.test_yn = 'Y')
   */
  async getTestAccounts() {
    await this.initTables();
    if (!db.getDbStatus().connected) return [];
    try {
      const [rows] = await db.query(`
        SELECT
          a.id,
          a.cust_nm,
          a.phone_num,
          a.opening_dt,
          DATEDIFF(CURDATE(), STR_TO_DATE(a.opening_dt, '%Y-%m-%d')) AS elapsed_days,
          a.model_nm,
          a.plan_nm,
          a.installment_principal,
          IFNULL(u.app_join_yn, 'N') AS app_join_yn
        FROM activation_log a
        LEFT JOIN app_user u
          ON REPLACE(a.phone_num, '-', '') = REPLACE(u.phone, '-', '') AND IFNULL(u.test_yn, 'N') = 'Y'
        WHERE IFNULL(a.test_yn, 'N') = 'Y'
        ORDER BY a.id DESC
      `);
      return rows || [];
    } catch (err) {
      console.error('getTestAccounts error:', err.message);
      return [];
    }
  },

  /**
   * 테스트 전용 개통 고객 임의 등록 (test_yn = 'Y' 고정)
   */
  async saveTestAccount({ cust_nm, phone_num, opening_dt, model_nm = '갤럭시 S25 Ultra', plan_nm = '5G 프리미엄', installment_principal = 850000, app_join_yn = 'N' }) {
    await this.initTables();
    const cleanName = String(cust_nm || '').trim();
    const digits = String(phone_num || '').replace(/[^0-9]/g, '');
    if (!cleanName || !/^0\d{8,10}$/.test(digits)) {
      return { success: false, message: '고객명과 올바른 개통번호(예: 010-1234-5678)를 입력해 주세요.' };
    }
    const fmtPhone = digits.length === 11
      ? `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`
      : (digits.length === 10 ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : phone_num.trim());

    const pad = n => String(n).padStart(2, '0');
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const finalOpeningDt = (opening_dt && /^\d{4}-\d{2}-\d{2}$/.test(String(opening_dt).trim()))
      ? String(opening_dt).trim()
      : todayStr;
    const finalPrincipal = String(parseInt(String(installment_principal || '0').replace(/[^0-9]/g, ''), 10) || 0);
    const finalAppJoin = app_join_yn === 'Y' ? 'Y' : 'N';
    const mgmtCd = `TEST_${Date.now().toString().slice(-8)}`;

    if (!db.getDbStatus().connected) {
      return { success: false, message: 'DB 연결이 되어 있지 않아 테스트 계정을 저장할 수 없습니다.' };
    }

    const [res] = await db.query(`
      INSERT INTO activation_log (mgmt_cd, cust_nm, phone_num, birth_dt, opening_dt, model_nm, plan_nm, installment_principal, test_yn)
      VALUES (?, ?, ?, '000000', ?, ?, ?, ?, 'Y')
    `, [mgmtCd, cleanName.slice(0, 100), fmtPhone.slice(0, 30), finalOpeningDt, (String(model_nm || '').trim() || '갤럭시 S25 Ultra').slice(0, 40), String(plan_nm || '').trim() || '5G 프리미엄', finalPrincipal]);

    const [uExist] = await db.query(
      "SELECT no FROM app_user WHERE REPLACE(phone, '-', '') = ? AND IFNULL(test_yn, 'N') = 'Y' LIMIT 1",
      [digits]
    );
    if (uExist && uExist.length > 0) {
      await db.query("UPDATE app_user SET nm = ?, phone = ?, birth_dt = '000000', app_join_yn = ? WHERE no = ?", [cleanName.slice(0, 100), fmtPhone.slice(0, 20), finalAppJoin, uExist[0].no]);
    } else {
      await db.query(
        "INSERT INTO app_user (un, nm, point, birth_dt, phone, memo, app_join_yn, approval_yn, status, test_yn) VALUES (NULL, ?, 0, '000000', ?, '메세지 테스트 계정', ?, 'Y', 'I', 'Y')",
        [cleanName.slice(0, 100), fmtPhone.slice(0, 20), finalAppJoin]
      );
    }

    return { success: true, id: res.insertId, message: `테스트 계정 [${cleanName} (${fmtPhone})]이 등록되었습니다.` };
  },

  /**
   * 테스트 전용 개통 고객 삭제 (test_yn = 'Y' 인 행만 삭제 허용)
   */
  async deleteTestAccount(id) {
    await this.initTables();
    if (!db.getDbStatus().connected) return { success: false, message: 'DB 미연결 상태입니다.' };
    const [rows] = await db.query("SELECT id, phone_num FROM activation_log WHERE id = ? AND IFNULL(test_yn, 'N') = 'Y' LIMIT 1", [id]);
    if (!rows || rows.length === 0) {
      return { success: false, message: '삭제할 테스트 계정을 찾을 수 없습니다.' };
    }
    const cleanPhone = String(rows[0].phone_num || '').replace(/[^0-9]/g, '');
    await db.query("DELETE FROM activation_log WHERE id = ? AND IFNULL(test_yn, 'N') = 'Y'", [id]);
    if (cleanPhone) {
      await db.query("DELETE FROM app_user WHERE REPLACE(phone, '-', '') = ? AND IFNULL(test_yn, 'N') = 'Y'", [cleanPhone]).catch(() => {});
    }
    return { success: true, message: '테스트 계정이 삭제되었습니다.' };
  },

  /**
   * 특정 스케줄 1건 일시 중지 (무조건 use_yn = 'N')
   */
  async pauseScheduleById(id, channel = 'SMS') {
    await this.initTables();
    const table = String(channel || 'SMS').toUpperCase() === 'ALIMTALK' ? 'alimtalk_template' : 'sms_template';
    if (db.getDbStatus().connected) {
      await db.query(`UPDATE ${table} SET use_yn = 'N', updated_at = NOW() WHERE id = ?`, [id]);
      return { success: true };
    }
    const list = table === 'alimtalk_template' ? mockAlimtalkTemplates : mockSmsTemplates;
    const found = list.find(item => Number(item.id) === Number(id));
    if (found) found.use_yn = 'N';
    return { success: true };
  },

  /**
   * 특정 채널의 가동 중인 스케줄 전체 일시 중지 (데이터/설정 유지, use_yn = 'N')
   */
  async pauseAllSchedules(channel = 'SMS') {
    await this.initTables();
    const table = String(channel || 'SMS').toUpperCase() === 'ALIMTALK' ? 'alimtalk_template' : 'sms_template';
    if (db.getDbStatus().connected) {
      const [res] = await db.query(
        `UPDATE ${table} SET use_yn = 'N', updated_at = NOW() WHERE use_yn = 'Y'`
      );
      return { success: true, pausedCount: res.affectedRows || 0 };
    }
    const list = table === 'alimtalk_template' ? mockAlimtalkTemplates : mockSmsTemplates;
    let pausedCount = 0;
    list.forEach(item => {
      if (item.use_yn === 'Y') {
        item.use_yn = 'N';
        pausedCount++;
      }
    });
    return { success: true, pausedCount };
  },

  _globalSendLockCache: null,

  /**
   * 전역 긴급 발송 중단(Kill Switch) 상태 조회
   */
  async getGlobalSendLock() {
    if (this._globalSendLockCache !== null) {
      return this._globalSendLockCache;
    }
    if (db.getDbStatus().connected) {
      try {
        const [rows] = await db.query(
          "SELECT item_value FROM sys_config WHERE group_code = 'NOTI_SAFETY' AND item_code = 'GLOBAL_SEND_LOCK' LIMIT 1"
        );
        if (rows && rows.length > 0) {
          this._globalSendLockCache = String(rows[0].item_value || 'N').toUpperCase() === 'Y';
          return this._globalSendLockCache;
        }
      } catch (e) {}
    }
    this._globalSendLockCache = false;
    return false;
  },

  /**
   * 전역 긴급 발송 중단(Kill Switch) 상태 설정 (즉시 메모리 + DB 반영)
   */
  async setGlobalSendLock(locked) {
    const isLocked = Boolean(locked);
    this._globalSendLockCache = isLocked;
    const val = isLocked ? 'Y' : 'N';
    if (db.getDbStatus().connected) {
      try {
        await db.query(
          `INSERT INTO sys_config (group_code, item_code, item_name, item_value, description, sort_order, use_yn)
           VALUES ('NOTI_SAFETY', 'GLOBAL_SEND_LOCK', '긴급 발송 전체 중단', ?, 'Y일 때 모든 문자·알림톡 외부 발송 및 자동 스케줄러 즉시 차단', 1, 'Y')
           ON DUPLICATE KEY UPDATE item_value = VALUES(item_value), updated_at = NOW()`,
          [val]
        );
      } catch (e) {
        console.error('setGlobalSendLock DB error:', e.message);
      }
    }
    return isLocked;
  }
};

module.exports = NotificationModel;

