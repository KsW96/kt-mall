const NotificationModel = require('../models/notificationModel');

/**
 * 슈어비즈 (SureBiz / 슈어엠 SureM) 카카오 알림톡 API 연동 서비스
 * - 카카오 검수 '승인완료' 템플릿만 발송 허용
 * - 서버 측 승인 원문 기반 #{변수} 치환 (클라이언트 임의 본문 변조 원천 차단)
 * - 3중 실발송 차단 안전장치 (테스트모드 Y / 010-0000-xxxx 가상번호 / API 키 미설정 시 100% 내부 시뮬레이션)
 */
const SurebizService = {
  /**
   * 템플릿 본문 내 #{변수명} 목록 추출
   */
  extractVariables(content = '') {
    const matches = String(content || '').match(/#\{[^}]+\}/g) || [];
    return Array.from(new Set(matches));
  },

  /**
   * 승인된 템플릿 원문(approvedContent)에 변수 맵(params) 치환
   * - 고정 별칭(cust_nm, phone_num 등) + 템플릿 내 모든 #{변수명} 동적 키 지원
   */
  replaceVariables(approvedContent = '', params = {}) {
    const p = params || {};
    let result = String(approvedContent || '');

    // 1. 동적 #{변수명} 치환 (params에 직접 전달된 모든 변수명 우선 적용)
    result = result.replace(/#\{([^}]+)\}/g, (fullMatch, varName) => {
      const key = String(varName || '').trim();
      const directVal = p[key] !== undefined ? p[key] : p[fullMatch];
      if (directVal !== undefined && directVal !== null && String(directVal).trim() !== '') {
        return String(directVal);
      }
      return fullMatch;
    });

    // 2. 단체 발송/레거시 별칭 치환 (cust_nm, phone_num, model_nm, opening_dt, installment_principal)
    const aliasReplacements = [
      { regex: /#\{고객명\}|\{NAME\}|\{고객명\}/gi, val: p.cust_nm || p.customerName || p['고객명'] },
      { regex: /#\{개통번호\}|\{PHONE\}|\{개통번호\}/gi, val: p.phone_num || p.phone || p['개통번호'] },
      { regex: /#\{단말기명\}|\{MODEL\}|\{단말기명\}/gi, val: p.model_nm || p.modelName || p['단말기명'] },
      { regex: /#\{개통일자\}|\{DATE\}|\{개통일자\}/gi, val: p.opening_dt || p.openDate || p['개통일자'] }
    ];
    for (const item of aliasReplacements) {
      if (item.val !== undefined && item.val !== null && String(item.val).trim() !== '') {
        result = result.replace(item.regex, String(item.val));
      }
    }

    const rawPrice = p.installment_principal !== undefined ? p.installment_principal : (p.price !== undefined ? p.price : p['할부원금']);
    if (rawPrice !== undefined && rawPrice !== null && String(rawPrice).trim() !== '') {
      const formattedPrice = isNaN(Number(String(rawPrice).replace(/,/g, '')))
        ? String(rawPrice)
        : Number(String(rawPrice).replace(/,/g, '')).toLocaleString();
      result = result.replace(/#\{할부원금\}|\{PRICE\}|\{할부원금\}/gi, formattedPrice);
    }

    return result;
  },

  /**
   * 치환 후 미치환된 #{변수} 잔존 여부 검사
   */
  findUnreplacedVariables(text = '') {
    return Array.from(new Set(String(text || '').match(/#\{[^}]+\}/g) || []));
  },

  /**
   * 슈어엠(SureM) 공식 /api/v1/send/alimtalk attachment.button 규격 변환
   * (type, name, url_mobile, url_pc, scheme_android, scheme_ios)
   */
  formatSurebizButtons(buttons = []) {
    if (!Array.isArray(buttons)) return [];
    return buttons
      .filter(b => b && (b.name || b.button_name))
      .slice(0, 5)
      .map(b => {
        const btnType = String(b.linkType || b.type || b.button_type || 'WL').toUpperCase();
        const btnName = String(b.name || b.button_name).trim().slice(0, 14);
        const mobileUrl = String(b.linkMo || b.url_mobile || b.url || 'https://m.kt.com').trim();
        const pcUrl = String(b.linkPc || b.url_pc || mobileUrl).trim();
        if (btnType === 'AL') {
          return {
            type: 'AL',
            name: btnName,
            scheme_android: String(b.linkAnd || b.scheme_android || mobileUrl).trim(),
            scheme_ios: String(b.linkIos || b.scheme_ios || mobileUrl).trim(),
            url_mobile: mobileUrl
          };
        }
        return {
          type: btnType,
          name: btnName,
          url_mobile: mobileUrl,
          url_pc: pcUrl
        };
      });
  },

  /**
   * 통신사 비할당 가상 더미 번호(010-0000-xxxx) 여부 판별
   */
  isVirtualDummyPhone(phone = '') {
    const clean = String(phone).replace(/[^0-9]/g, '');
    return clean.startsWith('0100000') || clean === '01012345678';
  },

  /**
   * 단건 알림톡 발송 (개별/직접 테스트 발송 및 예약 발송 지원)
   */
  async sendSingle({
    templateId,
    templateCode,
    receiver,
    receiverName = '고객',
    params = {},
    rdate = '',
    rtime = '',
    testmode = 'Y',
    resendYn = '',
    scheduleId = null,
    sendSource = 'MANUAL'
  }) {
    if (await NotificationModel.getGlobalSendLock()) {
      return {
        success: false,
        blockedByGlobalLock: true,
        message: '🚨 [긴급 발송 중단] 현재 전체 발송 차단 상태입니다. 알림톡 발송이 즉시 중단되었습니다.'
      };
    }
    const config = await NotificationModel.getSurebizConfig();
    const tpl = await NotificationModel.getAlimtalkTemplateByCodeOrId({
      id: templateId,
      templateCode
    });

    if (!tpl) {
      return {
        success: false,
        message: '사전 등록된 알림톡 템플릿을 찾을 수 없습니다. 허용된 템플릿만 발송할 수 있습니다.'
      };
    }

    // 1. 카카오 검수 상태 검증 ('승인완료'만 발송 허용)
    if (tpl.kakao_status !== '승인완료') {
      return {
        success: false,
        message: `선택하신 템플릿 [${tpl.template_name}]은(는) 현재 '${tpl.kakao_status}' 상태입니다. 카카오 검수 '승인완료'된 템플릿만 발송 가능합니다.`
      };
    }

    // 2. 서버 측 승인 원문 기반 변수 치환 (클라이언트 본문 변조 원천 차단)
    const mergedParams = {
      ...params,
      cust_nm: params.cust_nm || params.customerName || receiverName || '고객',
      phone_num: params.phone_num || params.phone || receiver
    };
    const finalMessage = this.replaceVariables(tpl.content, mergedParams).replace(/\r\n/g, '\n');

    // 3. 미치환 변수 잔존 검사
    const remainVars = this.findUnreplacedVariables(finalMessage);
    if (remainVars.length > 0) {
      return {
        success: false,
        message: `치환되지 않은 템플릿 변수(${remainVars.join(', ')})가 남아 있어 발송이 중단되었습니다.`
      };
    }

    // 4. 카카오 알림톡 1,000자 제한 검사
    if (finalMessage.length > 1000) {
      return {
        success: false,
        message: `알림톡 본문 길이(${finalMessage.length}자)가 카카오 규격 최대 한도(1,000자)를 초과하여 발송할 수 없습니다.`
      };
    }

    const cleanReceiver = String(receiver || '').replace(/[^0-9]/g, '');
    if (!cleanReceiver || cleanReceiver.length < 10) {
      return {
        success: false,
        message: '유효한 수신자 휴대폰 번호를 입력해 주세요.'
      };
    }

    const formattedButtons = this.formatSurebizButtons(tpl.buttons);
    const activeTestmode = (testmode || config.testmodeYn || 'Y').toUpperCase();
    const activeResend = (resendYn || tpl.fallback_sms_yn || config.resendYn || 'N').toUpperCase();
    const isDummy = this.isVirtualDummyPhone(cleanReceiver);
    const activeSecretKey = config.secretKey || config.deptcode || '';
    const hasCredentials = Boolean(config.usercode && activeSecretKey && config.yellowidKey);
    const reservationDt = (rdate && rtime) ? `${rdate} ${rtime}` : null;

    const toSuremPhone = (phone) => {
      const d = String(phone || '').replace(/[^0-9]/g, '');
      if (d.startsWith('82')) return `82-${d.slice(2)}`;
      if (d.startsWith('0')) return `82-${d.slice(1)}`;
      return d ? `82-${d}` : '';
    };

    const reqPhoneDigits = (config.sender || '02-805-1999').replace(/[^0-9]/g, '').slice(0, 12);
    const rdateDigits = String(rdate || '').replace(/[^0-9]/g, '').slice(0, 8);
    const rtimeDigits = String(rtime || '').replace(/[^0-9]/g, '').padEnd(6, '0').slice(0, 6);
    const reservedTimeStr = (rdateDigits.length === 8 && rtimeDigits.length === 6)
      ? `${rdateDigits}${rtimeDigits}`
      : undefined;
    // SureM Polling(/api/v2/report/responseAll)의 member 필드와 1:1 매칭하기 위한 고유 정수 messageId
    const suremMessageId = Number(`${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 10)}`);

    // 슈어엠(SureM) 공식 REST API v1 (/api/v1/send/alimtalk) JSON Payload 구성
    const surebizPayload = {
      bizType: 'AT',
      senderKey: config.yellowidKey || '40CHAR_KAKAO_SENDER_KEY_PLACEHOLDER',
      templateCode: tpl.kakao_code || tpl.template_code,
      to: toSuremPhone(cleanReceiver),
      reqPhone: reqPhoneDigits,
      text: finalMessage,
      // 강조표기형 템플릿에 실제 title이 등록된 경우에만 templateTitle 전송 (일반형 NONE 템플릿에 template_name을 넣으면 카카오 규격 불일치 발생)
      templateTitle: (tpl.title && String(tpl.title).trim()) ? String(tpl.title).trim() : undefined,
      messageId: suremMessageId,
      reservedTime: reservedTimeStr,
      reSend: activeResend,
      reText: activeResend !== 'N' ? `[KT몰 안내]\n${finalMessage}` : undefined,
      attachment: formattedButtons.length > 0 ? { button: formattedButtons } : undefined
    };

    // 5. 3중 실발송 차단 안전 가드:
    // (1) 가상 더미 번호(010-0000-xxxx)이거나, (2) 테스트모드(Y)이거나, (3) 슈어비즈 인증키 미입력 상태이면 100% 내부 안전 시뮬레이션 수행
    if (isDummy || activeTestmode === 'Y' || !hasCredentials) {
      const simReason = isDummy
        ? '가상 더미 번호 보호 가드 작동 (실발송 차단)'
        : (activeTestmode === 'Y' ? '테스트 시뮬레이션 모드 (건수 미차감)' : '슈어비즈 API 키 미설정 (자동 시뮬레이션)');

      const statusDesc = reservationDt
        ? `[예약:${reservationDt}] 슈어비즈 알림톡 시뮬레이션 완료 (${simReason})`
        : `슈어비즈 알림톡 시뮬레이션 완료 (${simReason})`;

      const logRes = await NotificationModel.createLog({
        msg_type: 'ALIMTALK',
        sender_phone: config.sender || '02-805-1999',
        receiver_name: mergedParams.cust_nm,
        receiver_phone: receiver,
        title: tpl.title || tpl.template_name,
        content: finalMessage,
        template_code: tpl.kakao_code || tpl.template_code,
        reservation_dt: reservationDt,
        status: 'SUCCESS',
        status_desc: statusDesc,
        result_code: '200 (SIM)',
        msg_id: `SUREBIZ_SIM_${Date.now()}`,
        carrier: 'KAKAO',
        is_test: 'Y',
        send_source: sendSource,
        schedule_id: scheduleId || tpl.id
      });

      return {
        success: true,
        simulated: true,
        testmode: 'Y',
        logId: logRes.log_id,
        templateCode: tpl.kakao_code || tpl.template_code,
        templateName: tpl.template_name,
        resendYn: activeResend,
        reservationDt,
        payloadPreview: {
          ...surebizPayload,
          senderKey: config.yellowidKey ? `${config.yellowidKey.slice(0, 6)}***MASKED***` : 'DEMO_KEY'
        },
        message: `[안전 시뮬레이션 완료] 슈어비즈 알림톡 규격 검증 및 내부 발송 이력(sms_log) 기록이 완료되었습니다.\n• 사유: ${simReason}\n• 템플릿: ${tpl.template_name} (${tpl.kakao_code})`
      };
    }

    // 6. 실전 운영 발송 (1차 rest.surem.com -> 2차 gw.surem.com, Bearer Token 인증)
    try {
      const accessToken = await this.getAccessToken(config);
      const sendUrls = this.buildFailoverUrls(config.endpoint, config.endpointBackup, '/api/v1/send/alimtalk');
      const { response, resData } = await this.requestWithFailover(sendUrls, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify(surebizPayload)
      });
      const normCode = String(resData.code || '').trim().toUpperCase();
      const isOk = response.ok && ['A0000', 'A000', '200', '0000', 'OK'].includes(normCode);
      const resultCode = String(resData.code || response.status || '200');
      const statusDesc = isOk
        ? (reservationDt ? `[예약:${reservationDt}] SureBiz 알림톡 접수 성공 (수신결과 대기중)` : 'SureBiz 알림톡 접수 성공 (최종 수신결과 대기중)')
        : `SureBiz 응답 오류 (${resultCode}): ${resData.message || response.statusText || '발송 실패'}`;

      const logRes = await NotificationModel.createLog({
        msg_type: 'ALIMTALK',
        sender_phone: config.sender || '02-805-1999',
        receiver_name: mergedParams.cust_nm,
        receiver_phone: receiver,
        title: tpl.title || tpl.template_name,
        content: finalMessage,
        template_code: tpl.kakao_code || tpl.template_code,
        reservation_dt: reservationDt,
        status: isOk ? 'SUCCESS' : 'FAIL',
        status_desc: statusDesc,
        result_code: resultCode,
        msg_id: String(suremMessageId),
        carrier: 'KAKAO',
        is_test: 'N',
        send_source: sendSource,
        schedule_id: scheduleId || tpl.id
      });

      // 실발송 접수 성공 시 5초 뒤 백그라운드에서 최종 카카오 수신 결과 1회 자동 폴링
      if (isOk) {
        setTimeout(() => {
          this.pollDeliveryReports().catch(() => {});
        }, 5000);
      }

      return {
        success: isOk,
        simulated: false,
        testmode: 'N',
        logId: logRes.log_id,
        messageId: String(suremMessageId),
        resultCode,
        message: statusDesc
      };
    } catch (err) {
      await NotificationModel.createLog({
        msg_type: 'ALIMTALK',
        sender_phone: config.sender || '02-805-1999',
        receiver_name: mergedParams.cust_nm,
        receiver_phone: receiver,
        title: tpl.title || tpl.template_name,
        content: finalMessage,
        template_code: tpl.kakao_code || tpl.template_code,
        reservation_dt: reservationDt,
        status: 'FAIL',
        status_desc: `슈어비즈 통신 실패: ${err.message}`,
        result_code: 'NET_ERR',
        msg_id: `SUREBIZ_ERR_${Date.now()}`,
        carrier: 'KAKAO',
        is_test: 'N',
        send_source: sendSource,
        schedule_id: scheduleId || tpl.id
      });

      return {
        success: false,
        simulated: false,
        message: `슈어비즈 API 서버 통신 중 오류가 발생했습니다: ${err.message}`
      };
    }
  },

  /**
   * 다건(단체) 알림톡 발송 (타겟 조건 매칭 고객 일괄 발송)
   */
  async sendBulk({
    templateId,
    templateCode,
    receiverList = [],
    rdate = '',
    rtime = '',
    testmode = 'Y',
    resendYn = '',
    scheduleId = null,
    sendSource = 'MANUAL'
  }) {
    const tpl = await NotificationModel.getAlimtalkTemplateByCodeOrId({
      id: templateId,
      templateCode
    });

    if (!tpl) {
      return {
        success: false,
        message: '사전 등록된 알림톡 템플릿을 찾을 수 없습니다.'
      };
    }

    if (tpl.kakao_status !== '승인완료') {
      return {
        success: false,
        message: `선택하신 템플릿 [${tpl.template_name}]은(는) '${tpl.kakao_status}' 상태이므로 단체 발송을 실행할 수 없습니다. ('승인완료' 템플릿만 가능)`
      };
    }

    if (!Array.isArray(receiverList) || receiverList.length === 0) {
      return {
        success: false,
        message: '발송할 대상 고객 목록이 비어 있습니다.'
      };
    }

    const config = await NotificationModel.getSurebizConfig();
    const effectiveTestmode = String(testmode || config.testmodeYn || 'Y').toUpperCase() === 'N' ? 'N' : 'Y';

    let successCount = 0;
    let failCount = 0;
    let simulatedCount = 0;
    let blockedByGlobalLock = false;

    for (const item of receiverList) {
      const res = await this.sendSingle({
        templateId: tpl.id,
        templateCode: tpl.template_code,
        receiver: item.phone || item.phone_num,
        receiverName: item.name || item.cust_nm || '고객',
        params: {
          cust_nm: item.name || item.cust_nm || '고객',
          phone_num: item.phone || item.phone_num || '',
          model_nm: item.model || item.model_nm || '',
          opening_dt: item.date || item.opening_dt || '',
          installment_principal: item.price !== undefined ? item.price : (item.installment_principal || 0)
        },
        rdate,
        rtime,
        testmode: effectiveTestmode,
        resendYn
      });
      if (res && res.blockedByGlobalLock) {
        blockedByGlobalLock = true;
        failCount++;
        break;
      }

      if (res.success) {
        successCount++;
        if (res.simulated) simulatedCount++;
      } else {
        failCount++;
      }
    }

    return {
      success: !blockedByGlobalLock && successCount > 0,
      blockedByGlobalLock,
      totalCount: receiverList.length,
      successCount,
      failCount,
      simulatedCount,
      testmode: effectiveTestmode,
      templateName: tpl.template_name,
      kakaoCode: tpl.kakao_code,
      message: blockedByGlobalLock
        ? `🚨 [긴급 발송 중단] 전체 발송 차단 상태가 감지되어 알림톡 단체 발송이 즉시 중단되었습니다. (성공 ${successCount}건 / 총 ${receiverList.length}건)`
        : `슈어비즈 알림톡 단체 발송 완료: 총 ${receiverList.length}건 중 성공 ${successCount}건 / 실패 ${failCount}건 (${effectiveTestmode === 'Y' || simulatedCount === successCount ? '테스트/안전 시뮬레이션' : '실발송 완료'})`
    };
  },

  /**
   * 슈어엠(SureM) 공식 REST API Failover URL 목록 생성
   */
  buildFailoverUrls(primaryBase, backupBase, subPath) {
    const normalizeOrigin = (val, fallback) => {
      const raw = String(val || fallback).trim().replace(/\/+$/, '');
      try {
        const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
        return u.origin;
      } catch (e) {
        return fallback;
      }
    };
    const pOrigin = normalizeOrigin(primaryBase, 'https://rest.surem.com');
    const bOrigin = normalizeOrigin(backupBase, 'https://gw.surem.com');
    const cleanSub = subPath.startsWith('/') ? subPath : `/${subPath}`;
    const u1 = `${pOrigin}${cleanSub}`;
    const u2 = `${bOrigin}${cleanSub}`;
    return u1 === u2 ? [u1] : [u1, u2];
  },

  /**
   * 1차(rest.surem.com) / 2차(gw.surem.com) HTTP 요청 공통 Failover
   */
  async requestWithFailover(urls, fetchOptions) {
    let lastErr = null;
    for (const url of urls) {
      try {
        const response = await fetch(url, fetchOptions);
        const resData = await response.json().catch(() => ({}));
        return { response, resData, calledUrl: url };
      } catch (err) {
        lastErr = err;
        console.warn(`SureBiz 서버 호출 실패 (${url}) -> 다음 서버 시도:`, err.message);
      }
    }
    throw lastErr || new Error('SureBiz 1차/2차 서버 모두 연결에 실패했습니다.');
  },

  /**
   * 슈어엠(SureM) Bearer Access Token 발급 및 1시간 캐싱 (/api/v1/auth/token)
   */
  _tokenCache: { key: '', token: '', expiresAt: 0 },

  async getAccessToken(config) {
    const userCode = String(config.usercode || '').trim();
    const secretKey = String(config.secretKey || config.deptcode || '').trim();
    const cacheKey = `${userCode}:${secretKey}`;
    const now = Date.now();

    if (this._tokenCache.token && this._tokenCache.key === cacheKey && this._tokenCache.expiresAt > now + 60000) {
      return this._tokenCache.token;
    }

    const tokenUrls = this.buildFailoverUrls(config.endpoint, config.endpointBackup, '/api/v1/auth/token');
    const { response, resData, calledUrl } = await this.requestWithFailover(tokenUrls, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ userCode, secretKey })
    });

    const accessToken = resData && resData.data && resData.data.accessToken;
    if (!response.ok || !accessToken) {
      const errDetail = (resData && (resData.message || resData.code)) ? `${resData.code || response.status} ${resData.message || ''}`.trim() : `HTTP ${response.status}`;
      throw new Error(`SureBiz 인증 토큰 발급 실패 (${calledUrl}): ${errDetail}`);
    }

    const expiresInSec = Number(resData.data.expiresIn || 3600);
    this._tokenCache = {
      key: cacheKey,
      token: accessToken,
      expiresAt: now + expiresInSec * 1000
    };
    return accessToken;
  },

  _syncInProgress: false,
  _autoSyncTimer: null,
  _lastDawnSyncDate: '',

  /**
   * 서버 기동 시 1회 + 매일 새벽(03:00) 주기적 자동 템플릿 동기화 데몬 시작
   */
  startAutoTemplateSyncDaemon() {
    if (this._autoSyncTimer) return;

    const runSafeSync = async (reason) => {
      if (this._syncInProgress) return;
      this._syncInProgress = true;
      try {
        const res = await this.syncApprovedTemplates();
        if (res.success) {
          console.log(`🔄 [SureBiz AutoSync - ${reason}] 템플릿 ${res.syncedCount}건 자동 동기화 완료`);
        }
      } catch (err) {
        console.warn(`⚠️ [SureBiz AutoSync - ${reason}] 동기화 중 경고:`, err.message);
      } finally {
        this._syncInProgress = false;
      }
    };

    // Case 2 (서버 기동 시 자동 동기화)는 개발/점검 기간 동안 비활성화 유지
    // setTimeout(() => { runSafeSync('SERVER_STARTUP'); }, 3000);

    // Case 1: 매일 새벽 03:00 주기적 자동 동기화 (1분 간격 체크)
    this._autoSyncTimer = setInterval(() => {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      if (now.getHours() === 3 && now.getMinutes() === 0 && this._lastDawnSyncDate !== todayStr) {
        this._lastDawnSyncDate = todayStr;
        runSafeSync(`DAILY_DAWN_${todayStr}`);
      }
    }, 60 * 1000);

    if (typeof this._autoSyncTimer.unref === 'function') {
      this._autoSyncTimer.unref();
    }
  },

  /**
   * SureBiz(SureM) 카카오 승인 템플릿 목록 연동 및 DB 동기화
   * 1) POST /api/v1/auth/token -> Bearer Access Token 발급
   * 2) GET /api/v1/template/list?senderKey=... -> 템플릿 코드 리스트 조회
   * 3) GET /api/v1/template?senderKey=...&templateCode=... -> 템플릿 본문/버튼/검수상태 상세 조회
   */
  async syncApprovedTemplates() {
    const config = await NotificationModel.getSurebizConfig();
    const activeSecretKey = config.secretKey || config.deptcode || '';
    const hasCredentials = Boolean(config.usercode && activeSecretKey && config.yellowidKey);

    if (!hasCredentials) {
      return {
        success: false,
        needConfig: true,
        isLiveApi: false,
        syncedCount: 0,
        templates: [],
        message: 'SureBiz 연동 설정(계정 아이디, REST API 키, 40자리 발신프로필 키)이 등록되어 있지 않습니다.\n상단 [SureBiz 연동 설정]에서 인증 정보를 입력한 후 다시 시도해 주세요.'
      };
    }

    let remoteTemplates = [];
    let apiErrorMsg = '';
    const listQuery = new URLSearchParams({
      senderKey: config.yellowidKey,
      page: '1',
      count: '200'
    }).toString();
    const listUrls = this.buildFailoverUrls(config.endpoint, config.endpointBackup, `/api/v1/template/list?${listQuery}`);
    let calledUrl = listUrls[0];

    try {
      const accessToken = await this.getAccessToken(config);
      const authHeaders = {
        'Content-Type': 'application/json; charset=UTF-8',
        Authorization: `Bearer ${accessToken}`
      };

      const { response, resData, calledUrl: usedUrl } = await this.requestWithFailover(listUrls, {
        method: 'GET',
        headers: authHeaders
      });
      calledUrl = usedUrl;

      if (response.ok) {
        const rawList = (resData && resData.data && Array.isArray(resData.data.list))
          ? resData.data.list
          : (Array.isArray(resData.templates) ? resData.templates : (Array.isArray(resData.data) ? resData.data : []));

        if (rawList.length > 0) {
          const mapInspectionStatus = (code) => {
            const c = String(code || '').toUpperCase();
            if (c === 'APR') return '승인완료';
            if (c === 'REQ') return '심사중';
            if (c === 'REJ') return '반려';
            if (c === 'REG') return '등록';
            return code || '승인완료';
          };

          for (const item of rawList) {
            const tplCode = item.templateCode || item.template_code || item.templtCode;
            if (!tplCode) continue;

            // list 응답에 본문이 없으면 공식 스펙대로 /api/v1/template 상세 조회 호출
            let detail = item;
            if (!item.templateContent && !item.content) {
              const detailQuery = new URLSearchParams({
                senderKey: config.yellowidKey,
                templateCode: tplCode
              }).toString();
              const detailUrls = this.buildFailoverUrls(config.endpoint, config.endpointBackup, `/api/v1/template?${detailQuery}`);
              try {
                const detailRes = await this.requestWithFailover(detailUrls, {
                  method: 'GET',
                  headers: authHeaders
                });
                if (detailRes.response.ok && detailRes.resData && detailRes.resData.data) {
                  detail = detailRes.resData.data;
                }
              } catch (detailErr) {
                console.warn(`SureBiz 템플릿 상세 조회 실패 (${tplCode}):`, detailErr.message);
              }
            }

            const contentStr = String(detail.templateContent || detail.content || detail.text || '').replace(/\r\n/g, '\n');
            remoteTemplates.push({
              template_code: detail.templateCode || tplCode,
              template_name: detail.templateName || detail.template_name || tplCode,
              kakao_code: detail.templateCode || tplCode,
              kakao_status: mapInspectionStatus(detail.inspectionStatus || detail.status_name || detail.kakao_status),
              title: detail.templateTitle || detail.title || '',
              content: contentStr,
              buttons: detail.buttons || [],
              variables: Array.from(new Set(contentStr.match(/#\{[^}]+\}/g) || [])),
              source_created_at: detail.createdAt || detail.modifiedAt || null,
              source_modified_at: detail.modifiedAt || detail.createdAt || null,
              target_category: '전체'
            });
          }
          // 최신 등록일(또는 수정일) 내림차순 정렬
          remoteTemplates.sort((a, b) => {
            const da = String(a.source_created_at || a.source_modified_at || '');
            const db = String(b.source_created_at || b.source_modified_at || '');
            return db.localeCompare(da);
          });
        } else {
          apiErrorMsg = resData.message || resData.msg || 'SureBiz에서 반환된 등록 템플릿이 0건입니다.';
        }
      } else {
        apiErrorMsg = `HTTP ${response.status} 응답 오류${resData.message ? ' - ' + resData.message : ''}`;
      }
    } catch (e) {
      apiErrorMsg = e.message;
    }

    if (remoteTemplates.length === 0) {
      return {
        success: false,
        isLiveApi: true,
        syncedCount: 0,
        templates: [],
        message: `SureBiz 실서버 템플릿 조회 실패 (${calledUrl}): ${apiErrorMsg || '등록된 템플릿이 없습니다.'}`
      };
    }

    const syncResult = await NotificationModel.syncApprovedAlimtalkTemplates(remoteTemplates);
    await NotificationModel.recordAlimtalkSyncTime().catch(() => {});
    return {
      success: true,
      isLiveApi: true,
      syncedCount: syncResult.syncedCount || remoteTemplates.length,
      templates: syncResult.templates || remoteTemplates,
      message: `SureBiz 실제 템플릿 총 ${syncResult.syncedCount || remoteTemplates.length}건이 성공적으로 동기화되었습니다.`
    };
  },

  /**
   * 슈어엠(SureM) 알림톡 전송 결과 Polling 및 DB 이력(sms_log) 최종 상태 동기화
   * 1) GET /api/v2/report/responseAll?type=T -> 미완료 카카오 비즈메시지 결과 최대 300건 조회
   * 2) member(messageId) 기준으로 sms_log의 status, result_code, status_desc, carrier 갱신
   * 3) POST /api/v2/report/complete (checksum 전달) -> 조회 완료 확정
   */
  async pollDeliveryReports() {
    const config = await NotificationModel.getSurebizConfig();
    const activeSecretKey = config.secretKey || config.deptcode || '';
    if (!config.usercode || !activeSecretKey) {
      return {
        success: false,
        updatedCount: 0,
        reports: [],
        message: 'SureBiz 인증 설정이 되어 있지 않습니다.'
      };
    }

    try {
      const accessToken = await this.getAccessToken(config);
      const authHeaders = {
        'Content-Type': 'application/json; charset=UTF-8',
        Authorization: `Bearer ${accessToken}`
      };

      const pollUrls = this.buildFailoverUrls(config.endpoint, config.endpointBackup, '/api/v2/report/responseAll?type=T');
      const { response, resData } = await this.requestWithFailover(pollUrls, {
        method: 'GET',
        headers: authHeaders
      });

      const code = String(resData.code || '').trim().toUpperCase();
      if (code === 'A1010') {
        return {
          success: true,
          updatedCount: 0,
          reports: [],
          message: '대기 중인 신규 알림톡 전송 결과가 없습니다.'
        };
      }

      if (!response.ok || (code !== 'A0000' && code !== '200' && code !== '0000')) {
        return {
          success: false,
          updatedCount: 0,
          reports: [],
          message: `결과 조회 실패 (${code || response.status}): ${resData.message || response.statusText || '오류'}`
        };
      }

      const reports = Array.isArray(resData.data) ? resData.data : [];
      const mediaMap = { A: 'KAKAO', F: 'KAKAO_FRIEND', S: 'SKT', K: 'KT', L: 'LGU+', V: 'TTS' };
      let updatedCount = 0;

      for (const item of reports) {
        const msgId = String(item.member || '').trim();
        if (!msgId) continue;

        const isDelivered = String(item.result) === '2';
        const errCode = String(item.errorcode || '').trim();
        const mediaLabel = mediaMap[String(item.mediatype || '').toUpperCase()] || String(item.mediatype || 'KAKAO');
        const recvRaw = String(item.recvtime || '').trim();
        const recvFormatted = recvRaw.length === 14
          ? `${recvRaw.slice(0, 4)}-${recvRaw.slice(4, 6)}-${recvRaw.slice(6, 8)} ${recvRaw.slice(8, 10)}:${recvRaw.slice(10, 12)}:${recvRaw.slice(12, 14)}`
          : recvRaw;

        const statusDesc = isDelivered
          ? `카카오/대체문자 최종 수신 성공 (${mediaLabel}${recvFormatted ? ', ' + recvFormatted : ''})`
          : `카카오/문자 최종 전송 실패 (에러코드: ${errCode || 'UNKNOWN'}${recvFormatted ? ', ' + recvFormatted : ''})`;

        const upd = await NotificationModel.updateLogDeliveryResult(msgId, {
          status: isDelivered ? 'SUCCESS' : 'FAIL',
          result_code: errCode || (isDelivered ? '2' : '4'),
          status_desc: statusDesc,
          carrier: mediaLabel
        });
        if (upd.updated) updatedCount++;
      }

      // 공식 규격: checksum으로 결과 완료 처리해야 다음 조회 시 중복 반환되지 않음
      if (resData.checksum) {
        const completeUrls = this.buildFailoverUrls(config.endpoint, config.endpointBackup, '/api/v2/report/complete');
        await this.requestWithFailover(completeUrls, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ checksum: resData.checksum })
        }).catch(err => console.warn('SureBiz report complete error:', err.message));
      }

      return {
        success: true,
        updatedCount,
        totalFetched: reports.length,
        reports,
        message: `알림톡 전송 결과 ${reports.length}건 조회 완료 (이력 ${updatedCount}건 반영)`
      };
    } catch (err) {
      console.error('SurebizService.pollDeliveryReports error:', err.message);
      return {
        success: false,
        updatedCount: 0,
        reports: [],
        message: `결과 조회 중 오류: ${err.message}`
      };
    }
  }
};

module.exports = SurebizService;
