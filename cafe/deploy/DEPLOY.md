# 모임카페 VM 배포 안내

우분투 VM 한 대에 모임카페를 올리는 방법입니다. 끝나면 `https://주소`로 누구나 접속할 수 있어요.

구성은 이렇게 됩니다:

```
인터넷 ──443(HTTPS)──▶ Caddy ──▶ 모임카페(Node.js, 127.0.0.1:3000) ──▶ SQLite 파일
```

- **Caddy**: HTTPS 인증서(Let's Encrypt)를 자동으로 받아 오고 갱신하는 웹서버
- **systemd**: 서버가 재부팅되거나 앱이 죽어도 자동으로 다시 실행
- **매일 새벽 4시 DB 자동 백업** (14일 보관)

---

## 1. VM 만들기

어느 클라우드든 **Ubuntu 22.04 또는 24.04**면 됩니다. 사양은 메모리 1GB면 충분해요.
아래는 Oracle Cloud 무료(Always Free) 기준입니다. 무료 조건은 바뀔 수 있으니 가입할 때 확인하세요.

1. Oracle Cloud 가입 → 콘솔에서 **컴퓨트 → 인스턴스 → 인스턴스 생성**
2. 이미지: **Canonical Ubuntu 24.04**
3. 모양(Shape): "Always Free 사용 가능" 표시가 있는 것 선택
4. **SSH 키 쌍**: "개인 키 저장"을 눌러 키 파일(`.key`)을 꼭 내려받기
5. 생성 후 인스턴스 화면에서 **공인 IP 주소** 메모 (예: `140.238.1.23`)

## 2. 80, 443 포트 열기 (클라우드 콘솔)

VM 바깥의 클라우드 방화벽을 열어야 합니다. (VM 안쪽 방화벽은 설치 스크립트가 엽니다.)

- **Oracle Cloud**: 인스턴스 화면 → 서브넷 클릭 → **보안 목록** → Default Security List →
  **수신 규칙 추가**
  - 소스 CIDR `0.0.0.0/0`, IP 프로토콜 TCP, 대상 포트 범위 `80`
  - 같은 방법으로 `443`도 하나 더
- AWS/GCP 등: 보안 그룹(방화벽 규칙)에서 TCP 80, 443 인바운드 허용

## 3. 주소(도메인) 정하기

HTTPS에는 도메인이 필요합니다. 도메인이 없다면 **sslip.io**를 쓰면 공짜로 바로 됩니다.
공인 IP의 점(`.`)을 하이픈(`-`)으로 바꾸고 뒤에 `.sslip.io`를 붙이면 끝이에요.

```
공인 IP 140.238.1.23  →  주소 140-238-1-23.sslip.io
```

> 내 도메인이 있다면 DNS에서 A 레코드를 공인 IP로 지정하고 그 도메인을 쓰세요.
> 나중에 주소를 바꾸고 싶으면 3·5단계만 새 주소로 다시 하면 됩니다.

## 4. VM에 접속

내 컴퓨터의 터미널(Windows는 PowerShell)에서:

```bash
ssh -i 내려받은키.key ubuntu@140.238.1.23
```

> "permissions are too open" 오류가 나면 macOS/Linux에서는 `chmod 600 내려받은키.key` 후 다시 시도하세요.

## 5. 설치 (VM 안에서)

```bash
sudo apt-get update && sudo apt-get install -y git
git clone -b ccr-ec4a3755-vu42yz https://github.com/co2maker-cyber/123.git
cd 123
sudo bash cafe/deploy/setup.sh 140-238-1-23.sslip.io
```

> 브랜치를 `main`에 합친 뒤에는 `-b ccr-ec4a3755-vu42yz` 없이 `git clone`만 하면 됩니다.

`완료! https://... 로 접속해 보세요.`가 나오면 성공입니다. 첫 접속은 인증서 발급 때문에 1분쯤 걸릴 수 있어요.

회원가입해서 첫 카페를 만들어 보세요. 샘플 데이터는 운영 서버에는 넣지 않는 걸 권장합니다.

---

## 코드 업데이트

```bash
cd ~/123
git pull
sudo bash cafe/deploy/setup.sh 140-238-1-23.sslip.io
```

데이터(`/var/lib/moim-cafe`)는 그대로 유지됩니다.

## 자주 쓰는 명령

| 하고 싶은 것 | 명령 |
|---|---|
| 앱 상태 보기 | `sudo systemctl status moim-cafe` |
| 앱 로그 보기 (실시간) | `sudo journalctl -u moim-cafe -f` |
| 앱 재시작 | `sudo systemctl restart moim-cafe` |
| HTTPS/Caddy 로그 | `sudo journalctl -u caddy -n 50` |
| 지금 바로 백업 | `sudo moim-cafe-backup` |
| 백업 목록 | `ls -lh /var/lib/moim-cafe/backups` |

### 백업 파일을 내 컴퓨터로 받기

내 컴퓨터 터미널에서:

```bash
scp -i 내려받은키.key "ubuntu@140.238.1.23:/var/lib/moim-cafe/backups/*.db" .
```

VM이 통째로 사라져도 데이터를 잃지 않으려면 가끔 이렇게 받아 두세요.

### 백업에서 복구

```bash
sudo systemctl stop moim-cafe
sudo rm -f /var/lib/moim-cafe/cafe.db-wal /var/lib/moim-cafe/cafe.db-shm
sudo cp /var/lib/moim-cafe/backups/cafe-20261204-0400.db /var/lib/moim-cafe/cafe.db
sudo chown moimcafe:moimcafe /var/lib/moim-cafe/cafe.db
sudo systemctl start moim-cafe
```

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| 접속이 아예 안 됨 (시간 초과) | 2단계 클라우드 포트(80, 443)가 열렸는지 |
| "앱이 시작되지 않았습니다" | `sudo journalctl -u moim-cafe -n 50` 로그 |
| 인증서 오류 / HTTPS 안 됨 | `sudo journalctl -u caddy -n 50`. 주소의 IP가 VM 공인 IP와 같은지, 80 포트가 열렸는지 |
| 로그인이 안 되고 계속 풀림 | `http://`가 아니라 `https://`로 접속했는지 (보안 쿠키라 HTTPS에서만 로그인 유지) |
