const express = require('express');
const path = require('path');
const os = require('os');
const morgan = require('morgan');
const { exec } = require('child_process');
require('dotenv').config();

const { initDb } = require('./config/db');
const { formatDateTime, formatDate, formatBirth, formatPhone } = require('./utils/formatDate');
const SystemModel = require('./models/systemModel');
const SurebizService = require('./services/surebizService');
const notificationController = require('./controllers/notificationController');
const systemController = require('./controllers/systemController');
const routes = require('./routes');

const app = express();
const PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

// EJS Template Locals Helper
app.locals.formatDateTime = formatDateTime;
app.locals.formatDate = formatDate;
app.locals.formatBirth = formatBirth;
app.locals.formatPhone = formatPhone;

// View Engine Setup (EJS)
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'ejs');

// Middlewares
app.use(morgan('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Dynamic Sidebar Menu Tree Middleware (계층형 드롭다운/토글 메뉴)
app.use(async (req, res, next) => {
  try {
    const allMenus = await SystemModel.getAllMenus();
    // use_yn === 'Y' (USE 상태)인 메뉴만 사이드바에 표출
    const activeMenus = allMenus.filter(m => m.use_yn === 'Y');

    // 1단계: 대메뉴 (parent_id 가 null 이거나 0인 메뉴) - sort_order ASC 정렬
    const tree = activeMenus
      .filter(m => !m.parent_id)
      .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || a.menu_id - b.menu_id);

    // 2단계: 중메뉴 및 소메뉴 계층 매핑 및 sort_order ASC 정렬
    tree.forEach(root => {
      root.children = activeMenus
        .filter(c => c.parent_id === root.menu_id)
        .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || a.menu_id - b.menu_id);

      root.children.forEach(sub => {
        sub.children = activeMenus
          .filter(leaf => leaf.parent_id === sub.menu_id)
          .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || a.menu_id - b.menu_id);
      });
    });

    res.locals.sidebarTree = tree;

    // 현재 요청 URL 경로에 매칭되는 메뉴 객체 자동 탐색 (동일 URL 중 하위 메뉴·비밀번호 설정 메뉴 우선)
    const currentPath = req.path;
    const exactMatches = allMenus.filter(m => m.menu_url === currentPath);
    const prefixMatches = exactMatches.length === 0
      ? allMenus.filter(m => m.menu_url && m.menu_url !== '#' && m.menu_url !== '/' && currentPath.startsWith(m.menu_url))
      : [];
    const matchedMenus = (exactMatches.length > 0 ? exactMatches : prefixMatches)
      .slice()
      .sort((a, b) => {
        const aHasPw = (a.access_password && String(a.access_password).trim() !== '') ? 1 : 0;
        const bHasPw = (b.access_password && String(b.access_password).trim() !== '') ? 1 : 0;
        if (bHasPw !== aHasPw) return bHasPw - aHasPw;
        const depthDiff = (Number(b.menu_depth) || 1) - (Number(a.menu_depth) || 1);
        if (depthDiff !== 0) return depthDiff;
        return (b.menu_url || '').length - (a.menu_url || '').length;
      });
    const currentMenu = matchedMenus[0] || null;
    res.locals.currentMenu = currentMenu;
    res.locals.allMenus = allMenus;

    // 메뉴별 접근 비밀번호가 설정된 경우(NULL/빈값 제외) 접근 시 비밀번호 확인 화면 표시
    if (req.method === 'GET' && !currentPath.startsWith('/api/') && matchedMenus.length > 0) {
      const lockedMenu = matchedMenus.find(m => m.access_password && String(m.access_password).trim() !== '');
      if (lockedMenu && !systemController.isMenuPasswordVerified(req, lockedMenu.menu_id)) {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        return res.render('menuLock', {
          title: lockedMenu.menu_name || '접근 제한',
          activeMenu: '',
          lockedMenu,
          dbStatus: require('./config/db').getDbStatus()
        });
      }
    }
  } catch (err) {
    res.locals.sidebarTree = [];
    res.locals.currentMenu = null;
    res.locals.allMenus = [];
  }
  next();
});

// Routes
app.use('/', routes);

// 404 Handler
app.use((req, res, next) => {
  res.status(404).render('dashboard', {
    title: '404 Not Found',
    activeMenu: '',
    overview: { totalCount: 0, totalAmount: 0, completedCount: 0, pendingCount: 0, cancelledCount: 0 },
    categoryStats: [],
    dailyTrends: [],
    recentItems: [],
    dbStatus: { connected: false }
  });
});

// Error Handler
app.use((err, req, res, next) => {
  console.error('Unhandled Application Error:', err);
  res.status(500).send('서버 내부 오류가 발생했습니다: ' + err.message);
});

// 현재 PC의 내부망 IPv4 주소 추출 함수
function getLocalIpAddress() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

// 브라우저 자동 실행 함수
function openBrowser(url) {
  const startCmd = process.platform === 'win32'
    ? `start chrome "${url}"`
    : process.platform === 'darwin'
    ? `open -a "Google Chrome" "${url}"`
    : `google-chrome "${url}"`;

  exec(startCmd, (err) => {
    if (err) {
      // Chrome 직접 실행 실패 시 기본 브라우저로 폴백
      const fallbackCmd = process.platform === 'win32' ? `start "" "${url}"` : `open "${url}"`;
      exec(fallbackCmd);
    }
  });
}

// Server Initialization
async function startServer() {
  console.log('🚀 서버를 시작합니다...');
  
  // DB 연결 시도 (실패해도 서버는 정상 실행되며 Mock 모드로 동작)
  await initDb();

  const localIp = getLocalIpAddress();

  app.listen(PORT, HOST, () => {
    const localUrl = `http://localhost:${PORT}`;
    const networkUrl = `http://${localIp}:${PORT}`;

    console.log(`=================================================`);
    console.log(`🌐 Admin Portal 서버가 실행되었습니다!`);
    console.log(`📌 로컬 접속 (현재 PC):   ${localUrl}`);
    console.log(`📡 내부망 접속 (다른 PC): ${networkUrl}`);
    console.log(`📊 주요 화면:`);
    console.log(`   - 대시보드:    ${localUrl}/dashboard`);
    console.log(`   - 통계 분석:   ${localUrl}/stats`);
    console.log(`   - 데이터 조회: ${localUrl}/data`);
    console.log(`   - 회원 관리:   ${localUrl}/users`);
    console.log(`   - 개통 이력:   ${localUrl}/activations`);
    console.log(`🚀 브라우저 창을 엽니다...`);
    console.log(`=================================================`);

    // 크롬 브라우저 창 자동 실행 (NO_OPEN_BROWSER=true 설정 시 생략)
    if (process.env.NO_OPEN_BROWSER !== 'true') {
      openBrowser(localUrl);
    }

    // SureBiz 승인 템플릿 자동 동기화 데몬 가동 (매일 새벽 03:00)
    SurebizService.startAutoTemplateSyncDaemon();

    // 정기 배치 스케줄러 워커 가동 (정시 / 매시 30분 슬롯 자동 실행)
    notificationController.startBatchSchedulerDaemon();
  });
}

if (require.main === module) {
  startServer();
}

module.exports = app;

