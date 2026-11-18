/**
 * [단발성 데이터 마이그레이션 스크립트]
 * - 기존 정규 업로드(activationController, excelParser)를 건드리지 않고 독립 실행
 * - 다중 시트 엑셀(1~2행 타이틀, 3행 헤더, 4행~ 데이터)을 순회 파싱하여 MySQL에 일괄 Upsert
 *
 * 사용법:
 *   node src/scripts/migratePastSalesExcel.js "<엑셀파일경로>" [기준연도] [--dry-run]
 * 예시:
 *   node src/scripts/migratePastSalesExcel.js "C:/data/past_sales.xlsx" 2025 --dry-run
 *   node src/scripts/migratePastSalesExcel.js "C:/data/past_sales.xlsx" 2025
 */

const fs = require('fs');
const path = require('path');
const xlsx = require('xlsx');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const db = require('../config/db');
const { ALL_80_COLUMNS } = require('../config/activationColumns');
const ActivationModel = require('../models/activationModel');
const UserModel = require('../models/userModel');
const { formatPhone, formatBirth } = require('../utils/formatDate');

const CHUNK_SIZE = 500;

/**
 * 헤더 문자열 정규화 (줄바꿈, 공백 제거)
 */
function normalizeHeader(raw) {
  return String(raw === null || raw === undefined ? '' : raw)
    .replace(/[\r\n\s]+/g, '')
    .trim();
}

/**
 * 정규화된 헤더 -> DB 컬럼명 매핑 사전
 * (동의어 및 줄바꿈 제거 형태 모두 대응)
 */
const HEADER_ALIAS_MAP = {
  '날짜': 'open_date',
  '개통일': 'open_date',
  '개통일자': 'open_date',
  '고객명': 'cust_nm',
  '이름': 'cust_nm',
  '생년월일': 'birth_dt',
  '모델명': 'model_nm',
  '단말기모델명': 'model_nm',
  '연락처': 'phone_num',
  '휴대폰번호': 'phone_num',
  '개통번호': 'phone_num',
  '가입유형': 'join_category',
  '배송주소': 'delivery_addr',
  '주소': 'delivery_addr',
  '개통접점': 'opening_channel',
  '현금지금액': 'cash_pay_amt',
  '현금지급액': 'cash_pay_amt',
  '계좌': 'bank_account',
  '계좌번호': 'bank_account',
  '잔여할부/미납/위약금': 'arrears_penalty_amt',
  '법인카드수납건': 'corp_card_pay',
  '앱포인트추가지금(완료건만)': 'app_point_amt',
  '앱포인트추가지급(완료건만)': 'app_point_amt',
  '추가지금(완료건만)': 'app_point_amt',
  '추가지급(완료건만)': 'app_point_amt',
  '선수납금액(완료건만)': 'prepay_amt',
  '선수납금액': 'prepay_amt',
  '요금제명': 'plan_nm',
  '요금제': 'plan_nm',
  '사은품': 'gift_nm',
  '누락사은품': 'missing_gift_nm',
  '완료일자': 'complete_date',
  '완료일': 'complete_date'
};

/**
 * 시트명에서 4자리 연도 추출 (예: "2025년 11월", "25년 9월" -> 2025), 없으면 fallbackYear 반환
 */
function inferYearFromSheet(sheetName, fallbackYear) {
  const s = String(sheetName || '');
  const m4 = s.match(/(20\d{2})/);
  if (m4) return parseInt(m4[1], 10);
  const m2 = s.match(/(\d{2})\s*년/);
  if (m2) return 2000 + parseInt(m2[1], 10);
  const mDot = s.match(/(?:^|\D)(\d{2})[./-](?:1[0-2]|0?[1-9])(?:\D|$)/);
  if (mDot) return 2000 + parseInt(mDot[1], 10);
  return fallbackYear;
}

/**
 * 시트명에서 월(1~12) 추출 (예: "아이폰17(9월개통)", "2025년 11월", "25.09" -> 9, 11, 9)
 */
function inferMonthFromSheet(sheetName) {
  const s = String(sheetName || '');
  let m = s.match(/(?:^|[^\d])(1[0-2]|0?[1-9])\s*월/);
  if (m) return parseInt(m[1], 10);
  m = s.match(/20\d{2}[./-](1[0-2]|0?[1-9])(?:\D|$)/);
  if (m) return parseInt(m[1], 10);
  m = s.match(/(?:^|\D)(\d{2})[./-](1[0-2]|0?[1-9])(?:\D|$)/);
  if (m) return parseInt(m[2], 10);
  return null;
}

/**
 * 개통일자 미기재 시 시트명 기준 'YYYY-MM-01' 기본값 생성
 */
function inferSheetFallbackOpenDate(sheetName, fallbackYear) {
  const month = inferMonthFromSheet(sheetName);
  if (!month) return '';
  const year = inferYearFromSheet(sheetName, fallbackYear);
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

/**
 * 날짜/완료일자 정규화 -> 'YYYY-MM-DD' (변환 불가 시 null)
 * 대응 포맷: 엑셀 시리얼 번호, Date 객체, '11월 1일', '11/1', '2025-11-01', '25.11.01' 등
 */
function normalizeMigrationDate(val, defaultYear) {
  if (val === null || val === undefined || val === '') return null;

  const pad = (n) => String(n).padStart(2, '0');

  if (typeof val === 'number' && !isNaN(val)) {
    const parsed = xlsx.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${parsed.y}-${pad(parsed.m)}-${pad(parsed.d)}`;
    }
    return null;
  }

  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())}`;
  }

  const str = String(val).trim();
  if (!str || str === '-' || str === '0') return null;

  // 1) 'YYYY년 M월 D일' 또는 'YY년 M월 D일'
  let m = str.match(/^(\d{2,4})년\s*(\d{1,2})월\s*(\d{1,2})일?/);
  if (m) {
    const yyyy = m[1].length === 2 ? `20${m[1]}` : m[1];
    return `${yyyy}-${pad(m[2])}-${pad(m[3])}`;
  }

  // 2) '11월 1일' / '11월1일' (연도 생략형)
  m = str.match(/^(\d{1,2})월\s*(\d{1,2})일?$/);
  if (m) {
    const month = parseInt(m[1], 10);
    const day = parseInt(m[2], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${defaultYear}-${pad(month)}-${pad(day)}`;
    }
  }

  // 3) 'YYYY-MM-DD', 'YYYY.MM.DD', 'YYYY/MM/DD', 'YY.MM.DD'
  m = str.match(/^(\d{2,4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (m) {
    const yyyy = m[1].length === 2 ? `20${m[1]}` : m[1];
    return `${yyyy}-${pad(m[2])}-${pad(m[3])}`;
  }

  // 4) '11/1', '11-1', '11.1' (연도 생략형)
  m = str.match(/^(\d{1,2})[./-](\d{1,2})$/);
  if (m) {
    const month = parseInt(m[1], 10);
    const day = parseInt(m[2], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${defaultYear}-${pad(month)}-${pad(day)}`;
    }
  }

  // 5) 'YYYYMMDD' 8자리 숫자
  const digits = str.replace(/[^0-9]/g, '');
  if (digits.length === 8 && /^20\d{6}$/.test(digits)) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }

  return null;
}

/**
 * 금액형 문자열/숫자 정규화 -> INT (빈 셀/숫자 없음 -> null)
 * 예: '350,000원' -> 350000, ' - ' -> null
 */
function normalizeIntAmount(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    return isNaN(val) ? null : Math.round(val);
  }
  const cleaned = String(val)
    .replace(/원/g, '')
    .replace(/,/g, '')
    .replace(/\s+/g, '')
    .trim();
  if (!cleaned || cleaned === '-') return null;
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Math.round(Number(cleaned));
  return isNaN(num) ? null : num;
}

/**
 * 일반 문자열 셀 정제
 */
function normalizeText(val) {
  if (val === null || val === undefined) return null;
  const s = String(val).replace(/\r?\n/g, ' ').trim();
  return s || null;
}

/**
 * 생년월일 정규화 (YYMMDD 6자리) - 기존 formatBirth 재사용
 */
function normalizeBirthDt(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && !isNaN(val)) {
    const intVal = Math.trunc(val);
    const s = String(intVal);
    if (s.length >= 1 && s.length <= 5) {
      const padded = s.padStart(6, '0');
      const mm = parseInt(padded.slice(2, 4), 10);
      const dd = parseInt(padded.slice(4, 6), 10);
      if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
        return padded;
      }
      if (intVal > 10000 && intVal < 100000 && s.length === 5) {
        const parsed = xlsx.SSF.parse_date_code(intVal);
        if (parsed && parsed.y && parsed.m && parsed.d) {
          return `${String(parsed.y).slice(-2)}${String(parsed.m).padStart(2, '0')}${String(parsed.d).padStart(2, '0')}`;
        }
      }
    }
  }
  const formatted = formatBirth(val);
  return (formatted && formatted !== '-') ? formatted.slice(0, 6) : null;
}

/**
 * 전화번호 정규화 (010-xxxx-xxxx) - 기존 formatPhone 재사용
 */
function normalizePhoneNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const formatted = formatPhone(val);
  return (formatted && formatted !== '-') ? formatted : null;
}

/**
 * 과거 이관용 파싱 행 -> activation_log 80개 컬럼 표준 레코드로 변환
 * (개통 이력 화면에서 즉시 조회 가능하도록 ALL_80_COLUMNS 규격에 맞춤)
 */
function toActivationLogRecord(raw) {
  const record = {};
  for (const col of ALL_80_COLUMNS) {
    record[col.field] = null;
  }

  record.opening_dt = raw.open_date || null;
  record.cust_nm = raw.cust_nm ? raw.cust_nm.slice(0, 100) : null;
  record.birth_dt = raw.birth_dt || null;
  record.model_nm = raw.model_nm ? raw.model_nm.slice(0, 50) : null;
  record.phone_num = raw.phone_num ? raw.phone_num.slice(0, 30) : null;
  record.join_category = raw.join_category || null;
  record.opening_store_nm = raw.opening_channel || null;
  record.seller_nm = raw.opening_channel ? raw.opening_channel.slice(0, 50) : null;
  record.plan_nm = raw.plan_nm || null;
  record.prepayment = raw.prepay_amt !== null ? String(raw.prepay_amt).slice(0, 30) : null;
  record.pay_amt = raw.cash_pay_amt !== null ? String(raw.cash_pay_amt).slice(0, 30) : null;
  record.accessory = raw.gift_nm || null;
  record.collection_path = `과거이관(${raw.source_sheet || '시트'})`;
  record.remark2 = raw.source_sheet ? `원본시트: ${raw.source_sheet}` : '과거이관';

  const extraParts = [];
  if (raw.delivery_addr) extraParts.push(`배송주소: ${raw.delivery_addr}`);
  if (raw.bank_account) extraParts.push(`계좌: ${raw.bank_account}`);
  if (raw.arrears_penalty_amt !== null) extraParts.push(`잔여할부/미납/위약금: ${raw.arrears_penalty_amt.toLocaleString()}원`);
  if (raw.corp_card_pay) extraParts.push(`법인카드: ${raw.corp_card_pay}`);
  if (raw.app_point_amt !== null) extraParts.push(`앱포인트추가지금: ${raw.app_point_amt.toLocaleString()}원`);
  if (raw.missing_gift_nm) extraParts.push(`누락사은품: ${raw.missing_gift_nm}`);
  if (raw.complete_date) extraParts.push(`완료일자: ${raw.complete_date}`);
  record.remark1 = extraParts.length > 0 ? `[과거이관] ${extraParts.join(' | ')}` : '[과거이관]';

  return record;
}

/**
 * 단일 시트 파싱 (1~15행 범위에서 헤더 행 자동 탐지, 그 다음 행부터 데이터)
 */
function parseSheetRows(sheet, sheetName, defaultYear) {
  const aoa = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: true });
  if (!aoa || aoa.length < 2) {
    return { skipped: true, reason: '데이터 행 부족 (2행 미만)', rows: [] };
  }

  // 상단 1~15행 중 '고객명' + '연락처'를 포함하고 매핑 컬럼 수가 가장 많은 행을 헤더 행으로 자동 탐지
  const maxScanIdx = Math.min(aoa.length - 1, 14);
  let headerRowIdx = -1;
  let colIndexToField = new Map();
  let bestScore = 0;

  for (let rIdx = 0; rIdx <= maxScanIdx; rIdx++) {
    const candidateRow = aoa[rIdx] || [];
    const candidateMap = new Map();
    candidateRow.forEach((cellVal, colIdx) => {
      const norm = normalizeHeader(cellVal);
      if (!norm) return;
      if (HEADER_ALIAS_MAP[norm]) {
        candidateMap.set(colIdx, HEADER_ALIAS_MAP[norm]);
      }
    });
    const fields = new Set(candidateMap.values());
    if (fields.has('cust_nm') && fields.has('phone_num') && candidateMap.size > bestScore) {
      bestScore = candidateMap.size;
      headerRowIdx = rIdx;
      colIndexToField = candidateMap;
    }
  }

  // 유효 시트 방어 로직: 고객명과 연락처 매핑이 모두 존재해야 유효 데이터 시트로 인정
  if (headerRowIdx === -1) {
    return {
      skipped: true,
      reason: '상단 1~15행 내 핵심 컬럼(고객명/연락처) 헤더를 찾지 못함',
      rows: []
    };
  }

  const sheetYear = inferYearFromSheet(sheetName, defaultYear);
  const sheetFallbackOpenDate = inferSheetFallbackOpenDate(sheetName, defaultYear);
  const parsedRows = [];

  for (let rIdx = headerRowIdx + 1; rIdx < aoa.length; rIdx++) {
    const rawRow = aoa[rIdx];
    if (!rawRow || rawRow.every(v => v === null || v === undefined || String(v).trim() === '')) {
      continue;
    }

    const record = {
      open_date: '',
      cust_nm: null,
      birth_dt: null,
      model_nm: null,
      phone_num: null,
      join_category: null,
      delivery_addr: null,
      opening_channel: null,
      cash_pay_amt: null,
      bank_account: null,
      arrears_penalty_amt: null,
      corp_card_pay: null,
      app_point_amt: null,
      prepay_amt: null,
      plan_nm: null,
      gift_nm: null,
      missing_gift_nm: null,
      complete_date: null,
      source_sheet: sheetName
    };

    colIndexToField.forEach((field, colIdx) => {
      const val = rawRow[colIdx];
      switch (field) {
        case 'open_date':
          record.open_date = normalizeMigrationDate(val, sheetYear) || '';
          break;
        case 'complete_date':
          record.complete_date = normalizeMigrationDate(val, sheetYear);
          break;
        case 'birth_dt':
          record.birth_dt = normalizeBirthDt(val);
          break;
        case 'phone_num':
          record.phone_num = normalizePhoneNum(val);
          break;
        case 'cash_pay_amt':
        case 'arrears_penalty_amt':
        case 'app_point_amt':
        case 'prepay_amt':
          record[field] = normalizeIntAmount(val);
          break;
        default:
          record[field] = normalizeText(val);
          break;
      }
    });

    // 개통일자가 비어있으면 시트명 년월 기준 'YYYY-MM-01' 보정
    if (!record.open_date && sheetFallbackOpenDate) {
      record.open_date = sheetFallbackOpenDate;
    }

    // 요약/합계 행 및 필수 식별자(고객명, 연락처) 누락 행 방어
    if (!record.cust_nm || !record.phone_num) continue;
    if (/^(합계|총계|소계)$/.test(record.cust_nm)) continue;

    parsedRows.push(record);
  }

  return { skipped: false, rows: parsedRows };
}

/**
 * 다중 시트 엑셀 파일 파싱 및 MySQL 일괄 Upsert 공용 실행 함수 (CLI & 웹 공용)
 */
async function migrateExcelFile(filePath, { defaultYear = new Date().getFullYear(), dryRun = false } = {}) {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`파일을 찾을 수 없습니다: ${resolvedPath}`);
  }

  const workbook = xlsx.readFile(resolvedPath, { cellDates: false });
  const allRecords = [];
  const sheetSummary = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const { skipped, reason, rows } = parseSheetRows(sheet, sheetName, defaultYear);
    if (skipped) {
      sheetSummary.push({ sheetName, skipped: true, count: 0, reason });
    } else {
      sheetSummary.push({ sheetName, skipped: false, count: rows.length });
      allRecords.push(...rows);
    }
  }

  if (allRecords.length === 0) {
    return {
      success: false,
      totalParsed: 0,
      affectedRows: 0,
      sheetSummary,
      message: '유효한 데이터 시트 또는 적재할 행이 없습니다. (3행 헤더 및 고객명·연락처 컬럼 확인)'
    };
  }

  // 80개 컬럼 표준 레코드 변환 및 동일 파일 내 중복 키(개통일+고객명+연락처) 제거
  const dedupMap = new Map();
  for (const raw of allRecords) {
    const rec = toActivationLogRecord(raw);
    const key = `${rec.opening_dt || ''}|${rec.cust_nm}|${rec.phone_num}`;
    dedupMap.set(key, rec);
  }
  const activationRecords = Array.from(dedupMap.values());

  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      totalParsed: activationRecords.length,
      affectedRows: 0,
      sheetSummary,
      sample: activationRecords.slice(0, 3),
      message: `[DRY-RUN] 총 ${activationRecords.length}건 파싱 완료`
    };
  }

  if (!db.getDbStatus().connected) {
    await db.initDb();
  }
  if (!db.getDbStatus().connected) {
    throw new Error('MySQL DB 연결에 실패했습니다.');
  }

  const fieldNames = ALL_80_COLUMNS.map(c => c.field);
  const updateFields = [
    'birth_dt', 'model_nm', 'join_category', 'opening_store_nm', 'seller_nm',
    'plan_nm', 'prepayment', 'pay_amt', 'accessory', 'collection_path', 'remark1', 'remark2'
  ];

  const connection = await db.getConnection();
  try {
    // 이전 버전에서 생성했던 별도 임시 테이블이 남아있다면 정리
    await connection.query('DROP TABLE IF EXISTS legacy_activation_migration');
    await ActivationModel.ensureCompositeUniqueIndex(connection);

    // 실제 DB activation_log의 VARCHAR(N) 길이 제한 조회 (Data too long 방지)
    const [colDefs] = await connection.query('SHOW COLUMNS FROM activation_log');
    const varcharLimits = new Map();
    for (const col of colDefs) {
      const m = String(col.Type || '').match(/^varchar\((\d+)\)/i);
      if (m) {
        varcharLimits.set(col.Field, parseInt(m[1], 10));
      }
    }
    for (const rec of activationRecords) {
      for (const [field, maxLen] of varcharLimits.entries()) {
        if (typeof rec[field] === 'string' && rec[field].length > maxLen) {
          if (field === 'cust_nm') {
            rec.remark1 = rec.remark1 ? `${rec.remark1} | 고객명원문: ${rec.cust_nm}` : `[과거이관] 고객명원문: ${rec.cust_nm}`;
          }
          rec[field] = rec[field].slice(0, maxLen);
        }
      }
    }

    await connection.beginTransaction();

    // 기존 activation_log 내 동일 (opening_dt, cust_nm, phone_num) 존재 여부 조회 후 INSERT / UPDATE 분리
    const existingMap = new Map();
    const uniquePhones = Array.from(new Set(activationRecords.map(r => r.phone_num).filter(Boolean)));
    for (let i = 0; i < uniquePhones.length; i += CHUNK_SIZE) {
      const phoneChunk = uniquePhones.slice(i, i + CHUNK_SIZE);
      const [existingRows] = await connection.query(
        `SELECT id, IFNULL(opening_dt, '') AS opening_dt, cust_nm, phone_num FROM activation_log WHERE phone_num IN (?)`,
        [phoneChunk]
      );
      for (const row of existingRows) {
        existingMap.set(`${row.opening_dt}|${row.cust_nm}|${row.phone_num}`, row.id);
      }
    }

    const toInsert = [];
    const toUpdate = [];
    for (const rec of activationRecords) {
      const key = `${rec.opening_dt || ''}|${rec.cust_nm}|${rec.phone_num}`;
      const existingId = existingMap.get(key);
      if (existingId) {
        toUpdate.push({ id: existingId, rec });
      } else {
        toInsert.push(rec);
      }
    }

    let insertedCount = 0;
    let updatedCount = 0;

    const pickNonNullFields = (rec) => {
      if (!rec) return null;
      const out = {};
      for (const [k, v] of Object.entries(rec)) {
        if (v !== null && v !== undefined && v !== '') out[k] = v;
      }
      return out;
    };

    for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
      const chunk = toInsert.slice(i, i + CHUNK_SIZE);
      const values = chunk.map(rec => fieldNames.map(f => {
        const v = rec[f];
        if ((f === 'serial_num' || f === 'birth_dt') && (v === '' || v === undefined)) return null;
        return v !== undefined ? v : null;
      }));
      const sql = `
        INSERT INTO activation_log (${fieldNames.map(f => `\`${f}\``).join(', ')})
        VALUES ?
      `;
      try {
        const [res] = await connection.query(sql, [values]);
        insertedCount += res.affectedRows || 0;
      } catch (insertErr) {
        const rowMatch = String(insertErr.message || '').match(/at row (\d+)/i);
        const rowInBatch = rowMatch ? parseInt(rowMatch[1], 10) : 1;
        const failedRec = chunk[rowInBatch - 1] || chunk[0];
        const failedInfo = {
          type: 'INSERT',
          batchStart: i + 1,
          rowInBatch,
          globalIndex: i + rowInBatch,
          record: pickNonNullFields(failedRec)
        };
        console.error('❌ [Migration INSERT 오류] 실패 행 데이터:', JSON.stringify(failedInfo, null, 2));
        insertErr.failedData = failedInfo;
        throw insertErr;
      }
    }

    const updateSetSql = updateFields.map(f => `\`${f}\` = ?`).join(', ');
    for (const item of toUpdate) {
      const params = updateFields.map(f => item.rec[f]);
      params.push(item.id);
      try {
        const [res] = await connection.query(`UPDATE activation_log SET ${updateSetSql} WHERE id = ?`, params);
        updatedCount += res.affectedRows || 0;
      } catch (updateErr) {
        const failedInfo = {
          type: 'UPDATE',
          id: item.id,
          record: pickNonNullFields(item.rec)
        };
        console.error('❌ [Migration UPDATE 오류] 실패 행 데이터:', JSON.stringify(failedInfo, null, 2));
        updateErr.failedData = failedInfo;
        throw updateErr;
      }
    }

    await connection.commit();

    // 개통 고객 회원 테이블(app_user) 자동 동기화 (실패해도 개통 적재는 유지)
    let syncedUsers = 0;
    try {
      const syncRes = await UserModel.syncUsersFromActivations(activationRecords);
      syncedUsers = syncRes?.totalUnique || 0;
    } catch (syncErr) {
      console.warn('과거 이관 회원 동기화 경고:', syncErr.message);
    }

    const parsedSheets = sheetSummary.filter(s => !s.skipped).length;
    return {
      success: true,
      totalParsed: activationRecords.length,
      insertedCount,
      updatedCount,
      affectedRows: insertedCount + updatedCount,
      syncedUsers,
      parsedSheets,
      totalSheets: workbook.SheetNames.length,
      sheetSummary,
      message: `개통 이력 과거 이관 완료! (${parsedSheets}/${workbook.SheetNames.length}개 시트 · 신규 ${insertedCount}건, 갱신 ${updatedCount}건)`
    };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

/**
 * CLI 마이그레이션 실행 메인
 */
async function runMigration() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry-run');
  const positionalArgs = args.filter(a => !a.startsWith('--'));
  const filePathArg = positionalArgs[0];
  const defaultYear = parseInt(positionalArgs[1], 10) || new Date().getFullYear();

  if (!filePathArg) {
    console.error('사용법: node src/scripts/migratePastSalesExcel.js "<엑셀파일경로>" [기준연도] [--dry-run]');
    process.exit(1);
  }

  try {
    const result = await migrateExcelFile(filePathArg, { defaultYear, dryRun: isDryRun });
    console.log('📊 시트별 처리 요약:', JSON.stringify(result.sheetSummary, null, 2));
    console.log(result.message);
    if (result.sample) {
      console.log('🔎 샘플:', JSON.stringify(result.sample, null, 2));
    }
  } catch (err) {
    console.error('❌ 마이그레이션 중 오류 발생:', err.message);
    process.exitCode = 1;
  } finally {
    process.exit();
  }
}

if (require.main === module) {
  runMigration();
}

module.exports = {
  normalizeHeader,
  normalizeMigrationDate,
  normalizeIntAmount,
  parseSheetRows,
  migrateExcelFile
};
