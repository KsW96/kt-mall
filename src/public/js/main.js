document.addEventListener('DOMContentLoaded', () => {
  // Sidebar Elements
  const sidebarToggle = document.getElementById('sidebarToggle');
  const sidebarToggleIcon = document.getElementById('sidebarToggleIcon');
  const sidebar = document.getElementById('sidebarMenu');
  const sidebarCollapseBtn = document.getElementById('sidebarCollapseBtn');
  const sidebarCloseMobile = document.getElementById('sidebarCloseMobile');

  // 모바일 백드롭 생성 및 바인딩
  let backdrop = document.getElementById('sidebarBackdrop');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'sidebarBackdrop';
    backdrop.className = 'sidebar-backdrop';
    document.body.appendChild(backdrop);
  }

  // 사이드바 토글 버튼 UI 갱신 함수
  const updateSidebarToggleUI = (isCollapsed) => {
    if (!sidebarToggle) return;
    if (isCollapsed) {
      sidebarToggle.setAttribute('title', '사이드바 펼치기');
      sidebarToggle.classList.add('active');
      if (sidebarToggleIcon) {
        sidebarToggleIcon.className = 'bi bi-layout-sidebar fs-6';
      }
    } else {
      sidebarToggle.setAttribute('title', '사이드바 접기 (화면 넓게 보기)');
      sidebarToggle.classList.remove('active');
      if (sidebarToggleIcon) {
        sidebarToggleIcon.className = 'bi bi-layout-sidebar-inset fs-6';
      }
    }
  };

  // 초기 상태 로드 (데스크탑 기준)
  const isDesktop = () => window.innerWidth >= 768;
  const savedCollapsed = localStorage.getItem('admin_sidebar_collapsed') === 'true';

  if (isDesktop() && savedCollapsed) {
    document.body.classList.add('sidebar-collapsed');
    document.documentElement.classList.add('sidebar-collapsed');
    updateSidebarToggleUI(true);
  } else {
    updateSidebarToggleUI(false);
  }

  // ========================================================
  // 블랙 모드 (Dark Mode) ON / OFF 토글 제어 (사이드바 하단)
  // ========================================================
  const updateDarkModeUI = (isDark) => {
    const btn = document.getElementById('btnDarkModeToggle');
    const icon = document.getElementById('darkModeIcon');
    const label = document.getElementById('darkModeLabel');
    const stateBadge = document.getElementById('darkModeStateBadge');
    if (isDark) {
      document.documentElement.classList.add('dark-mode');
      document.body.classList.add('dark-mode');
      document.documentElement.setAttribute('data-bs-theme', 'dark');
      if (btn) {
        btn.classList.remove('btn-outline-dark');
        btn.classList.add('btn-primary', 'text-white');
      }
      if (icon) icon.className = 'bi bi-moon-stars-fill text-warning';
      if (label) label.textContent = '블랙 모드';
      if (stateBadge) {
        stateBadge.className = 'badge bg-warning text-dark fw-bold';
        stateBadge.textContent = 'ON';
      }
    } else {
      document.documentElement.classList.remove('dark-mode');
      document.body.classList.remove('dark-mode');
      document.documentElement.setAttribute('data-bs-theme', 'light');
      if (btn) {
        btn.classList.remove('btn-primary', 'text-white');
        btn.classList.add('btn-outline-dark');
      }
      if (icon) icon.className = 'bi bi-moon-stars text-secondary';
      if (label) label.textContent = '블랙 모드';
      if (stateBadge) {
        stateBadge.className = 'badge bg-secondary-subtle text-secondary border';
        stateBadge.textContent = 'OFF';
      }
    }
  };

  window.toggleDarkMode = () => {
    const nextDark = !document.documentElement.classList.contains('dark-mode');
    localStorage.setItem('admin_dark_mode', nextDark ? 'true' : 'false');
    updateDarkModeUI(nextDark);
  };

  updateDarkModeUI(localStorage.getItem('admin_dark_mode') === 'true');

  // 모든 날짜(type="date") 입력칸 클릭 시 즉시 캘린더 팝업 오픈
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (target && target.tagName === 'INPUT' && target.type === 'date' && !target.disabled && !target.readOnly) {
      if (typeof target.showPicker === 'function') {
        try {
          target.showPicker();
        } catch (err) {}
      }
    }
  });

  // 사이드바 접기/열기 동작 (데스크탑)
  const setSidebarCollapsed = (collapse) => {
    if (collapse) {
      document.body.classList.add('sidebar-collapsed');
      document.documentElement.classList.add('sidebar-collapsed');
      localStorage.setItem('admin_sidebar_collapsed', 'true');
      updateSidebarToggleUI(true);
    } else {
      document.body.classList.remove('sidebar-collapsed');
      document.documentElement.classList.remove('sidebar-collapsed');
      localStorage.setItem('admin_sidebar_collapsed', 'false');
      updateSidebarToggleUI(false);
    }
  };

  // 모바일 사이드바 닫기 함수
  const closeMobileSidebar = () => {
    if (sidebar) sidebar.classList.remove('show');
    if (backdrop) backdrop.classList.remove('show');
  };

  // 상단 헤더 토글 버튼 클릭 이벤트
  if (sidebarToggle) {
    sidebarToggle.addEventListener('click', (e) => {
      e.preventDefault();
      if (isDesktop()) {
        const willCollapse = !document.body.classList.contains('sidebar-collapsed');
        setSidebarCollapsed(willCollapse);
      } else {
        // 모바일 모드: 슬라이드 드로어 토글
        const isOpen = sidebar && sidebar.classList.contains('show');
        if (isOpen) {
          closeMobileSidebar();
        } else {
          if (sidebar) sidebar.classList.add('show');
          if (backdrop) backdrop.classList.add('show');
        }
      }
    });
  }

  // 사이드바 내부 접기 버튼 (데스크탑 전용)
  if (sidebarCollapseBtn) {
    sidebarCollapseBtn.addEventListener('click', (e) => {
      e.preventDefault();
      setSidebarCollapsed(true);
    });
  }

  // 모바일 사이드바 닫기 버튼
  if (sidebarCloseMobile) {
    sidebarCloseMobile.addEventListener('click', (e) => {
      e.preventDefault();
      closeMobileSidebar();
    });
  }

  // 모바일 백드롭 클릭 시 사이드바 닫기
  if (backdrop) {
    backdrop.addEventListener('click', () => {
      closeMobileSidebar();
    });
  }

  // 창 크기 변경 시 모바일 열림 상태 리셋
  window.addEventListener('resize', () => {
    if (isDesktop()) {
      closeMobileSidebar();
      const isCollapsed = localStorage.getItem('admin_sidebar_collapsed') === 'true';
      if (isCollapsed) {
        document.body.classList.add('sidebar-collapsed');
        document.documentElement.classList.add('sidebar-collapsed');
        updateSidebarToggleUI(true);
      } else {
        document.body.classList.remove('sidebar-collapsed');
        document.documentElement.classList.remove('sidebar-collapsed');
        updateSidebarToggleUI(false);
      }
    }
  });

  // Bootstrap 5 Tooltip 전역 초기화 (data-bs-toggle="tooltip")
  if (window.bootstrap && bootstrap.Tooltip) {
    const tooltipTriggerList = [].slice.call(document.querySelectorAll('[data-bs-toggle="tooltip"]'));
    tooltipTriggerList.forEach((tooltipTriggerEl) => {
      new bootstrap.Tooltip(tooltipTriggerEl, {
        trigger: 'hover',
        boundary: 'window'
      });
    });
  }

  // ==========================================
  // 스마트 자동 새로고침 (Auto-Reload Engine)
  // ==========================================
  let autoReloadTimer = null;
  let currentDataVersion = null;

  // 현재 페이지 키 식별 함수
  const getCurrentPageKey = () => {
    const path = window.location.pathname;
    if (path.startsWith('/users')) return 'users';
    if (path.startsWith('/activations')) return 'activations';
    if (path.startsWith('/user-activations')) return 'user-activations';
    if (path.startsWith('/notifications/sms')) return 'notification-sms';
    if (path.startsWith('/notifications/history')) return 'notification-history';
    if (path.startsWith('/system/menus')) return 'system-menus';
    if (path.startsWith('/system/configs')) return 'system-configs';
    if (path.startsWith('/data')) return 'data';
    return 'dashboard';
  };

  // 현재 사용자가 폼 입력이나 모달 작업 중인지 검사 (작업 보호)
  const isSafeToReload = () => {
    // 1. 모달이 열려있는 경우 새로고침 금지
    if (document.querySelector('.modal.show')) return false;

    // 2. 인풋이나 텍스트에어리어에 포커스가 있고 값이 입력 중인 경우 새로고침 금지
    const activeEl = document.activeElement;
    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
      if (activeEl.value && activeEl.value.trim().length > 0) return false;
    }

    return true;
  };

  // 플로팅 토스트 표시 / 닫기
  window.showDataChangeToast = () => {
    const toast = document.getElementById('dataChangeToast');
    if (toast) toast.classList.remove('d-none');
  };

  window.dismissDataChangeToast = () => {
    const toast = document.getElementById('dataChangeToast');
    if (toast) toast.classList.add('d-none');
  };

  // 초경량 데이터 버전 체크 함수
  const checkVersionAndReload = async () => {
    try {
      const pageKey = getCurrentPageKey();
      const res = await fetch(`/api/system/check-version?page=${pageKey}&t=${Date.now()}`);
      if (!res.ok) return;

      const data = await res.json();
      if (!data.success || !data.version) return;

      if (!currentDataVersion) {
        // 첫 실행 시 초기 버전 기억
        currentDataVersion = data.version;
        return;
      }

      // 버전이 변경되었을 때
      if (currentDataVersion !== data.version) {
        currentDataVersion = data.version;

        if (isSafeToReload()) {
          // 유휴 상태일 때 자동 새로고침
          console.log('[Auto-Reload] 데이터 변경 감지: 자동 새로고침 실행');
          location.reload();
        } else {
          // 작업 중일 때는 안전하게 플로팅 토스트 안내
          console.log('[Auto-Reload] 데이터 변경 감지: 사용자가 작업 중이므로 토스트 표시');
          showDataChangeToast();
        }
      }
    } catch (e) {
      // 통신 에러 시 조용히 무시 (네트워크 방해 금지)
    }
  };

  // 새로고침 타이머 재시작
  const restartAutoReloadTimer = () => {
    if (autoReloadTimer) clearInterval(autoReloadTimer);

    const mode = localStorage.getItem('admin_autoreload_mode') || 'smart';

    if (mode === 'off') {
      return;
    }

    if (mode === 'smart') {
      // 스마트 모드: 15초마다 초경량 버전 체크
      checkVersionAndReload();
      autoReloadTimer = setInterval(checkVersionAndReload, 15000);
    } else {
      // 시간 주기 모드 (1m, 3m, 5m)
      let ms = 180000; // 3분 기본
      if (mode === '1m') ms = 60000;
      else if (mode === '5m') ms = 300000;

      autoReloadTimer = setInterval(() => {
        if (isSafeToReload()) {
          location.reload();
        } else {
          showDataChangeToast();
        }
      }, ms);
    }
  };

  // 새로고침 모드 설정 전역 함수
  window.setAutoReloadMode = (mode) => {
    localStorage.setItem('admin_autoreload_mode', mode);

    const label = document.getElementById('autoReloadLabel');
    const icon = document.getElementById('autoReloadIcon');
    const checks = document.querySelectorAll('.auto-reload-check');

    checks.forEach(c => {
      if (c.dataset.mode === mode) c.classList.remove('d-none');
      else c.classList.add('d-none');
    });

    const labels = {
      'smart': '자동갱신: 스마트',
      '1m': '자동갱신: 1분',
      '3m': '자동갱신: 3분',
      '5m': '자동갱신: 5분',
      'off': '자동갱신: OFF'
    };

    if (label) label.textContent = labels[mode] || '자동갱신';

    if (mode === 'off') {
      if (icon) icon.className = 'bi bi-pause-circle text-danger';
    } else {
      if (icon) icon.className = 'bi bi-arrow-repeat text-light';
    }

    restartAutoReloadTimer();
  };

  // 초기 모드 복원 및 타이머 시작 (기본값: smart)
  const initialMode = localStorage.getItem('admin_autoreload_mode') || 'smart';
  if (typeof window.setAutoReloadMode === 'function') {
    window.setAutoReloadMode(initialMode);
  }
});

// ========================================================
// 공통 데이터 포맷팅 유틸리티 (AI_RULES.md 9항 준수)
// - 모든 숫자형 포맷 칸은 입력 시 '-', ':', ',' 없이 숫자만 입력
// - 입력 완료(blur) 및 표출 시 자신의 타입에 맞춰 자동 포맷 표출
//   1) 전화번호: 010-0000-0000
//   2) 생년월일: yymmdd (6자리 숫자, 예: 850512)
//   3) 개통일자/일반일자: yyyy-mm-dd (예: 2026-11-12)
//   4) 시간: hh:mm (예: 10:30)
//   5) 금액/포인트: 천단위 콤마 (예: 850,000)
// ========================================================
window.AppFormatters = {
    // 숫자만 추출
    rawDigits: function(val) {
      if (val === null || val === undefined) return '';
      return String(val).replace(/[^0-9]/g, '');
    },

    // 1. 전화번호 포맷터 (01012345678 -> 010-1234-5678, 쉼표 다중 번호 지원)
    formatPhone: function(value) {
      if (!value) return '';
      const str = String(value);
      if (str.includes(',')) {
        return str.split(',').map(s => this.formatSinglePhone(s.trim())).filter(Boolean).join(', ');
      }
      return this.formatSinglePhone(str);
    },

    formatSinglePhone: function(val) {
      const raw = this.rawDigits(val);
      if (!raw) return '';
      if (raw.length === 11) {
        return raw.replace(/(\d{3})(\d{4})(\d{4})/, '$1-$2-$3');
      } else if (raw.length === 10) {
        if (raw.startsWith('02')) {
          return raw.replace(/(\d{2})(\d{4})(\d{4})/, '$1-$2-$3');
        } else {
          return raw.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3');
        }
      } else if (raw.length === 9 && raw.startsWith('02')) {
        return raw.replace(/(\d{2})(\d{3})(\d{4})/, '$1-$2-$3');
      } else if (raw.length === 8) {
        return raw.replace(/(\d{4})(\d{4})/, '$1-$2');
      }
      return raw;
    },

    // 2. 생년월일 포맷터: yymmdd (6자리 숫자 표출, 19850512 입력 시에도 850512 로 정규화)
    formatBirth: function(val) {
      if (!val) return '';
      const raw = this.rawDigits(val);
      if (!raw) return String(val).trim();
      if (raw.length === 6) return raw;
      if (raw.length >= 8) return raw.substring(2, 8);
      return raw;
    },

    // 3. 개통일자 / 일반 일자 포맷터: yyyy-mm-dd (20261112 -> 2026-11-12, 261112 -> 2026-11-12)
    formatDate: function(val) {
      if (!val) return '';
      const raw = this.rawDigits(val);
      if (!raw) return String(val).trim();
      if (raw.length === 8) {
        return raw.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
      } else if (raw.length === 6) {
        const yy = parseInt(raw.substring(0, 2), 10);
        const prefix = (yy <= 35) ? '20' : '19';
        return `${prefix}${raw.substring(0, 2)}-${raw.substring(2, 4)}-${raw.substring(4, 6)}`;
      }
      return raw;
    },

    // 하위 호환용 별칭 (개통일자 및 일반 일자 yyyy-mm-dd)
    formatBirthOrDate: function(val) {
      return this.formatDate(val);
    },

    // 4. 시간 포맷터: 6자리면 hh:mm:ss (143025 -> 14:30:25), 4자리면 hh:mm (1030 -> 10:30)
    formatTime: function(val) {
      if (!val) return '';
      const raw = this.rawDigits(val);
      if (!raw) return String(val).trim();
      if (raw.length === 3) {
        return `0${raw.substring(0, 1)}:${raw.substring(1, 3)}`;
      }
      if (raw.length >= 6) {
        const hh = Math.min(23, parseInt(raw.substring(0, 2), 10) || 0);
        const mm = Math.min(59, parseInt(raw.substring(2, 4), 10) || 0);
        const ss = Math.min(59, parseInt(raw.substring(4, 6), 10) || 0);
        return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
      }
      if (raw.length >= 4) {
        const hh = Math.min(23, parseInt(raw.substring(0, 2), 10) || 0);
        const mm = Math.min(59, parseInt(raw.substring(2, 4), 10) || 0);
        return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      }
      return raw;
    },

    // 5. 금액 / 포인트 포맷터 (850000 -> 850,000)
    formatCurrency: function(val, appendWon = false) {
      if (val === null || val === undefined || val === '') return '';
      const raw = String(val).replace(/[^0-9-]/g, '');
      if (!raw || raw === '-') return '';
      const num = parseInt(raw, 10);
      if (isNaN(num)) return '';
      const formatted = num.toLocaleString('ko-KR');
      return appendWon ? `${formatted}원` : formatted;
    },

    // 입력 요소의 포맷 타입 자동 감지 ('phone' | 'birth' | 'date' | 'time' | 'currency' | 'number' | null)
    detectFormatType: function(el) {
      if (!el || el.tagName !== 'INPUT') return null;
      if (el.readOnly || el.disabled) return null;
      const typeAttr = (el.getAttribute('type') || 'text').toLowerCase();
      if (['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'password', 'email', 'date', 'time'].includes(typeAttr)) {
        return null;
      }

      const explicit = (el.dataset.format || '').toLowerCase();
      if (explicit) return explicit;

      if (el.classList.contains('format-phone')) return 'phone';
      if (el.classList.contains('format-birth')) return 'birth';
      if (el.classList.contains('format-date')) return 'date';
      if (el.classList.contains('format-time')) return 'time';
      if (el.classList.contains('format-currency')) return 'currency';
      if (el.classList.contains('format-number')) return 'number';

      const idAndName = `${el.id || ''} ${el.name || ''}`.toLowerCase();

      // 생년월일 (yymmdd)
      if (/birth/.test(idAndName)) return 'birth';

      // 전화번호 (010-0000-0000)
      if (/(phone|receiver|sender|reqphone|tel)/.test(idAndName)) return 'phone';

      // 개통일자 및 일반 날짜 (yyyy-mm-dd)
      if (/(opening_dt|form_reg_dt|start_date|end_date|startdate|enddate|rdate|varsampledate|date)/.test(idAndName)) {
        return 'date';
      }

      // 시간 (hh:mm)
      if (/(send_time|sendtime|rtime)/.test(idAndName)) return 'time';

      // 금액/원금/지원금/수수료/포인트 (천단위 콤마)
      if (/(price|amt|subsidy|principal|prepayment|installment|bond_fee|fee_billing|contract_discount|point)/.test(idAndName)) {
        return 'currency';
      }

      return null;
    },

    applyFormatByType: function(val, fmtType, withWon = false) {
      if (!val) return '';
      switch (fmtType) {
        case 'phone': return this.formatPhone(val);
        case 'birth': return this.formatBirth(val);
        case 'date': return this.formatDate(val);
        case 'time': return this.formatTime(val);
        case 'currency': return this.formatCurrency(val, withWon);
        case 'number': return this.rawDigits(val);
        default: return val;
      }
    },

    stripFormatByType: function(val, fmtType) {
      if (!val) return '';
      if (fmtType === 'phone') {
        return String(val).replace(/[^0-9,]/g, '');
      }
      if (fmtType === 'currency') {
        return String(val).replace(/[^0-9-]/g, '');
      }
      if (['birth', 'date', 'time', 'number'].includes(fmtType)) {
        return this.rawDigits(val);
      }
      return val;
    }
  };

  // DOM 입력창 자동 포맷팅 바인딩 함수 (input[type="date"] 및 input[type="time"]는 브라우저 기본 캘린더/시간 선택기 유지)
  window.initAutoFormatters = function(container = document) {
    if (!container || !container.querySelectorAll) return;

    // 모든 일반 텍스트 input 요소에 포맷 타입 부여 및 초기 표출값 적용
    container.querySelectorAll('input').forEach(el => {
      const fmtType = AppFormatters.detectFormatType(el);
      if (!fmtType) return;

      if (!el.dataset.format) {
        el.dataset.format = fmtType;
      }
      el.setAttribute('inputmode', 'numeric');

      if ((el.getAttribute('type') || '').toLowerCase() === 'number' && fmtType === 'currency') {
        const v = el.value;
        el.setAttribute('type', 'text');
        el.value = v;
      }

      if (el.value && document.activeElement !== el) {
        const withWon = el.dataset.won === 'true';
        el.value = AppFormatters.applyFormatByType(el.value, fmtType, withWon);
      }
    });
  };

  // 전역 이벤트 위임 (focusin 시 숫자만, input 시 비숫자 차단, focusout 시 타입별 포맷 표출)
  if (!window.__autoFormatterDelegationBound) {
    window.__autoFormatterDelegationBound = true;

    document.addEventListener('focusin', (e) => {
      const el = e.target;
      const fmtType = AppFormatters.detectFormatType(el);
      if (!fmtType) return;

      const raw = AppFormatters.stripFormatByType(el.value, fmtType);
      if (el.value !== raw) {
        el.value = raw;
      }
    });

    document.addEventListener('input', (e) => {
      const el = e.target;
      const fmtType = AppFormatters.detectFormatType(el);
      if (!fmtType) return;

      let cleaned = AppFormatters.stripFormatByType(el.value, fmtType);
      if (fmtType === 'birth' && cleaned.length > 8) cleaned = cleaned.slice(0, 8);
      if (fmtType === 'date' && cleaned.length > 8) cleaned = cleaned.slice(0, 8);
      if (fmtType === 'time' && cleaned.length > 6) cleaned = cleaned.slice(0, 6);

      if (el.value !== cleaned) {
        const pos = el.selectionStart;
        el.value = cleaned;
        try {
          if (typeof pos === 'number') {
            const nextPos = Math.max(0, pos - 1);
            el.setSelectionRange(nextPos, nextPos);
          }
        } catch (_) {}
      }
    });

    // 엔터 입력 시 즉시 포맷팅 적용 (조회 폼이 아닌 일반 입력칸은 폼 제출 방지)
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const el = e.target;
      const fmtType = AppFormatters.detectFormatType(el);
      if (!fmtType) return;

      const withWon = el.dataset.won === 'true';
      const formatted = AppFormatters.applyFormatByType(el.value, fmtType, withWon);
      if (el.value !== formatted) {
        el.value = formatted;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const parentForm = el.closest('form');
      if (!parentForm || String(parentForm.getAttribute('method') || '').toUpperCase() !== 'GET') {
        e.preventDefault();
      }
    });

    // 모든 GET 조회 폼의 셀렉트/콤보박스 선택 시 즉시 조회 실행
    document.addEventListener('change', (e) => {
      const sel = e.target;
      if (!sel || sel.tagName !== 'SELECT') return;
      if (sel.dataset.noAutoSubmit === 'true') return;
      const form = sel.closest('form');
      if (form && String(form.getAttribute('method') || 'GET').toUpperCase() === 'GET' && form.getAttribute('action')) {
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else form.submit();
      }
    });

    document.addEventListener('focusout', (e) => {
      const el = e.target;
      const fmtType = AppFormatters.detectFormatType(el);
      if (!fmtType) return;

      const withWon = el.dataset.won === 'true';
      const formatted = AppFormatters.applyFormatByType(el.value, fmtType, withWon);
      if (el.value !== formatted) {
        el.value = formatted;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  }

  // 모달이 열릴 때 내부 인풋 필드들 자동 포맷팅 적용
  document.addEventListener('shown.bs.modal', (e) => {
    if (e.target) {
      window.initAutoFormatters(e.target);
    }
  });

  // 초기 자동 바인딩 실행
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.initAutoFormatters());
    } else {
      window.initAutoFormatters();
    }
  }

