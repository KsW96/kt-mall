const db = require('../config/db');
const { getMockData } = require('./mockData');

const StatsModel = {
  /**
   * 대시보드 메인 요약 지표
   */
  async getOverview() {
    if (db.getDbStatus().connected) {
      try {
        const [summary] = await db.query(`
          SELECT 
            COUNT(*) as totalCount,
            IFNULL(SUM(amount), 0) as totalAmount,
            COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) as completedCount,
            COUNT(CASE WHEN status = 'PENDING' THEN 1 END) as pendingCount,
            COUNT(CASE WHEN status = 'CANCELLED' THEN 1 END) as cancelledCount
          FROM orders
        `);
        const s = summary[0] || {};
        return {
          totalCount: Number(s.totalCount) || 0,
          totalAmount: Number(s.totalAmount) || 0,
          completedCount: Number(s.completedCount) || 0,
          pendingCount: Number(s.pendingCount) || 0,
          cancelledCount: Number(s.cancelledCount) || 0
        };
      } catch (err) {
        console.error('MySQL getOverview Error:', err.message);
      }
    }

    // Mock 집계
    const items = getMockData();
    const totalCount = items.length;
    const totalAmount = items.reduce((acc, cur) => acc + (cur.amount || 0), 0);
    const completedCount = items.filter(i => i.status === 'COMPLETED').length;
    const pendingCount = items.filter(i => i.status === 'PENDING').length;
    const cancelledCount = items.filter(i => i.status === 'CANCELLED').length;

    return {
      totalCount,
      totalAmount,
      completedCount,
      pendingCount,
      cancelledCount
    };
  },

  /**
   * 카테고리별 통계 (차트용)
   */
  async getCategoryStats() {
    if (db.getDbStatus().connected) {
      try {
        const [rows] = await db.query(`
          SELECT 
            category, 
            COUNT(*) as count, 
            SUM(amount) as totalAmount
          FROM orders 
          GROUP BY category
          ORDER BY totalAmount DESC
        `);
        return rows.map(r => ({
          category: r.category,
          count: Number(r.count) || 0,
          totalAmount: Number(r.totalAmount) || 0
        }));
      } catch (err) {
        console.error('MySQL getCategoryStats Error:', err.message);
      }
    }

    // Mock 집계
    const items = getMockData();
    const map = {};
    items.forEach(item => {
      if (!map[item.category]) {
        map[item.category] = { category: item.category, count: 0, totalAmount: 0 };
      }
      map[item.category].count += 1;
      map[item.category].totalAmount += item.amount;
    });

    return Object.values(map).sort((a, b) => b.totalAmount - a.totalAmount);
  },

  /**
   * 최근 일자별 추이 통계 (라인 차트용)
   */
  async getDailyTrends(days = 7) {
    if (db.getDbStatus().connected) {
      try {
        const [rows] = await db.query(`
          SELECT 
            DATE_FORMAT(created_at, '%Y-%m-%d') as date,
            COUNT(*) as count,
            SUM(amount) as totalAmount
          FROM orders
          GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d')
          ORDER BY date DESC
          LIMIT ?
        `, [days]);
        return rows.reverse().map(r => ({
          date: r.date,
          count: Number(r.count) || 0,
          totalAmount: Number(r.totalAmount) || 0
        }));
      } catch (err) {
        console.error('MySQL getDailyTrends Error:', err.message);
      }
    }

    // Mock 집계
    const items = getMockData();
    const dateMap = {};

    items.forEach(item => {
      const date = item.createdAt.substring(0, 10);
      if (!dateMap[date]) {
        dateMap[date] = { date, count: 0, totalAmount: 0 };
      }
      dateMap[date].count += 1;
      dateMap[date].totalAmount += item.amount;
    });

    const dates = Object.keys(dateMap).sort();
    const recentDates = dates.slice(-days);
    return recentDates.map(d => dateMap[d]);
  },

  /**
   * 상태별 비율 통계 (도넛 차트용)
   */
  async getStatusDistribution() {
    const overview = await this.getOverview();
    return [
      { status: '완료 (COMPLETED)', count: overview.completedCount, color: '#10B981' },
      { status: '대기 (PENDING)', count: overview.pendingCount, color: '#F59E0B' },
      { status: '취소 (CANCELLED)', count: overview.cancelledCount, color: '#EF4444' }
    ];
  },

  /**
   * 조회 기간 범위 계산 헬퍼
   */
  resolvePeriodRange(period = '30d', startDate = '', endDate = '') {
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const now = new Date();
    const todayStr = fmt(now);

    if (period === 'custom' && startDate && endDate) {
      return { period: 'custom', start: startDate, end: endDate, isAll: false, groupByMonth: false };
    }
    if (period === 'all') {
      return { period: 'all', start: '', end: '', isAll: true, groupByMonth: true };
    }
    if (period === 'month') {
      return {
        period: 'month',
        start: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`,
        end: todayStr,
        isAll: false,
        groupByMonth: false
      };
    }
    const daysMap = { '7d': 6, '30d': 29, '90d': 89 };
    const offset = daysMap[period] !== undefined ? daysMap[period] : 29;
    const startDt = new Date(now);
    startDt.setDate(startDt.getDate() - offset);
    return {
      period: daysMap[period] !== undefined ? period : '30d',
      start: fmt(startDt),
      end: todayStr,
      isAll: false,
      groupByMonth: offset >= 89
    };
  },

  /**
   * 통합 운영 대시보드 통계 (개통 이력 + 어플 가입/접속 + 알림톡/문자 발송 + 배치 스케줄)
   */
  async getPortalDashboardStats({ period = '30d', startDate = '', endDate = '', excludeTest = true } = {}) {
    const range = this.resolvePeriodRange(period, startDate, endDate);
    const result = {
      range,
      excludeTest,
      activations: {
        totalCount: 0,
        periodCount: 0,
        totalPrincipal: 0,
        avgPrincipal: 0,
        over183Count: 0,
        expiring30Count: 0
      },
      appUsers: {
        totalUsers: 0,
        joinedUsers: 0,
        notJoinedUsers: 0,
        joinRate: 0,
        thisMonthActiveCount: 0,
        todayActiveCount: 0,
        recent7dActiveCount: 0,
        thisMonthNewJoinCount: 0,
        dormant30Count: 0,
        neverLoggedInCount: 0,
        totalPoints: 0,
        avgPoints: 0
      },
      messaging: {
        periodTotal: 0,
        periodSuccess: 0,
        periodFail: 0,
        successRate: 0,
        alimtalkCount: 0,
        smsCount: 0,
        batchCount: 0,
        manualCount: 0,
        testCount: 0
      },
      schedules: {
        activeAlimtalkCount: 0,
        activeSmsCount: 0,
        totalActiveCount: 0
      },
      openingTrend: [],
      appActivityTrend: [],
      messagingTrend: [],
      topModels: [],
      joinTypes: [],
      ageGroups: [],
      sellerRanking: [],
      recentBatches: []
    };

    if (!db.getDbStatus().connected) {
      return result;
    }

    const actTestWhere = excludeTest ? "IFNULL(test_yn, 'N') = 'N'" : '1=1';
    const actPeriodWhere = !range.isAll
      ? 'AND opening_dt BETWEEN ? AND ?'
      : '';
    const actPeriodParams = !range.isAll ? [range.start, range.end] : [];

    // 1. 개통 실적 & CRM 타겟 지표
    try {
      const [actRows] = await db.query(`
        SELECT
          COUNT(*) AS totalCount,
          SUM(CASE WHEN DATEDIFF(CURDATE(), STR_TO_DATE(opening_dt, '%Y-%m-%d')) >= 183 THEN 1 ELSE 0 END) AS over183Count,
          SUM(CASE WHEN DATEDIFF(CURDATE(), STR_TO_DATE(opening_dt, '%Y-%m-%d')) BETWEEN 700 AND 730 THEN 1 ELSE 0 END) AS expiring30Count
        FROM activation_log
        WHERE opening_dt IS NOT NULL AND opening_dt != '' AND ${actTestWhere}
      `);
      const a0 = actRows[0] || {};
      result.activations.totalCount = Number(a0.totalCount) || 0;
      result.activations.over183Count = Number(a0.over183Count) || 0;
      result.activations.expiring30Count = Number(a0.expiring30Count) || 0;

      const [periodActRows] = await db.query(`
        SELECT
          COUNT(*) AS periodCount,
          IFNULL(SUM(CAST(REPLACE(IFNULL(installment_principal, '0'), ',', '') AS UNSIGNED)), 0) AS totalPrincipal,
          IFNULL(AVG(NULLIF(CAST(REPLACE(IFNULL(installment_principal, '0'), ',', '') AS UNSIGNED), 0)), 0) AS avgPrincipal
        FROM activation_log
        WHERE opening_dt IS NOT NULL AND opening_dt != '' AND ${actTestWhere} ${actPeriodWhere}
      `, actPeriodParams);
      const ap = periodActRows[0] || {};
      result.activations.periodCount = Number(ap.periodCount) || 0;
      result.activations.totalPrincipal = Number(ap.totalPrincipal) || 0;
      result.activations.avgPrincipal = Math.round(Number(ap.avgPrincipal) || 0);

      // 개통 추이
      const trendExpr = range.groupByMonth ? "LEFT(opening_dt, 7)" : "LEFT(opening_dt, 10)";
      const [trendRows] = await db.query(`
        SELECT ${trendExpr} AS dt, COUNT(*) AS cnt
        FROM activation_log
        WHERE opening_dt IS NOT NULL AND opening_dt != '' AND ${actTestWhere} ${actPeriodWhere}
        GROUP BY ${trendExpr}
        ORDER BY dt ASC
        LIMIT 60
      `, actPeriodParams);
      result.openingTrend = trendRows.map(r => ({ dt: r.dt, cnt: Number(r.cnt) || 0 }));

      // 인기 단말기 TOP 7
      const [modelRows] = await db.query(`
        SELECT IFNULL(NULLIF(TRIM(model_nm), ''), '미상') AS name, COUNT(*) AS cnt
        FROM activation_log
        WHERE ${actTestWhere} ${actPeriodWhere}
        GROUP BY name
        ORDER BY cnt DESC
        LIMIT 7
      `, actPeriodParams);
      result.topModels = modelRows.map(r => ({ name: r.name, cnt: Number(r.cnt) || 0 }));

      // 가입유형 분포
      const [joinTypeRows] = await db.query(`
        SELECT IFNULL(NULLIF(TRIM(join_category), ''), IFNULL(NULLIF(TRIM(join_type), ''), '기타')) AS name, COUNT(*) AS cnt
        FROM activation_log
        WHERE ${actTestWhere} ${actPeriodWhere}
        GROUP BY name
        ORDER BY cnt DESC
        LIMIT 6
      `, actPeriodParams);
      result.joinTypes = joinTypeRows.map(r => ({ name: r.name, cnt: Number(r.cnt) || 0 }));

      // 연령대 분포 (birth_dt YYMMDD)
      const [ageRows] = await db.query(`
        SELECT
          CASE
            WHEN birth_dt IS NULL OR LENGTH(TRIM(birth_dt)) < 2 OR TRIM(birth_dt) NOT REGEXP '^[0-9]{2}' THEN '미상'
            ELSE
              CASE
                WHEN (YEAR(CURDATE()) - (CASE WHEN CAST(LEFT(TRIM(birth_dt), 2) AS UNSIGNED) <= RIGHT(YEAR(CURDATE()), 2) THEN 2000 ELSE 1900 END + CAST(LEFT(TRIM(birth_dt), 2) AS UNSIGNED))) < 30 THEN '20대 이하'
                WHEN (YEAR(CURDATE()) - (CASE WHEN CAST(LEFT(TRIM(birth_dt), 2) AS UNSIGNED) <= RIGHT(YEAR(CURDATE()), 2) THEN 2000 ELSE 1900 END + CAST(LEFT(TRIM(birth_dt), 2) AS UNSIGNED))) < 40 THEN '30대'
                WHEN (YEAR(CURDATE()) - (CASE WHEN CAST(LEFT(TRIM(birth_dt), 2) AS UNSIGNED) <= RIGHT(YEAR(CURDATE()), 2) THEN 2000 ELSE 1900 END + CAST(LEFT(TRIM(birth_dt), 2) AS UNSIGNED))) < 50 THEN '40대'
                WHEN (YEAR(CURDATE()) - (CASE WHEN CAST(LEFT(TRIM(birth_dt), 2) AS UNSIGNED) <= RIGHT(YEAR(CURDATE()), 2) THEN 2000 ELSE 1900 END + CAST(LEFT(TRIM(birth_dt), 2) AS UNSIGNED))) < 60 THEN '50대'
                ELSE '60대 이상'
              END
          END AS ageGroup,
          COUNT(*) AS cnt
        FROM activation_log
        WHERE ${actTestWhere} ${actPeriodWhere}
        GROUP BY ageGroup
        ORDER BY cnt DESC
      `, actPeriodParams);
      result.ageGroups = ageRows.map(r => ({ name: r.ageGroup, cnt: Number(r.cnt) || 0 }));

      // 판매처 실적 TOP 10
      const [sellerRows] = await db.query(`
        SELECT
          IFNULL(NULLIF(TRIM(seller_nm), ''), '직접/미지정') AS seller_nm,
          COUNT(*) AS cnt,
          IFNULL(SUM(CAST(REPLACE(IFNULL(installment_principal, '0'), ',', '') AS UNSIGNED)), 0) AS total_principal
        FROM activation_log
        WHERE ${actTestWhere} ${actPeriodWhere}
        GROUP BY seller_nm
        ORDER BY cnt DESC
        LIMIT 10
      `, actPeriodParams);
      result.sellerRanking = sellerRows.map(r => ({
        seller_nm: r.seller_nm,
        cnt: Number(r.cnt) || 0,
        total_principal: Number(r.total_principal) || 0
      }));
    } catch (err) {
      console.error('getPortalDashboardStats activation error:', err.message);
    }

    // 2. 어플(APP) 가입 · 접속 · 포인트 지표
    try {
      const userTestWhere = excludeTest ? "IFNULL(test_yn, 'N') = 'N'" : '1=1';
      const [uRows] = await db.query(`
        SELECT
          COUNT(*) AS totalUsers,
          SUM(CASE WHEN app_join_yn = 'Y' THEN 1 ELSE 0 END) AS joinedUsers,
          SUM(CASE WHEN IFNULL(app_join_yn, 'N') != 'Y' THEN 1 ELSE 0 END) AS notJoinedUsers,
          SUM(CASE WHEN app_join_yn = 'Y' AND last_login_dt IS NOT NULL AND last_login_dt != '' AND last_login_dt != '0000-00-00 00:00:00' AND LEFT(last_login_dt, 7) = DATE_FORMAT(CURDATE(), '%Y-%m') THEN 1 ELSE 0 END) AS thisMonthActiveCount,
          SUM(CASE WHEN app_join_yn = 'Y' AND last_login_dt IS NOT NULL AND LEFT(last_login_dt, 10) = DATE_FORMAT(CURDATE(), '%Y-%m-%d') THEN 1 ELSE 0 END) AS todayActiveCount,
          SUM(CASE WHEN app_join_yn = 'Y' AND last_login_dt IS NOT NULL AND last_login_dt != '0000-00-00 00:00:00' AND STR_TO_DATE(LEFT(last_login_dt, 19), '%Y-%m-%d %H:%i:%s') >= DATE_SUB(CURDATE(), INTERVAL 7 DAY) THEN 1 ELSE 0 END) AS recent7dActiveCount,
          SUM(CASE WHEN app_join_yn = 'Y' AND join_dt IS NOT NULL AND LEFT(join_dt, 7) = DATE_FORMAT(CURDATE(), '%Y-%m') THEN 1 ELSE 0 END) AS thisMonthNewJoinCount,
          SUM(CASE WHEN app_join_yn = 'Y' AND (last_login_dt IS NULL OR last_login_dt = '' OR last_login_dt = '0000-00-00 00:00:00' OR STR_TO_DATE(LEFT(last_login_dt, 19), '%Y-%m-%d %H:%i:%s') < DATE_SUB(CURDATE(), INTERVAL 30 DAY)) THEN 1 ELSE 0 END) AS dormant30Count,
          SUM(CASE WHEN app_join_yn = 'Y' AND (last_login_dt IS NULL OR last_login_dt = '' OR last_login_dt = '0000-00-00 00:00:00') THEN 1 ELSE 0 END) AS neverLoggedInCount,
          IFNULL(SUM(CASE WHEN app_join_yn = 'Y' THEN IFNULL(point, 0) ELSE 0 END), 0) AS totalPoints,
          IFNULL(AVG(CASE WHEN app_join_yn = 'Y' THEN IFNULL(point, 0) END), 0) AS avgPoints
        FROM app_user
        WHERE ${userTestWhere}
      `);
      const u = uRows[0] || {};
      const totU = Number(u.totalUsers) || 0;
      const joinU = Number(u.joinedUsers) || 0;
      result.appUsers = {
        totalUsers: totU,
        joinedUsers: joinU,
        notJoinedUsers: Number(u.notJoinedUsers) || 0,
        joinRate: totU > 0 ? Math.round((joinU / totU) * 1000) / 10 : 0,
        thisMonthActiveCount: Number(u.thisMonthActiveCount) || 0,
        todayActiveCount: Number(u.todayActiveCount) || 0,
        recent7dActiveCount: Number(u.recent7dActiveCount) || 0,
        thisMonthNewJoinCount: Number(u.thisMonthNewJoinCount) || 0,
        dormant30Count: Number(u.dormant30Count) || 0,
        neverLoggedInCount: Number(u.neverLoggedInCount) || 0,
        totalPoints: Number(u.totalPoints) || 0,
        avgPoints: Math.round(Number(u.avgPoints) || 0)
      };

      // 일별 최근 접속 & 신규 가입 추이 (최근 30일 또는 선택 기간)
      const appStart = !range.isAll ? range.start : (() => {
        const d = new Date();
        d.setDate(d.getDate() - 29);
        return d.toISOString().slice(0, 10);
      })();
      const appEnd = !range.isAll ? range.end : new Date().toISOString().slice(0, 10);

      const [loginTrendRows] = await db.query(`
        SELECT LEFT(last_login_dt, 10) AS dt, COUNT(*) AS cnt
        FROM app_user
        WHERE ${userTestWhere} AND app_join_yn = 'Y'
          AND last_login_dt IS NOT NULL AND last_login_dt != '' AND last_login_dt != '0000-00-00 00:00:00'
          AND LEFT(last_login_dt, 10) BETWEEN ? AND ?
        GROUP BY LEFT(last_login_dt, 10)
        ORDER BY dt ASC
      `, [appStart, appEnd]);

      const [joinTrendRows] = await db.query(`
        SELECT LEFT(join_dt, 10) AS dt, COUNT(*) AS cnt
        FROM app_user
        WHERE ${userTestWhere} AND app_join_yn = 'Y'
          AND join_dt IS NOT NULL AND join_dt != '' AND join_dt != '0000-00-00 00:00:00'
          AND LEFT(join_dt, 10) BETWEEN ? AND ?
        GROUP BY LEFT(join_dt, 10)
        ORDER BY dt ASC
      `, [appStart, appEnd]);

      const appMap = new Map();
      for (const r of loginTrendRows) {
        appMap.set(r.dt, { dt: r.dt, activeCnt: Number(r.cnt) || 0, joinCnt: 0 });
      }
      for (const r of joinTrendRows) {
        const cur = appMap.get(r.dt) || { dt: r.dt, activeCnt: 0, joinCnt: 0 };
        cur.joinCnt = Number(r.cnt) || 0;
        appMap.set(r.dt, cur);
      }
      result.appActivityTrend = Array.from(appMap.values()).sort((a, b) => a.dt.localeCompare(b.dt));
    } catch (err) {
      console.error('getPortalDashboardStats app_user error:', err.message);
    }

    // 3. 알림톡 / 문자 발송 통계 & 배치 스케줄 현황
    try {
      const msgPeriodWhere = !range.isAll ? 'AND DATE(sent_at) BETWEEN ? AND ?' : '';
      const msgParams = !range.isAll ? [range.start, range.end] : [];

      const [msgRows] = await db.query(`
        SELECT
          SUM(CASE WHEN IFNULL(is_test, 'N') = 'N' THEN 1 ELSE 0 END) AS periodTotal,
          SUM(CASE WHEN IFNULL(is_test, 'N') = 'N' AND status = 'SUCCESS' THEN 1 ELSE 0 END) AS periodSuccess,
          SUM(CASE WHEN IFNULL(is_test, 'N') = 'N' AND status != 'SUCCESS' THEN 1 ELSE 0 END) AS periodFail,
          SUM(CASE WHEN IFNULL(is_test, 'N') = 'N' AND msg_type = 'ALIMTALK' THEN 1 ELSE 0 END) AS alimtalkCount,
          SUM(CASE WHEN IFNULL(is_test, 'N') = 'N' AND msg_type != 'ALIMTALK' THEN 1 ELSE 0 END) AS smsCount,
          SUM(CASE WHEN IFNULL(is_test, 'N') = 'N' AND send_source = 'BATCH' THEN 1 ELSE 0 END) AS batchCount,
          SUM(CASE WHEN IFNULL(is_test, 'N') = 'N' AND IFNULL(send_source, 'MANUAL') != 'BATCH' THEN 1 ELSE 0 END) AS manualCount,
          SUM(CASE WHEN is_test = 'Y' THEN 1 ELSE 0 END) AS testCount
        FROM sms_log
        WHERE 1=1 ${msgPeriodWhere}
      `, msgParams);
      const m = msgRows[0] || {};
      const mTot = Number(m.periodTotal) || 0;
      const mOk = Number(m.periodSuccess) || 0;
      result.messaging = {
        periodTotal: mTot,
        periodSuccess: mOk,
        periodFail: Number(m.periodFail) || 0,
        successRate: mTot > 0 ? Math.round((mOk / mTot) * 1000) / 10 : 0,
        alimtalkCount: Number(m.alimtalkCount) || 0,
        smsCount: Number(m.smsCount) || 0,
        batchCount: Number(m.batchCount) || 0,
        manualCount: Number(m.manualCount) || 0,
        testCount: Number(m.testCount) || 0
      };

      const msgDtExpr = range.groupByMonth ? "DATE_FORMAT(sent_at, '%Y-%m')" : "DATE_FORMAT(sent_at, '%Y-%m-%d')";
      const [msgTrendRows] = await db.query(`
        SELECT
          ${msgDtExpr} AS dt,
          SUM(CASE WHEN msg_type = 'ALIMTALK' THEN 1 ELSE 0 END) AS alimtalkCnt,
          SUM(CASE WHEN msg_type != 'ALIMTALK' THEN 1 ELSE 0 END) AS smsCnt,
          SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS successCnt,
          SUM(CASE WHEN status != 'SUCCESS' THEN 1 ELSE 0 END) AS failCnt
        FROM sms_log
        WHERE IFNULL(is_test, 'N') = 'N' ${msgPeriodWhere}
        GROUP BY ${msgDtExpr}
        ORDER BY dt ASC
        LIMIT 60
      `, msgParams);
      result.messagingTrend = msgTrendRows.map(r => ({
        dt: r.dt,
        alimtalkCnt: Number(r.alimtalkCnt) || 0,
        smsCnt: Number(r.smsCnt) || 0,
        successCnt: Number(r.successCnt) || 0,
        failCnt: Number(r.failCnt) || 0
      }));

      const [katSchedRows] = await db.query("SELECT COUNT(*) AS cnt FROM alimtalk_template WHERE use_yn = 'Y' AND kakao_status = '승인완료'");
      const [smsSchedRows] = await db.query("SELECT COUNT(*) AS cnt FROM sms_template WHERE use_yn = 'Y'");
      const actKat = Number((katSchedRows[0] || {}).cnt) || 0;
      const actSms = Number((smsSchedRows[0] || {}).cnt) || 0;
      result.schedules = {
        activeAlimtalkCount: actKat,
        activeSmsCount: actSms,
        totalActiveCount: actKat + actSms
      };

      const [batchRows] = await db.query(`
        SELECT channel_type, template_name, trigger_type, target_count, success_count, fail_count, status, DATE_FORMAT(executed_at, '%Y-%m-%d %H:%i') AS executed_at
        FROM notification_batch_log
        ORDER BY executed_at DESC
        LIMIT 8
      `);
      result.recentBatches = batchRows || [];
    } catch (err) {
      console.error('getPortalDashboardStats messaging error:', err.message);
    }

    return result;
  }
};

module.exports = StatsModel;

