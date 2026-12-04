const express = require('express');
const path = require('node:path');
const { db, hashPassword, verifyPassword, createSession, getSessionUser, deleteSession } = require('./db');
const { html, raw, layout, pager, cafeFrame, postTable, fmtDate, fmtDateTime, ROLE_LABEL } = require('./views');

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';           // 리버스 프록시(Caddy) 뒤에서는 127.0.0.1
const SECURE = process.env.COOKIE_SECURE === '1' ? '; Secure' : ''; // HTTPS로 운영할 때 1
const PAGE_SIZE = 15;
const CATEGORIES = ['취미', '게임', '여행', '음식', '스포츠', '공부', 'IT', '지역', '육아', '반려동물', '기타'];

app.use(express.urlencoded({ extended: false, limit: '200kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---- 쿠키/세션 ----
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
app.use((req, res, next) => {
  req.token = parseCookies(req).sid;
  req.user = getSessionUser(req.token);
  next();
});
function setSession(res, userId) {
  const { token, maxAge } = createSession(userId);
  res.setHeader('Set-Cookie', `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE}`);
}

// 다른 사이트에서 보낸 POST 차단 (CSRF 방어)
app.use((req, res, next) => {
  if (req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return res.status(403).send('잘못된 요청입니다.');
  }
  next();
});

const send = (res, opts, status = 200) => res.status(status).send(layout(opts));
const str = (v, max) => String(v ?? '').trim().slice(0, max);

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
function errorPage(req, res, status, msg, cafe) {
  send(res, { title: '오류', user: req.user, cafe, body: html`<div class="card narrow center">
    <h2>${msg}</h2><p><a class="btn" href="javascript:history.back()">돌아가기</a></p></div>` }, status);
}

// ---- 카페 공통 로더 ----
function loadCafe(req, res, next) {
  const cafe = db.prepare(`SELECT c.*, u.nickname AS owner_nickname FROM cafes c
    JOIN users u ON u.id = c.owner_id WHERE c.slug = ?`).get(req.params.slug);
  if (!cafe) return errorPage(req, res, 404, '존재하지 않는 카페입니다.');
  cafe.hue = (cafe.id * 67) % 360;
  req.cafe = cafe;
  req.member = req.user
    ? db.prepare('SELECT * FROM memberships WHERE cafe_id = ? AND user_id = ?').get(cafe.id, req.user.id) || null
    : null;
  next();
}
const isStaff = (m) => m && (m.role === 'manager' || m.role === 'staff');
function getBoards(cafeId) {
  return db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM posts p WHERE p.board_id = b.id) AS post_count
    FROM boards b WHERE b.cafe_id = ? ORDER BY b.sort_order, b.id`).all(cafeId);
}
function cafeStats(cafe, user) {
  return {
    members: db.prepare('SELECT COUNT(*) n FROM memberships WHERE cafe_id = ?').get(cafe.id).n,
    posts: db.prepare('SELECT COUNT(*) n FROM posts WHERE cafe_id = ?').get(cafe.id).n,
    myPosts: user ? db.prepare('SELECT COUNT(*) n FROM posts WHERE cafe_id = ? AND user_id = ?').get(cafe.id, user.id).n : 0,
  };
}
function renderCafe(req, res, { title, content, currentBoardId, status }) {
  const { cafe, member, user } = req;
  send(res, {
    title: title || cafe.name, user, cafe,
    body: cafeFrame({ cafe, member, user, boards: getBoards(cafe.id), stats: cafeStats(cafe, user), currentBoardId, content }),
  }, status);
}
const canWriteBoard = (board, member) => member && (board.write_role === 'member' || isStaff(member));

const POST_LIST_SQL = `SELECT p.id, p.title, p.views, p.is_notice, p.created_at, u.nickname, b.name AS board_name,
  (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comment_count,
  (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS like_count
  FROM posts p JOIN users u ON u.id = p.user_id JOIN boards b ON b.id = p.board_id`;

// ================= 메인 =================
app.get('/', (req, res) => {
  const q = str(req.query.q, 50);
  const cat = CATEGORIES.includes(req.query.cat) ? req.query.cat : '';
  const where = [];
  const args = [];
  if (q) { where.push('(c.name LIKE ? OR c.description LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  if (cat) { where.push('c.category = ?'); args.push(cat); }
  const cafes = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM memberships m WHERE m.cafe_id = c.id) AS members,
      (SELECT COUNT(*) FROM posts p WHERE p.cafe_id = c.id) AS posts
    FROM cafes c ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY members DESC, c.id DESC LIMIT 60`).all(...args);
  const mine = req.user ? db.prepare(`SELECT c.*, m.role FROM memberships m JOIN cafes c ON c.id = m.cafe_id
    WHERE m.user_id = ? ORDER BY m.joined_at DESC`).all(req.user.id) : [];
  const recent = db.prepare(`SELECT p.id, p.title, p.created_at, c.slug, c.name AS cafe_name
    FROM posts p JOIN cafes c ON c.id = p.cafe_id ORDER BY p.id DESC LIMIT 8`).all();

  const cafeCard = (c) => html`<a class="cafe-card" href="/c/${c.slug}">
    <div class="thumb" style="--hue:${(c.id * 67) % 360}">${[...c.name][0]}</div>
    <div class="cc-body"><b>${c.name}</b><p>${c.description}</p>
    <span class="small">${c.category} · 멤버 ${c.members} · 글 ${c.posts}</span></div></a>`;

  send(res, { user: req.user, body: html`
<section class="hero">
  <div><h1>관심사가 같은 사람들과<br>함께하는 공간</h1><p>카페를 만들고, 게시판에서 이야기를 나눠보세요.</p></div>
  <a class="btn primary big" href="/cafes/new">+ 카페 만들기</a>
</section>
<div class="home">
  <div class="home-main">
    ${req.user ? html`<h2 class="h">내 카페</h2>
      ${mine.length
        ? html`<div class="chip-row">${mine.map((c) => html`<a class="chip" href="/c/${c.slug}">${c.name}${c.role === 'manager' ? ' 👑' : ''}</a>`)}</div>`
        : html`<p class="muted">아직 가입한 카페가 없어요. 아래에서 찾아보세요!</p>`}` : ''}
    <h2 class="h">카페 둘러보기</h2>
    <form class="cafe-search" method="get" action="/">
      <input name="q" value="${q}" placeholder="카페 이름이나 소개로 검색">
      ${cat ? html`<input type="hidden" name="cat" value="${cat}">` : ''}
      <button class="btn">검색</button>
    </form>
    <div class="chip-row">
      <a class="chip ${!cat ? 'on' : ''}" href="/">전체</a>
      ${CATEGORIES.map((c) => html`<a class="chip ${c === cat ? 'on' : ''}" href="/?cat=${encodeURIComponent(c)}">${c}</a>`)}
    </div>
    ${cafes.length ? html`<div class="cafe-grid">${cafes.map(cafeCard)}</div>` : html`<div class="empty">조건에 맞는 카페가 없습니다.</div>`}
  </div>
  <aside class="home-side">
    ${req.user ? '' : html`<div class="box center"><p>로그인하고 카페 활동을 시작하세요.</p>
      <a class="btn primary full" href="/login">로그인</a><a class="btn full" href="/signup">회원가입</a></div>`}
    <div class="box"><h3>전체 새 글</h3>
      ${recent.length ? html`<ul class="mini">${recent.map((p) => html`<li><a href="/c/${p.slug}/p/${p.id}">${p.title}</a>
        <span class="small">${p.cafe_name} · ${fmtDate(p.created_at)}</span></li>`)}</ul>` : html`<p class="muted">아직 글이 없어요.</p>`}
    </div>
  </aside>
</div>` });
});

// ================= 회원 =================
function authForm(kind, { error, values = {}, next = '' } = {}) {
  const isSignup = kind === 'signup';
  return html`<div class="card narrow">
  <h2>${isSignup ? '회원가입' : '로그인'}</h2>
  ${error ? html`<div class="error">${error}</div>` : ''}
  <form method="post" class="form">
    <input type="hidden" name="next" value="${next}">
    <label>아이디<input name="username" value="${values.username || ''}" required pattern="[a-zA-Z0-9_]{4,20}" title="영문, 숫자, _ 4~20자" autocomplete="username"></label>
    ${isSignup ? html`<label>닉네임<input name="nickname" value="${values.nickname || ''}" required maxlength="20"></label>` : ''}
    <label>비밀번호<input type="password" name="password" required minlength="${isSignup ? 6 : 1}" autocomplete="${isSignup ? 'new-password' : 'current-password'}"></label>
    <button class="btn primary full">${isSignup ? '가입하기' : '로그인'}</button>
  </form>
  <p class="center small">${isSignup
    ? html`이미 계정이 있나요? <a href="/login">로그인</a>`
    : html`처음이신가요? <a href="/signup">회원가입</a>`}</p>
</div>`;
}
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/');

app.get('/signup', (req, res) => send(res, { title: '회원가입', user: req.user, body: authForm('signup') }));
app.post('/signup', (req, res) => {
  const username = str(req.body.username, 20);
  const nickname = str(req.body.nickname, 20);
  const password = String(req.body.password || '');
  let error = '';
  if (!/^[a-zA-Z0-9_]{4,20}$/.test(username)) error = '아이디는 영문, 숫자, _ 로 4~20자여야 합니다.';
  else if (!nickname) error = '닉네임을 입력하세요.';
  else if (password.length < 6) error = '비밀번호는 6자 이상이어야 합니다.';
  else if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) error = '이미 사용 중인 아이디입니다.';
  if (error) return send(res, { title: '회원가입', body: authForm('signup', { error, values: { username, nickname } }) }, 400);
  const r = db.prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?, ?, ?)')
    .run(username, hashPassword(password), nickname);
  setSession(res, Number(r.lastInsertRowid));
  res.redirect('/');
});

app.get('/login', (req, res) => send(res, { title: '로그인', user: req.user, body: authForm('login', { next: req.query.next }) }));
app.post('/login', (req, res) => {
  const username = str(req.body.username, 20);
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!u || !verifyPassword(String(req.body.password || ''), u.password_hash)) {
    return send(res, { title: '로그인', body: authForm('login', { error: '아이디 또는 비밀번호가 올바르지 않습니다.', values: { username }, next: req.body.next }) }, 401);
  }
  setSession(res, u.id);
  res.redirect(safeNext(req.body.next));
});
app.post('/logout', (req, res) => {
  if (req.token) deleteSession(req.token);
  res.setHeader('Set-Cookie', `sid=; Path=/; Max-Age=0${SECURE}`);
  res.redirect('/');
});

// ================= 카페 개설 =================
function cafeForm({ error, values = {} } = {}) {
  return html`<div class="card narrow">
  <h2>카페 만들기</h2>
  ${error ? html`<div class="error">${error}</div>` : ''}
  <form method="post" class="form">
    <label>카페 이름<input name="name" value="${values.name || ''}" required maxlength="30"></label>
    <label>카페 주소 <span class="small">(영문 소문자, 숫자, - 3~20자)</span>
      <div class="addr"><span>/c/</span><input name="slug" value="${values.slug || ''}" required pattern="[a-z0-9-]{3,20}"></div></label>
    <label>카테고리<select name="category">${CATEGORIES.map((c) => html`<option ${c === values.category ? 'selected' : ''}>${c}</option>`)}</select></label>
    <label>카페 소개<textarea name="description" rows="3" maxlength="200">${values.description || ''}</textarea></label>
    <p class="small muted">기본 게시판(공지사항, 자유게시판, 가입인사, 질문답변)이 함께 만들어집니다.</p>
    <button class="btn primary full">카페 만들기</button>
  </form></div>`;
}
app.get('/cafes/new', requireLogin, (req, res) => send(res, { title: '카페 만들기', user: req.user, body: cafeForm() }));
app.post('/cafes/new', requireLogin, (req, res) => {
  const values = {
    name: str(req.body.name, 30), slug: str(req.body.slug, 20).toLowerCase(),
    category: CATEGORIES.includes(req.body.category) ? req.body.category : '기타',
    description: str(req.body.description, 200),
  };
  let error = '';
  if (!values.name) error = '카페 이름을 입력하세요.';
  else if (!/^[a-z0-9-]{3,20}$/.test(values.slug)) error = '카페 주소는 영문 소문자, 숫자, - 로 3~20자여야 합니다.';
  else if (db.prepare('SELECT 1 FROM cafes WHERE slug = ?').get(values.slug)) error = '이미 사용 중인 카페 주소입니다.';
  if (error) return send(res, { title: '카페 만들기', user: req.user, body: cafeForm({ error, values }) }, 400);

  db.exec('BEGIN');
  try {
    const cafeId = Number(db.prepare('INSERT INTO cafes (slug, name, description, category, owner_id) VALUES (?, ?, ?, ?, ?)')
      .run(values.slug, values.name, values.description, values.category, req.user.id).lastInsertRowid);
    db.prepare("INSERT INTO memberships (cafe_id, user_id, role) VALUES (?, ?, 'manager')").run(cafeId, req.user.id);
    const addBoard = db.prepare('INSERT INTO boards (cafe_id, name, sort_order, write_role) VALUES (?, ?, ?, ?)');
    [['공지사항', 'staff'], ['자유게시판', 'member'], ['가입인사', 'member'], ['질문답변', 'member']]
      .forEach(([n, r], i) => addBoard.run(cafeId, n, i, r));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.redirect('/c/' + values.slug);
});

// ================= 카페 홈 / 글 목록 =================
app.get('/c/:slug', loadCafe, (req, res) => {
  const { cafe } = req;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const q = str(req.query.q, 50);
  const popular = req.query.popular === '1';
  const board = req.query.board
    ? db.prepare('SELECT * FROM boards WHERE id = ? AND cafe_id = ?').get(Number(req.query.board), cafe.id)
    : null;
  if (req.query.board && !board) return errorPage(req, res, 404, '존재하지 않는 게시판입니다.', cafe);

  const where = ['p.cafe_id = ?'];
  const args = [cafe.id];
  if (board) { where.push('p.board_id = ?'); args.push(board.id); }
  if (q) { where.push('(p.title LIKE ? OR p.content LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const whereSql = 'WHERE ' + where.join(' AND ');

  const total = db.prepare(`SELECT COUNT(*) n FROM posts p ${whereSql}`).get(...args).n;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const order = popular ? 'ORDER BY (like_count * 5 + comment_count * 3 + p.views) DESC, p.id DESC' : 'ORDER BY p.id DESC';
  const posts = db.prepare(`${POST_LIST_SQL} ${whereSql} ${order} LIMIT ? OFFSET ?`)
    .all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  // 공지글은 첫 페이지 상단에 고정
  const notices = page === 1 && !q && !popular
    ? db.prepare(`${POST_LIST_SQL} WHERE p.cafe_id = ? AND p.is_notice = 1 ${board ? 'AND p.board_id = ?' : ''} ORDER BY p.id DESC LIMIT 5`)
      .all(...(board ? [cafe.id, board.id] : [cafe.id]))
    : [];

  const heading = q ? `'${q}' 검색 결과 (${total}건)` : popular ? '인기글' : board ? board.name : '전체글보기';
  const qs = (p) => '?' + new URLSearchParams({ ...(board ? { board: board.id } : {}), ...(q ? { q } : {}), ...(popular ? { popular: 1 } : {}), page: p });
  const canWrite = board ? canWriteBoard(board, req.member) : !!req.member;

  renderCafe(req, res, {
    title: heading, currentBoardId: board?.id,
    content: html`
<div class="content-head"><h2>${heading}</h2>
  ${canWrite ? html`<a class="btn primary" href="/c/${cafe.slug}/write${board ? '?board=' + board.id : ''}">글쓰기</a>` : ''}</div>
${postTable(cafe, [...notices, ...posts.filter((p) => !notices.some((n) => n.id === p.id))], { showBoard: !board })}
${pager(page, totalPages, qs)}`,
  });
});

// ================= 가입 / 탈퇴 / 멤버 =================
app.post('/c/:slug/join', requireLogin, loadCafe, (req, res) => {
  if (!req.member) db.prepare('INSERT INTO memberships (cafe_id, user_id) VALUES (?, ?)').run(req.cafe.id, req.user.id);
  res.redirect('/c/' + req.cafe.slug);
});
app.post('/c/:slug/leave', requireLogin, loadCafe, (req, res) => {
  if (req.member?.role === 'manager') return errorPage(req, res, 400, '매니저는 카페를 탈퇴할 수 없습니다.', req.cafe);
  db.prepare('DELETE FROM memberships WHERE cafe_id = ? AND user_id = ?').run(req.cafe.id, req.user.id);
  res.redirect('/c/' + req.cafe.slug);
});
app.get('/c/:slug/members', loadCafe, (req, res) => {
  const members = db.prepare(`SELECT u.nickname, m.role, m.joined_at,
      (SELECT COUNT(*) FROM posts p WHERE p.cafe_id = m.cafe_id AND p.user_id = m.user_id) AS posts,
      (SELECT COUNT(*) FROM comments c JOIN posts p ON p.id = c.post_id WHERE p.cafe_id = m.cafe_id AND c.user_id = m.user_id) AS comments
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.cafe_id = ?
    ORDER BY CASE m.role WHEN 'manager' THEN 0 WHEN 'staff' THEN 1 ELSE 2 END, m.joined_at`).all(req.cafe.id);
  renderCafe(req, res, { title: '멤버', content: html`
<div class="content-head"><h2>멤버 목록 (${members.length}명)</h2></div>
<table class="list"><thead><tr><th>닉네임</th><th>등급</th><th class="nm">게시글</th><th class="nm">댓글</th><th class="dt">가입일</th></tr></thead>
<tbody>${members.map((m) => html`<tr><td>${m.nickname}</td><td><span class="badge ${m.role}">${ROLE_LABEL[m.role]}</span></td>
  <td class="nm">${m.posts}</td><td class="nm">${m.comments}</td><td class="dt">${fmtDate(m.joined_at)}</td></tr>`)}</tbody></table>` });
});

// ================= 글쓰기 / 수정 =================
function postForm(req, { post = {}, error, boards, action }) {
  const staff = isStaff(req.member);
  return html`<div class="content-head"><h2>${post.id ? '글 수정' : '카페 글쓰기'}</h2></div>
${error ? html`<div class="error">${error}</div>` : ''}
<form method="post" action="${action}" class="form write">
  <select name="board_id" required>
    ${boards.map((b) => html`<option value="${b.id}" ${b.id === post.board_id ? 'selected' : ''}>${b.name}</option>`)}
  </select>
  <input name="title" value="${post.title || ''}" placeholder="제목을 입력해 주세요." required maxlength="100">
  <textarea name="content" rows="16" placeholder="내용을 입력하세요." required maxlength="20000">${post.content || ''}</textarea>
  ${staff ? html`<label class="check"><input type="checkbox" name="is_notice" value="1" ${post.is_notice ? 'checked' : ''}> 공지로 등록</label>` : ''}
  <div class="right"><a class="btn" href="javascript:history.back()">취소</a> <button class="btn primary">등록</button></div>
</form>`;
}
function writableBoards(req) {
  return getBoards(req.cafe.id).filter((b) => canWriteBoard(b, req.member));
}
function readPostInput(req, boards) {
  const data = {
    board_id: Number(req.body.board_id), title: str(req.body.title, 100),
    content: String(req.body.content || '').slice(0, 20000).trim(),
    is_notice: isStaff(req.member) && req.body.is_notice === '1' ? 1 : 0,
  };
  let error = '';
  if (!boards.some((b) => b.id === data.board_id)) error = '게시판을 선택하세요.';
  else if (!data.title) error = '제목을 입력하세요.';
  else if (!data.content) error = '내용을 입력하세요.';
  return { data, error };
}

app.get('/c/:slug/write', requireLogin, loadCafe, (req, res) => {
  if (!req.member) return errorPage(req, res, 403, '카페에 가입해야 글을 쓸 수 있습니다.', req.cafe);
  const boards = writableBoards(req);
  const board_id = Number(req.query.board) || boards.find((b) => b.write_role === 'member')?.id;
  renderCafe(req, res, { title: '글쓰기', content: postForm(req, { boards, post: { board_id }, action: `/c/${req.cafe.slug}/write` }) });
});
app.post('/c/:slug/write', requireLogin, loadCafe, (req, res) => {
  if (!req.member) return errorPage(req, res, 403, '카페에 가입해야 글을 쓸 수 있습니다.', req.cafe);
  const boards = writableBoards(req);
  const { data, error } = readPostInput(req, boards);
  if (error) return renderCafe(req, res, { status: 400, title: '글쓰기', content: postForm(req, { boards, post: data, error, action: `/c/${req.cafe.slug}/write` }) });
  const r = db.prepare('INSERT INTO posts (cafe_id, board_id, user_id, title, content, is_notice) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.cafe.id, data.board_id, req.user.id, data.title, data.content, data.is_notice);
  res.redirect(`/c/${req.cafe.slug}/p/${r.lastInsertRowid}`);
});

function loadPost(req, res, next) {
  const post = db.prepare(`SELECT p.*, u.nickname, b.name AS board_name FROM posts p
    JOIN users u ON u.id = p.user_id JOIN boards b ON b.id = p.board_id
    WHERE p.id = ? AND p.cafe_id = ?`).get(Number(req.params.id), req.cafe.id);
  if (!post) return errorPage(req, res, 404, '삭제되었거나 존재하지 않는 글입니다.', req.cafe);
  req.post = post;
  next();
}
const isAuthor = (req) => req.user && req.post.user_id === req.user.id;

app.get('/c/:slug/p/:id/edit', requireLogin, loadCafe, loadPost, (req, res) => {
  if (!isAuthor(req)) return errorPage(req, res, 403, '본인이 쓴 글만 수정할 수 있습니다.', req.cafe);
  const boards = writableBoards(req);
  if (!boards.some((b) => b.id === req.post.board_id)) boards.unshift({ id: req.post.board_id, name: req.post.board_name });
  renderCafe(req, res, { title: '글 수정', content: postForm(req, { boards, post: req.post, action: `/c/${req.cafe.slug}/p/${req.post.id}/edit` }) });
});
app.post('/c/:slug/p/:id/edit', requireLogin, loadCafe, loadPost, (req, res) => {
  if (!isAuthor(req)) return errorPage(req, res, 403, '본인이 쓴 글만 수정할 수 있습니다.', req.cafe);
  const boards = writableBoards(req);
  if (!boards.some((b) => b.id === req.post.board_id)) boards.unshift({ id: req.post.board_id, name: req.post.board_name });
  const { data, error } = readPostInput(req, boards);
  if (error) return renderCafe(req, res, { status: 400, title: '글 수정', content: postForm(req, { boards, post: { ...data, id: req.post.id }, error, action: `/c/${req.cafe.slug}/p/${req.post.id}/edit` }) });
  if (!isStaff(req.member)) data.is_notice = req.post.is_notice; // 일반 멤버는 공지 여부 유지
  db.prepare("UPDATE posts SET board_id = ?, title = ?, content = ?, is_notice = ?, updated_at = datetime('now') WHERE id = ?")
    .run(data.board_id, data.title, data.content, data.is_notice, req.post.id);
  res.redirect(`/c/${req.cafe.slug}/p/${req.post.id}`);
});
app.post('/c/:slug/p/:id/delete', requireLogin, loadCafe, loadPost, (req, res) => {
  if (!isAuthor(req) && !isStaff(req.member)) return errorPage(req, res, 403, '삭제 권한이 없습니다.', req.cafe);
  db.prepare('DELETE FROM posts WHERE id = ?').run(req.post.id);
  res.redirect(`/c/${req.cafe.slug}?board=${req.post.board_id}`);
});

// ================= 글 읽기 / 댓글 / 좋아요 =================
app.get('/c/:slug/p/:id', loadCafe, loadPost, (req, res) => {
  const { cafe, post, user, member } = req;
  if (!isAuthor(req)) {
    db.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').run(post.id);
    post.views += 1;
  }
  const comments = db.prepare(`SELECT c.*, u.nickname FROM comments c JOIN users u ON u.id = c.user_id
    WHERE c.post_id = ? ORDER BY c.id`).all(post.id);
  const likeCount = db.prepare('SELECT COUNT(*) n FROM likes WHERE post_id = ?').get(post.id).n;
  const liked = user && db.prepare('SELECT 1 FROM likes WHERE post_id = ? AND user_id = ?').get(post.id, user.id);
  const neighbors = {
    prev: db.prepare('SELECT id, title FROM posts WHERE board_id = ? AND id < ? ORDER BY id DESC LIMIT 1').get(post.board_id, post.id),
    next: db.prepare('SELECT id, title FROM posts WHERE board_id = ? AND id > ? ORDER BY id ASC LIMIT 1').get(post.board_id, post.id),
  };
  const base = `/c/${cafe.slug}/p/${post.id}`;

  renderCafe(req, res, { title: post.title, currentBoardId: post.board_id, content: html`
<article class="article">
  <a class="board-link" href="/c/${cafe.slug}?board=${post.board_id}">${post.board_name} ›</a>
  <h2>${post.is_notice ? html`<span class="tag">공지</span> ` : ''}${post.title}</h2>
  <div class="meta"><b>${post.nickname}</b>
    <span>${fmtDateTime(post.created_at)}${post.updated_at ? ' (수정됨)' : ''}</span><span>조회 ${post.views}</span></div>
  <div class="body">${post.content}</div>
  <div class="actions">
    <form method="post" action="${base}/like" class="inline">
      <button class="btn like ${liked ? 'on' : ''}" ${member ? '' : raw('disabled title="카페 멤버만 누를 수 있어요"')}>${liked ? '♥' : '♡'} 좋아요 ${likeCount}</button></form>
    <span class="muted">💬 댓글 ${comments.length}</span>
    <span class="grow"></span>
    ${isAuthor(req) ? html`<a class="btn" href="${base}/edit">수정</a>` : ''}
    ${isAuthor(req) || isStaff(member) ? html`<form method="post" action="${base}/delete" class="inline" onsubmit="return confirm('글을 삭제할까요?')"><button class="btn danger">삭제</button></form>` : ''}
  </div>
</article>
<section class="comments">
  <h3>댓글 ${comments.length}</h3>
  <ul>${comments.map((c) => html`<li>
    <div class="c-head"><b>${c.nickname}</b>${c.user_id === post.user_id ? html`<span class="badge writer">작성자</span>` : ''}
      <span class="small">${fmtDateTime(c.created_at)}</span>
      ${user && (c.user_id === user.id || isStaff(member)) ? html`<form method="post" action="${base}/comments/${c.id}/delete" class="inline c-del" onsubmit="return confirm('댓글을 삭제할까요?')"><button class="link">삭제</button></form>` : ''}
    </div><p>${c.content}</p></li>`)}</ul>
  ${member
    ? html`<form method="post" action="${base}/comments" class="comment-form">
        <b>${user.nickname}</b><textarea name="content" rows="3" required maxlength="1000" placeholder="댓글을 남겨보세요"></textarea>
        <div class="right"><button class="btn primary">등록</button></div></form>`
    : html`<p class="muted center">${user ? '카페에 가입하면 댓글을 쓸 수 있어요.' : html`<a href="/login?next=${encodeURIComponent(base)}">로그인</a> 후 댓글을 쓸 수 있어요.`}</p>`}
</section>
<div class="neighbors">
  ${neighbors.next ? html`<a href="/c/${cafe.slug}/p/${neighbors.next.id}">▲ 다음글 · ${neighbors.next.title}</a>` : ''}
  ${neighbors.prev ? html`<a href="/c/${cafe.slug}/p/${neighbors.prev.id}">▼ 이전글 · ${neighbors.prev.title}</a>` : ''}
  <a class="btn" href="/c/${cafe.slug}?board=${post.board_id}">목록</a>
</div>` });
});

app.post('/c/:slug/p/:id/like', requireLogin, loadCafe, loadPost, (req, res) => {
  if (!req.member) return errorPage(req, res, 403, '카페 멤버만 좋아요를 누를 수 있습니다.', req.cafe);
  const exists = db.prepare('SELECT 1 FROM likes WHERE post_id = ? AND user_id = ?').get(req.post.id, req.user.id);
  if (exists) db.prepare('DELETE FROM likes WHERE post_id = ? AND user_id = ?').run(req.post.id, req.user.id);
  else db.prepare('INSERT INTO likes (post_id, user_id) VALUES (?, ?)').run(req.post.id, req.user.id);
  res.redirect(`/c/${req.cafe.slug}/p/${req.post.id}`);
});
app.post('/c/:slug/p/:id/comments', requireLogin, loadCafe, loadPost, (req, res) => {
  if (!req.member) return errorPage(req, res, 403, '카페 멤버만 댓글을 쓸 수 있습니다.', req.cafe);
  const content = str(req.body.content, 1000);
  if (content) db.prepare('INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)').run(req.post.id, req.user.id, content);
  res.redirect(`/c/${req.cafe.slug}/p/${req.post.id}#comments`);
});
app.post('/c/:slug/p/:id/comments/:cid/delete', requireLogin, loadCafe, loadPost, (req, res) => {
  const c = db.prepare('SELECT * FROM comments WHERE id = ? AND post_id = ?').get(Number(req.params.cid), req.post.id);
  if (!c) return errorPage(req, res, 404, '댓글이 없습니다.', req.cafe);
  if (c.user_id !== req.user.id && !isStaff(req.member)) return errorPage(req, res, 403, '삭제 권한이 없습니다.', req.cafe);
  db.prepare('DELETE FROM comments WHERE id = ?').run(c.id);
  res.redirect(`/c/${req.cafe.slug}/p/${req.post.id}`);
});

// ================= 카페 관리 (매니저) =================
function requireManager(req, res, next) {
  if (req.member?.role !== 'manager') return errorPage(req, res, 403, '카페 매니저만 접근할 수 있습니다.', req.cafe);
  next();
}
app.get('/c/:slug/manage', requireLogin, loadCafe, requireManager, (req, res) => {
  const { cafe } = req;
  const boards = getBoards(cafe.id);
  const members = db.prepare(`SELECT u.id, u.nickname, u.username, m.role FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.cafe_id = ? AND m.role != 'manager' ORDER BY m.joined_at`).all(cafe.id);
  const base = `/c/${cafe.slug}/manage`;
  renderCafe(req, res, { title: '카페 관리', content: html`
<div class="content-head"><h2>카페 관리</h2></div>
<div class="card">
  <h3>기본 정보</h3>
  <form method="post" action="${base}/info" class="form">
    <label>카페 이름<input name="name" value="${cafe.name}" required maxlength="30"></label>
    <label>카테고리<select name="category">${CATEGORIES.map((c) => html`<option ${c === cafe.category ? 'selected' : ''}>${c}</option>`)}</select></label>
    <label>카페 소개<textarea name="description" rows="3" maxlength="200">${cafe.description}</textarea></label>
    <div class="right"><button class="btn primary">저장</button></div>
  </form>
</div>
<div class="card">
  <h3>게시판 관리</h3>
  <table class="list"><thead><tr><th>순서</th><th>이름</th><th>글쓰기 권한</th><th class="nm">글</th><th></th></tr></thead><tbody>
  ${boards.map((b) => html`<tr>
    <td colspan="3"><form method="post" action="${base}/boards/${b.id}" class="row-form">
      <input name="sort_order" type="number" value="${b.sort_order}" class="w-num">
      <input name="name" value="${b.name}" required maxlength="20">
      <select name="write_role"><option value="member" ${b.write_role === 'member' ? 'selected' : ''}>모든 멤버</option>
        <option value="staff" ${b.write_role === 'staff' ? 'selected' : ''}>스태프 이상</option></select>
      <button class="btn">저장</button></form></td>
    <td class="nm">${b.post_count}</td>
    <td><form method="post" action="${base}/boards/${b.id}/delete" class="inline" onsubmit="return confirm('게시판과 그 안의 글(${b.post_count}개)이 모두 삭제됩니다. 계속할까요?')"><button class="btn danger">삭제</button></form></td>
  </tr>`)}
  </tbody></table>
  <form method="post" action="${base}/boards" class="row-form add">
    <input name="name" placeholder="새 게시판 이름" required maxlength="20">
    <select name="write_role"><option value="member">모든 멤버</option><option value="staff">스태프 이상</option></select>
    <button class="btn primary">게시판 추가</button>
  </form>
</div>
<div class="card">
  <h3>멤버 등급 관리</h3>
  ${members.length ? html`<table class="list"><tbody>${members.map((m) => html`<tr>
    <td>${m.nickname} <span class="small">(${m.username})</span></td>
    <td><form method="post" action="${base}/members/${m.id}" class="row-form">
      <select name="role"><option value="member" ${m.role === 'member' ? 'selected' : ''}>멤버</option>
        <option value="staff" ${m.role === 'staff' ? 'selected' : ''}>스태프</option></select>
      <button class="btn">변경</button></form></td>
    <td><form method="post" action="${base}/members/${m.id}/kick" class="inline" onsubmit="return confirm('강제 탈퇴시킬까요?')"><button class="btn danger">강제탈퇴</button></form></td>
  </tr>`)}</tbody></table>` : html`<p class="muted">아직 다른 멤버가 없습니다.</p>`}
</div>` });
});
const manage = (p, fn) => app.post('/c/:slug/manage' + p, requireLogin, loadCafe, requireManager, (req, res) => {
  fn(req);
  res.redirect(`/c/${req.cafe.slug}/manage`);
});
const role = (v) => (v === 'staff' ? 'staff' : 'member');
manage('/info', (req) => {
  const name = str(req.body.name, 30) || req.cafe.name;
  const category = CATEGORIES.includes(req.body.category) ? req.body.category : req.cafe.category;
  db.prepare('UPDATE cafes SET name = ?, category = ?, description = ? WHERE id = ?')
    .run(name, category, str(req.body.description, 200), req.cafe.id);
});
manage('/boards', (req) => {
  const name = str(req.body.name, 20);
  if (!name) return;
  const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) m FROM boards WHERE cafe_id = ?').get(req.cafe.id).m;
  db.prepare('INSERT INTO boards (cafe_id, name, sort_order, write_role) VALUES (?, ?, ?, ?)').run(req.cafe.id, name, max + 1, role(req.body.write_role));
});
manage('/boards/:bid', (req) => {
  const name = str(req.body.name, 20);
  if (!name) return;
  db.prepare('UPDATE boards SET name = ?, write_role = ?, sort_order = ? WHERE id = ? AND cafe_id = ?')
    .run(name, role(req.body.write_role), parseInt(req.body.sort_order, 10) || 0, Number(req.params.bid), req.cafe.id);
});
manage('/boards/:bid/delete', (req) => {
  db.prepare('DELETE FROM boards WHERE id = ? AND cafe_id = ?').run(Number(req.params.bid), req.cafe.id);
});
manage('/members/:uid', (req) => {
  db.prepare("UPDATE memberships SET role = ? WHERE cafe_id = ? AND user_id = ? AND role != 'manager'")
    .run(role(req.body.role), req.cafe.id, Number(req.params.uid));
});
manage('/members/:uid/kick', (req) => {
  db.prepare("DELETE FROM memberships WHERE cafe_id = ? AND user_id = ? AND role != 'manager'").run(req.cafe.id, Number(req.params.uid));
});

// ---- 404 / 오류 ----
app.use((req, res) => errorPage(req, res, 404, '페이지를 찾을 수 없습니다.'));
app.use((err, req, res, _next) => {
  console.error(err);
  errorPage(req, res, 500, '서버 오류가 발생했습니다.');
});

if (require.main === module) {
  app.listen(PORT, HOST, () => console.log(`모임카페 실행 중: http://${HOST}:${PORT}`));
}
module.exports = app;
