/* ================= 图书馆座位预约系统 · 前端 ================= */

const app = document.getElementById('app');
const toastZone = document.getElementById('toast-zone');
const modalZone = document.getElementById('modal-zone');

const state = {
  token: localStorage.getItem('ls_token') || '',
  user: null,
  config: null,
  view: '',
  rooms: [],
  announcements: [],
  booking: { date: '', roomId: 0, start: 9, duration: 2, seats: [], selected: null, summary: null },
  my: { list: [], today: '' },
  admin: { stats: null, res: [], users: [], seats: [], roomId: 0, filter: { date: '', status: '', keyword: '' } },
};

const DOW = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const STATUS = {
  booked: ['待签到', 'booked'],
  checked_in: ['使用中', 'checked_in'],
  completed: ['已完成', 'completed'],
  cancelled: ['已取消', 'cancelled'],
  noshow: ['违约', 'noshow'],
};

/* ---------------- 工具 ---------------- */
const pad = n => String(n).padStart(2, '0');

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${m}月${d}日 ${DOW[new Date(y, m - 1, d).getDay()]}`;
}

function shortDate(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  return `${Number(m)}/${Number(d)}`;
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  toastZone.appendChild(el);
  setTimeout(() => {
    el.style.transition = '.25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
    setTimeout(() => el.remove(), 260);
  }, 2400);
}

function passwordModal() {
  modalZone.innerHTML = `
    <div class="modal">
      <h3>修改登录密码</h3>
      <p>修改成功后需要用新密码重新登录。</p>
      <div class="field"><label>当前密码</label>
        <input class="input" id="p-old" type="password" autocomplete="current-password" placeholder="请输入当前密码"></div>
      <div class="field"><label>新密码（至少 6 位）</label>
        <input class="input" id="p-new" type="password" autocomplete="new-password" placeholder="请输入新密码"></div>
      <div class="field"><label>确认新密码</label>
        <input class="input" id="p-new2" type="password" autocomplete="new-password" placeholder="请再次输入新密码"></div>
      <div class="acts">
        <button class="btn ghost" data-pwd="cancel">取消</button>
        <button class="btn" data-pwd="ok">确认修改</button>
      </div>
    </div>`;
  modalZone.classList.add('show');
  modalZone.onclick = async e => {
    const act = e.target.dataset && e.target.dataset.pwd;
    if (act === 'cancel' || e.target === modalZone) {
      modalZone.classList.remove('show');
      return;
    }
    if (act !== 'ok') return;
    const oldPwd = document.getElementById('p-old').value;
    const n1 = document.getElementById('p-new').value;
    const n2 = document.getElementById('p-new2').value;
    if (!oldPwd || !n1) return toast('请填写当前密码和新密码', 'err');
    if (n1.length < 6) return toast('新密码至少 6 位', 'err');
    if (n1 !== n2) return toast('两次输入的新密码不一致', 'err');
    try {
      await api('/api/password', { method: 'POST', body: { old_password: oldPwd, new_password: n1 } });
      modalZone.classList.remove('show');
      toast('密码已修改，请重新登录', 'ok');
      setTimeout(() => {
        state.token = '';
        state.user = null;
        localStorage.removeItem('ls_token');
        renderAuth();
      }, 900);
    } catch (err) {
      toast(err.message, 'err');
    }
  };
}

function confirmBox(title, text, okText = '确认') {
  return new Promise(resolve => {
    modalZone.innerHTML = `
      <div class="modal">
        <h3>${esc(title)}</h3>
        <p>${text}</p>
        <div class="acts">
          <button class="btn ghost" data-modal="cancel">取消</button>
          <button class="btn" data-modal="ok">${esc(okText)}</button>
        </div>
      </div>`;
    modalZone.classList.add('show');
    modalZone.onclick = e => {
      const act = e.target.dataset && e.target.dataset.modal;
      if (act === 'ok') { modalZone.classList.remove('show'); resolve(true); }
      else if (act === 'cancel' || e.target === modalZone) { modalZone.classList.remove('show'); resolve(false); }
    };
  });
}

/* ---------------- 请求 ---------------- */
async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  let res;
  try {
    res = await fetch(path, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (e) {
    throw new Error('无法连接服务器，请确认服务已启动');
  }
  let data = null;
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) {
    const msg = (data && data.error) || `请求失败（${res.status}）`;
    if (res.status === 401 && state.user) {
      state.token = '';
      localStorage.removeItem('ls_token');
      state.user = null;
      renderAuth();
      toast('登录已过期，请重新登录', 'err');
    }
    throw new Error(msg);
  }
  return data || {};
}

/* ---------------- 登录 / 注册 ---------------- */
let authMode = 'login';

function renderAuth() {
  const isLogin = authMode === 'login';
  app.innerHTML = `
  <div class="auth-wrap">
    <div class="auth-card">
      <div class="auth-side">
        <div class="brand">
          <div class="brand-mark">📖</div>
          <div>明德图书馆<br><small style="font-size:11px;opacity:.6;letter-spacing:2px">SEAT RESERVATION</small></div>
        </div>
        <div>
          <h1>一座一约<br>让每个座位都被珍惜</h1>
          <p>在线选座 · 到馆签到 · 信用约束<br>告别占座与排队，把时间留给阅读。</p>
        </div>
        <div class="features">
          <span><i>✓</i> 实时座位状态，一眼看清空位</span>
          <span><i>✓</i> 预约、签到、取消全流程线上完成</span>
          <span><i>✓</i> 违约自动记录，公平使用公共资源</span>
        </div>
      </div>
      <div class="auth-form">
        <h2>${isLogin ? '欢迎回来' : '注册读者账号'}</h2>
        <p class="sub">${isLogin ? '请使用学号与密码登录' : '填写信息后即可开始预约座位'}</p>
        <form id="auth-form">
          <div class="field">
            <label>${isLogin ? '学号 / 工号' : '学号'}</label>
            <input class="input" id="f-no" autocomplete="username" placeholder="请输入学号">
          </div>
          ${isLogin ? '' : `
          <div class="field">
            <label>姓名</label>
            <input class="input" id="f-name" placeholder="请输入真实姓名">
          </div>`}
          <div class="field">
            <label>密码</label>
            <input class="input" id="f-pwd" type="password" autocomplete="current-password" placeholder="请输入密码">
          </div>
          <button class="btn block" type="submit">${isLogin ? '登 录' : '注册并登录'}</button>
        </form>
        <div class="auth-switch">
          ${isLogin ? '还没有账号？<b data-act="switch-auth" data-mode="register">立即注册</b>'
        : '已有账号？<b data-act="switch-auth" data-mode="login">返回登录</b>'}
        </div>
        ${isLogin ? `<div class="demo-tip">
          演示账号：管理员 <code>admin / admin123</code><br>
          学生 <code>2023001 / 123456</code>　<code>2023002 / 123456</code>
        </div>` : ''}
      </div>
    </div>
  </div>`;
  document.getElementById('auth-form').addEventListener('submit', onAuthSubmit);
}

async function onAuthSubmit(e) {
  e.preventDefault();
  const no = document.getElementById('f-no').value.trim();
  const pwd = document.getElementById('f-pwd').value;
  if (!no || !pwd) return toast('请填写学号和密码', 'err');
  const body = { student_no: no, password: pwd };
  if (authMode === 'register') {
    const name = document.getElementById('f-name').value.trim();
    if (!name) return toast('请填写姓名', 'err');
    body.name = name;
  }
  try {
    const data = await api(authMode === 'login' ? '/api/login' : '/api/register', { method: 'POST', body });
    state.token = data.token;
    state.user = data.user;
    localStorage.setItem('ls_token', data.token);
    toast(authMode === 'login' ? '登录成功' : '注册成功', 'ok');
    await afterLogin();
  } catch (err) {
    toast(err.message, 'err');
  }
}

/* ---------------- 数据加载 ---------------- */
async function loadConfig() { state.config = await api('/api/config'); }
async function loadRooms() { state.rooms = (await api('/api/rooms')).rooms; }
async function loadAnnouncements() { state.announcements = (await api('/api/announcements')).list; }

async function loadSeats() {
  const b = state.booking;
  const end = Math.min(b.start + b.duration, state.config.close_hour);
  const data = await api(`/api/seats?room_id=${b.roomId}&date=${b.date}&start=${b.start}&end=${end}`);
  b.seats = data.seats;
  b.summary = data.summary;
  if (b.selected && !data.seats.some(s => s.id === b.selected && s.status === 'free')) b.selected = null;
}

async function loadMy() { state.my = await api('/api/reservations/my'); }
async function loadStats() { state.admin.stats = await api('/api/admin/stats'); }
async function loadAdminRes() {
  const f = state.admin.filter;
  const qs = new URLSearchParams();
  if (f.date) qs.set('date', f.date);
  if (f.status) qs.set('status', f.status);
  if (f.keyword) qs.set('keyword', f.keyword);
  state.admin.res = (await api('/api/admin/reservations?' + qs.toString())).list;
}
async function loadAdminSeats() {
  if (!state.admin.roomId && state.rooms.length) state.admin.roomId = state.rooms[0].id;
  state.admin.seats = (await api('/api/admin/seats?room_id=' + state.admin.roomId)).list;
}
async function loadAdminUsers() { state.admin.users = (await api('/api/admin/users')).list; }

/* ---------------- 登录后 ---------------- */
async function afterLogin() {
  await loadConfig();
  const first = state.user.role === 'admin' ? 'dashboard' : 'booking';
  state.view = first;
  renderShell();
  try {
    if (state.user.role === 'admin') {
      state.admin.filter = { date: '', status: '', keyword: '' };
      await loadStats();
    } else {
      await loadRooms();
      await loadAnnouncements();
      await initBooking();
      await loadSeats();
    }
  } catch (e) {
    toast(e.message, 'err');
  }
  document.querySelectorAll('.nav-item').forEach(el =>
    el.classList.toggle('active', el.dataset.view === first));
  renderTopbar();
  renderPage();
}

function defaultBookingDate() {
  const c = state.config;
  if (c.now_hour >= c.close_hour - 1) {
    const [y, m, d] = c.today.split('-').map(Number);
    const dt = new Date(y, m - 1, d + 1);
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
  }
  return c.today;
}

async function initBooking() {
  const c = state.config;
  const date = defaultBookingDate();
  let start = date === c.today ? Math.floor(c.now_hour) + 1 : c.open_hour;
  start = Math.min(Math.max(start, c.open_hour), c.close_hour - 1);
  state.booking = {
    date,
    roomId: state.rooms.length ? state.rooms[0].id : 0,
    start,
    duration: 2,
    seats: [],
    selected: null,
    summary: null,
  };
}

/* ---------------- 主框架 ---------------- */
const NAV_STUDENT = [
  { view: 'booking', icon: '📅', label: '预约座位' },
  { view: 'my', icon: '🎫', label: '我的预约' },
  { view: 'notice', icon: '📢', label: '公告通知' },
  { view: 'profile', icon: '👤', label: '个人中心' },
];
const NAV_ADMIN = [
  { view: 'dashboard', icon: '📊', label: '数据概览' },
  { view: 'ares', icon: '🗂️', label: '预约管理' },
  { view: 'aseats', icon: '🪑', label: '座位管理' },
  { view: 'aanno', icon: '📢', label: '公告管理' },
  { view: 'ausers', icon: '👥', label: '读者管理' },
];

function renderShell() {
  const isAdmin = state.user.role === 'admin';
  const nav = isAdmin ? NAV_ADMIN : NAV_STUDENT;
  app.innerHTML = `
  <div class="shell">
    <aside class="sidebar">
      <div class="logo">
        <div class="logo-mark">📖</div>
        <div class="logo-txt">明德图书馆<small>SEAT SYSTEM</small></div>
      </div>
      ${nav.map(n => `<div class="nav-item" data-act="nav" data-view="${n.view}">
        <span class="ic">${n.icon}</span>${n.label}</div>`).join('')}
      <div class="spacer"></div>
      <div class="user-box">
        <div class="avatar">${esc((state.user.name || 'U').slice(0, 1))}</div>
        <div>
          <div class="u-name">${esc(state.user.name)}</div>
          <div class="u-role">${isAdmin ? '管理员' : '信用分 ' + state.user.credit}</div>
        </div>
        <button class="logout" data-act="password" title="修改密码">🔑</button>
        <button class="logout" data-act="logout" title="退出登录">⏻</button>
      </div>
    </aside>
    <main class="main">
      <header class="topbar" id="topbar"></header>
      <div class="content" id="page-root"></div>
    </main>
  </div>`;
  renderTopbar();
}

const PAGE_TITLE = {
  booking: ['预约座位', '选择阅览室与座位，锁定专属学习空间'],
  my: ['我的预约', '查看预约详情、签到与取消'],
  notice: ['公告通知', '图书馆最新通知与使用说明'],
  profile: ['个人中心', '信用记录与使用统计'],
  dashboard: ['数据概览', '实时掌握座位使用与预约情况'],
  ares: ['预约管理', '查询、筛选并处理全部预约'],
  aseats: ['座位管理', '维护阅览室座位与可用状态'],
  aanno: ['公告管理', '发布与管理馆内公告'],
  ausers: ['读者管理', '查看读者信用与违约记录'],
};

function renderTopbar() {
  const bar = document.getElementById('topbar');
  if (!bar) return;
  const t = PAGE_TITLE[state.view] || ['', ''];
  const d = new Date();
  const c = state.config;
  const open = c && c.is_open;
  bar.innerHTML = `
    <div>
      <h2>${t[0]}</h2>
      <div class="crumb">${t[1]}</div>
    </div>
    <div class="right">
      <span class="dot-status">${open ? '开馆中 08:00-22:00' : '闭馆中 08:00-22:00'}</span>
      <span>${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${DOW[d.getDay()]}</span>
      <span id="clock">${pad(d.getHours())}:${pad(d.getMinutes())}</span>
    </div>`;
}

setInterval(() => {
  const el = document.getElementById('clock');
  if (el) {
    const d = new Date();
    el.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
}, 20000);

async function openView(view) {
  state.view = view;
  const page = document.getElementById('page-root');
  if (page) page.innerHTML = `<div class="empty"><span class="big">⏳</span>加载中…</div>`;
  try {
    if (view === 'my' || view === 'profile') await loadMy();
    if (view === 'notice') await loadAnnouncements();
    if (view === 'dashboard') await loadStats();
    if (view === 'ares') await loadAdminRes();
    if (view === 'aseats') {
      await loadRooms();
      if (!state.admin.roomId && state.rooms.length) state.admin.roomId = state.rooms[0].id;
      await loadAdminSeats();
    }
    if (view === 'aanno') await loadAnnouncements();
    if (view === 'ausers') await loadAdminUsers();
    if (view === 'booking') { await loadRooms(); await loadAnnouncements(); await loadSeats(); }
  } catch (e) {
    toast(e.message, 'err');
  }
  document.querySelectorAll('.nav-item').forEach(el =>
    el.classList.toggle('active', el.dataset.view === state.view));
  renderTopbar();
  renderPage();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderPage() {
  const root = document.getElementById('page-root');
  if (!root) return;
  const map = {
    booking: pageBooking,
    my: pageMy,
    notice: pageNotice,
    profile: pageProfile,
    dashboard: pageDashboard,
    ares: pageAdminRes,
    aseats: pageAdminSeats,
    aanno: pageAdminAnno,
    ausers: pageAdminUsers,
  };
  const fn = map[state.view];
  root.innerHTML = fn ? fn() : '<div class="empty">页面不存在</div>';
}

/* ================= 学生端 · 预约座位 ================= */
function dateChips() {
  const [y, m, d] = state.config.today.split('-').map(Number);
  let out = '';
  for (let i = 0; i < state.config.max_days_ahead; i++) {
    const dt = new Date(y, m - 1, d + i);
    const iso = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
    const dow = i === 0 ? '今天' : i === 1 ? '明天' : DOW[dt.getDay()];
    out += `<div class="date-chip ${state.booking.date === iso ? 'active' : ''}"
      data-act="pick-date" data-date="${iso}">
      <div class="dow">${dow}</div><div class="dm">${pad(dt.getMonth() + 1)}/${pad(dt.getDate())}</div></div>`;
  }
  return out;
}

function startOptions() {
  const c = state.config, b = state.booking;
  const isToday = b.date === c.today;
  const minStart = isToday ? Math.floor(c.now_hour) + 1 : c.open_hour;
  let out = '';
  for (let h = Math.max(c.open_hour, minStart); h < c.close_hour; h++) {
    out += `<option value="${h}" ${b.start === h ? 'selected' : ''}>${pad(h)}:00</option>`;
  }
  return out || `<option value="">今日已无可用时段</option>`;
}

function durationOptions() {
  const c = state.config, b = state.booking;
  const max = Math.min(4, c.close_hour - b.start);
  let out = '';
  for (let i = 1; i <= max; i++) {
    out += `<option value="${i}" ${b.duration === i ? 'selected' : ''}>${i} 小时（至 ${pad(b.start + i)}:00）</option>`;
  }
  return out;
}

function seatStage() {
  const seats = state.booking.seats;
  if (!seats.length) return `<div class="empty">该阅览室暂无座位</div>`;
  const rows = {};
  seats.forEach(s => { (rows[s.row] = rows[s.row] || []).push(s); });
  return `<div class="stage-label">— 讲 台 / 入 口 方 向 —</div>` +
    Object.keys(rows).sort((a, b) => a - b).map(r => {
      const list = rows[r].sort((a, b) => a.col - b.col);
      return `<div class="seat-row"><div class="row-no">${r}排</div><div class="seat-line">` +
        list.map(s => {
          const sel = state.booking.selected === s.id ? ' selected' : '';
          return `<div class="seat ${s.status}${sel}" data-act="pick-seat" data-id="${s.id}"
            data-status="${s.status}" title="${s.code}${s.has_power ? ' · 带电源' : ''}">
            ${s.code.split('-')[1] || s.code}${s.has_power ? '<i class="pw">⚡</i>' : ''}</div>`;
        }).join('') + `</div></div>`;
    }).join('');
}

function pageBooking() {
  const b = state.booking, c = state.config;
  const room = state.rooms.find(r => r.id === b.roomId);
  const end = Math.min(b.start + b.duration, c.close_hour);
  const free = b.summary ? b.summary.free : 0;
  const total = b.summary ? b.summary.total : 0;
  const seat = b.seats.find(s => s.id === b.selected);

  return `
  <div class="rule-banner">
    <div style="font-size:16px">📌</div>
    <div><b>预约须知：</b>每日最多 ${c.max_active_per_day} 个时段、累计 ${c.max_hours_per_day} 小时；
    预约开始后 ${c.checkin_after} 分钟内需到馆签到，超时未签到记违约并扣分；
    信用分低于 ${c.min_credit} 分将暂停预约资格。</div>
  </div>

  <div class="booking-grid">
    <div>
      <div class="card">
        <div class="card-head"><h3>① 选择日期与时段</h3>
          <div class="hint">可预约未来 ${c.max_days_ahead} 天</div></div>
        <div class="date-strip">${dateChips()}</div>
        <div class="time-row">
          <div class="field">
            <label>开始时间</label>
            <select class="select" id="sel-start" data-act="change-time">${startOptions()}</select>
          </div>
          <div class="field">
            <label>使用时长</label>
            <select class="select" id="sel-dur" data-act="change-time">${durationOptions()}</select>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>② 选择阅览室与座位</h3>
          <div class="hint">${room ? room.floor : ''}　空闲 <b style="color:var(--primary)">${free}</b> / ${total}</div>
        </div>
        <div class="room-tabs">
          ${state.rooms.map(r => `<div class="room-tab ${r.id === b.roomId ? 'active' : ''}"
            data-act="pick-room" data-room="${r.id}" title="${esc(r.description)}">
            ${esc(r.name)}<small>${r.occupied_now}/${r.total}</small></div>`).join('')}
        </div>
        <div class="seat-legend">
          <span><i class="lg-box" style="background:#eaf5f0;border-color:#cfe6dc"></i>可选</span>
          <span><i class="lg-box" style="background:#eef1f3;border-color:#e0e6e9"></i>已占用</span>
          <span><i class="lg-box" style="background:#fbf1e1;border-color:#e8cfa6"></i>我的座位</span>
          <span><i class="lg-box" style="background:#f2f4f5;border-color:#e2e6e8"></i>不可用</span>
          <span><i class="lg-box" style="background:#14695a;border-color:#0d443a"></i>已选中</span>
        </div>
        <div class="seat-stage">${seatStage()}</div>
      </div>
    </div>

    <div class="side-panel">
      <div class="summary-box">
        <h4>预 约 确 认</h4>
        <div class="summary-line"><span>阅览室</span><b>${room ? esc(room.name) : '—'}</b></div>
        <div class="summary-line"><span>日期</span><b>${fmtDate(b.date)}</b></div>
        <div class="summary-line"><span>时段</span><b>${pad(b.start)}:00 - ${pad(end)}:00</b></div>
        <div class="summary-line"><span>座位</span><b>${seat ? esc(seat.code) + (seat.has_power ? ' ⚡' : '') : '未选择'}</b></div>
        <div class="summary-line"><span>时长</span><b>${end - b.start} 小时</b></div>
        <button class="btn block" data-act="book" ${seat ? '' : 'disabled'} style="width:100%;margin-top:18px">
          ${seat ? '确认预约' : '请先在座位图中选座'}</button>
        <div class="tip">预约成功后请在开始时间后 ${c.checkin_after} 分钟内到馆签到，
        超过 ${c.checkin_before} 分钟未签到将自动释放座位。</div>
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-head"><h3>馆内公告</h3>
          <div class="hint"><span style="cursor:pointer;color:var(--primary)" data-act="nav" data-view="notice">全部</span></div></div>
        <div class="anno-mini">
          ${state.announcements.slice(0, 3).map(a => `<div class="item">
            <b>${esc(a.title)}</b><p>${esc(a.content)}</p></div>`).join('') || '<div class="empty" style="padding:20px">暂无公告</div>'}
        </div>
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-head"><h3>预约规则</h3></div>
        <ul class="rule-list">
          <li>单人每日最多 ${c.max_active_per_day} 个时段，累计 ${c.max_hours_per_day} 小时</li>
          <li>提前 ${c.checkin_before} 分钟至延后 ${c.checkin_after} 分钟可签到</li>
          <li>正常履约 +${1} 信用分，违约 -10 分</li>
          <li>信用分低于 ${c.min_credit} 分暂停预约</li>
        </ul>
      </div>
    </div>
  </div>`;
}

/* ================= 学生端 · 我的预约 ================= */
function resActions(r) {
  const c = state.config, b = [];
  const isToday = r.date === c.today;
  const nowH = c.now_hour;
  if (r.status === 'booked') {
    const inWindow = isToday && nowH >= r.start - c.checkin_before / 60 && nowH <= r.start + c.checkin_after / 60;
    if (inWindow) b.push(`<button class="btn sm" data-act="checkin" data-id="${r.id}">签 到</button>`);
    const canCancel = !isToday || nowH < r.start;
    if (canCancel) b.push(`<button class="btn sm ghost" data-act="cancel" data-id="${r.id}">取消预约</button>`);
  }
  return b.join('');
}

function resCard(r) {
  const st = STATUS[r.status] || ['未知', ''];
  const [, m, d] = r.date.split('-');
  return `<div class="res-item">
    <div class="res-date"><div class="m">${m}月</div><div class="d">${Number(d)}</div></div>
    <div class="res-main">
      <div class="t1">${esc(r.seat_code)} 号座位 <span class="tag ${st[1]}">${st[0]}</span></div>
      <div class="t2">${esc(r.room_name)} · ${r.room_floor}　|　${r.time_text}（${r.end - r.start} 小时）</div>
    </div>
    <div class="res-act">${resActions(r) || '<span class="t2" style="color:#a3b0b6;font-size:12px">—</span>'}</div>
  </div>`;
}

function pageMy() {
  const list = state.my.list;
  const today = state.my.today || state.config.today;
  const upcoming = list.filter(r => (r.status === 'booked' || r.status === 'checked_in') && r.date >= today);
  const history = list.filter(r => !((r.status === 'booked' || r.status === 'checked_in') && r.date >= today));

  return `
  <div class="card">
    <div class="card-head"><h3>进行中的预约</h3><div class="hint">共 ${upcoming.length} 条</div></div>
    <div class="res-list">
      ${upcoming.length ? upcoming.map(resCard).join('') : `<div class="empty"><span class="big">🎫</span>暂无进行中的预约，去<a data-act="nav" data-view="booking" style="cursor:pointer">预约座位</a>吧</div>`}
    </div>
  </div>

  <div class="card">
    <div class="card-head"><h3>历史记录</h3><div class="hint">最近 100 条</div></div>
    ${history.length ? `<div class="res-list">${history.map(resCard).join('')}</div>` : `<div class="empty">暂无历史记录</div>`}
  </div>`;
}

/* ================= 公告页 ================= */
function pageNotice() {
  return `<div class="card">
    <div class="card-head"><h3>公告通知</h3><div class="hint">共 ${state.announcements.length} 条</div></div>
    ${state.announcements.map(a => `<div class="anno">
      <h4><span class="dot"></span>${esc(a.title)}</h4>
      <p>${esc(a.content)}</p>
      <div class="meta">${esc(a.author)} · ${String(a.created_at).replace('T', ' ').slice(0, 16)}</div>
    </div>`).join('') || `<div class="empty">暂无公告</div>`}
  </div>`;
}

/* ================= 个人中心 ================= */
function pageProfile() {
  const u = state.user, c = state.config;
  const list = state.my.list;
  const done = list.filter(r => r.status === 'completed').length;
  const noshow = list.filter(r => r.status === 'noshow');
  const deg = Math.max(0, Math.min(100, u.credit)) * 3.6;

  return `
  <div class="profile-grid">
    <div>
      <div class="credit-card">
        <div class="credit-ring" style="background:conic-gradient(#5cc4a8 ${deg}deg, rgba(255,255,255,.14) ${deg}deg)">
          <div class="val"><b>${u.credit}</b><span>信用分</span></div>
        </div>
        <div class="name">${esc(u.name)}</div>
        <div class="no">学号 ${esc(u.student_no)}</div>
        <div class="kv-grid">
          <div class="kv"><b>${done}</b><span>完成预约</span></div>
          <div class="kv"><b>${u.noshow_count}</b><span>违约次数</span></div>
        </div>
      </div>
      <div class="card" style="margin-top:16px">
        <div class="card-head"><h3>信用说明</h3></div>
        <ul class="rule-list">
          <li>初始信用分 100 分，满分 100</li>
          <li>按时签到并正常使用：+1 分</li>
          <li>超时未签到（违约）：-10 分</li>
          <li>信用分低于 ${c.min_credit} 分暂停预约</li>
        </ul>
      </div>
    </div>
    <div>
      <div class="card">
        <div class="card-head"><h3>使用统计</h3></div>
        <div class="stat-grid" style="grid-template-columns:1fr 1fr 1fr;margin:0">
          <div class="stat"><div class="bar"></div><div class="k">累计预约</div><div class="v">${list.filter(r => r.status !== 'cancelled').length}<small>次</small></div></div>
          <div class="stat"><div class="bar"></div><div class="k">已完成</div><div class="v">${done}<small>次</small></div></div>
          <div class="stat warn"><div class="bar"></div><div class="k">违约</div><div class="v">${noshow.length}<small>次</small></div></div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>违约记录</h3><div class="hint">${noshow.length} 条</div></div>
        ${noshow.length ? `<div class="table-wrap"><table>
          <thead><tr><th>日期</th><th>座位</th><th>时段</th></tr></thead>
          <tbody>${noshow.map(r => `<tr><td>${r.date}</td><td>${esc(r.seat_code)}</td><td>${r.time_text}</td></tr>`).join('')}</tbody>
        </table></div>` : `<div class="empty" style="padding:26px">很好，没有违约记录 🎉</div>`}
      </div>
    </div>
  </div>`;
}

/* ================= 管理端 · 概览 ================= */
function pageDashboard() {
  const s = state.admin.stats;
  if (!s) return '<div class="empty">加载中…</div>';
  const max = Math.max(1, ...s.trend.map(t => t.count));

  return `
  <div class="stat-grid">
    <div class="stat"><div class="bar"></div><div class="k">今日预约</div>
      <div class="v">${s.today_reservations}<small>次</small></div>
      <div class="s">读者总数 ${s.users_total} 人</div></div>
    <div class="stat"><div class="bar"></div><div class="k">当前在座</div>
      <div class="v">${s.occupied_now}<small>/ ${s.total_seats} 座</small></div>
      <div class="s">实时占用率 ${s.occupancy_rate}%</div></div>
    <div class="stat accent"><div class="bar"></div><div class="k">已签到</div>
      <div class="v">${s.checked_in}<small>人</small></div>
      <div class="s">今日签到率 ${s.today_reservations ? Math.round(s.checked_in * 100 / s.today_reservations) : 0}%</div></div>
    <div class="stat warn"><div class="bar"></div><div class="k">今日违约</div>
      <div class="v">${s.noshow_today}<small>次</small></div>
      <div class="s">需关注超时未签到情况</div></div>
  </div>

  <div class="card">
    <div class="card-head"><h3>近 7 日预约趋势</h3><div class="hint">${s.date}</div></div>
    <div class="chart">
      ${s.trend.map(t => `<div class="chart-col">
        <div class="bar-v" style="height:${Math.round(t.count / max * 100)}%"><span>${t.count}</span></div>
        <div class="lbl">${t.date}</div></div>`).join('')}
    </div>
  </div>

  <div class="card">
    <div class="card-head"><h3>今日预约（前 8 条）</h3>
      <div class="hint"><span style="cursor:pointer;color:var(--primary)" data-act="nav" data-view="ares">查看全部</span></div></div>
    ${s.today_list.length ? `<div class="table-wrap"><table>
      <thead><tr><th>时段</th><th>座位</th><th>阅览室</th><th>读者</th><th>状态</th></tr></thead>
      <tbody>${s.today_list.map(r => {
        const st = STATUS[r.status] || ['—', ''];
        return `<tr><td>${r.time_text}</td><td><b>${esc(r.seat_code)}</b></td>
          <td>${esc(r.room_name)}</td><td>${esc(r.user_name)}<div class="sub">${esc(r.student_no)}</div></td>
          <td><span class="tag ${st[1]}">${st[0]}</span></td></tr>`;
      }).join('')}</tbody></table></div>` : `<div class="empty">今日还没有预约</div>`}
  </div>

  <div class="card">
    <div class="card-head"><h3>违约提醒</h3><div class="hint">按违约次数排序</div></div>
    <div class="table-wrap"><table>
      <thead><tr><th>读者</th><th>学号</th><th>信用分</th><th>违约次数</th></tr></thead>
      <tbody>${s.top_noshow.map(u => `<tr>
        <td>${esc(u.name)}</td><td>${esc(u.student_no)}</td>
        <td><b style="color:${u.credit < 60 ? 'var(--danger)' : u.credit < 85 ? 'var(--warn)' : 'var(--primary)'}">${u.credit}</b></td>
        <td>${u.noshow_count}</td></tr>`).join('')}</tbody></table></div>
  </div>`;
}

/* ================= 管理端 · 预约管理 ================= */
function pageAdminRes() {
  const f = state.admin.filter;
  return `
  <div class="card">
    <div class="filter-bar">
      <div class="field"><label>日期</label>
        <input type="date" class="input" id="f-date" value="${f.date}"></div>
      <div class="field"><label>状态</label>
        <select class="select" id="f-status">
          <option value="">全部状态</option>
          ${Object.keys(STATUS).map(k => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${STATUS[k][0]}</option>`).join('')}
        </select></div>
      <div class="field"><label>关键词</label>
        <input class="input" id="f-kw" placeholder="学号 / 姓名 / 座位号" value="${esc(f.keyword)}"></div>
      <button class="btn" data-act="res-filter">查询</button>
      <button class="btn ghost" data-act="res-reset">重置</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>日期</th><th>时段</th><th>座位</th><th>阅览室</th><th>读者</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${state.admin.res.map(r => {
        const st = STATUS[r.status] || ['—', ''];
        const canCancel = r.status === 'booked' || r.status === 'checked_in';
        return `<tr>
          <td>${r.date}</td><td>${r.time_text}</td><td><b>${esc(r.seat_code)}</b></td>
          <td>${esc(r.room_name)}</td>
          <td>${esc(r.user_name)}<div class="sub">${esc(r.student_no)} · 信用 ${r.user_credit}</div></td>
          <td><span class="tag ${st[1]}">${st[0]}</span></td>
          <td>${canCancel ? `<button class="btn sm danger" data-act="admin-cancel" data-id="${r.id}">强制取消</button>` : '<span class="sub">—</span>'}</td>
        </tr>`;
      }).join('') || `<tr><td colspan="7"><div class="empty">没有符合条件的预约</div></td></tr>`}</tbody>
    </table></div>
  </div>`;
}

/* ================= 管理端 · 座位管理 ================= */
function pageAdminSeats() {
  const room = state.rooms.find(r => r.id === state.admin.roomId) || state.rooms[0];
  const seats = state.admin.seats;
  const normal = seats.filter(s => s.status === 'normal').length;
  return `
  <div class="card">
    <div class="card-head"><h3>阅览室</h3>
      <div class="hint">共 ${seats.length} 个座位，可用 ${normal} 个</div></div>
    <div class="room-tabs">
      ${state.rooms.map(r => `<div class="room-tab ${r.id === (room && room.id) ? 'active' : ''}"
        data-act="admin-pick-room" data-room="${r.id}">${esc(r.name)}<small>${r.total}</small></div>`).join('')}
    </div>
    <div class="seat-admin-grid">
      ${seats.map(s => `<div class="seat-card ${s.status !== 'normal' ? 'off' : ''}">
        <div class="code">${esc(s.code)} ${s.has_power ? '<span style="font-size:10px;color:var(--accent)">⚡</span>' : ''}</div>
        <div class="meta">${s.row} 排 ${s.col} 列 · ${s.status === 'normal' ? '可用' : '已停用'}</div>
        <div class="meta">有效预约 ${s.active_count}</div>
        <div class="acts">
          <button data-act="seat-toggle" data-id="${s.id}">${s.status === 'normal' ? '停用' : '启用'}</button>
          <button class="del" data-act="seat-del" data-id="${s.id}">删除</button>
        </div>
      </div>`).join('') || '<div class="empty">该阅览室暂无座位</div>'}
    </div>
  </div>

  <div class="card">
    <div class="card-head"><h3>新增座位</h3><div class="hint">为 ${esc(room ? room.name : '')} 添加座位</div></div>
    <div class="filter-bar">
      <div class="field" style="width:120px"><label>行号</label>
        <input type="number" class="input" id="s-row" min="1" max="20" value="1"></div>
      <div class="field" style="width:120px"><label>列号</label>
        <input type="number" class="input" id="s-col" min="1" max="20" value="1"></div>
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted);padding-bottom:9px">
        <input type="checkbox" id="s-power"> 带电源</label>
      <button class="btn" data-act="add-seat">添加座位</button>
    </div>
  </div>`;
}

/* ================= 管理端 · 公告管理 ================= */
function pageAdminAnno() {
  return `
  <div class="card">
    <div class="card-head"><h3>发布公告</h3></div>
    <div class="field"><label>标题</label>
      <input class="input" id="a-title" maxlength="60" placeholder="例如：期末复习季座位预约说明"></div>
    <div class="field"><label>内容</label>
      <textarea class="textarea" id="a-content" maxlength="1000" placeholder="填写公告正文…"></textarea></div>
    <button class="btn" data-act="post-anno">发布公告</button>
  </div>

  <div class="card">
    <div class="card-head"><h3>已发布公告</h3><div class="hint">${state.announcements.length} 条</div></div>
    ${state.announcements.map(a => `<div class="anno">
      <h4><span class="dot"></span>${esc(a.title)}
        <button class="btn sm danger" style="margin-left:auto" data-act="del-anno" data-id="${a.id}">删除</button></h4>
      <p>${esc(a.content)}</p>
      <div class="meta">${esc(a.author)} · ${String(a.created_at).replace('T', ' ').slice(0, 16)}</div>
    </div>`).join('') || '<div class="empty">暂无公告</div>'}
  </div>`;
}

/* ================= 管理端 · 读者管理 ================= */
function pageAdminUsers() {
  return `
  <div class="card">
    <div class="card-head"><h3>读者列表</h3><div class="hint">共 ${state.admin.users.length} 人</div></div>
    <div class="table-wrap"><table>
      <thead><tr><th>姓名</th><th>学号</th><th>信用分</th><th>违约次数</th><th>预约总数</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${state.admin.users.map(u => `<tr>
        <td>${esc(u.name)}</td><td>${esc(u.student_no)}</td>
        <td><b style="color:${u.credit < 60 ? 'var(--danger)' : u.credit < 85 ? 'var(--warn)' : 'var(--primary)'}">${u.credit}</b></td>
        <td>${u.noshow_count}</td><td>${u.total_res}</td>
        <td>${u.credit < 60 ? '<span class="tag noshow">限制预约</span>' : '<span class="tag booked">正常</span>'}</td>
        <td><button class="btn sm ghost" data-act="reset-credit" data-id="${u.id}">重置信用</button></td>
      </tr>`).join('') || '<tr><td colspan="7"><div class="empty">暂无读者</div></td></tr>'}</tbody>
    </table></div>
  </div>`;
}

/* ================= 事件处理 ================= */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;

  try {
    if (act === 'switch-auth') {
      authMode = el.dataset.mode;
      renderAuth();
      return;
    }

    if (act === 'password') { passwordModal(); return; }

    if (act === 'logout') {
      const ok = await confirmBox('退出登录', '确定要退出当前账号吗？', '退出');
      if (!ok) return;
      try { await api('/api/logout', { method: 'POST' }); } catch (_) { }
      state.token = '';
      state.user = null;
      localStorage.removeItem('ls_token');
      renderAuth();
      return;
    }

    if (act === 'nav') { await openView(el.dataset.view); return; }

    /* ---- 预约选座 ---- */
    if (act === 'pick-date') {
      const d = el.dataset.date;
      if (d === state.booking.date) return;
      state.booking.date = d;
      state.booking.selected = null;
      const c = state.config;
      if (d === c.today) {
        state.booking.start = Math.min(Math.max(Math.floor(c.now_hour) + 1, c.open_hour), c.close_hour - 1);
        if (state.booking.start + state.booking.duration > c.close_hour)
          state.booking.duration = Math.max(1, c.close_hour - state.booking.start);
      }
      await loadSeats();
      renderPage();
      return;
    }

    if (act === 'pick-room') {
      state.booking.roomId = Number(el.dataset.room);
      state.booking.selected = null;
      await loadSeats();
      renderPage();
      return;
    }

    if (act === 'pick-seat') {
      const status = el.dataset.status;
      if (status !== 'free') {
        toast(status === 'occupied' ? '该座位在此时间段已被预约' : status === 'mine' ? '这是你自己已预约的座位' : '该座位暂不可用', 'err');
        return;
      }
      const id = Number(el.dataset.id);
      state.booking.selected = state.booking.selected === id ? null : id;
      renderPage();
      return;
    }

    if (act === 'book') {
      const b = state.booking;
      if (!b.selected) return toast('请先选择座位', 'err');
      const end = Math.min(b.start + b.duration, state.config.close_hour);
      const seat = b.seats.find(s => s.id === b.selected);
      const ok = await confirmBox('确认预约',
        `将为你预约 <b>${esc(seat.code)}</b> 号座位<br>${fmtDate(b.date)} ${pad(b.start)}:00 - ${pad(end)}:00<br>
         请于开始后 ${state.config.checkin_after} 分钟内签到，逾期将记为违约。`, '确认预约');
      if (!ok) return;
      el.disabled = true;
      try {
        await api('/api/reservations', {
          method: 'POST',
          body: { seat_id: b.selected, date: b.date, start: b.start, end },
        });
        toast('预约成功，记得按时签到', 'ok');
        state.booking.selected = null;
        await loadSeats();
        await refreshMe();
        renderPage();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        el.disabled = false;
      }
      return;
    }

    /* ---- 我的预约 ---- */
    if (act === 'checkin') {
      const id = Number(el.dataset.id);
      el.disabled = true;
      try {
        await api(`/api/reservations/${id}/checkin`, { method: 'POST' });
        toast('签到成功，祝学习愉快', 'ok');
        await loadMy();
        await refreshMe();
        renderPage();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        el.disabled = false;
      }
      return;
    }

    if (act === 'cancel') {
      const id = Number(el.dataset.id);
      const ok = await confirmBox('取消预约', '取消后座位将释放给其他读者，确定取消吗？', '取消预约');
      if (!ok) return;
      try {
        await api(`/api/reservations/${id}/cancel`, { method: 'POST' });
        toast('已取消预约', 'ok');
        await loadMy();
        await refreshMe();
        renderPage();
      } catch (err) {
        toast(err.message, 'err');
      }
      return;
    }

    /* ---- 管理端 ---- */
    if (act === 'res-filter') {
      state.admin.filter = {
        date: document.getElementById('f-date').value,
        status: document.getElementById('f-status').value,
        keyword: document.getElementById('f-kw').value.trim(),
      };
      await loadAdminRes();
      renderPage();
      return;
    }

    if (act === 'res-reset') {
      state.admin.filter = { date: '', status: '', keyword: '' };
      await loadAdminRes();
      renderPage();
      return;
    }

    if (act === 'admin-cancel') {
      const id = Number(el.dataset.id);
      const ok = await confirmBox('强制取消预约', '此操作将立即释放该座位，且不计入读者违约，确定吗？', '确定取消');
      if (!ok) return;
      await api(`/api/reservations/${id}/cancel`, { method: 'POST' });
      toast('已取消该预约', 'ok');
      await loadAdminRes();
      renderPage();
      return;
    }

    if (act === 'admin-pick-room') {
      state.admin.roomId = Number(el.dataset.room);
      await loadAdminSeats();
      renderPage();
      return;
    }

    if (act === 'seat-toggle') {
      const id = Number(el.dataset.id);
      const data = await api(`/api/admin/seats/${id}/toggle`, { method: 'POST' });
      toast(data.status === 'normal' ? '座位已启用' : '座位已停用，相关预约已取消', 'ok');
      await loadAdminSeats();
      renderPage();
      return;
    }

    if (act === 'seat-del') {
      const id = Number(el.dataset.id);
      const ok = await confirmBox('删除座位', '删除后不可恢复，确定删除该座位吗？', '删除');
      if (!ok) return;
      await api(`/api/admin/seats/${id}`, { method: 'DELETE' });
      toast('座位已删除', 'ok');
      await loadAdminSeats();
      renderPage();
      return;
    }

    if (act === 'add-seat') {
      const row = Number(document.getElementById('s-row').value);
      const col = Number(document.getElementById('s-col').value);
      const power = document.getElementById('s-power').checked;
      if (!row || !col) return toast('请填写行列号', 'err');
      const data = await api('/api/admin/seats', {
        method: 'POST',
        body: { room_id: state.admin.roomId, row, col, has_power: power },
      });
      toast(`已添加座位 ${data.code}`, 'ok');
      await loadAdminSeats();
      renderPage();
      return;
    }

    if (act === 'post-anno') {
      const title = document.getElementById('a-title').value.trim();
      const content = document.getElementById('a-content').value.trim();
      if (!title || !content) return toast('标题和内容不能为空', 'err');
      await api('/api/admin/announcements', { method: 'POST', body: { title, content } });
      toast('公告已发布', 'ok');
      await loadAnnouncements();
      renderPage();
      return;
    }

    if (act === 'del-anno') {
      const id = Number(el.dataset.id);
      const ok = await confirmBox('删除公告', '确定删除这条公告吗？', '删除');
      if (!ok) return;
      await api(`/api/admin/announcements/${id}`, { method: 'DELETE' });
      toast('公告已删除', 'ok');
      await loadAnnouncements();
      renderPage();
      return;
    }

    if (act === 'reset-credit') {
      const id = Number(el.dataset.id);
      const ok = await confirmBox('重置信用', '信用分将恢复为 100，违约次数清零，确定吗？', '重置');
      if (!ok) return;
      await api(`/api/admin/users/${id}/reset-credit`, { method: 'POST' });
      toast('已重置该读者信用', 'ok');
      await loadAdminUsers();
      renderPage();
      return;
    }
  } catch (err) {
    toast(err.message || '操作失败', 'err');
  }
});

document.addEventListener('change', async e => {
  const el = e.target.closest('[data-act="change-time"]');
  if (!el) return;
  const start = Number(document.getElementById('sel-start').value);
  const dur = Number(document.getElementById('sel-dur').value);
  if (!start) return;
  state.booking.start = start;
  state.booking.duration = Math.min(dur || 1, state.config.close_hour - start);
  state.booking.selected = null;
  try {
    await loadSeats();
  } catch (err) {
    toast(err.message, 'err');
  }
  renderPage();
});

async function refreshMe() {
  try {
    const u = await api('/api/me');
    state.user = u;
    const box = document.querySelector('.user-box .u-role');
    if (box && u.role !== 'admin') box.textContent = '信用分 ' + u.credit;
  } catch (_) { }
}

/* ================= 启动 ================= */
(async function boot() {
  if (state.token) {
    app.innerHTML = `<div class="auth-wrap"><div class="empty"><span class="big">📖</span>正在进入系统…</div></div>`;
    try {
      const me = await api('/api/me');
      state.user = me;
      await afterLogin();
      return;
    } catch (e) {
      state.token = '';
      localStorage.removeItem('ls_token');
      state.user = null;
    }
  }
  renderAuth();
})();
