const fs = require('fs');
const ActivationModel = require('../models/activationModel');
const UserModel = require('../models/userModel');
const SystemModel = require('../models/systemModel');
const ErrorLogModel = require('../models/errorLogModel');
const { scanRowsForInjection } = require('../utils/security');
const { parseActivationExcel } = require('../utils/excelParser');
const { parseMoney } = require('../utils/masking');
const db = require('../config/db');

const activationController = {
  /**
   * 개통 이력 목록 페이지 렌더링
   */
  async getActivationListPage(req, res) {
    try {
      const page = parseInt(req.query.page, 10) || 1;
      const limit = parseInt(req.query.limit, 10) || 20;
      const keyword = (req.query.keyword || '').trim();
      const searchType = (req.query.searchType || 'all').trim();
      const agency_cd = (req.query.agency_cd || '').trim();
      const startDate = (req.query.startDate || '').trim();
      const endDate = (req.query.endDate || '').trim();
      const testFilter = (req.query.testFilter || 'exclude').trim();

      const result = await ActivationModel.findAll({ page, limit, keyword, searchType, agency_cd, startDate, endDate, testFilter });
      const stats = await ActivationModel.getStats();
      const dbStatus = db.getDbStatus();

      const items = result.items.map(item => ({
        ...item,
        installment_principal_num: parseMoney(item.installment_principal)
      }));

      res.render('activations', {
        title: '개통 이력 관리',
        activeMenu: 'activations',
        baseUrl: '/activations',
        items,
        pagination: {
          page: result.page,
          limit: result.limit,
          total: result.total,
          totalPages: result.totalPages
        },
        filters: { keyword, searchType, agency_cd, startDate, endDate, testFilter },
        stats,
        parseMoney,
        dbStatus
      });
    } catch (err) {
      console.error('개통 이력 조회 에러:', err);
      res.status(500).send('개통 이력 로드 중 오류가 발생했습니다: ' + err.message);
    }
  },

  /**
   * 개통 엑셀 업로드 처리 (보안 인젝션 검사 및 트랜잭션 롤백, 에러 로깅 연동)
   */
  async uploadExcel(req, res) {
    if (!req.file) {
      return res.status(400).json({ success: false, message: '업로드할 엑셀 파일이 없습니다.' });
    }

    const filePath = req.file.path;
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
    const originalFileName = req.file.originalname || 'unknown.xlsx';

    try {
      // 1. 엑셀 파일 파싱 및 데이터 전처리
      const parseResult = parseActivationExcel(filePath);

      if (parseResult.formatMismatch) {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        return res.status(400).json({
          success: false,
          formatMismatch: true,
          errorType: 'FORMAT_MISMATCH',
          detectedType: parseResult.detectedType,
          detectedName: parseResult.detectedName,
          expectedType: parseResult.expectedType,
          expectedName: parseResult.expectedName,
          title: '엑셀 파일 포맷 불일치',
          message: parseResult.message,
          suggestion: parseResult.suggestion,
          detectedHeaders: parseResult.detectedHeaders || [],
          expectedColumns: parseResult.expectedColumns || []
        });
      }

      const { logs, totalRows, errors } = parseResult;

      if (!logs || logs.length === 0) {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        return res.status(400).json({
          success: false,
          formatMismatch: true,
          errorType: 'EMPTY_OR_INVALID',
          title: '개통 이력 데이터 없음',
          message: '유효한 개통 이력 데이터 행을 찾을 수 없습니다. (고객명, 개통번호 확인 필요)',
          suggestion: '통신사 원본 80개 컬럼 엑셀 파일인지 확인해 주세요.',
          detectedHeaders: parseResult.detectedHeaders || [],
          expectedColumns: ['관리코드', '개통일', '모델명', '고객명', '개통번호']
        });
      }

      // 1. SQL Injection 및 악성 스크립트 정밀 스캔
      const scanResult = scanRowsForInjection(logs);
      if (scanResult.detected) {
        const v = scanResult.violation;
        console.warn(`🚨 [Security Alert] 개통 엑셀 업로드 중 보안 위협 감지: [${v.patternName}] 패턴 (행: ${v.rowNumber}, 컬럼: ${v.field})`);

        // 에러 로그 테이블(upload_error_log)에 기록 후 업로드 원천 차단
        await ErrorLogModel.createLog({
          upload_type_cd: 'ACTIVATION',
          file_nm: originalFileName,
          err_cd: v.type, // 'SQL_INJECTION' or 'SCRIPT_INJECTION'
          err_msg: `보안 위협 감지: [${v.patternName}] 패턴이 ${v.rowNumber}번째 행의 [${v.field}] 컬럼에서 발견되었습니다.`,
          err_detail: {
            rowNumber: v.rowNumber,
            field: v.field,
            pattern: v.patternName,
            matchedSnippet: v.match,
            fullValue: v.value
          },
          ip_addr: clientIp
        });

        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

        // 보안상 공격자에게 내부 상세를 노출하지 않고 관리자 문의 메시지 반환
        return res.status(400).json({
          success: false,
          message: '해당 과정에서 문제가 발생했습니다. 관리자에게 문의해 주세요.'
        });
      }

      // 2. MySQL 대량 삽입 (트랜잭션 실행)
      const result = await ActivationModel.bulkInsertActivations(logs);

      // 3. 개통 고객 전체를 회원 테이블(app_user)에 자동 동기화 (미가입 'N' 기본값, 기존 앱 가입자 보존)
      let userSyncInfo = { syncedCount: 0, totalUnique: 0 };
      try {
        userSyncInfo = await UserModel.syncUsersFromActivations(logs);
      } catch (syncErr) {
        console.warn('개통 고객 회원 테이블 자동 동기화 중 경고:', syncErr.message);
      }

      // sys_config에 개통정보 최근 업로드 일시 기록
      try {
        await SystemModel.recordUploadTime('OPEN_EXCEL');
      } catch (metaErr) {
        console.warn('sys_config 최근 업로드 일시 갱신 실패:', metaErr.message);
      }

      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }

      return res.json({
        success: true,
        totalParsed: logs.length,
        affectedRows: result.affectedRows,
        syncedUsers: userSyncInfo.totalUnique || 0,
        errors: errors.slice(0, 5),
        message: `총 ${logs.length}건의 개통 데이터가 등록되었으며, 개통 고객 ${userSyncInfo.totalUnique || 0}명이 회원 목록에 자동 동기화되었습니다.`
      });
    } catch (err) {
      console.error('개통 엑셀 업로드 처리 중 예외 발생:', err.message);

      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }

      // 에러 로그 테이블에 실패 사유 적재
      await ErrorLogModel.createLog({
        upload_type_cd: 'ACTIVATION',
        file_nm: originalFileName,
        err_cd: 'DB_EXECUTION_ERROR',
        err_msg: '개통 엑셀 일괄 저장 중 DB 예외 발생 및 트랜잭션 롤백',
        err_detail: {
          errorMessage: err.message,
          code: err.code,
          sqlState: err.sqlState,
          sqlMessage: err.sqlMessage
        },
        ip_addr: clientIp
      });

      return res.status(500).json({
        success: false,
        message: '해당 과정에서 문제가 발생했습니다. 관리자에게 문의해 주세요.'
      });
    }
  },

  /**
   * 개통 단건 상세 조회 (80개 컬럼 전체)
   */
  async getActivationDetail(req, res) {
    try {
      const { id } = req.params;
      const activation = await ActivationModel.findById(id);
      if (!activation) {
        return res.status(404).json({ success: false, message: '개통 이력 데이터를 찾을 수 없습니다.' });
      }
      return res.json({ success: true, activation });
    } catch (err) {
      console.error('개통 상세 조회 오류:', err);
      return res.status(500).json({ success: false, message: err.message });
    }
  },

  /**
   * 개통 단건 정보 수정
   */
  async updateActivation(req, res) {
    try {
      const { id } = req.params;
      const updateData = req.body;

      if (!updateData || Object.keys(updateData).length === 0) {
        return res.status(400).json({ success: false, message: '수정할 데이터가 없습니다.' });
      }

      const result = await ActivationModel.updateActivation(id, updateData);
      if (result.affectedRows === 0) {
        return res.status(404).json({ success: false, message: '수정할 개통 데이터를 찾지 못했습니다.' });
      }

      return res.json({ success: true, message: '개통 이력 정보가 성공적으로 수정되었습니다.' });
    } catch (err) {
      console.error('개통 수정 오류:', err);
      return res.status(500).json({ success: false, message: '수정 처리 중 오류가 발생했습니다: ' + err.message });
    }
  },

  /**
   * 개통 단건 삭제
   */
  async deleteActivation(req, res) {
    try {
      const { id } = req.params;
      if (!id) {
        return res.status(400).json({ success: false, message: 'ID가 필요합니다.' });
      }

      const result = await ActivationModel.deleteById(id);
      if (result.affectedRows === 0) {
        return res.status(404).json({ success: false, message: '삭제할 데이터를 찾지 못했습니다.' });
      }

      return res.json({ success: true, message: '개통 이력 데이터가 삭제되었습니다.' });
    } catch (err) {
      console.error('개통 삭제 오류:', err);
      return res.status(500).json({ success: false, message: '삭제 처리 중 오류: ' + err.message });
    }
  },

  /**
   * 개통 전체 비우기
   */
  async clearAllActivations(req, res) {
    try {
      await ActivationModel.clearAllActivations();
      return res.json({ success: true, message: '전체 개통 이력이 성공적으로 초기화되었습니다.' });
    } catch (err) {
      console.error('개통 전체 삭제 오류:', err);
      return res.status(500).json({ success: false, message: '초기화 처리 중 오류: ' + err.message });
    }
  },

  /**
   * 단발성 과거 데이터 마이그레이션 엑셀 업로드 (기존 정규 업로드와 분리)
   */
  async migratePastExcel(req, res) {
    if (!req.file) {
      return res.status(400).json({ success: false, message: '업로드된 엑셀 파일이 없습니다.' });
    }

    const filePath = req.file.path;
    const defaultYear = parseInt(req.body.defaultYear, 10) || new Date().getFullYear();

    try {
      const { migrateExcelFile } = require('../scripts/migratePastSalesExcel');
      const result = await migrateExcelFile(filePath, { defaultYear, dryRun: false });

      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (err) {
      console.error('단발성 과거 엑셀 이관 오류:', err.message);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return res.status(500).json({
        success: false,
        message: '과거 데이터 이관 중 오류가 발생했습니다: ' + err.message,
        detail: err.failedData || null
      });
    }
  },

  /**
   * 테스트 더미 데이터 1건 생성 (test_yn = 'Y')
   */
  async createTestDummy(req, res) {
    try {
      const created = await ActivationModel.createTestDummy(req.body || {});
      return res.json({
        success: true,
        data: created,
        message: `테스트 더미 데이터(${created.cust_nm} / ${created.phone_num})가 생성되었습니다.`
      });
    } catch (err) {
      console.error('테스트 더미 생성 오류:', err);
      return res.status(500).json({ success: false, message: '테스트 더미 생성 실패: ' + err.message });
    }
  },

  /**
   * 테스트 더미 데이터 일괄 삭제 (test_yn = 'Y')
   */
  async clearTestDummies(req, res) {
    try {
      const result = await ActivationModel.clearTestDummies();
      return res.json({
        success: true,
        ...result,
        message: `테스트 더미 데이터가 정리되었습니다. (개통 ${result.deletedActivations}건, 회원 ${result.deletedUsers}건 삭제)`
      });
    } catch (err) {
      console.error('테스트 더미 삭제 오류:', err);
      return res.status(500).json({ success: false, message: '테스트 더미 삭제 실패: ' + err.message });
    }
  }
};

module.exports = activationController;
