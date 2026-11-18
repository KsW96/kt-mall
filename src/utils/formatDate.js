/**
 * 날짜 및 일시 표준 포맷터
 */

function pad(n) {
  return String(n).padStart(2, '0');
}

/**
 * YYYY-MM-DD HH:mm:ss 형식 변환
 */
function formatDateTime(val) {
  if (!val) return '-';

  // 1. 이미 'YYYY-MM-DD HH:mm:ss' 형식의 문자열인 경우 그대로 반환
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    // 'YYYY-MM-DDTHH:mm:ss.sssZ' ISO 문자열
    const d = new Date(trimmed);
    if (!isNaN(d.getTime())) {
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }
    return trimmed;
  }

  // 2. Date 객체인 경우
  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())} ${pad(val.getHours())}:${pad(val.getMinutes())}:${pad(val.getSeconds())}`;
  }

  return String(val);
}

/**
 * YYYY-MM-DD 날짜 형식 변환 (개통일자 및 일반 일자용: yyyy-mm-dd)
 */
function formatDate(val) {
  if (!val) return '-';

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const digits = trimmed.replace(/[^0-9]/g, '');
    if (digits.length === 8) {
      return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
    }
    if (digits.length === 6) {
      const yy = parseInt(digits.slice(0, 2), 10);
      const century = yy > 35 ? '19' : '20';
      return `${century}${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4, 6)}`;
    }
    const d = new Date(trimmed);
    if (!isNaN(d.getTime())) {
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    return trimmed.slice(0, 10);
  }

  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())}`;
  }

  return String(val);
}

/**
 * 생년월일 yymmdd (6자리 숫자) 형식 변환
 */
function formatBirth(val) {
  if (!val) return '-';
  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${String(val.getFullYear()).slice(-2)}${pad(val.getMonth() + 1)}${pad(val.getDate())}`;
  }
  const str = String(val).trim();
  if (!str || str === '-') return '-';
  const digits = str.replace(/[^0-9]/g, '');
  if (digits.length === 6) return digits;
  if (digits.length >= 1 && digits.length <= 5) return digits.padStart(6, '0');
  if (digits.length >= 8) return digits.slice(2, 8);
  return digits || str;
}

/**
 * 전화번호 010-0000-0000 형식 변환
 */
function formatPhone(val) {
  if (!val) return '-';
  const str = String(val).trim();
  if (!str || str === '-') return '-';
  const digits = str.replace(/[^0-9]/g, '');
  if (!digits) return str;

  if (digits.startsWith('02')) {
    if (digits.length === 9) return `${digits.slice(0, 2)}-${digits.slice(2, 5)}-${digits.slice(5)}`;
    if (digits.length >= 10) return `${digits.slice(0, 2)}-${digits.slice(2, 6)}-${digits.slice(6, 10)}`;
  }
  if (digits.length === 8 && /^(15|16|18)/.test(digits)) {
    return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  }
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length >= 11) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7, 11)}`;
  }
  return str;
}

module.exports = {
  formatDateTime,
  formatDate,
  formatBirth,
  formatPhone
};

