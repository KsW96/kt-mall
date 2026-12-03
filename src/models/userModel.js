const db = require('../config/db');

// In-Memory Fallback용 Mock 데이터셋 (DB 미연결 시)
let mockUsers = [];

const UserModel = {
  /**
   * 엑셀 파싱된 어플 회원 목록 대량 UPSERT (Bulk Insert / Update)
   * - 동일 (birth_dt + phone) 또는 동일 un을 가진 기존 회원이 있으면 어플 가입('Y') 및 앱 정보로 매칭 업데이트
   */
  async bulkUpsertUsers(userList) {
    if (!userList || userList.length === 0) {
      return { total: 0, affectedRows: 0 };
    }

    // 1. MySQL 연결 모드 (트랜잭션 적용: 실패/인젝션 시 전체 롤백)
    if (db.getDbStatus().connected) {
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        const CHUNK_SIZE = 500;
        let totalAffected = 0;

        for (let i = 0; i < userList.length; i += CHUNK_SIZE) {
          const chunk = userList.slice(i, i + CHUNK_SIZE);

          // 만약 이미 un을 가진 기존 행이 따로 존재하는데, 개통이력으로 생성된 (birth_dt, phone, un IS NULL) 가짜 중복 행이 있다면 충돌 방지를 위해 사전 정리
          const uns = chunk.map(u => u.un).filter(Boolean);
          if (uns.length > 0) {
            await connection.query(`
              DELETE u_stub FROM app_user u_stub
              INNER JOIN app_user u_app
                ON u_stub.no != u_app.no
               AND u_stub.un IS NULL
               AND u_app.un IN (?)
               AND u_stub.phone = u_app.phone
               AND IFNULL(u_stub.birth_dt, '') = IFNULL(u_app.birth_dt, '')
            `, [uns]);
          }

          // 생년월일이 NULL이었던 기존 미가입 개통 고객이 휴대폰번호가 일치하는 경우 생년월일/앱정보 매칭을 위해 사전 보정
          // (이미 동일 (birth_dt, phone) 행이 존재하면 중복 충돌 방지를 위해 birth_dt IS NULL 미가입 더미 행만 정리)
          for (const u of chunk) {
            if (u.phone && u.birth_dt) {
              const [dupCheck] = await connection.query(
                `SELECT no FROM app_user WHERE birth_dt = ? AND phone = ? LIMIT 1`,
                [u.birth_dt, u.phone]
              );
              if (dupCheck.length > 0) {
                await connection.query(
                  `DELETE FROM app_user WHERE un IS NULL AND birth_dt IS NULL AND phone = ? AND IFNULL(test_yn, 'N') = 'N'`,
                  [u.phone]
                );
              } else {
                await connection.query(`
                  UPDATE app_user
                  SET birth_dt = ?
                  WHERE un IS NULL AND birth_dt IS NULL AND phone = ? AND IFNULL(test_yn, 'N') = 'N'
                  LIMIT 1
                `, [u.birth_dt, u.phone]);
              }
            } else if (u.phone && !u.birth_dt) {
              // 회원 엑셀에 생년월일이 비어있고 기존 개통 고객(un IS NULL)에 생년월일이 있으면 승계 후 중복 더미 정리
              const [stubRows] = await connection.query(
                `SELECT no, birth_dt FROM app_user
                 WHERE un IS NULL AND phone = ? AND birth_dt IS NOT NULL AND birth_dt != '' AND IFNULL(test_yn, 'N') = 'N'
                 ORDER BY (nm = ?) DESC, no DESC LIMIT 1`,
                [u.phone, u.nm || '']
              );
              if (stubRows.length > 0) {
                const [conflict] = await connection.query(
                  `SELECT no FROM app_user WHERE birth_dt = ? AND phone = ? AND no != ? LIMIT 1`,
                  [stubRows[0].birth_dt, u.phone, stubRows[0].no]
                );
                if (conflict.length === 0) {
                  u.birth_dt = stubRows[0].birth_dt;
                  await connection.query(`DELETE FROM app_user WHERE no = ?`, [stubRows[0].no]);
                }
              }
            }
          }

          const values = chunk.map(u => [
            u.un || null,
            u.nm,
            u.point || 0,
            u.birth_dt || null,
            u.phone || null,
            u.memo || null,
            u.join_dt || null,
            u.last_login_dt || null,
            u.app_join_yn || 'Y',
            u.approval_yn || 'Y',
            u.status || 'I'
          ]);

          const sql = `
            INSERT INTO app_user (un, nm, point, birth_dt, phone, memo, join_dt, last_login_dt, app_join_yn, approval_yn, status)
            VALUES ?
            ON DUPLICATE KEY UPDATE
              un = COALESCE(VALUES(un), app_user.un),
              nm = VALUES(nm),
              point = VALUES(point),
              birth_dt = COALESCE(VALUES(birth_dt), app_user.birth_dt),
              phone = COALESCE(VALUES(phone), app_user.phone),
              memo = COALESCE(VALUES(memo), app_user.memo),
              join_dt = COALESCE(VALUES(join_dt), app_user.join_dt),
              last_login_dt = COALESCE(VALUES(last_login_dt), app_user.last_login_dt),
              app_join_yn = 'Y',
              approval_yn = VALUES(approval_yn),
              status = VALUES(status)
          `;

          const [result] = await connection.query(sql, [values]);
          totalAffected += result.affectedRows;
        }

        await connection.commit();

        return {
          total: userList.length,
          affectedRows: totalAffected
        };
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
    }

    // 2. Mock Fallback 모드
    for (const u of userList) {
      const idx = mockUsers.findIndex(m =>
        (u.un && m.un === u.un) ||
        (u.phone && m.phone === u.phone && (u.birth_dt || '') === (m.birth_dt || ''))
      );
      if (idx >= 0) {
        mockUsers[idx] = {
          ...mockUsers[idx],
          ...u,
          un: u.un || mockUsers[idx].un || null,
          app_join_yn: 'Y'
        };
      } else {
        const nextNo = (mockUsers.length > 0 ? Math.max(...mockUsers.map(m => m.no || 0)) : 0) + 1;
        mockUsers.push({
          no: nextNo,
          ...u,
          un: u.un || null,
          app_join_yn: 'Y'
        });
      }
    }
    return {
      total: userList.length,
      affectedRows: userList.length
    };
  },

  /**
   * 개통 이력(activation_log) 데이터로부터 회원(app_user) 자동 등록/동기화
   * - 개통한 모든 고객을 회원 테이블에 등록하되, 신규 등록 시 app_join_yn = 'N'(미가입)으로 설정
   * - 이미 등록된 회원(앱 가입 'Y' 등)인 경우 기존 앱 가입 상태와 포인트를 그대로 보존
   */
  async syncUsersFromActivations(logList) {
    if (!logList || logList.length === 0) {
      return { syncedCount: 0 };
    }

    // 유효한 고객명 + 개통번호 추출 및 (birth_dt + phone) 기준 중복 제거
    const uniqueCustomersMap = new Map();
    for (const log of logList) {
      const nm = (log.cust_nm || '').trim();
      const phone = (log.phone_num || '').trim();
      const birth_dt = log.birth_dt ? String(log.birth_dt).trim() : null;

      if (!nm || !phone) continue;
      const key = `${birth_dt || ''}|${phone}`;
      if (!uniqueCustomersMap.has(key)) {
        uniqueCustomersMap.set(key, {
          nm: nm.slice(0, 50),
          birth_dt: birth_dt ? birth_dt.slice(0, 6) : null,
          phone: phone.slice(0, 20)
        });
      }
    }

    const customers = Array.from(uniqueCustomersMap.values());
    if (customers.length === 0) {
      return { syncedCount: 0 };
    }

    // 1. MySQL 연결 모드
    if (db.getDbStatus().connected) {
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        const withBirth = customers.filter(c => c.birth_dt !== null && c.birth_dt !== '');
        const withBirthPhones = new Set(withBirth.map(c => c.phone));
        const withoutBirth = customers.filter(c => !c.birth_dt && !withBirthPhones.has(c.phone));
        let syncedCount = 0;

        // 1-A. 생년월일 + 휴대폰번호가 모두 있는 고객 (uk_user_birth_phone 기준 안전한 UPSERT)
        const CHUNK_SIZE = 500;
        for (let i = 0; i < withBirth.length; i += CHUNK_SIZE) {
          const chunk = withBirth.slice(i, i + CHUNK_SIZE);
          const chunkPhones = Array.from(new Set(chunk.map(c => c.phone).filter(Boolean)));
          if (chunkPhones.length > 0) {
            // 기존에 생년월일 없이(NULL) 등록된 미가입 개통 고객 더미 행이 있으면 중복 방지를 위해 정리
            await connection.query(
              `DELETE FROM app_user WHERE un IS NULL AND (birth_dt IS NULL OR birth_dt = '') AND phone IN (?) AND IFNULL(test_yn, 'N') = 'N'`,
              [chunkPhones]
            );
          }
          const values = chunk.map(c => [
            null,       // un (앱 미가입이므로 NULL)
            c.nm,       // nm
            0,          // point
            c.birth_dt, // birth_dt
            c.phone,    // phone
            'N',        // app_join_yn (기본 미가입)
            'Y',        // approval_yn
            'I'         // status
          ]);

          const sql = `
            INSERT INTO app_user (un, nm, point, birth_dt, phone, app_join_yn, approval_yn, status)
            VALUES ?
            ON DUPLICATE KEY UPDATE
              nm = COALESCE(app_user.nm, VALUES(nm))
          `;
          const [res] = await connection.query(sql, [values]);
          syncedCount += res.affectedRows;
        }

        // 1-B. 생년월일이 없는 고객은 휴대폰번호 중복 체크 후 미존재 시에만 삽입
        for (const c of withoutBirth) {
          const [exists] = await connection.query(
            'SELECT no FROM app_user WHERE phone = ? LIMIT 1',
            [c.phone]
          );
          if (!exists || exists.length === 0) {
            await connection.query(
              `INSERT INTO app_user (un, nm, point, birth_dt, phone, app_join_yn, approval_yn, status)
               VALUES (NULL, ?, 0, NULL, ?, 'N', 'Y', 'I')`,
              [c.nm, c.phone]
            );
            syncedCount++;
          }
        }

        await connection.commit();
        return { syncedCount, totalUnique: customers.length };
      } catch (err) {
        await connection.rollback();
        console.error('UserModel.syncUsersFromActivations Error:', err.message);
        throw err;
      } finally {
        connection.release();
      }
    }

    // 2. Mock Fallback 모드
    let syncedCount = 0;
    for (const c of customers) {
      const exists = mockUsers.find(m =>
        m.phone === c.phone && (c.birth_dt ? m.birth_dt === c.birth_dt : true)
      );
      if (!exists) {
        const nextNo = (mockUsers.length > 0 ? Math.max(...mockUsers.map(m => m.no || 0)) : 0) + 1;
        mockUsers.push({
          no: nextNo,
          un: null,
          nm: c.nm,
          point: 0,
          birth_dt: c.birth_dt,
          phone: c.phone,
          memo: null,
          join_dt: null,
          last_login_dt: null,
          app_join_yn: 'N',
          approval_yn: 'Y',
          status: 'I'
        });
        syncedCount++;
      }
    }

    return { syncedCount, totalUnique: customers.length };
  },

  /**
   * 회원 목록 조회 (페이징, 검색 조건 구분, 어플 가입여부 필터, 가입일자 기간 검색)
   */
  async findAll({ page = 1, limit = 15, keyword = '', searchType = 'all', appJoinYn = '', status = '', startDate = '', endDate = '', testFilter = 'exclude' }) {
    const offset = (page - 1) * limit;

    if (db.getDbStatus().connected) {
      try {
        let whereClauses = [];
        let params = [];

        if (testFilter === 'only') {
          whereClauses.push("test_yn = 'Y'");
        } else if (testFilter !== 'include') {
          whereClauses.push("IFNULL(test_yn, 'N') = 'N'");
        }

        if (keyword) {
          const pattern = `%${keyword}%`;
          if (searchType === 'nm') {
            whereClauses.push('nm LIKE ?');
            params.push(pattern);
          } else if (searchType === 'phone') {
            whereClauses.push('phone LIKE ?');
            params.push(pattern);
          } else if (searchType === 'un') {
            whereClauses.push('CAST(un AS CHAR) LIKE ?');
            params.push(pattern);
          } else {
            // all
            whereClauses.push('(nm LIKE ? OR phone LIKE ? OR CAST(un AS CHAR) LIKE ?)');
            params.push(pattern, pattern, pattern);
          }
        }

        if (appJoinYn === 'Y' || appJoinYn === 'N') {
          whereClauses.push('app_join_yn = ?');
          params.push(appJoinYn);
        }

        if (status) {
          whereClauses.push('status = ?');
          params.push(status);
        }

        // 가입일자(join_dt) 기간 검색
        if (startDate) {
          whereClauses.push('join_dt >= ?');
          params.push(`${startDate} 00:00:00`);
        }
        if (endDate) {
          whereClauses.push('join_dt <= ?');
          params.push(`${endDate} 23:59:59`);
        }

        const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

        // 총 회원 수
        const [countResult] = await db.query(`SELECT COUNT(*) as total FROM app_user ${whereSql}`, params);
        const total = countResult[0]?.total || 0;

        // 목록 조회 (기본키 no 최신순 DESC 정렬)
        const [rows] = await db.query(
          `SELECT 
             no,
             un,
             nm,
             point,
             birth_dt,
             phone,
             app_join_yn,
             status,
             approval_yn,
             memo,
             COALESCE(DATE_FORMAT(join_dt, '%Y-%m-%d %H:%i:%s'), join_dt) as join_dt,
             COALESCE(DATE_FORMAT(last_login_dt, '%Y-%m-%d %H:%i:%s'), last_login_dt) as last_login_dt,
             (
               SELECT MAX(a.opening_dt)
               FROM activation_log a
               WHERE a.phone_num = app_user.phone
                 AND IFNULL(a.test_yn, 'N') = 'N'
                 AND a.opening_dt IS NOT NULL AND a.opening_dt != ''
             ) AS latest_opening_dt,
             DATEDIFF(
               CURDATE(),
               STR_TO_DATE(
                 (
                   SELECT MAX(a.opening_dt)
                   FROM activation_log a
                   WHERE a.phone_num = app_user.phone
                     AND IFNULL(a.test_yn, 'N') = 'N'
                     AND a.opening_dt IS NOT NULL AND a.opening_dt != ''
                 ),
                 '%Y-%m-%d'
               )
             ) AS days_since_opening
           FROM app_user ${whereSql}
           ORDER BY
             GREATEST(
               IFNULL(NULLIF(join_dt, '0000-00-00 00:00:00'), ''),
               IFNULL(NULLIF(last_login_dt, '0000-00-00 00:00:00'), '')
             ) DESC,
             no DESC
           LIMIT ? OFFSET ?`,
          [...params, parseInt(limit, 10), parseInt(offset, 10)]
        );

        return {
          items: rows,
          total,
          page: parseInt(page, 10),
          limit: parseInt(limit, 10),
          totalPages: Math.ceil(total / limit)
        };
      } catch (err) {
        console.error('MySQL UserModel.findAll Error:', err.message);
      }
    }

    // Mock Fallback
    let filtered = [...mockUsers];
    if (keyword) {
      const kw = keyword.toLowerCase();
      filtered = filtered.filter(u => {
        if (searchType === 'nm') return u.nm && u.nm.toLowerCase().includes(kw);
        if (searchType === 'phone') return u.phone && u.phone.includes(kw);
        if (searchType === 'un') return u.un && String(u.un).includes(kw);
        return (u.nm && u.nm.toLowerCase().includes(kw)) || (u.phone && u.phone.includes(kw)) || (u.un && String(u.un).includes(kw));
      });
    }
    if (appJoinYn === 'Y' || appJoinYn === 'N') {
      filtered = filtered.filter(u => (u.app_join_yn || 'N') === appJoinYn);
    }
    if (status) {
      filtered = filtered.filter(u => u.status === status);
    }
    if (startDate) {
      filtered = filtered.filter(u => u.join_dt && u.join_dt >= `${startDate} 00:00:00`);
    }
    if (endDate) {
      filtered = filtered.filter(u => u.join_dt && u.join_dt <= `${endDate} 23:59:59`);
    }

    // 최신 가입일시/최종접속일시 DESC -> 기본키(no) DESC 정렬
    filtered.sort((a, b) => {
      const dtA = [a.join_dt, a.last_login_dt].filter(v => v && v !== '0000-00-00 00:00:00').sort().pop() || '';
      const dtB = [b.join_dt, b.last_login_dt].filter(v => v && v !== '0000-00-00 00:00:00').sort().pop() || '';
      if (dtA !== dtB) return dtB.localeCompare(dtA);
      return (b.no || 0) - (a.no || 0);
    });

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
   * 회원 통계 (총원, 어플 가입 회원, 어플 미가입 회원, 활동/탈퇴, 총 포인트, 최신 업로드 일시)
   */
  async getStats() {
    let lastUploadDt = '-';

    if (db.getDbStatus().connected) {
      try {
        // 1. sys_config 에서 MEMBER_EXCEL 최근 업로드 일시 확인
        try {
          const [cfgRows] = await db.query("SELECT item_value FROM sys_config WHERE group_code = 'UPLOAD_META' AND item_code = 'MEMBER_EXCEL'");
          if (cfgRows && cfgRows[0] && cfgRows[0].item_value && cfgRows[0].item_value !== '-') {
            lastUploadDt = cfgRows[0].item_value;
          }
        } catch (e) {}

        const [rows] = await db.query(`
          SELECT 
            COUNT(*) as totalUsers,
            COUNT(CASE WHEN app_join_yn = 'Y' THEN 1 END) as appJoinedUsers,
            COUNT(CASE WHEN app_join_yn = 'N' THEN 1 END) as appNotJoinedUsers,
            COUNT(CASE WHEN status = 'I' THEN 1 END) as activeUsers,
            COUNT(CASE WHEN status = 'O' THEN 1 END) as inactiveUsers,
            IFNULL(SUM(CASE WHEN status = 'I' THEN point ELSE 0 END), 0) as totalPoints
          FROM app_user
          WHERE IFNULL(test_yn, 'N') = 'N'
        `);
        const s = rows[0] || {};
        return {
          totalUsers: Number(s.totalUsers) || 0,
          appJoinedUsers: Number(s.appJoinedUsers) || 0,
          appNotJoinedUsers: Number(s.appNotJoinedUsers) || 0,
          activeUsers: Number(s.activeUsers) || 0,
          inactiveUsers: Number(s.inactiveUsers) || 0,
          totalPoints: Number(s.totalPoints) || 0,
          lastUploadDt
        };
      } catch (err) {
        console.error('MySQL UserModel.getStats Error:', err.message);
      }
    }

    try {
      const SystemModel = require('./systemModel');
      const allConfigs = await SystemModel.getAllConfigs({});
      const memberCfg = allConfigs.find(c => c.group_code === 'UPLOAD_META' && c.item_code === 'MEMBER_EXCEL');
      if (memberCfg && memberCfg.item_value && memberCfg.item_value !== '-') {
        lastUploadDt = memberCfg.item_value;
      }
    } catch (e) {}

    return {
      totalUsers: mockUsers.length,
      appJoinedUsers: mockUsers.filter(u => u.app_join_yn === 'Y').length,
      appNotJoinedUsers: mockUsers.filter(u => (u.app_join_yn || 'N') === 'N').length,
      activeUsers: mockUsers.filter(u => u.status === 'I').length,
      inactiveUsers: mockUsers.filter(u => u.status === 'O').length,
      totalPoints: mockUsers.filter(u => u.status === 'I').reduce((acc, u) => acc + (u.point || 0), 0),
      lastUploadDt
    };
  },

  /**
   * 특정 회원 1건 상세 조회 (기본키 no 우선, 없으면 고객 고유번호 un으로 조회)
   */
  async findByUn(idOrUn) {
    if (db.getDbStatus().connected) {
      const [rowsByNo] = await db.query('SELECT * FROM app_user WHERE no = ?', [idOrUn]);
      if (rowsByNo && rowsByNo.length > 0) return rowsByNo[0];

      const [rowsByUn] = await db.query('SELECT * FROM app_user WHERE un = ?', [idOrUn]);
      return rowsByUn && rowsByUn.length > 0 ? rowsByUn[0] : null;
    }

    const user = mockUsers.find(u => String(u.no) === String(idOrUn) || (u.un && String(u.un) === String(idOrUn)));
    return user || null;
  },

  /**
   * 특정 회원 정보 수정 (기본키 no 또는 un 기준)
   */
  async updateUser(idOrUn, { nm, birth_dt, phone, point, memo, app_join_yn, approval_yn, status }) {
    const targetUser = await this.findByUn(idOrUn);
    if (!targetUser) {
      return { affectedRows: 0 };
    }

    const nextAppJoinYn = (app_join_yn === 'Y' || app_join_yn === 'N')
      ? app_join_yn
      : (targetUser.app_join_yn || (targetUser.un ? 'Y' : 'N'));

    if (db.getDbStatus().connected) {
      const sql = `
        UPDATE app_user
        SET 
          nm = ?,
          birth_dt = ?,
          phone = ?,
          point = ?,
          memo = ?,
          app_join_yn = ?,
          approval_yn = ?,
          status = ?
        WHERE no = ?
      `;
      const [result] = await db.query(sql, [
        nm ? nm.trim() : '',
        birth_dt ? birth_dt.trim() : null,
        phone ? phone.trim() : null,
        parseInt(point, 10) || 0,
        memo ? memo.trim() : null,
        nextAppJoinYn,
        approval_yn ? approval_yn.trim() : 'Y',
        status === 'O' ? 'O' : 'I',
        targetUser.no
      ]);
      return { affectedRows: result.affectedRows };
    }

    const idx = mockUsers.findIndex(u => String(u.no) === String(targetUser.no));
    if (idx >= 0) {
      mockUsers[idx] = {
        ...mockUsers[idx],
        nm,
        birth_dt,
        phone,
        point: parseInt(point, 10) || 0,
        memo,
        app_join_yn: nextAppJoinYn,
        approval_yn,
        status: status === 'O' ? 'O' : 'I'
      };
      return { affectedRows: 1 };
    }
    return { affectedRows: 0 };
  },

  /**
   * 특정 회원 1건 삭제 (기본키 no 또는 un 기준)
   */
  async deleteByUn(idOrUn) {
    const targetUser = await this.findByUn(idOrUn);
    if (!targetUser) {
      return { affectedRows: 0 };
    }

    if (db.getDbStatus().connected) {
      const [result] = await db.query('DELETE FROM app_user WHERE no = ?', [targetUser.no]);
      return { affectedRows: result.affectedRows };
    }

    const prevLen = mockUsers.length;
    mockUsers = mockUsers.filter(u => String(u.no) !== String(targetUser.no));
    return { affectedRows: prevLen - mockUsers.length };
  },

  /**
   * 회원 데이터 전체 삭제 (TRUNCATE) 및 PK 1번부터 리셋
   */
  async clearAllUsers() {
    if (db.getDbStatus().connected) {
      await db.query('TRUNCATE TABLE app_user');
      return { success: true };
    }

    mockUsers = [];
    return { success: true };
  }
};

module.exports = UserModel;

