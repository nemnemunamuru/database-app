# 起動方法

PowerShell でプロジェクトのルートを開き、バックエンドとフロントエンドを別々のターミナルで起動します。

## 1. バックエンド起動

```powershell
.\.venv\Scripts\uvicorn.exe backend.main:app --reload --host 127.0.0.1 --port 8000
```

## 2. フロントエンド起動

別ターミナルで:

```powershell
cd frontend
npm install
npm run dev
```

起動後は次のURLでアクセスできます。

- アプリケーション: http://localhost:5173/
- APIドキュメント: http://localhost:8000/docs

## Windows ZIP 配布版の作成

配布版では React を production build し、FastAPI が画面と API を同時に提供します。DBはEXEと同じ場所の `LaserExperimentDatabase\db` に保存します。アプリはDBを自動コピー・上書きしません。

PowerShell で次を実行します。

```powershell
.\packaging\build-zip.ps1 -Version 0.1.0
```

このスクリプトは PyInstaller を仮想環境へ導入し、`frontend/dist` を作成してから `release/LaserExperimentDatabase_0.1.0_windows-x64.zip` を生成します。

利用者は ZIP を展開し、既存DBファイルを `LaserExperimentDatabase\db` に手動コピーしてから `LaserExperimentDatabase\LaserExperimentDatabase.exe` を起動します。コピー対象は `experiment.db`、`setting.db`、`config.json`、`projects` フォルダです。通常起動で `0.0.0.0:8000` に待ち受けるため、OCT PCなど同一LAN内の別PCから接続できます。サーバーPC自身では `http://127.0.0.1:8000/` が開きます。更新時は新しい ZIP を別フォルダへ展開し、同じDB一式を新しい `db` フォルダへ手動コピーします。DBを保持する場合、以前の配布フォルダを削除する前に必ずDB一式を退避してください。

初回起動時にWindows Defender ファイアウォールの確認が表示されたら、プライベートネットワークでのアクセスを許可してください。表示されない場合は、管理者権限のPowerShellでTCP 8000の受信を許可します。

```powershell
New-NetFirewallRule -DisplayName "Laser Experiment Database (TCP 8000)" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private
```

クライアント側には `http://<サーバーPCのIP>:8000` を設定してください。ローカル専用で起動したい場合は `LaserExperimentDatabase.exe --local` を使います。

EXEをProgram Filesなど書込み権限のない場所に置くと、隣の `db` フォルダへ書き込めない場合があります。ZIP配布版はユーザーが書込み可能なフォルダに展開してください。

Inno Setup を導入した後に setup.exe 配布へ切り替える場合は、`.\packaging\build.ps1 -Version 0.1.0` を使います。
