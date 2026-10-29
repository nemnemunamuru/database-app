#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
OCT PC 用 -- CSV パスをデータベースサーバーに送信するツール (tkinter GUI)
依存: Python 標準ライブラリのみ
"""
import tkinter as tk
from tkinter import filedialog, messagebox
import threading
import os
import csv
import sys
import json
import shutil
from urllib.error import HTTPError
from urllib.request import Request, urlopen

# -- 設定 --------------------------------------------------------------------
SERVER_LOCAL = "http://localhost:8000"
SERVER_REMOTE = "http://192.168.10.200:8000"
# ---------------------------------------------------------------------------

DEFAULT_MEASURE_LOG_PATH = "E:/Logs/OCT"
JUDGEMENT_VALUE_OK = 2
SCRIPT_DIR = os.path.dirname(os.path.abspath(sys.argv[0]))
RESULT_SAVE_DIR = os.path.join(SCRIPT_DIR, "save")
CONFIG_PATH = os.path.join(os.path.dirname(__file__), "oct_send_config.json")


def request_json(method: str, url: str, payload: dict | None = None, timeout: int = 10):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    request = Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"} if body is not None else {},
        method=method,
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            status = response.status
            raw = response.read()
    except HTTPError as error:
        status = error.code
        raw = error.read()
    text = raw.decode("utf-8", errors="replace")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        data = {}
    return status, data, text


def load_app_config() -> dict:
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            d = json.load(f)
            return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def save_app_config(data: dict) -> tuple[bool, str]:
    try:
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        return True, "設定を保存しました"
    except Exception as e:
        return False, f"設定保存に失敗: {e}"


def _arg_or_none(args: list[str], idx: int) -> str | None:
    return args[idx] if len(args) > idx and str(args[idx]).strip() else None


def parse_oct_args(argv: list[str]) -> dict[str, str | None]:
    # send.py compatibility
    return {
        "RecipeName": _arg_or_none(argv, 1),
        "ProcPos": _arg_or_none(argv, 2),
        "ProcType": _arg_or_none(argv, 3),
        "timeStamp": _arg_or_none(argv, 5),
    }


def _read_measure_csv(csv_path: str) -> tuple[list[list[str]] | None, str]:
    if not os.path.isfile(csv_path):
        return None, f"入力CSVなし: {csv_path}"

    for enc in ("utf-8-sig", "utf-8", "shift_jis", "cp932"):
        try:
            with open(csv_path, encoding=enc, newline="") as f:
                sample = f.read(4096)
                f.seek(0)
                try:
                    dialect = csv.Sniffer().sniff(sample, delimiters=",\t;")
                    delimiter = dialect.delimiter
                except Exception:
                    delimiter = ","

                reader = csv.reader(f, delimiter=delimiter)
                rows = list(reader)
            if len(rows) < 2:
                return None, "CSV読み込み: データ行なし"
            return rows, f"CSV読み込みOK ({len(rows)-1}行、{enc})"
        except UnicodeDecodeError:
            continue
    return None, "CSV読み込み失敗: 対応エンコーディング外"


def write_result_csv(file_path: str, judgement: int = JUDGEMENT_VALUE_OK) -> None:
    os.makedirs(os.path.dirname(file_path) or ".", exist_ok=True)
    with open(file_path, mode="w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["Address", "Data"])
        writer.writerow(["W5003", judgement])


def copy_measure_csv_from_args(
    args_map: dict[str, str | None], measure_log_dir: str, measure_copy_dir: str
) -> tuple[str | None, str]:
    proc_pos = args_map.get("ProcPos")
    proc_type = args_map.get("ProcType")
    timestamp = args_map.get("timeStamp")

    if proc_type not in {"0", "1"}:
        return None, f"ProcType が未対応です: {proc_type!r} (0=表面、1=深さ)"
    if not proc_pos or not timestamp:
        return None, "ProcPos / timeStamp が不足しているため未生成"

    log_type = "SurfaceLog" if proc_type == "0" else "DepthLog"
    input_name = f"{log_type}_{timestamp}_{proc_pos}_{proc_type}.csv"
    input_path = os.path.join(measure_log_dir.strip(), input_name)
    return copy_csv_to_directory(input_path, measure_copy_dir, log_type)


def copy_result_log_csv_from_args(
    args_map: dict[str, str | None], measure_log_dir: str, measure_copy_dir: str
) -> tuple[str | None, str]:
    proc_pos = args_map.get("ProcPos")
    timestamp = args_map.get("timeStamp")
    if args_map.get("ProcType") != "1":
        return None, ""
    if not proc_pos or not timestamp:
        return None, "ProcPos / timeStamp が不足しているためResultLogを特定できません"
    input_name = f"ResultLog_{timestamp}_{proc_pos}.csv"
    input_path = os.path.join(measure_log_dir.strip(), input_name)
    return copy_csv_to_directory(input_path, measure_copy_dir, "ResultLog")


def copy_csv_to_directory(
    input_path: str, measure_copy_dir: str, label: str
) -> tuple[str | None, str]:
    rows, msg = _read_measure_csv(input_path)
    if rows is None:
        return None, f"{label} CSVを読み込めません: {msg}"

    copy_dir = measure_copy_dir.strip() if measure_copy_dir else ""
    if not copy_dir:
        return None, "計測CSVの保存先が未設定です"

    try:
        os.makedirs(copy_dir, exist_ok=True)
        copied_input_path = os.path.join(copy_dir, os.path.basename(input_path))
        same_file = os.path.normcase(os.path.abspath(input_path)) == os.path.normcase(os.path.abspath(copied_input_path))
        if not same_file:
            shutil.copy2(input_path, copied_input_path)
    except OSError as e:
        return None, f"CSVを保存できません: {e}"
    copy_status = "元ファイルを使用" if same_file else f"保存: {copied_input_path}"
    return os.path.abspath(copied_input_path), f"{label}読込・保存: {copy_status} / {msg}"


def result_csv_path_from_args(args_map: dict[str, str | None]) -> str:
    proc_pos = args_map.get("ProcPos")
    proc_type = args_map.get("ProcType")
    timestamp = args_map.get("timeStamp")
    if proc_type not in {"0", "1"} or not proc_pos or not timestamp:
        raise ValueError("ProcPos / ProcType / timeStamp が不足しています")
    filename = f"ResultByPython_{timestamp}_{proc_pos}_{proc_type}.csv"
    return os.path.join(RESULT_SAVE_DIR, filename)


def write_cancel_result_csv(args_map: dict[str, str | None]) -> str:
    file_path = result_csv_path_from_args(args_map)
    write_result_csv(file_path, judgement=1)
    return file_path


def build_upload_payload(
    args_map: dict[str, str | None], measure_csv_path: str,
    result_log_csv_path: str | None = None,
) -> dict[str, str]:
    proc_pos = args_map["ProcPos"]
    proc_type = args_map["ProcType"]
    input_path = os.path.abspath(measure_csv_path)
    csv_column = "oct_surface_csv_path" if proc_type == "0" else "oct_depth_csv_path"
    payload = {csv_column: input_path}
    if proc_type == "1" and result_log_csv_path:
        payload["oct_result_csv_path"] = os.path.abspath(result_log_csv_path)
    return payload


def result_id_mode_for_proc_type(
    proc_type: str | None, surface_mode: str, depth_mode: str
) -> str:
    if proc_type == "0":
        return surface_mode
    if proc_type == "1":
        return depth_mode
    raise ValueError(f"ProcType が未対応です: {proc_type!r} (0=表面、1=深さ)")


class OctSendApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("OCT CSV 送信")
        self.resizable(False, False)
        self.configure(padx=16, pady=12)
        self._cfg = load_app_config()
        self._active_experiment_id: str | None = None

        # サーバー URL 行
        url_frame = tk.Frame(self)
        url_frame.grid(row=0, column=0, columnspan=3, sticky="ew", pady=(0, 8))
        tk.Label(url_frame, text="サーバー URL:", anchor="w").pack(side="left")
        self._url_var = tk.StringVar(value=self._cfg.get("server_url") or SERVER_LOCAL)
        tk.Entry(url_frame, textvariable=self._url_var, width=32).pack(side="left", padx=(6, 4))
        tk.Button(url_frame, text="localhost", relief="groove", padx=4,
                  command=lambda: self._url_var.set(SERVER_LOCAL)).pack(side="left", padx=2)
        tk.Button(url_frame, text="192.168.10.200", relief="groove", padx=4,
                  command=lambda: self._url_var.set(SERVER_REMOTE)).pack(side="left", padx=2)
        tk.Button(url_frame, text="保存", relief="groove", padx=6,
                  command=self._save_preferences).pack(side="left", padx=(6, 0))

        # 待受中実験表示
        self._exp_var = tk.StringVar(value="確認中...")
        status_frame = tk.Frame(self, bd=1, relief="sunken")
        status_frame.grid(row=1, column=0, columnspan=3, sticky="ew", pady=(0, 10))
        tk.Label(status_frame, text="待受中の実験:", anchor="w").pack(side="left", padx=6)
        self._exp_label = tk.Label(
            status_frame, textvariable=self._exp_var,
            fg="#7b1fa2", font=("Courier", 10, "bold"), anchor="w"
        )
        self._exp_label.pack(side="left", padx=4, pady=3)

        # CLI args 表示
        self._args_map = parse_oct_args(sys.argv)
        args_frame = tk.LabelFrame(self, text="起動引数 (send.py 互換)", padx=8, pady=6)
        args_frame.grid(row=2, column=0, columnspan=3, sticky="ew", pady=(0, 10))

        self._arg_vars: dict[str, tk.StringVar] = {}
        arg_rows = [
            ("RecipeName", "品種"),
            ("ProcPos", "加工位置"),
            ("ProcType", "加工種別"),
            ("timeStamp", "計測ログ日時"),
        ]
        for i, (k, label) in enumerate(arg_rows):
            tk.Label(args_frame, text=f"{label}:", width=12, anchor="w").grid(row=i, column=0, sticky="w")
            sv = tk.StringVar(value=self._args_map.get(k) or "無し")
            self._arg_vars[k] = sv
            fg = "#1565c0" if self._args_map.get(k) else "gray"
            tk.Label(args_frame, textvariable=sv, anchor="w", fg=fg, font=("Courier", 10, "bold")).grid(row=i, column=1, sticky="w", padx=(4, 0))

        measure_frame = tk.LabelFrame(self, text="計測CSV読込元", padx=8, pady=6)
        measure_frame.grid(row=3, column=0, columnspan=3, sticky="ew", pady=(0, 10))
        self._measure_log_dir_var = tk.StringVar(
            value=self._cfg.get("measure_log_dir") or DEFAULT_MEASURE_LOG_PATH
        )
        tk.Label(measure_frame, text="フォルダ:", width=12, anchor="w").grid(row=0, column=0, sticky="w")
        measure_entry = tk.Entry(measure_frame, textvariable=self._measure_log_dir_var, width=46)
        measure_entry.grid(row=0, column=1, sticky="ew", padx=(4, 4))
        measure_entry.bind("<FocusOut>", lambda _event: self._save_preferences(show_message=False))
        tk.Button(measure_frame, text="参照...", command=self._choose_measure_log_dir).grid(row=0, column=2, sticky="w")

        self._auto_status_var = tk.StringVar(value="送信時に自動判定します")
        tk.Label(args_frame, textvariable=self._auto_status_var, anchor="w", fg="#2e7d32").grid(
            row=len(arg_rows), column=0, columnspan=2, sticky="w", pady=(4, 0)
        )

        self._result_path_var = tk.StringVar(value="")
        tk.Label(args_frame, text="出力Result CSV:", width=12, anchor="w").grid(
            row=len(arg_rows)+1, column=0, sticky="w", pady=(4, 0)
        )
        tk.Label(args_frame, textvariable=self._result_path_var, anchor="w", fg="#455a64").grid(
            row=len(arg_rows)+1, column=1, columnspan=2, sticky="w", pady=(4, 0)
        )

        out_frame = tk.LabelFrame(self, text="出力先", padx=8, pady=6)
        out_frame.grid(row=4, column=0, columnspan=3, sticky="ew", pady=(0, 10))
        default_copy = self._cfg.get("measure_copy_dir") or self._cfg.get("output_dir") or os.path.join(SCRIPT_DIR, "save")
        self._measure_copy_dir_var = tk.StringVar(value=default_copy)
        out_frame.configure(text="読込んだ計測CSVの保存先")
        tk.Label(out_frame, text="フォルダ:", width=12, anchor="w").grid(row=0, column=0, sticky="w")
        copy_entry = tk.Entry(out_frame, textvariable=self._measure_copy_dir_var, width=46)
        copy_entry.grid(row=0, column=1, sticky="ew", padx=(4, 4))
        copy_entry.bind("<FocusOut>", lambda _event: self._save_preferences(show_message=False))
        tk.Button(out_frame, text="参照...", command=self._choose_measure_copy_dir).grid(row=0, column=2, sticky="w")
        tk.Label(out_frame, text="送信時に保存→DB更新→Result生成").grid(row=0, column=3, sticky="w", padx=(8, 0))

        result_id_frame = tk.LabelFrame(self, text="Result ID設定", padx=8, pady=4)
        result_id_frame.grid(row=5, column=0, columnspan=3, sticky="ew", pady=(0, 4))
        legacy_mode = self._cfg.get("result_id_mode", "keep")
        surface_mode = self._cfg.get("surface_result_id_mode", legacy_mode)
        depth_mode = self._cfg.get("depth_result_id_mode", legacy_mode)
        if surface_mode not in {"keep", "new"}:
            surface_mode = "keep"
        if depth_mode not in {"keep", "new"}:
            depth_mode = "keep"
        self._surface_result_id_mode_var = tk.StringVar(value=surface_mode)
        self._depth_result_id_mode_var = tk.StringVar(value=depth_mode)
        surface_id_frame = tk.LabelFrame(result_id_frame, text="Surface (Proc=0)", padx=4, pady=2)
        surface_id_frame.grid(row=0, column=0, padx=(0, 6), sticky="w")
        tk.Radiobutton(
            surface_id_frame, text="同じID", variable=self._surface_result_id_mode_var,
            value="keep", command=lambda: self._save_preferences(show_message=False),
        ).pack(side="left")
        tk.Radiobutton(
            surface_id_frame, text="新規ID", variable=self._surface_result_id_mode_var,
            value="new", command=lambda: self._save_preferences(show_message=False),
        ).pack(side="left")
        depth_id_frame = tk.LabelFrame(result_id_frame, text="Depth (Proc=1)", padx=4, pady=2)
        depth_id_frame.grid(row=0, column=1, sticky="w")
        tk.Radiobutton(
            depth_id_frame, text="同じID", variable=self._depth_result_id_mode_var,
            value="keep", command=lambda: self._save_preferences(show_message=False),
        ).pack(side="left")
        tk.Radiobutton(
            depth_id_frame, text="新規ID", variable=self._depth_result_id_mode_var,
            value="new", command=lambda: self._save_preferences(show_message=False),
        ).pack(side="left")

        # ボタン行
        btn_frame = tk.Frame(self)
        btn_frame.grid(row=6, column=0, columnspan=3, pady=(10, 2))
        self._send_btn = tk.Button(
            btn_frame, text="DBへ送信", width=12,
            bg="#7b1fa2", fg="white", font=("Arial", 10, "bold"),
            command=self._on_send
        )
        self._send_btn.pack(side="left", padx=6)
        tk.Button(btn_frame, text="キャンセル", width=10,
                  command=self._on_cancel).pack(side="left", padx=6)

        # 起動時にステータス取得
        self.after(100, self._refresh_status)

    # -- helpers ---------------------------------------------------------------
    def _server(self) -> str:
        return self._url_var.get().rstrip("/")

    def _choose_measure_copy_dir(self):
        d = filedialog.askdirectory(initialdir=self._measure_copy_dir_var.get() or os.getcwd())
        if d:
            self._measure_copy_dir_var.set(d)
            self._save_preferences(show_message=False)

    def _choose_measure_log_dir(self):
        d = filedialog.askdirectory(initialdir=self._measure_log_dir_var.get() or os.getcwd())
        if d:
            self._measure_log_dir_var.set(d)
            self._save_preferences(show_message=False)

    def _save_preferences(self, show_message: bool = True):
        ok, msg = save_app_config({
            "server_url": self._url_var.get().strip(),
            "measure_copy_dir": self._measure_copy_dir_var.get().strip(),
            "measure_log_dir": self._measure_log_dir_var.get().strip(),
            "surface_result_id_mode": self._surface_result_id_mode_var.get(),
            "depth_result_id_mode": self._depth_result_id_mode_var.get(),
        })
        if ok and show_message:
            messagebox.showinfo("設定", msg)
        elif not ok and show_message:
            messagebox.showerror("設定", msg)

    def _refresh_status(self):
        def fetch():
            try:
                status, data, text = request_json("GET", f"{self._server()}/api/oct/status", timeout=4)
                if status >= 400:
                    raise RuntimeError(f"HTTP {status}: {text}")
                exp_id = data.get("active_experiment_id") or ""
                self.after(0, lambda value=exp_id: self._set_connection_status(value))
            except Exception as e:
                self.after(0, lambda error=str(e): self._set_connection_error(error))
            finally:
                # 1秒後に再ポーリング
                self.after(1000, self._refresh_status)
        threading.Thread(target=fetch, daemon=True).start()

    def _set_connection_status(self, experiment_id: str):
        self._active_experiment_id = experiment_id or None
        if experiment_id:
            self._exp_var.set(experiment_id)
            self._exp_label.config(fg="#7b1fa2")
        else:
            self._exp_var.set("待受中の実験なし")
            self._exp_label.config(fg="gray")

    def _set_connection_error(self, error: str):
        self._active_experiment_id = None
        self._exp_var.set(f"接続失敗: {error}")
        self._exp_label.config(fg="red")

    def _prepare_measure_csv(self) -> tuple[str | None, str]:
        self._save_preferences(show_message=False)
        measure_path, status = copy_measure_csv_from_args(
            self._args_map,
            measure_log_dir=self._measure_log_dir_var.get(),
            measure_copy_dir=self._measure_copy_dir_var.get(),
        )
        self._auto_status_var.set(status)
        return measure_path, status

    def _build_auto_payload(self) -> tuple[dict[str, str], str]:
        measure_path, status = self._prepare_measure_csv()
        if not measure_path:
            return {}, status
        result_log_path = None
        if self._args_map.get("ProcType") == "1":
            result_log_path, result_status = copy_result_log_csv_from_args(
                self._args_map,
                measure_log_dir=self._measure_log_dir_var.get(),
                measure_copy_dir=self._measure_copy_dir_var.get(),
            )
            if not result_log_path:
                return {}, result_status
            status = f"{status}\n{result_status}"
        payload = build_upload_payload(self._args_map, measure_path, result_log_path)
        return payload, status

    def _on_cancel(self):
        try:
            result_path = write_cancel_result_csv(self._args_map)
            self._result_path_var.set(result_path)
        except (OSError, ValueError) as e:
            messagebox.showerror("Result CSV", str(e))
        finally:
            self.destroy()

    # -- 送信 ------------------------------------------------------------------
    def _on_send(self):
        if not self._active_experiment_id:
            messagebox.showwarning("待受実験", "データベースへ接続し、実験を待受状態にしてから送信してください。")
            return
        payload, status = self._build_auto_payload()
        if not payload:
            messagebox.showwarning("自動判定", status)
            return

        exp_id = self._active_experiment_id
        proc_type = self._args_map.get("ProcType")
        result_id_mode = result_id_mode_for_proc_type(
            proc_type,
            self._surface_result_id_mode_var.get(),
            self._depth_result_id_mode_var.get(),
        )
        self._send_btn.config(state="disabled", text="送信中...")
        send_payload = {**payload, "result_id_mode": result_id_mode}

        def do_send():
            try:
                status, data, text = request_json(
                    "POST", f"{self._server()}/api/oct/push", payload=send_payload, timeout=10
                )
                if status == 200:
                    updated_details = "\n".join(
                        f"{key}: {value}" for key, value in data.get("updated", {}).items()
                    )
                    target_db = data.get("target_db", "DB")
                    try:
                        result_path = result_csv_path_from_args(self._args_map)
                        write_result_csv(result_path)
                    except OSError as e:
                        self.after(0, lambda error=str(e): messagebox.showwarning(
                            "一部処理失敗",
                            f"DB更新成功 ({target_db})\n{updated_details}\n\n"
                            f"Result CSVを生成できませんでした。\n{error}",
                        ))
                    else:
                        self.after(0, lambda path=result_path: self._result_path_var.set(path))
                    self.after(0, self.destroy)
                else:
                    self.after(0, lambda: messagebox.showerror(
                        "エラー", f"HTTP {status}:\n{text}"
                    ))
            except Exception as e:
                self.after(0, lambda: messagebox.showerror(
                    "接続エラー",
                    f"サーバーに接続できませんでした！\n{e}\n\nSERVER_URL を確認してください。"
                ))
            finally:
                self.after(0, lambda: self._send_btn.config(state="normal", text="DBへ送信"))

        threading.Thread(target=do_send, daemon=True).start()


if __name__ == "__main__":
    app = OctSendApp()
    app.mainloop()
