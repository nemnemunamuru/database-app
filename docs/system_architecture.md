# システム構成図 — Laser Experiment Database

---

## 1. Software Architecture

```mermaid
flowchart TD
    subgraph Browser["Browser  (localhost:8000)"]
        subgraph React["React + TypeScript + Vite + MUI"]
            P1[ExperimentPage]
            P2[MasterPage]
            P3[IoPage]
            P4[DocumentsPage]
            P5[SettingsPage]
            AC["axios HTTP Client\n(api/client.ts)"]
            P1 & P2 & P3 & P4 & P5 --> AC
        end
    end

    AC -- "HTTP REST API" --> API

    subgraph FastAPI["FastAPI Server  (localhost:8000)"]
        API["Router\n/api/experiments  /api/masters  /api/io  /api/docs"]
        R1["routers/experiments.py"]
        R2["routers/masters.py"]
        R3["routers/io.py"]
        R4["routers/docs.py"]
        ORM["SQLAlchemy ORM\n(models.py)"]
        API --> R1 & R2 & R3 & R4
        R1 & R2 & R3 & R4 --> ORM
    end

    ORM -- SQL --> DB

    subgraph SQLite["SQLite Database  (db/実験.db)"]
        DB[("EXPERIMENT / GALVANO_SYSTEM\nWELDING_CONDITION / MATERIAL / ...")]
    end
```

---

## 2. フロントエンド構成

| コンポーネント | パス | 説明 |
|--------------|------|------|
| App | `src/App.tsx` | ルーティング、ナビゲーションバー、ダークモード切替 |
| ExperimentPage | `src/pages/ExperimentPage.tsx` | 実験一覧・詳細・CRUD |
| MasterPage | `src/pages/MasterPage.tsx` | 各種マスタデータ CRUD（タブ切替） |
| IoPage | `src/pages/IoPage.tsx` | データのインポート／エクスポート |
| DocumentsPage | `src/pages/DocumentsPage.tsx` | システム構成図・ER図・API Reference |
| SettingsPage | `src/pages/SettingsPage.tsx` | カラム定義管理・表示色設定 |
| EntityCrud | `src/components/masters/EntityCrud.tsx` | 汎用 CRUD テーブルコンポーネント |
| ExperimentList | `src/components/experiments/ExperimentList.tsx` | 実験一覧テーブル |
| ExperimentForm | `src/components/experiments/ExperimentForm.tsx` | 実験フォーム |
| MermaidChart | `src/components/MermaidChart.tsx` | Mermaid ER 図レンダラ |

---

## 3. バックエンド構成

| モジュール | パス | 説明 |
|-----------|------|------|
| main.py | `backend/main.py` | FastAPI アプリ初期化、ルータ登録、CORS 設定 |
| database.py | `backend/database.py` | SQLAlchemy エンジン・セッション設定 |
| models.py | `backend/models.py` | ORM モデル定義（全テーブル） |
| schemas.py | `backend/schemas.py` | Pydantic スキーマ（リクエスト／レスポンス型） |
| routers/experiments.py | `backend/routers/experiments.py` | 実験 CRUD + clone + detail |
| routers/masters.py | `backend/routers/masters.py` | 全マスタ CRUD + column-defs 管理 |
| routers/io.py | `backend/routers/io.py` | インポート／エクスポート処理 |
| routers/docs.py | `backend/routers/docs.py` | ER 図動的生成・ドキュメントファイル配信 |

---

## 4. データベース テーブル一覧

| グループ | テーブル名 | 主キー | 説明 |
|---------|-----------|:------:|------|
| EXPERIMENT | EXPERIMENT | UUID | 実験の基本レコード（全マスタへの参照） |
| GALVANO | GALVANO_SYSTEM | UUID | ガルバノスキャナシステム |
| GALVANO | FTHETA | UUID | Fθ レンズ |
| GALVANO | OPTICS | (string, string) | 光学系（役割: main/sub/OCT）|
| GALVANO | LASER_DEVICE | UUID | レーザー発振器 |
| GALVANO | LASER_BEAM | (string, string) | ビームプロファイル（種類: single/ring/multi） |
| GALVANO | DOE | UUID | DOE（回折光学素子） |
| WELDING | WELDING_CONDITION | UUID | 溶接パラメータ（出力・速度・フォーカス） |
| WELDING | TRAJECTORY_SET | UUID | トラジェクトリセット |
| WELDING | MAIN_TRAJECTORY | UUID | メイントラジェクトリ種別 |
| WELDING | CIRCLE_PARAMETER | UUID | 円軌跡パラメータ |
| WELDING | LINE_PARAMETER | UUID | ラインスキャンパラメータ |
| WELDING | SPIRAL_PARAMETER | UUID | スパイラル軌跡パラメータ |
| WELDING | SUB_TRAJECTORY | UUID | サブトラジェクトリ種別 |
| WELDING | EIGHT_PARAMETER | UUID | 8字軌跡パラメータ |
| WELDING | RASTER_PARAMETER | UUID | ラスター軌跡パラメータ |
| WELDING | WOBBLING_PARAMETER | UUID | ウォブリングパラメータ |
| MATERIAL | EXPERIMENT_MATERIAL | UUID | 実験に使用する材料セット |
| MATERIAL | MATERIAL_STATE | UUID | 材料の形状・表面状態 |
| MATERIAL | MATERIAL | UUID | 材料の物性情報 |
| SHIELDING | SHIELDING_CONDITION | UUID | シールドガス条件 |
| RESULT | RESULT | UUID | 実験結果（OCT深さ・欠陥フラグ等） |
| OBSERVATION | OBSERVATION | UUID | 観察記録 |
| FILE | FILE | UUID | 関連ファイル参照 |
| SETTINGS | COLUMN_DEF | UUID | カラム表示定義 |

---

## 5. テクノロジースタック

| 区分 | 技術 | バージョン |
|------|------|-----------|
| Frontend フレームワーク | React | 18+ |
| 言語 | TypeScript | 5+ |
| ビルドツール | Vite | 5+ |
| UI コンポーネント | Material UI (MUI) | 5+ |
| HTTP クライアント | axios | — |
| Markdown レンダラ | react-markdown + remark-gfm | — |
| ER 図 | Mermaid | — |
| Backend フレームワーク | FastAPI | 0.100+ |
| ORM | SQLAlchemy | 2.x |
| バリデーション | Pydantic | v2 |
| データベース | SQLite | 3.x |
| 実行環境 | Python | 3.11+ |

---

## 6. データフロー概要

```
[実験実施]
    │
    ▼
[マスタ登録] ─── ガルバノ設定 / 溶接条件 / 材料 / シールド条件
    │
    ▼
[実験レコード作成] ─── 各マスタ ID を参照
    │
    ├─▶ [結果入力] ─── OCT 深さ, 欠陥フラグ
    ├─▶ [観察記録] ─── コメント, 日時
    └─▶ [ファイル登録] ─── 関連データパス

[エクスポート] ─── JSON / CSV ZIP / SQLite DB
[インポート]   ─── JSON / CSV / SQLite DB (上書き or マージ)
```

---

## 7. OCT 計測データ受信フロー（上位 → サーバー）

PF1.5・2.0検証機（レーザー加工・計測装置）が `oct_send.py`（OCT PC）経由で計測 CSV パスをサーバーへ PUSH し、待受中の実験の `Result` レコードへ書き込む構成。**CSV の実体はHTTPで転送されない**（パス文字列のみを送信するため、OCT PC とサーバーが共有可能なネットワークフォルダ上にCSVを置く必要がある）。

```mermaid
flowchart TD
    classDef equip fill:#fff3e0,stroke:#bf360c,stroke-width:2px,color:#bf360c;
    classDef compute fill:#263238,stroke:#000000,stroke-width:2px,color:#ffffff;
    classDef storage fill:#e1f5fe,stroke:#01579b,stroke-width:2px,color:#01579b;
    classDef browser fill:#e8f5e9,stroke:#2e7d32,stroke-width:1.5px;

    subgraph EQUIP["⚙️ 設備（ライン側）"]
        direction LR
        PF{{"⚠️ PF1.5・2.0検証機<br/>レーザー加工装置"}}:::equip
        OCTPC["🖥️ OCT PC<br/>oct_send.py"]:::equip
        PF -- "①起動" --> OCTPC
    end

    subgraph STORE["🗄️ データストレージ（ファイル / DB）"]
        direction LR
        CSV[("計測ログCSV<br/>E:/Logs/OCT")]:::storage
        SHARE[("共有データフォルダ<br/>data/配下")]:::storage
        RDB[("Result テーブル<br/>main・project DB")]:::storage
    end

    subgraph COMPUTE["💻 サーバー・クライアント"]
        direction LR
        FE(["ブラウザ<br/>OCT待受画面"]):::browser
        API[["FastAPIサーバー<br/>routers/oct.py"]]:::compute
    end

    OCTPC -- "②読込み" --> CSV
    OCTPC -- "③コピー" --> SHARE
    FE -- "④activate" --> API
    OCTPC -- "⑤push" --> API
    API -- "⑥書込み" --> RDB
    API -- "⑦status" --> FE
    OCTPC -- "⑧判定CSV書戻し" --> PF
```

凡例: オレンジ＝現場設備（ハードウェア）／青（円筒）＝ファイル・データベース等のストレージ／黒＝サーバー処理／緑＝ブラウザ。データベースを含むストレージ系をひとつの枠にまとめ、設備・計算機と明確に分離しています。

**ステップ詳細（受け渡し方式）**

| # | 送信元 → 送信先 | 方式 | 内容 |
|---|----------------|------|------|
| ① | PF1.5・2.0検証機 → OCT PC | プロセス起動（CLI引数） | `send.py` 互換の起動引数 `RecipeName / ProcPos / ProcType(0=表面,1=深さ) / timeStamp` を渡して `oct_send.py` を起動 |
| ② | OCT PC（内部） | ローカルファイル読込み | `measure_log_dir`（既定 `E:/Logs/OCT`）から `SurfaceLog_{timeStamp}_{ProcPos}_{ProcType}.csv` 等を命名規則で特定して読込み（文字コード自動判定: utf-8-sig/utf-8/shift_jis/cp932） |
| ③ | ブラウザ → サーバー | HTTP POST `/api/oct/activate/{experiment_id}` | 対象実験をOCT待受状態にセット（サーバーはメモリ上に `experiment_id` を保持するのみ） |
| ④ | OCT PC（内部） | ファイルコピー | 読込んだCSVを `measure_copy_dir` へコピー。サーバーの `_normalize_data_path` がパス中の `data` ディレクトリ以降を相対パスとして使うため、**コピー先はサーバーと共有できる `data/` 配下**である必要がある |
| ⑤ | OCT PC → サーバー | HTTP POST `/api/oct/push`（JSON） | `{"oct_surface_csv_path" \| "oct_depth_csv_path": "<絶対パス>", "oct_result_csv_path": "<絶対パス>"(深さ時のみ), "result_id_mode": "keep"\|"new"}` を送信。実ファイルは送らずパス文字列のみ |
| ⑥ | サーバー（内部） | DB書込み | 待受中の `experiment_id` に紐づく `Result` レコード（`project_id` 指定時はプロジェクト別 SQLite へ直接書込み）へ該当カラムを `UPDATE`。`result_id_mode=new` なら新しい `result_id` を発番してリンクし直す |
| ⑦ | サーバー → ブラウザ | HTTP GET `/api/oct/status`（1秒間隔ポーリング） | `{"active_experiment_id", "received", "received_paths"}` を返す。`received:true` を検知したらブラウザは自動で `/api/oct/activate` を `DELETE` して待受解除 |
| ⑧ | OCT PC → PF1.5・2.0検証機 | 判定結果CSV書戻し | 送信成功時 `ResultByPython_{timeStamp}_{ProcPos}_{ProcType}.csv` に `Address=W5003, Data=2(OK)` を出力（キャンセル時は `1`=NG）。検証機側はこのファイルを読んでシーケンスを継続する |

**ポイント**
- HTTPでやり取りされるのはCSVの**パス文字列のみ**。実ファイルは共有フォルダ経由で受け渡す（ネットワーク越しのファイル転送ではなく、両者が参照できる場所にファイルを置く方式）。
- `ProcType` によって書き込み先カラムが変わる（`0`=表面→`oct_surface_csv_path`、`1`=深さ→`oct_depth_csv_path` + `oct_result_csv_path`）。
- `result_id_mode` で「同じResultに上書き」か「新しいResultレコードを都度発番」かを表面/深さそれぞれ個別に選べる。
- サーバーはOCT待受状態を**メモリ内変数**（`_state`）で保持するのみで、永続化や多重待受（同時に複数実験を待つこと）はできない。
