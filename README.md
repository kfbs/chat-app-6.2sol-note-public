# sol chat

院内での利用を想定したブラウザ向けチャットの試作版です。職員の利用申請と承認、チャンネル、投稿と添付、管理者の TOTP 認証を確認できます。この版は合成データを使う安全性評価のために公開しています。院内運用の可否は施設の安全性レビューとネットワークでの受入で判断します。試作版の通信には HTTP を使うため、検証は Docker ホスト上で行ってください。

## 起動

Docker Compose が必要です。初回起動前に、リポジトリ直下に Git 管理外の `.env` を作ります。`CHAT_ADMIN_PASSWORD` には、検証用に新しく決めた12文字以上のパスワードを設定してください。

```dotenv
CHAT_ADMIN_ID=admin
CHAT_ADMIN_PASSWORD=
CHAT_BIND_IP=127.0.0.1
CHAT_PORT=3000
```

```powershell
docker compose up --build -d --wait
docker compose exec chat node database.js setup-admin-totp admin
```

コマンドが出力する鍵を認証アプリに手入力し、時間ベース・6桁・30秒・SHA-1 を選びます。鍵を記録や画面共有に含めないでください。管理者 ID を変更した場合はコマンド末尾の `admin` も置き換えます。[ログイン画面](http://127.0.0.1:3000/)で管理者 ID、パスワード、認証アプリのコードを入力します。職員は利用申請で ID、氏名、パスワードを登録し、サイト管理者の承認後にログインします。

管理者が「メンバー管理」から参加申請の受付を開始したチャンネルだけが、未参加職員の申請一覧に表示されます。チャンネル管理者が承認すると、職員は以前の投稿と添付も閲覧できます。

停止には `docker compose down` を使います。SQLite のデータは Docker の名前付きボリュームに残ります。

## 隔離テスト

```powershell
docker build -f Dockerfile.test -t sol-chat-test .
docker run --rm --init --network none sol-chat-test
```

Node.js の自動テストと Chromium のブラウザーテストを実行します。テストは一時データを使い、管理者ログイン、職員とチャンネルの承認、承認前の閲覧拒否、投稿と添付、バックアップの復元などを確認します。
