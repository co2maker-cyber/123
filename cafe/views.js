// HTML 템플릿 (서버 렌더링)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 태그드 템플릿: ${} 값은 자동 이스케이프, raw()로 감싼 값은 그대로
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => {
    if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('');
    else if (v instanceof Raw) out += v.s;
    else if (v === false || v === null || v === undefined) out += '';
    else out += esc(v);
    out += strings[i + 1];
  });
  return raw(out);
}

const ROLE_LABEL = { manager: '매니저', staff: '스태프', member: '멤버' };

// SQLite datetime('now')는 UTC → 한국시간으로 표시
function toDate(s) { return new Date(s.replace(' ', 'T') + 'Z'); }
function fmtDate(s) {
  const d = toDate(s);
  const k = new Date(d.getTime() + 9 * 3600 * 1000);
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  if (k.toISOString().slice(0, 10) === now.toISOString().slice(0, 10))
    return `${p(k.getUTCHours())}:${p(k.getUTCMinutes())}`;
  return `${k.getUTCFullYear()}.${p(k.getUTCMonth() + 1)}.${p(k.getUTCDate())}.`;
}
function fmtDateTime(s) {
  const k = new Date(toDate(s).getTime() + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${k.getUTCFullYear()}.${p(k.getUTCMonth() + 1)}.${p(k.getUTCDate())}. ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}`;
}
function isNew(s) { return Date.now() - toDate(s).getTime() < 24 * 3600 * 1000; }

function layout({ title, user, body, cafe }) {
  return '<!DOCTYPE html>' + html`<html lang="ko"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title ? title + ' : ' : ''}모임카페</title>
<link rel="stylesheet" href="/style.css">
</head><body>
<header class="gnb"><div class="gnb-in">
  <a class="logo" href="/">모임<b>카페</b></a>
  ${cafe ? html`<span class="gnb-sep">›</span><a class="gnb-cafe" href="/c/${cafe.slug}">${cafe.name}</a>` : ''}
  <nav class="gnb-right">
    ${user
      ? html`<span class="me">${user.nickname}님</span>
             <form method="post" action="/logout" class="inline"><button class="link">로그아웃</button></form>`
      : html`<a href="/login">로그인</a><a href="/signup">회원가입</a>`}
  </nav>
</div></header>
<main class="container">${body}</main>
<footer class="foot">모임카페 · 함께 만드는 커뮤니티</footer>
</body></html>`.s;
}

function pager(page, totalPages, makeHref) {
  if (totalPages <= 1) return '';
  const start = Math.floor((page - 1) / 10) * 10 + 1;
  const end = Math.min(start + 9, totalPages);
  const items = [];
  if (start > 1) items.push(html`<a href="${makeHref(start - 1)}">‹ 이전</a>`);
  for (let i = start; i <= end; i++)
    items.push(i === page ? html`<strong>${i}</strong>` : html`<a href="${makeHref(i)}">${i}</a>`);
  if (end < totalPages) items.push(html`<a href="${makeHref(end + 1)}">다음 ›</a>`);
  return html`<div class="pager">${items}</div>`;
}

// 카페 화면 공통 틀: 왼쪽 사이드바 + 본문
function cafeFrame({ cafe, boards, member, user, stats, currentBoardId, content }) {
  return html`
<div class="cafe-top" style="--hue:${cafe.hue}">
  <h1><a href="/c/${cafe.slug}">${cafe.name}</a></h1>
  <p>${cafe.description}</p>
</div>
<div class="cafe-wrap">
  <aside class="side">
    <div class="box info">
      <div class="info-row"><span>매니저</span><b>${cafe.owner_nickname}</b></div>
      <div class="info-row"><span>카테고리</span><b>${cafe.category}</b></div>
      <div class="info-row"><span>멤버수</span><a class="v" href="/c/${cafe.slug}/members"><b>${stats.members}</b>명</a></div>
      <div class="info-row"><span>전체글</span><span class="v"><b>${stats.posts}</b>개</span></div>
      <div class="info-row"><span>개설일</span><b>${fmtDateTime(cafe.created_at).slice(0, 11)}</b></div>
      ${member
        ? html`<div class="my">
            <b>${user.nickname}</b> <span class="badge">${ROLE_LABEL[member.role]}</span>
            <div class="small">가입일 ${fmtDate(member.joined_at)} · 내 글 ${stats.myPosts}개</div>
          </div>
          <a class="btn primary full" href="/c/${cafe.slug}/write${currentBoardId ? '?board=' + currentBoardId : ''}">카페 글쓰기</a>
          ${member.role === 'manager'
            ? html`<a class="btn full" href="/c/${cafe.slug}/manage">카페 관리</a>`
            : html`<form method="post" action="/c/${cafe.slug}/leave" onsubmit="return confirm('정말 탈퇴하시겠어요?')">
                     <button class="btn full ghost">카페 탈퇴</button></form>`}`
        : html`<form method="post" action="/c/${cafe.slug}/join">
                 <button class="btn primary full">카페 가입하기</button></form>`}
    </div>
    <form class="box search" action="/c/${cafe.slug}" method="get">
      <input name="q" placeholder="카페 글 검색" aria-label="카페 글 검색">
      <button class="btn">검색</button>
    </form>
    <nav class="box menu">
      <a class="${!currentBoardId ? 'on' : ''}" href="/c/${cafe.slug}">📋 전체글보기</a>
      <a href="/c/${cafe.slug}?popular=1">🔥 인기글</a>
      <div class="menu-sep"></div>
      ${boards.map((b) => html`<a class="${b.id === currentBoardId ? 'on' : ''}" href="/c/${cafe.slug}?board=${b.id}">
          ${b.write_role === 'staff' ? '📢' : '▫️'} ${b.name}<span class="cnt">${b.post_count}</span></a>`)}
    </nav>
  </aside>
  <section class="content">${content}</section>
</div>`;
}

function postTable(cafe, posts, { showBoard = true } = {}) {
  if (!posts.length) return html`<div class="empty">등록된 글이 없습니다.</div>`;
  return html`<table class="list">
<thead><tr><th class="no">번호</th>${showBoard ? html`<th class="bd">게시판</th>` : ''}<th>제목</th><th class="au">작성자</th><th class="dt">작성일</th><th class="nm">조회</th><th class="nm">좋아요</th></tr></thead>
<tbody>
${posts.map((p) => html`<tr class="${p.is_notice ? 'notice' : ''}">
  <td class="no">${p.is_notice ? html`<span class="tag">공지</span>` : p.id}</td>
  ${showBoard ? html`<td class="bd">${p.board_name}</td>` : ''}
  <td class="tt"><a href="/c/${cafe.slug}/p/${p.id}">${p.title}</a>
    ${p.comment_count ? html`<span class="cc">[${p.comment_count}]</span>` : ''}
    ${isNew(p.created_at) ? html`<span class="new">N</span>` : ''}</td>
  <td class="au">${p.nickname}</td>
  <td class="dt">${fmtDate(p.created_at)}</td>
  <td class="nm">${p.views}</td>
  <td class="nm">${p.like_count}</td>
</tr>`)}
</tbody></table>`;
}

module.exports = { esc, raw, html, layout, pager, cafeFrame, postTable, fmtDate, fmtDateTime, ROLE_LABEL };
