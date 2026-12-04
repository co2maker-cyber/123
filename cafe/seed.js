// 체험용 샘플 데이터 넣기: npm run seed
// 계정: demo / demo1234 (매니저), friend / friend1234 (멤버)
const { db, hashPassword } = require('./db');

if (db.prepare('SELECT COUNT(*) n FROM users').get().n > 0) {
  console.log('이미 데이터가 있어 샘플 데이터를 건너뜁니다. (data/ 폴더를 지우면 초기화됩니다)');
  process.exit(0);
}

const addUser = db.prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?, ?, ?)');
const demo = Number(addUser.run('demo', hashPassword('demo1234'), '카페지기').lastInsertRowid);
const friend = Number(addUser.run('friend', hashPassword('friend1234'), '산책러').lastInsertRowid);

function makeCafe(slug, name, category, description, owner) {
  const id = Number(db.prepare('INSERT INTO cafes (slug, name, description, category, owner_id) VALUES (?, ?, ?, ?, ?)')
    .run(slug, name, description, category, owner).lastInsertRowid);
  db.prepare("INSERT INTO memberships (cafe_id, user_id, role) VALUES (?, ?, 'manager')").run(id, owner);
  const boards = {};
  [['공지사항', 'staff'], ['자유게시판', 'member'], ['가입인사', 'member'], ['질문답변', 'member']].forEach(([n, r], i) => {
    boards[n] = Number(db.prepare('INSERT INTO boards (cafe_id, name, sort_order, write_role) VALUES (?, ?, ?, ?)').run(id, n, i, r).lastInsertRowid);
  });
  return { id, boards };
}
const post = (cafe, board, user, title, content, notice = 0) => Number(db.prepare(
  'INSERT INTO posts (cafe_id, board_id, user_id, title, content, is_notice, views) VALUES (?, ?, ?, ?, ?, ?, ?)')
  .run(cafe.id, cafe.boards[board], user, title, content, notice, Math.floor(Math.random() * 80)).lastInsertRowid);

const walk = makeCafe('walking', '동네 산책 모임', '취미', '주말마다 함께 걷는 동네 산책 모임입니다 🚶', demo);
db.prepare('INSERT INTO memberships (cafe_id, user_id) VALUES (?, ?)').run(walk.id, friend);
post(walk, '공지사항', demo, '카페 이용 규칙 안내', '1. 서로 존중해 주세요.\n2. 광고글은 삭제됩니다.\n3. 가입하시면 가입인사 게시판에 인사 남겨주세요!', 1);
post(walk, '가입인사', friend, '안녕하세요 새로 가입했어요', '산책 좋아하는 직장인입니다. 잘 부탁드려요!');
const p = post(walk, '자유게시판', friend, '이번 주말 한강 코스 어때요?', '토요일 오전 9시에 여의나루역에서 출발하는 코스 제안합니다.\n왕복 약 8km 정도예요.');
db.prepare('INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)').run(p, demo, '좋아요! 저도 참석할게요.');
db.prepare('INSERT INTO likes (post_id, user_id) VALUES (?, ?)').run(p, demo);
post(walk, '질문답변', friend, '우천 시에는 어떻게 하나요?', '비 오면 모임이 취소되나요?');

const cook = makeCafe('homecook', '자취생 요리교실', '음식', '간단하고 맛있는 자취 요리 레시피 공유', friend);
post(cook, '자유게시판', friend, '10분 완성 계란볶음밥', '재료: 밥 1공기, 계란 2개, 대파, 간장\n\n1. 파기름을 낸다\n2. 계란을 스크램블\n3. 밥 넣고 간장 한 스푼!');

console.log('샘플 데이터 완료! 로그인: demo / demo1234 또는 friend / friend1234');
