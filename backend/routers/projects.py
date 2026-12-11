"""Projects router – manages per-project draft SQLite databases.

Each project gets its own SQLite file (same schema as the main DB) stored in
db/projects/<project_id>.db.  Project metadata is kept in
db/projects/manifest.json.

Workflow:
  1. POST /api/projects           → create project (name → new DB)
  2. GET  /api/projects/{id}/experiments  → list experiments in project
  3. POST /api/projects/{id}/experiments  → add experiment to project
  4. POST /api/projects/{id}/merge        → merge project into main DB
"""

import csv
import io
import json
import os
import re
import uuid
import html
import zipfile
from datetime import datetime

from fastapi import APIRouter, Body, HTTPException, Query, UploadFile, File as FastAPIFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker, Session
from sqlalchemy.pool import NullPool

from backend.database import DB_DIR, _migrate_dyn_param_pk_names
from backend.models import Base, Experiment, Project, Result
from backend.routers.io import MODEL_ORDER
from backend.routers import masters as _masters

router = APIRouter()

# ── Paths ─────────────────────────────────────────────────────────────────────
PROJECTS_DIR = os.path.join(DB_DIR, "projects")
MANIFEST_FILE = os.path.join(PROJECTS_DIR, "manifest.json")


# ── Manifest helpers ──────────────────────────────────────────────────────────

def _ensure_dir() -> None:
    os.makedirs(PROJECTS_DIR, exist_ok=True)


def _load_manifest() -> dict:
    _ensure_dir()
    if not os.path.exists(MANIFEST_FILE):
        return {}
    with open(MANIFEST_FILE, "r", encoding="utf-8") as f:
        return json.load(f)


def _save_manifest(data: dict) -> None:
    _ensure_dir()
    with open(MANIFEST_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2, default=str)


def _safe_name(name: str) -> str:
    """Filesystem-safe version of a project name (max 40 chars)."""
    safe = re.sub(r'[\\/:*?"<>|]', '_', name)
    safe = re.sub(r'_+', '_', safe).strip('_')
    return safe[:40]


def _make_db_filename(project_id: str, name: str) -> str:
    safe = _safe_name(name)
    return f"{project_id}_{safe}.db" if safe else f"{project_id}.db"


def _db_path(project_id: str) -> str:
    """Return DB file path. Auto-migrates legacy {id}.db files to {id}_{name}.db."""
    manifest = _load_manifest()
    entry = manifest.get(project_id, {})
    filename = entry.get("db_filename")
    if filename:
        return os.path.join(PROJECTS_DIR, filename)
    # Legacy: try old-style {project_id}.db and rename if possible
    old_path = os.path.join(PROJECTS_DIR, f"{project_id}.db")
    name = entry.get("name", "")
    if name and os.path.exists(old_path):
        new_filename = _make_db_filename(project_id, name)
        new_path = os.path.join(PROJECTS_DIR, new_filename)
        try:
            os.rename(old_path, new_path)
            entry["db_filename"] = new_filename
            manifest[project_id] = entry
            _save_manifest(manifest)
            return new_path
        except OSError:
            pass
    return old_path


def _row(item) -> dict:
    return {c.name: getattr(item, c.name) for c in item.__table__.columns}


# ── Engine cache (allows dispose before file deletion) ───────────────────────
_engines: dict = {}


def _get_engine(project_id: str, db_path: str):
    if project_id not in _engines:
        _engines[project_id] = create_engine(
            f"sqlite:///{db_path}",
            connect_args={"check_same_thread": False},
            poolclass=NullPool,
        )
    return _engines[project_id]


def _dispose_engine(project_id: str):
    engine = _engines.pop(project_id, None)
    if engine:
        engine.dispose()


def _project_session(project_id: str) -> Session:
    """Return a new SQLAlchemy Session for the given project DB."""
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    db_path = _db_path(project_id)
    if not os.path.exists(db_path):
        raise HTTPException(404, "Project DB file not found")
    engine = _get_engine(project_id, db_path)
    # Migrate: create new tables (e.g. project) and add new columns
    Base.metadata.create_all(bind=engine)
    with engine.connect() as conn:
        _migrate_dyn_param_pk_names(conn)

        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(experiment)"))}
        if "project_id" not in cols:
            conn.execute(text("ALTER TABLE experiment ADD COLUMN project_id TEXT"))
            conn.commit()
            cols.add("project_id")
        # Add remarks to project table if missing
        proj_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(project)"))}
        if "remarks" not in proj_cols:
            conn.execute(text("ALTER TABLE project ADD COLUMN remarks TEXT"))
            conn.commit()
        # Add new result columns if missing
        result_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(result)"))}
        for col, col_type in [("gap_opening_mm", "REAL"), ("dissimilar_material_flag", "INTEGER")]:
            if col not in result_cols:
                conn.execute(text(f"ALTER TABLE result ADD COLUMN {col} {col_type}"))
                conn.commit()
        # Sync custom columns from main DB's column_defs
        try:
            from backend.database import _migrate_experiment_custom_cols, SessionLocal as _MainSession
            _main = _MainSession()
            try:
                _rows = _main.execute(text(
                    "SELECT column_name, data_type FROM column_def"
                    " WHERE table_name='EXPERIMENT' AND (is_id = '' OR is_id IS NULL)"
                )).fetchall()
            finally:
                _main.close()
            from backend.database import _CUSTOM_COL_TYPE_MAP
            for col_name, data_type in _rows:
                if col_name not in cols:
                    sql_type = _CUSTOM_COL_TYPE_MAP.get(data_type or "", "TEXT")
                    conn.execute(text(f'ALTER TABLE experiment ADD COLUMN "{col_name}" {sql_type}'))
                    conn.commit()
                    cols.add(col_name)
        except Exception:
            pass
        # Ensure project_setting KV table exists
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS project_setting "
            "(key TEXT PRIMARY KEY, value TEXT)"
        ))
        conn.commit()
    return sessionmaker(autocommit=False, autoflush=False, bind=engine)()


# ── List projects ─────────────────────────────────────────────────────────────

@router.get("")
def list_projects():
    manifest = _load_manifest()
    result = []
    for pid, meta in manifest.items():
        exp_count = 0
        db_path = _db_path(pid)
        if os.path.exists(db_path):
            try:
                engine = create_engine(
                    f"sqlite:///{db_path}",
                    connect_args={"check_same_thread": False},
                )
                with engine.connect() as conn:
                    exp_count = conn.execute(
                        text("SELECT COUNT(*) FROM experiment")
                    ).scalar() or 0
                engine.dispose()
            except Exception:
                pass
        result.append({
            "project_id": pid,
            "name": meta.get("name", ""),
            "created_at": meta.get("created_at", ""),
            "experiment_count": exp_count,
        })
    result.sort(key=lambda x: x["created_at"], reverse=True)
    return result


# ── Create project ────────────────────────────────────────────────────────────

class CreateProjectRequest(BaseModel):
    name: str
    project_id: str | None = None  # if provided, preserve the original ID


@router.post("")
def create_project(req: CreateProjectRequest):
    _ensure_dir()
    project_id = req.project_id if req.project_id else str(uuid.uuid4())
    # Duplicate check
    manifest = _load_manifest()
    if project_id in manifest:
        raise HTTPException(409, f"プロジェクト ID '{project_id[:8]}…' は既に存在します")
    db_filename = _make_db_filename(project_id, req.name)
    db_path = os.path.join(PROJECTS_DIR, db_filename)

    # Create DB with the same schema as the main DB
    engine = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(bind=engine)
    # Auto-insert the project record so experiments can reference it
    _Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    proj_db = _Session()
    try:
        proj_rec = Project(project_id=project_id, project_name=req.name)
        proj_db.add(proj_rec)
        proj_db.commit()
    finally:
        proj_db.close()
    engine.dispose()

    created_at = datetime.now().isoformat(timespec="seconds")
    manifest = _load_manifest()
    manifest[project_id] = {"name": req.name, "created_at": created_at, "db_filename": db_filename}
    _save_manifest(manifest)

    return {
        "project_id": project_id,
        "name": req.name,
        "created_at": created_at,
        "experiment_count": 0,
    }


# ── Rename project ────────────────────────────────────────────────────────────

class RenameProjectRequest(BaseModel):
    name: str


@router.put("/{project_id}")
def rename_project(project_id: str, req: RenameProjectRequest):
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    manifest[project_id]["name"] = req.name
    _save_manifest(manifest)
    return {"project_id": project_id, "name": req.name}


# ── Import project from uploaded .db file ─────────────────────────────────────

@router.post("/import")
async def import_project(file: UploadFile = FastAPIFile(...)):
    _ensure_dir()
    tmp_path = os.path.join(PROJECTS_DIR, f"_tmp_{uuid.uuid4()}.db")
    contents = await file.read()
    with open(tmp_path, "wb") as f:
        f.write(contents)

    # Read project metadata from inside the .db file
    project_id = None
    project_name = None
    try:
        engine = create_engine(
            f"sqlite:///{tmp_path}",
            connect_args={"check_same_thread": False},
            poolclass=NullPool,
        )
        with engine.connect() as conn:
            tables = {row[0] for row in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}
            if "experiment" not in tables:
                engine.dispose()
                os.remove(tmp_path)
                raise HTTPException(400, "Invalid project database: missing 'experiment' table")
            if "project" in tables:
                row = conn.execute(text("SELECT project_id, project_name FROM project LIMIT 1")).fetchone()
                if row:
                    project_id = row[0]
                    project_name = row[1]
        engine.dispose()
    except HTTPException:
        raise
    except Exception as e:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise HTTPException(400, f"Invalid database file: {e}")

    # Fallback: generate new ID / use filename as name
    if not project_id:
        project_id = str(uuid.uuid4())
    if not project_name:
        orig = file.filename or ""
        project_name = orig[:-3] if orig.lower().endswith(".db") else (orig or project_id)

    # Duplicate check
    manifest = _load_manifest()
    if project_id in manifest:
        os.remove(tmp_path)
        raise HTTPException(409, f'"{project_name}" は既にインポートされています (ID: {project_id[:8]}…)')

    # Move to final location with id_name filename
    db_filename = _make_db_filename(project_id, project_name)
    db_path = os.path.join(PROJECTS_DIR, db_filename)
    os.replace(tmp_path, db_path)

    created_at = datetime.now().isoformat(timespec="seconds")
    manifest[project_id] = {"name": project_name, "created_at": created_at, "db_filename": db_filename}
    _save_manifest(manifest)
    return {"project_id": project_id, "name": project_name, "created_at": created_at}


# ── Delete project ────────────────────────────────────────────────────────────

@router.delete("/{project_id}")
def delete_project(project_id: str):
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    # Dispose engine to release file handle before deletion (required on Windows)
    _dispose_engine(project_id)
    db_path = _db_path(project_id)
    if os.path.exists(db_path):
        os.remove(db_path)
    del manifest[project_id]
    _save_manifest(manifest)
    return {"message": "Project deleted"}


# ── List experiments in project ───────────────────────────────────────────────

@router.get("/{project_id}/experiments")
def list_project_experiments(project_id: str):
    db = _project_session(project_id)
    try:
        rows = db.query(Experiment).all()
        return [_row(r) for r in rows]
    finally:
        db.close()


def _project_export_rows(project_id: str) -> list[dict[str, object]]:
    """Build detailed CSV rows using project records with main DB fallbacks."""
    from backend.routers.experiments import _flatten_export_value

    db = _project_session(project_id)
    try:
        experiment_ids = [exp.experiment_id for exp in db.query(Experiment).order_by(Experiment.experiment_id).all()]
    finally:
        db.close()
    rows: list[dict[str, object]] = []
    for experiment_id in experiment_ids:
        detail = get_experiment_deep(project_id, experiment_id)
        experiment = detail.pop("experiment")
        detail = {**experiment, **detail}
        flat: dict[str, object] = {}
        _flatten_export_value("", detail, flat)
        rows.append(flat)
    return rows


def _project_export_columns(rows: list[dict[str, object]]) -> list[str]:
    """Return only fields that contain a value in at least one experiment."""
    all_columns = list(dict.fromkeys(key for row in rows for key in row))
    return [
        column for column in all_columns
        if any(row.get(column) not in (None, "", [], {}) for row in rows)
    ]


@router.get("/{project_id}/export/columns")
def list_project_export_columns(project_id: str):
    rows = _project_export_rows(project_id)
    return {"columns": _project_export_columns(rows)}


@router.get("/{project_id}/export/csv")
def export_project_experiments_csv(project_id: str, columns: str | None = Query(default=None)):
    """Export selected project experiment fields as CSV."""
    rows = _project_export_rows(project_id)
    all_columns = _project_export_columns(rows)
    selected = [column.strip() for column in columns.split(",") if column.strip() in all_columns] if columns else all_columns
    if not selected:
        selected = all_columns
    output = io.StringIO()
    output.write("\ufeff")
    writer = csv.DictWriter(output, fieldnames=selected, extrasaction="ignore")
    writer.writeheader()
    for row in rows:
        writer.writerow({key: row.get(key, "") for key in selected})
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename=project_{project_id}_experiments.csv"},
    )


# ── Create experiment in project ──────────────────────────────────────────────

class ExperimentPayload(BaseModel):
    experiment_id: str | None = None   # if provided, preserve the original ID
    galvano_system_id: str | None = None
    welding_condition_id: str | None = None
    experiment_material_id: str | None = None
    shielding_condition_id: str | None = None
    result_id: str | None = None
    observation_id: str | None = None
    file_id: str | None = None
    project_id: str | None = None
    remarks: str | None = None


@router.post("/{project_id}/experiments")
def create_project_experiment(project_id: str, req: ExperimentPayload):
    db = _project_session(project_id)
    try:
        payload = req.model_dump(exclude={"experiment_id"})
        payload["project_id"] = project_id  # always stamp
        new_id = req.experiment_id if req.experiment_id else str(uuid.uuid4())
        # If the ID already exists, skip (idempotent load)
        existing = db.get(Experiment, new_id)
        if existing:
            return _row(existing)
        exp = Experiment(experiment_id=new_id, **payload)
        db.add(exp)
        _copy_related_from_main(db, payload)
        db.commit()
        db.refresh(exp)
        return _row(exp)
    finally:
        db.close()


def _copy_group(src: Session, dst: Session, model, col: str, val) -> list[dict]:
    """Copy rows where model.col == val from src to dst unless dst already has them."""
    if not val:
        return []
    rows = dst.query(model).filter(getattr(model, col) == val).all()
    if not rows:
        rows = src.query(model).filter(getattr(model, col) == val).all()
        for r in rows:
            dst.add(model(**_row(r)))
        dst.flush()
    return [_row(r) for r in rows]


def _copy_related_from_main(proj_db: Session, exp_row: dict) -> None:
    """Copy every record referenced by an experiment from the main DB into the project DB."""
    from backend.database import SessionLocal
    from backend.routers.masters import _dyn_param_models
    from backend.models import (
        GalvanoSystem, Ftheta, Optics, LaserDevice, LaserBeam, Doe,
        WeldingCondition, TrajectorySet, MainTrajectory, LineParameter,
        SubTrajectory, WobblingParameter,
        ExperimentMaterial, MaterialState, Material,
        ShieldingCondition, Observation, File,
    )

    main_db = SessionLocal()
    try:
        def cp(model, col, val):
            if not val:
                return []
            _copy_group(main_db, proj_db, model, col, val)
            return [_row(row) for row in proj_db.query(model).filter(getattr(model, col) == val).all()]

        for gs in cp(GalvanoSystem, "galvano_system_id", exp_row.get("galvano_system_id")):
            cp(Ftheta, "ftheta_id", gs.get("ftheta_id"))
            for o in cp(Optics, "optics_id", gs.get("optics_id")):
                for ld in cp(LaserDevice, "laser_device_id", o.get("laser_device_id")):
                    cp(LaserBeam, "laser_beam_id", ld.get("laser_beam_id"))
                cp(Doe, "doe_id", o.get("doe_id"))

        for wc in cp(WeldingCondition, "welding_condition_id", exp_row.get("welding_condition_id")):
            for ts in cp(TrajectorySet, "trajectory_set_id", wc.get("trajectory_set_id")):
                for mt in cp(MainTrajectory, "main_trajectory_id", ts.get("main_trajectory_id")):
                    parameter = _dyn_param_models().get(f"{mt.get('main_trajectory_type')}_parameter", (LineParameter, "main_trajectory_type_parameter_id"))
                    cp(parameter[0], parameter[1], mt.get("main_trajectory_parameter_id"))
                for st in cp(SubTrajectory, "sub_trajectory_id", ts.get("sub_trajectory_id")):
                    parameter = _dyn_param_models().get(f"{st.get('sub_trajectory_type')}_parameter", (WobblingParameter, "sub_trajectory_type_parameter_id"))
                    cp(parameter[0], parameter[1], st.get("sub_trajectory_parameter_id"))

        for em in cp(ExperimentMaterial, "experiment_material_id", exp_row.get("experiment_material_id")):
            for ms in cp(MaterialState, "material_state_id", em.get("material_state_id")):
                cp(Material, "material_id", ms.get("material_id"))

        cp(ShieldingCondition, "shielding_condition_id", exp_row.get("shielding_condition_id"))
        cp(Result, "result_id", exp_row.get("result_id"))
        cp(Observation, "observation_id", exp_row.get("observation_id"))
        cp(File, "file_id", exp_row.get("file_id"))
    finally:
        main_db.close()


@router.post("/{project_id}/sync-from-main")
def sync_project_from_main(project_id: str):
    """Fill records missing in the project DB from the main DB (existing rows are not overwritten)."""
    db = _project_session(project_id)
    try:
        exps = db.query(Experiment).all()
        for exp in exps:
            _copy_related_from_main(db, _row(exp))
        db.commit()
        return {"message": "Synced", "experiments": len(exps)}
    finally:
        db.close()


# ── Update experiment in project ──────────────────────────────────────────────

@router.put("/{project_id}/experiments/{experiment_id}")
def update_project_experiment(
    project_id: str, experiment_id: str, req: ExperimentPayload
):
    db = _project_session(project_id)
    try:
        exp = db.get(Experiment, experiment_id)
        if not exp:
            raise HTTPException(404, "Experiment not found")
        payload = req.model_dump()
        payload["project_id"] = project_id  # always stamp
        _copy_related_from_main(db, payload)
        for k, v in payload.items():
            setattr(exp, k, v)
        db.commit()
        db.refresh(exp)
        return _row(exp)
    finally:
        db.close()


# ── Delete experiment in project ──────────────────────────────────────────────

@router.delete("/{project_id}/experiments/{experiment_id}")
def delete_project_experiment(project_id: str, experiment_id: str):
    db = _project_session(project_id)
    try:
        exp = db.get(Experiment, experiment_id)
        if not exp:
            raise HTTPException(404, "Experiment not found")
        db.delete(exp)
        db.commit()
        return {"message": "Deleted"}
    finally:
        db.close()


# ── Write result fields for project experiment ────────────────────────────────

_RESULT_NUMERIC_COLS = {"oct_depth_mm", "cross_section_depth_mm", "spatter_severity", "crack_severity"}

@router.post("/{project_id}/experiments/{experiment_id}/write-result")
def write_project_result(project_id: str, experiment_id: str, body: dict = Body(...)):
    """Create-or-update the Result record for a project experiment."""
    db = _project_session(project_id)
    try:
        exp = db.get(Experiment, experiment_id)
        if not exp:
            raise HTTPException(404, "Experiment not found")
        safe = {k: float(v) for k, v in body.items() if k in _RESULT_NUMERIC_COLS and v is not None}
        if not safe:
            raise HTTPException(400, "No valid result fields provided")
        if exp.result_id:
            result = db.get(Result, exp.result_id)
            if result:
                for k, v in safe.items():
                    setattr(result, k, v)
                db.commit()
                db.refresh(result)
                return {"result_id": result.result_id, **safe}
        new_result = Result(result_id=str(uuid.uuid4()), **safe)
        db.add(new_result)
        exp.result_id = new_result.result_id
        db.commit()
        db.refresh(new_result)
        return {"result_id": new_result.result_id, **safe}
    finally:
        db.close()


# ── Quick-edit table (Experiment List compact/editable view) ─────────────────

# node_key → (model, FK column name on Experiment, shared with the model's own PK column)
_QUICK_EDIT_TABLES: dict = {}


def _quick_edit_tables():
    if not _QUICK_EDIT_TABLES:
        from backend.models import WeldingCondition, ShieldingCondition, Observation
        _QUICK_EDIT_TABLES.update({
            "welding_condition": (WeldingCondition, "welding_condition_id"),
            "shielding_condition": (ShieldingCondition, "shielding_condition_id"),
            "result": (Result, "result_id"),
            "observation": (Observation, "observation_id"),
        })
    return _QUICK_EDIT_TABLES


class QuickEditRequest(BaseModel):
    node_key: str
    field: str
    value: object = None
    resolution: str | None = None  # None (dry-run) | "new" | "merge"
    target_id: str | None = None
    material_role: str | None = None  # required for Experiment Material node_keys (identifies which role's row)


def _coerce_quick_edit_value(model, field: str, value: object):
    """Coerce a (possibly string, from a text input) value to the target column's Python type."""
    if value is None or value == "":
        return None
    col = model.__table__.columns[field]
    py_type = col.type.python_type
    try:
        if py_type is bool:
            return str(value).strip().lower() in ("1", "true", "yes", "on") if isinstance(value, str) else bool(value)
        if py_type is int:
            return int(float(value))
        if py_type is float:
            return float(value)
        return value
    except (TypeError, ValueError, NotImplementedError):
        return value


# node_key → directly-edited table in the Trajectory branch (WeldingCondition → TrajectorySet →
# Main/Sub Trajectory → parameter). Unlike the simple leaf tables above, editing these always
# cascades new rows back up to a new WeldingCondition, mirroring ExpDeepEditDialog's bottom-up rewrite.
_TRAJECTORY_CHAIN_NODE_KEYS = {"trajectory_set", "main_trajectory", "line_parameter", "sub_trajectory", "wobbling_parameter"}


def _edit_trajectory_chain(db, exp, node_key: str, field: str, value: object, resolution: str | None, target_id: str | None):
    from backend.models import WeldingCondition, TrajectorySet, MainTrajectory, LineParameter, SubTrajectory, WobblingParameter

    def row_data(obj, exclude_pk: str | None = None) -> dict:
        if not obj:
            return {}
        d = {c.name: getattr(obj, c.name) for c in obj.__table__.columns}
        if exclude_pk:
            d.pop(exclude_pk, None)
        return d

    wc = db.get(WeldingCondition, exp.welding_condition_id) if exp.welding_condition_id else None
    ts = db.get(TrajectorySet, wc.trajectory_set_id) if wc and wc.trajectory_set_id else None
    mt = db.get(MainTrajectory, ts.main_trajectory_id) if ts and ts.main_trajectory_id else None
    st = db.get(SubTrajectory, ts.sub_trajectory_id) if ts and ts.sub_trajectory_id else None
    lp = db.get(LineParameter, mt.main_trajectory_parameter_id) if mt and mt.main_trajectory_parameter_id else None
    wp = db.get(WobblingParameter, st.sub_trajectory_parameter_id) if st and st.sub_trajectory_parameter_id else None

    model, pk_field, current = {
        "trajectory_set": (TrajectorySet, "trajectory_set_id", ts),
        "main_trajectory": (MainTrajectory, "main_trajectory_id", mt),
        "line_parameter": (LineParameter, "main_trajectory_type_parameter_id", lp),
        "sub_trajectory": (SubTrajectory, "sub_trajectory_id", st),
        "wobbling_parameter": (WobblingParameter, "sub_trajectory_type_parameter_id", wp),
    }[node_key]
    if field not in {c.name for c in model.__table__.columns}:
        raise HTTPException(400, f"Unknown field '{field}' for {node_key}")

    candidate = row_data(current, pk_field)
    candidate[field] = _coerce_quick_edit_value(model, field, value)
    current_id = getattr(current, pk_field) if current else None

    if resolution == "merge":
        if not target_id:
            raise HTTPException(400, "target_id required for merge")
        if not db.get(model, target_id):
            raise HTTPException(404, "Target record not found")
        edited_id = target_id
    else:
        if resolution != "new":
            matches = []
            for r in db.query(model).all():
                r_data = row_data(r, pk_field)
                r_id = getattr(r, pk_field)
                if r_id == current_id:
                    continue
                if r_data == candidate:
                    matches.append({"id": r_id, "data": r_data})
            if matches:
                return {"status": "needs_confirmation", "matches": matches, "candidate": candidate}
        edited_id = str(uuid.uuid4())
        db.add(model(**{pk_field: edited_id, **candidate}))

    # Cascade upward: ancestors are always freshly created since their FK to the edited child changed.
    new_mt_id = mt.main_trajectory_id if mt else None
    new_st_id = st.sub_trajectory_id if st else None

    if node_key == "line_parameter":
        mt_data = row_data(mt, "main_trajectory_id")
        mt_data["main_trajectory_parameter_id"] = edited_id
        new_mt_id = str(uuid.uuid4())
        db.add(MainTrajectory(**{"main_trajectory_id": new_mt_id, **mt_data}))
    elif node_key == "main_trajectory":
        new_mt_id = edited_id

    if node_key == "wobbling_parameter":
        st_data = row_data(st, "sub_trajectory_id")
        st_data["sub_trajectory_parameter_id"] = edited_id
        new_st_id = str(uuid.uuid4())
        db.add(SubTrajectory(**{"sub_trajectory_id": new_st_id, **st_data}))
    elif node_key == "sub_trajectory":
        new_st_id = edited_id

    if node_key == "trajectory_set":
        new_ts_id = edited_id
    else:
        ts_data = row_data(ts, "trajectory_set_id")
        ts_data["main_trajectory_id"] = new_mt_id
        ts_data["sub_trajectory_id"] = new_st_id
        new_ts_id = str(uuid.uuid4())
        db.add(TrajectorySet(**{"trajectory_set_id": new_ts_id, **ts_data}))

    wc_data = row_data(wc, "welding_condition_id")
    wc_data["trajectory_set_id"] = new_ts_id
    new_wc_id = str(uuid.uuid4())
    db.add(WeldingCondition(**{"welding_condition_id": new_wc_id, **wc_data}))

    exp.welding_condition_id = new_wc_id
    db.commit()
    return {"status": "applied", "id": edited_id, "data": candidate}


# node_key → directly-edited table in the Experiment Material branch (ExperimentMaterial[role] →
# MaterialState → Material). Unlike the other chains, ExperimentMaterial is an ARRAY: a project's
# `experiment_material_id` groups MULTIPLE rows (one per `material_role`) that must all move together
# to a fresh group id whenever any one role's chain changes (other experiments may share the old group).
# No dedup/merge confirmation here (unlike the other node_keys) — matching a multi-row GROUP exactly
# against other groups is its own non-trivial problem, so every edit always mints a fresh group,
# mirroring ExpDeepEditDialog's original (no-dedup) convention.
_MATERIAL_CHAIN_NODE_KEYS = {"experiment_material", "material_state", "material"}


def _edit_material_chain(db, exp, node_key: str, field: str, value: object, material_role: str | None):
    from backend.models import ExperimentMaterial, MaterialState, Material

    def row_data(obj, exclude: tuple[str, ...] = ()) -> dict:
        if not obj:
            return {}
        return {c.name: getattr(obj, c.name) for c in obj.__table__.columns if c.name not in exclude}

    if not material_role:
        raise HTTPException(400, "material_role is required for Experiment Material edits")

    group_id = exp.experiment_material_id
    group_rows = db.query(ExperimentMaterial).filter(ExperimentMaterial.experiment_material_id == group_id).all() if group_id else []
    target = next((r for r in group_rows if r.material_role == material_role), None)

    ms = db.get(MaterialState, target.material_state_id) if target and target.material_state_id else None
    mat = db.get(Material, ms.material_id) if ms and ms.material_id else None

    new_material_state_id = target.material_state_id if target else None
    new_em_remarks = target.remarks if target else None

    if node_key == "material":
        if field not in {c.name for c in Material.__table__.columns}:
            raise HTTPException(400, f"Unknown field '{field}' for material")
        candidate = row_data(mat, exclude=("material_id",))
        candidate[field] = _coerce_quick_edit_value(Material, field, value)
        new_material_id = str(uuid.uuid4())
        db.add(Material(material_id=new_material_id, **candidate))
        ms_data = row_data(ms, exclude=("material_state_id",))
        ms_data["material_id"] = new_material_id
        new_material_state_id = str(uuid.uuid4())
        db.add(MaterialState(material_state_id=new_material_state_id, **ms_data))
    elif node_key == "material_state":
        if field not in {c.name for c in MaterialState.__table__.columns}:
            raise HTTPException(400, f"Unknown field '{field}' for material_state")
        candidate = row_data(ms, exclude=("material_state_id",))
        candidate[field] = _coerce_quick_edit_value(MaterialState, field, value)
        new_material_state_id = str(uuid.uuid4())
        db.add(MaterialState(material_state_id=new_material_state_id, **candidate))
    elif node_key == "experiment_material":
        if field != "remarks":
            raise HTTPException(400, f"Unknown field '{field}' for experiment_material")
        new_em_remarks = _coerce_quick_edit_value(ExperimentMaterial, field, value)
    else:
        raise HTTPException(400, f"Unsupported node_key: {node_key}")

    new_group_id = str(uuid.uuid4())
    for r in group_rows:
        if r.material_role == material_role:
            db.add(ExperimentMaterial(
                experiment_material_id=new_group_id, material_role=material_role,
                material_state_id=new_material_state_id, remarks=new_em_remarks,
            ))
        else:
            db.add(ExperimentMaterial(
                experiment_material_id=new_group_id, material_role=r.material_role,
                material_state_id=r.material_state_id, remarks=r.remarks,
            ))
    if not group_rows:
        db.add(ExperimentMaterial(
            experiment_material_id=new_group_id, material_role=material_role,
            material_state_id=new_material_state_id, remarks=new_em_remarks,
        ))
    exp.experiment_material_id = new_group_id
    db.commit()
    return {"status": "applied", "id": new_group_id, "data": {"material_role": material_role, field: value}}


@router.get("/{project_id}/report/table-rows")
def get_report_table_rows(project_id: str):
    """Per-experiment flattened field values keyed 'Section / Field', for the quick-edit table."""
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    exp_rows, all_sections = _collect_report_sections(project_id)
    rows = []
    for i, exp in enumerate(exp_rows):
        values: dict = {}
        for sec in _REPORT_SECTIONS:
            sec_data = all_sections[sec]
            if i < len(sec_data):
                for k, v in sec_data[i].items():
                    values[f"{sec} / {k}"] = v
        rows.append({"experiment_id": exp["experiment_id"], "values": values})
    return rows


@router.get("/quick-edit/field-types")
def get_quick_edit_field_types():
    """Column python type name ('bool' | 'int' | 'float' | 'str') per node_key, for the quick-edit table's input UI."""
    from backend.models import (
        WeldingCondition, TrajectorySet, MainTrajectory, LineParameter, SubTrajectory, WobblingParameter,
        ExperimentMaterial, MaterialState, Material,
    )
    models_by_key = dict(_quick_edit_tables())
    models_by_key.update({
        "trajectory_set": (TrajectorySet, "trajectory_set_id"),
        "main_trajectory": (MainTrajectory, "main_trajectory_id"),
        "line_parameter": (LineParameter, "main_trajectory_type_parameter_id"),
        "sub_trajectory": (SubTrajectory, "sub_trajectory_id"),
        "wobbling_parameter": (WobblingParameter, "sub_trajectory_type_parameter_id"),
        "experiment_material": (ExperimentMaterial, "experiment_material_id"),
        "material_state": (MaterialState, "material_state_id"),
        "material": (Material, "material_id"),
    })
    result: dict = {}
    for node_key, (model, _fk_field) in models_by_key.items():
        types: dict = {}
        for col in model.__table__.columns:
            try:
                types[col.name] = col.type.python_type.__name__
            except NotImplementedError:
                types[col.name] = "str"
        result[node_key] = types
    return result


@router.post("/{project_id}/experiments/{experiment_id}/quick-edit")
def quick_edit_experiment_field(project_id: str, experiment_id: str, body: QuickEditRequest):
    """Edit a single field of an experiment's linked sub-record (Welding/Shielding/Result/Observation/Trajectory branch).

    Mirrors ExpDeepEditDialog's convention of never mutating a shared sub-record in place:
    - Dry-run (no `resolution`): if an existing row elsewhere matches the edited data exactly,
      return it for confirmation instead of applying anything.
    - `resolution="new"`: always create a fresh record and re-point the experiment's FK to it.
    - `resolution="merge"`: re-point the experiment's FK to `target_id` without creating a row.
    Trajectory branch node_keys (`trajectory_set`/`main_trajectory`/`line_parameter`/`sub_trajectory`/
    `wobbling_parameter`) additionally cascade fresh ancestor rows up to a new WeldingCondition.
    """
    db = _project_session(project_id)
    try:
        exp = db.get(Experiment, experiment_id)
        if not exp:
            raise HTTPException(404, "Experiment not found")

        if body.node_key in _TRAJECTORY_CHAIN_NODE_KEYS:
            return _edit_trajectory_chain(db, exp, body.node_key, body.field, body.value, body.resolution, body.target_id)

        if body.node_key in _MATERIAL_CHAIN_NODE_KEYS:
            return _edit_material_chain(db, exp, body.node_key, body.field, body.value, body.material_role)

        tables = _quick_edit_tables()
        if body.node_key not in tables:
            raise HTTPException(400, f"Unsupported node_key: {body.node_key}")
        model, fk_field = tables[body.node_key]
        pk_field = fk_field

        if body.field not in {c.name for c in model.__table__.columns}:
            raise HTTPException(400, f"Unknown field '{body.field}' for {body.node_key}")

        current_id = getattr(exp, fk_field)
        current = db.get(model, current_id) if current_id else None
        candidate = {c.name: getattr(current, c.name) for c in current.__table__.columns} if current else {}
        candidate.pop(pk_field, None)
        candidate[body.field] = _coerce_quick_edit_value(model, body.field, body.value)

        if body.resolution == "merge":
            if not body.target_id:
                raise HTTPException(400, "target_id required for merge")
            target = db.get(model, body.target_id)
            if not target:
                raise HTTPException(404, "Target record not found")
            setattr(exp, fk_field, body.target_id)
            db.commit()
            return {"status": "applied", "id": body.target_id, "data": candidate}

        if body.resolution != "new":
            matches = []
            for r in db.query(model).all():
                r_data = {c.name: getattr(r, c.name) for c in r.__table__.columns}
                r_id = r_data.pop(pk_field)
                if r_id == current_id:
                    continue
                if r_data == candidate:
                    matches.append({"id": r_id, "data": r_data})
            if matches:
                return {"status": "needs_confirmation", "matches": matches, "candidate": candidate}

        new_id = str(uuid.uuid4())
        new_obj = model(**{pk_field: new_id, **candidate})
        db.add(new_obj)
        setattr(exp, fk_field, new_id)
        db.commit()
        return {"status": "applied", "id": new_id, "data": candidate}
    finally:
        db.close()


# ── Merge project into main DB ────────────────────────────────────────────────

@router.get("/{project_id}/merge/preview")
def merge_preview(project_id: str):
    """Return a diff of experiment rows that already exist in main DB but differ."""
    import sqlite3 as _sqlite3

    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    db_path = _db_path(project_id)
    if not os.path.exists(db_path):
        raise HTTPException(404, "Project DB file not found")

    from backend.database import SessionLocal

    main_db: Session = SessionLocal()
    try:
        src_conn = _sqlite3.connect(db_path)
        src_conn.row_factory = _sqlite3.Row
        src_cur = src_conn.cursor()

        src_cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='experiment'")
        if not src_cur.fetchone():
            return {"conflicts": [], "new_count": 0}

        src_cur.execute("SELECT * FROM experiment")
        src_rows = [dict(r) for r in src_cur.fetchall()]
        src_conn.close()

        col_names = {c.name for c in Experiment.__table__.columns}
        conflicts = []
        new_count = 0

        for row in src_rows:
            exp_id = row.get("experiment_id")
            if not exp_id:
                continue
            existing = main_db.get(Experiment, exp_id)
            if existing is None:
                new_count += 1
                continue
            # Compare columns
            main_row = {c: getattr(existing, c) for c in col_names}
            src_filtered = {k: v for k, v in row.items() if k in col_names}
            diffs = {}
            for col in col_names:
                main_val = main_row.get(col)
                src_val = src_filtered.get(col)
                if str(main_val) != str(src_val):
                    diffs[col] = {"main": main_val, "project": src_val}
            if diffs:
                conflicts.append({
                    "experiment_id": exp_id,
                    "diffs": diffs,
                })

        return {"conflicts": conflicts, "new_count": new_count}
    finally:
        main_db.close()


@router.post("/{project_id}/merge")
def merge_project(project_id: str, body: dict = Body(default={})):
    """Merge all records from the project DB into the main DB.
    If body contains overwrite_ids=[...], those experiment IDs will be updated (not skipped).
    """
    import sqlite3 as _sqlite3

    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    db_path = _db_path(project_id)
    if not os.path.exists(db_path):
        raise HTTPException(404, "Project DB file not found")

    overwrite_ids: set[str] = set(body.get("overwrite_ids", []))
    proj_name = manifest[project_id].get("name", project_id)

    from backend.database import SessionLocal

    main_db: Session = SessionLocal()
    results: dict = {}
    try:
        # ── Ensure Project record exists in main DB ────────────────────────
        proj_rec = main_db.get(Project, project_id)
        if proj_rec is None:
            proj_rec = Project(project_id=project_id, project_name=proj_name)
            main_db.add(proj_rec)
            main_db.commit()

        src_conn = _sqlite3.connect(db_path)
        src_conn.row_factory = _sqlite3.Row
        src_cur = src_conn.cursor()

        for table_name, model, pk_field in MODEL_ORDER:
            src_cur.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
                (model.__tablename__,),
            )
            if not src_cur.fetchone():
                results[table_name] = {"inserted": 0, "skipped": 0, "updated": 0, "note": "not in source"}
                continue

            src_cur.execute(f"SELECT * FROM {model.__tablename__}")
            src_rows = [dict(r) for r in src_cur.fetchall()]
            inserted = skipped = updated = 0
            col_names = {c.name for c in model.__table__.columns}
            # Build composite PK tuple if the model has multiple PK columns
            pk_cols = [c.name for c in model.__table__.columns if c.primary_key]
            for row in src_rows:
                pk_val = row.get(pk_field)
                if not pk_val:
                    existing = None
                elif len(pk_cols) > 1:
                    pk_tuple = tuple(row.get(c) for c in pk_cols)
                    existing = main_db.get(model, pk_tuple)
                else:
                    existing = main_db.get(model, str(pk_val))
                if existing:
                    filtered = {k: v for k, v in row.items() if k in col_names}
                    if model is Experiment:
                        # Experiments are overwritten only if explicitly requested
                        if str(pk_val) in overwrite_ids:
                            filtered["project_id"] = project_id
                            for k, v in filtered.items():
                                setattr(existing, k, v)
                            updated += 1
                        else:
                            skipped += 1
                    elif model.__tablename__ == "column_def":
                        skipped += 1
                    else:
                        changed = False
                        for k, v in filtered.items():
                            if getattr(existing, k) != v:
                                setattr(existing, k, v)
                                changed = True
                        if changed:
                            updated += 1
                        else:
                            skipped += 1
                    continue
                filtered = {k: v for k, v in row.items() if k in col_names}
                if model is Experiment:
                    filtered["project_id"] = project_id
                try:
                    main_db.add(model(**filtered))
                    inserted += 1
                except Exception:
                    skipped += 1
            try:
                main_db.commit()
            except Exception:
                main_db.rollback()
                skipped += inserted + updated
                inserted = updated = 0
            results[table_name] = {"inserted": inserted, "skipped": skipped, "updated": updated}

        src_conn.close()
    finally:
        main_db.close()

    return {"message": "Merge complete", "details": results}


# ── Deep fetch: full nested tree for one experiment ───────────────────────────

@router.get("/{project_id}/experiments/{experiment_id}/deep")
def get_experiment_deep(project_id: str, experiment_id: str):
    """Return the full nested object tree for an experiment from the project DB only."""
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")

    # Get the experiment row from the project DB
    proj_db = _project_session(project_id)
    try:
        exp = proj_db.get(Experiment, experiment_id)
        if not exp:
            raise HTTPException(404, "Experiment not found")
        exp_row = _row(exp)
    finally:
        proj_db.close()

    from backend.models import (
        GalvanoSystem, Ftheta, Optics, LaserDevice, LaserBeam, Doe,
        WeldingCondition, TrajectorySet, MainTrajectory, LineParameter,
        SubTrajectory, WobblingParameter,
        ExperimentMaterial, MaterialState, Material,
        ShieldingCondition, Result, Observation, File, Project,
    )

    # Open project DB again for record lookups
    proj_db2 = _project_session(project_id)
    try:
        def fetch(model, pk_val):
            if not pk_val:
                return None
            obj = proj_db2.get(model, pk_val)
            return {c.name: getattr(obj, c.name) for c in obj.__table__.columns} if obj else None

        def fetch_laser_beams(lb_id):
            if not lb_id:
                return []
            rows = proj_db2.query(LaserBeam).filter(LaserBeam.laser_beam_id == lb_id).all()
            return [{c.name: getattr(r, c.name) for c in r.__table__.columns} for r in rows]

        def fetch_optics_group(optics_group_id):
            if not optics_group_id:
                return []
            rows = proj_db2.query(Optics).filter(Optics.optics_id == optics_group_id).all()
            result = []
            for o in rows:
                od = {c.name: getattr(o, c.name) for c in o.__table__.columns}
                ld = fetch(LaserDevice, o.laser_device_id)
                if ld:
                    ld["laser_beams"] = fetch_laser_beams(ld.get("laser_beam_id"))
                od["laser_device"] = ld
                od["doe"] = fetch(Doe, o.doe_id)
                result.append(od)
            return result

        # galvano_system branch
        gs = fetch(GalvanoSystem, exp_row.get("galvano_system_id"))
        if gs:
            gs["ftheta"] = fetch(Ftheta, gs.get("ftheta_id"))
            gs["optics_rows"] = fetch_optics_group(gs.get("optics_id"))

        # welding_condition branch
        wc = fetch(WeldingCondition, exp_row.get("welding_condition_id"))
        if wc:
            ts = fetch(TrajectorySet, wc.get("trajectory_set_id"))
            if ts:
                mt = fetch(MainTrajectory, ts.get("main_trajectory_id"))
                if mt:
                    mt["line_parameter"] = fetch(LineParameter, mt.get("main_trajectory_parameter_id"))
                ts["main_trajectory"] = mt
                st = fetch(SubTrajectory, ts.get("sub_trajectory_id"))
                if st:
                    st["wobbling_parameter"] = fetch(WobblingParameter, st.get("sub_trajectory_parameter_id"))
                ts["sub_trajectory"] = st
            wc["trajectory_set"] = ts

        # experiment_material branch — composite PK (id, role), may have multiple rows
        em_id = exp_row.get("experiment_material_id")
        em_list = []
        if em_id:
            rows_proj = proj_db2.query(ExperimentMaterial).filter(
                ExperimentMaterial.experiment_material_id == em_id
            ).all()
            for em_row in rows_proj:
                em_data = {c.name: getattr(em_row, c.name) for c in em_row.__table__.columns}
                ms = fetch(MaterialState, em_data.get("material_state_id"))
                if ms:
                    ms["material"] = fetch(Material, ms.get("material_id"))
                em_data["material_state"] = ms
                em_list.append(em_data)

        # project branch
        proj_id = exp_row.get("project_id") or project_id
        project_obj = fetch(Project, proj_id)
        if not project_obj:
            # Fallback: build from manifest
            m = _load_manifest()
            proj_name = m.get(proj_id, {}).get("name")
            project_obj = {"project_id": proj_id, "project_name": proj_name} if proj_name else None

        return {
            "experiment": exp_row,
            "galvano_system": gs,
            "welding_condition": wc,
            "experiment_material": em_list,
            "shielding_condition": fetch(ShieldingCondition, exp_row.get("shielding_condition_id")),
            "result": fetch(Result, exp_row.get("result_id")),
            "observation": fetch(Observation, exp_row.get("observation_id")),
            "file": fetch(File, exp_row.get("file_id")),
            "project": project_obj,
        }
    finally:
        proj_db2.close()


@router.post("/{project_id}/records/{table_name}")
def create_project_record(
    project_id: str,
    table_name: str,
    body: dict = Body(...),
):
    """Create a record of any table type in the project DB and return it with a new UUID."""
    table_map = {name: (model, pk) for name, model, pk in MODEL_ORDER}
    entry = table_map.get(table_name)
    if not entry:
        raise HTTPException(404, f"Table '{table_name}' not found")
    model, pk_field = entry

    db = _project_session(project_id)
    try:
        body.pop(pk_field, None)
        new_id = str(uuid.uuid4())
        # Use only actual column names — exclude relationship attributes (which
        # share the same name as nested dicts from the /deep endpoint).
        col_names = {c.name for c in model.__table__.columns}
        filtered = {k: v for k, v in body.items() if k in col_names}
        instance = model(**{pk_field: new_id, **filtered})
        db.add(instance)
        db.commit()
        db.refresh(instance)
        return {c.name: getattr(instance, c.name) for c in instance.__table__.columns}
    finally:
        db.close()


# ── Project-scoped "Masters" CRUD ────────────────────────────────────────────
# Lets the New Project page offer a MasterPage-style tab for editing master
# records (galvano systems, materials, results, ...) that live inside a
# project's own draft DB, instead of the shared main DB. Reuses the same
# per-table CRUD helpers as backend/routers/masters.py, just bound to the
# project's SQLAlchemy session rather than the main DB session.

# Resources with a composite primary key get dedicated list/create/update/delete
# functions in masters.py (encoded as "<id>~<role>" in "_id"); everything else
# goes through the generic single-PK helpers.
_COMPOSITE_MASTER_HANDLERS = {
    "laser-beams": {
        "list": _masters.list_laser_beams,
        "create": _masters.create_laser_beam,
        "update": _masters.update_laser_beam,
        "delete": _masters.delete_laser_beam,
    },
    "optics": {
        "list": _masters.list_optics,
        "create": _masters.create_optics,
        "update": _masters.update_optics,
        "delete": _masters.delete_optics,
    },
    "experiment-materials": {
        "list": _masters.list_experiment_materials,
        "create": _masters.create_experiment_material,
        "update": _masters.update_experiment_material,
        "delete": _masters.delete_experiment_material,
    },
}


def _master_resource(resource: str):
    model_info = _masters._resource_models().get(resource)
    if not model_info:
        raise HTTPException(404, f"Unknown master resource '{resource}'")
    model, _ = model_info
    pk = next(c.name for c in model.__table__.primary_key.columns)
    return model, pk


def _filter_unreferenced(resource: str, rows: list[dict], db) -> list[dict]:
    """Keep only rows not referenced by anything else in this project's DB.

    The project Masters tab is meant for drafting new master records before
    they're wired into an experiment — once a row is actually referenced
    (directly or transitively) by something else, e.g. an experiment's chain,
    it's hidden here so it can't be edited out from under that experiment.
    The "project" record itself is excluded from this check since it's always
    referenced by the project's own experiments.
    """
    if resource == "projects":
        return rows
    try:
        _model, _group_col, target_col, unused_ids = _masters._unused_ids(resource, db)
    except HTTPException:
        return rows
    unused_set = set(unused_ids)
    return [r for r in rows if r.get(target_col) in unused_set]


def _sweep_unused_project_masters(db) -> dict[str, int]:
    """Delete rows, across every master table, not referenced by any experiment — in multiple
    passes, since removing one orphan (e.g. a WeldingCondition) can newly orphan its own parent
    chain (e.g. the TrajectorySet it pointed to), which only becomes detectable on the next pass.
    Caller decides whether to commit or roll back the resulting transaction.
    """
    resources = [r for r in _masters._resource_models() if r not in ("experiments", "projects")]
    deleted: dict[str, int] = {}
    for _pass in range(5):
        pass_deleted = 0
        for resource in resources:
            try:
                model, group_col, _target_col, ids = _masters._unused_ids(resource, db)
            except HTTPException:
                continue
            if not ids:
                continue
            identity = _masters._identity_col(model, group_col)
            db.query(model).filter(identity.in_(ids)).delete(synchronize_session=False)
            db.flush()
            deleted[resource] = deleted.get(resource, 0) + len(ids)
            pass_deleted += len(ids)
        if pass_deleted == 0:
            break
    return deleted


@router.get("/{project_id}/masters/unused/preview")
def preview_unused_project_masters(project_id: str):
    """Count rows, across every master table in this project's draft DB, not referenced by
    any experiment (directly or transitively) — used by the "unused ID一斉削除" confirmation.
    Runs the same multi-pass sweep as the actual delete, but rolls back instead of committing,
    so the reported count matches what delete will actually remove."""
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    db = _project_session(project_id)
    try:
        deleted = _sweep_unused_project_masters(db)
        db.rollback()
        return {"counts": deleted, "total": sum(deleted.values())}
    finally:
        db.close()


@router.delete("/{project_id}/masters/unused")
def delete_unused_project_masters(project_id: str):
    """Delete every row, across every master table in this project's draft DB, not referenced
    by any experiment. Runs multiple sweep passes: deleting an orphan row (e.g. a MainTrajectory)
    can newly orphan ITS OWN parent/child rows (e.g. the LineParameter it pointed to), so a single
    pass over each table isn't enough to clear a multi-level orphaned chain."""
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    db = _project_session(project_id)
    try:
        deleted = _sweep_unused_project_masters(db)
        db.commit()
        return {"deleted": deleted, "total": sum(deleted.values())}
    finally:
        db.close()


@router.get("/{project_id}/masters/dyn-params/{slug}")
def list_project_dyn_param(project_id: str, slug: str):
    """Dynamic trajectory-parameter tables use a dedicated /dyn-params/{slug}
    path (matching masters.py) since their resource key contains a slash and
    can't be matched by the generic single-segment /{resource} route below."""
    db = _project_session(project_id)
    try:
        model, _pk = _masters._resolve_dyn_param(slug)
        rows = _masters._list_all(model, db)
        return _filter_unreferenced(f"dyn-params/{slug}", rows, db)
    finally:
        db.close()


@router.post("/{project_id}/masters/dyn-params/{slug}", status_code=201)
def create_project_dyn_param(project_id: str, slug: str, body: dict = Body(...)):
    db = _project_session(project_id)
    try:
        model, pk = _masters._resolve_dyn_param(slug)
        return _masters._create_one(model, pk, body, db)
    finally:
        db.close()


@router.put("/{project_id}/masters/dyn-params/{slug}/{item_id}")
def update_project_dyn_param(project_id: str, slug: str, item_id: str, body: dict = Body(...)):
    db = _project_session(project_id)
    try:
        model, pk = _masters._resolve_dyn_param(slug)
        return _masters._update_one(model, pk, item_id, body, db)
    finally:
        db.close()


@router.delete("/{project_id}/masters/dyn-params/{slug}/{item_id}", status_code=204)
def delete_project_dyn_param(project_id: str, slug: str, item_id: str):
    db = _project_session(project_id)
    try:
        model, pk = _masters._resolve_dyn_param(slug)
        _masters._delete_one(model, pk, item_id, db)
    finally:
        db.close()


@router.get("/{project_id}/masters/{resource}")
def list_project_master(project_id: str, resource: str):
    db = _project_session(project_id)
    try:
        handler = _COMPOSITE_MASTER_HANDLERS.get(resource)
        if handler:
            rows = handler["list"](db)
        else:
            model, _pk = _master_resource(resource)
            rows = _masters._list_all(model, db)
        return _filter_unreferenced(resource, rows, db)
    finally:
        db.close()


@router.post("/{project_id}/masters/{resource}", status_code=201)
def create_project_master(project_id: str, resource: str, body: dict = Body(...)):
    db = _project_session(project_id)
    try:
        handler = _COMPOSITE_MASTER_HANDLERS.get(resource)
        if handler:
            return handler["create"](body, db)
        model, pk = _master_resource(resource)
        return _masters._create_one(model, pk, body, db)
    finally:
        db.close()


@router.put("/{project_id}/masters/{resource}/{item_id}")
def update_project_master(project_id: str, resource: str, item_id: str, body: dict = Body(...)):
    db = _project_session(project_id)
    try:
        handler = _COMPOSITE_MASTER_HANDLERS.get(resource)
        if handler:
            return handler["update"](item_id, body, db)
        model, pk = _master_resource(resource)
        return _masters._update_one(model, pk, item_id, body, db)
    finally:
        db.close()


@router.delete("/{project_id}/masters/{resource}/{item_id}", status_code=204)
def delete_project_master(project_id: str, resource: str, item_id: str):
    db = _project_session(project_id)
    try:
        handler = _COMPOSITE_MASTER_HANDLERS.get(resource)
        if handler:
            handler["delete"](item_id, db)
            return
        model, pk = _master_resource(resource)
        _masters._delete_one(model, pk, item_id, db)
    finally:
        db.close()


@router.get("/{project_id}/export/db")
def export_project_db(project_id: str):
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    db_path = _db_path(project_id)
    if not os.path.exists(db_path):
        raise HTTPException(404, "Project DB file not found")
    name = manifest[project_id].get("name", project_id)
    return FileResponse(
        path=db_path,
        media_type="application/octet-stream",
        filename=f"{name}.db",
    )


def _strip_data_prefix(path: str) -> str:
    """Mirror the frontend's convention (AnalysisTab.tsx): csv_path columns are stored as
    "data/<filename>" relative to the repo root; strip that prefix to get the bare filename
    that lives directly under the top-level data/ folder."""
    if path.lower().startswith("data/") or path.lower().startswith("data\\"):
        return path[5:].lstrip("/\\")
    return path


def _collect_project_data_files(project_id: str) -> set[str]:
    """Scan every experiment in a project for linked data-file paths (Trajectory Set's
    trajectory_csv_path and Result's oct_surface/oct_depth/oct_result csv paths)."""
    from backend.models import WeldingCondition, TrajectorySet

    db = _project_session(project_id)
    try:
        raw_paths: set[str] = set()
        for exp in db.query(Experiment).all():
            if exp.welding_condition_id:
                wc = db.get(WeldingCondition, exp.welding_condition_id)
                if wc and wc.trajectory_set_id:
                    ts = db.get(TrajectorySet, wc.trajectory_set_id)
                    if ts and ts.trajectory_csv_path:
                        raw_paths.add(ts.trajectory_csv_path)
            if exp.result_id:
                res = db.get(Result, exp.result_id)
                if res:
                    for p in (res.oct_surface_csv_path, res.oct_depth_csv_path, res.oct_result_csv_path):
                        if p:
                            raw_paths.add(p)
        return raw_paths
    finally:
        db.close()


@router.get("/{project_id}/export/bundle")
def export_project_bundle(project_id: str):
    """Zip the project's DB file together with every data file (Trajectory/OCT CSV & log paths)
    referenced by its experiments, so the whole project can be handed off as one self-contained folder."""
    from backend.routers.io import _DATA_DIR

    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    db_path = _db_path(project_id)
    if not os.path.exists(db_path):
        raise HTTPException(404, "Project DB file not found")
    name = manifest[project_id].get("name", project_id)
    safe = _safe_name(name) or project_id

    raw_paths = _collect_project_data_files(project_id)
    found: list[tuple[str, str]] = []  # (arcname, abs_path)
    missing = 0
    for raw in sorted(raw_paths):
        rel = _strip_data_prefix(raw)
        abs_path = os.path.normpath(os.path.join(_DATA_DIR, rel))
        # Security: prevent path traversal outside the data/ directory (same guard as /api/io/log-file).
        if not abs_path.startswith(_DATA_DIR) or not os.path.isfile(abs_path):
            missing += 1
            continue
        found.append((f"data/{rel}", abs_path))

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(db_path, arcname=f"{safe}.db")
        for arcname, abs_path in found:
            zf.write(abs_path, arcname=arcname)
    buf.seek(0)

    # Content-Disposition header values must be latin-1; non-ASCII project names (e.g. Japanese)
    # need the RFC 5987 filename* form, with an ASCII-only fallback filename for older clients.
    from urllib.parse import quote
    zip_filename = f"project_{safe}_bundle.zip"
    ascii_safe = safe.encode("ascii", "ignore").decode("ascii").strip("_")
    ascii_fallback = f"project_{ascii_safe}_bundle.zip" if ascii_safe else f"project_{project_id}_bundle.zip"
    headers = {
        "Content-Disposition": f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{quote(zip_filename)}",
        "X-Data-Files-Included": str(len(found)),
        "X-Data-Files-Missing": str(missing),
    }
    return StreamingResponse(buf, media_type="application/zip", headers=headers)



# ── Markdown report ───────────────────────────────────────────────────────────

def _v(val) -> str:
    """Format a value for Markdown table cell."""
    if val is None:
        return ""
    return str(val)


def _is_blank_report_value(val) -> bool:
    """Return true for values that should not create an empty report column."""
    return val is None or (isinstance(val, str) and not val.strip())


def _md_table(rows: list[dict], skip_keys: set[str] | None = None) -> str:
    """Render a list of dicts as a Markdown key-value table."""
    if not rows:
        return ""
    skip = skip_keys or set()
    lines = ["| Key | Value |", "|---|---|"]
    for k, v in rows[0].items():
        if k in skip:
            continue
        lines.append(f"| {k} | {_v(v)} |")
    return "\n".join(lines)


def _md_section(title: str, data: dict | None, skip_keys: set[str] | None = None, level: int = 3) -> str:
    hdr = "#" * level
    if not data:
        return f"{hdr} {title}\n\n*(no data)*\n"
    skip = skip_keys or set()
    lines = [f"{hdr} {title}", "", "| Key | Value |", "|---|---|"]
    for k, v in data.items():
        if k in skip or isinstance(v, (dict, list)):
            continue
        lines.append(f"| `{k}` | {_v(v)} |")
    return "\n".join(lines) + "\n"


_REPORT_SECTIONS = [
    "Welding Condition",
    "Trajectory",
    "Galvano System",
    "Ftheta",
    "Optics",
    "Experiment Material",
    "Shielding Condition",
    "Result",
    "Observation",
]


def _normalize_report_field_key(key: str) -> str:
    """Normalize role-specific report keys for settings selection."""
    if not key:
        return key
    s = str(key)
    s = re.sub(r"^Optics\[[^\]]+\]", "Optics", s)
    s = re.sub(r"^Optics\s+role\d+", "Optics", s)
    s = re.sub(r"^Role\[[^\]]+\]", "Role", s)
    s = re.sub(r"^Role\d+", "Role", s)
    return s


def _is_hidden_report_field(raw_key: str, hidden_set: set[str]) -> bool:
    # Backward compatible: accept both legacy raw keys and normalized keys.
    return raw_key in hidden_set or _normalize_report_field_key(raw_key) in hidden_set


def _collect_report_sections(project_id: str):
    """Return (exp_rows, all_sections) for use by /report/fields and /report/md."""
    from backend.models import (
        GalvanoSystem, Ftheta, Optics, LaserDevice, LaserBeam, Doe,
        WeldingCondition, TrajectorySet, MainTrajectory, LineParameter,
        SubTrajectory, WobblingParameter,
        ExperimentMaterial, MaterialState, Material,
        ShieldingCondition, Result, Observation,
    )

    proj_db = _project_session(project_id)
    try:
        experiments = proj_db.query(Experiment).all()
        exp_rows = [_row(e) for e in experiments]
    finally:
        proj_db.close()

    proj_db2 = _project_session(project_id)
    try:
        def fetch(model, pk_val):
            if not pk_val:
                return None
            pk_cols = list(model.__table__.primary_key.columns)
            if len(pk_cols) == 1:
                obj = proj_db2.get(model, pk_val)
            else:
                # Composite PK: filter by first PK column
                id_col = getattr(model, pk_cols[0].name)
                obj = proj_db2.query(model).filter(id_col == pk_val).first()
            return {c.name: getattr(obj, c.name) for c in obj.__table__.columns} if obj else None

        def fetch_laser_beams(lb_id):
            if not lb_id:
                return []
            rows = proj_db2.query(LaserBeam).filter(LaserBeam.laser_beam_id == lb_id).all()
            return [{c.name: getattr(r, c.name) for c in r.__table__.columns} for r in rows]

        def fetch_optics_rows(optics_id):
            if not optics_id:
                return []
            rows = proj_db2.query(Optics).filter(Optics.optics_id == optics_id).all()
            result = []
            for o in rows:
                od = {c.name: getattr(o, c.name) for c in o.__table__.columns}
                ld = fetch(LaserDevice, o.laser_device_id)
                if ld:
                    ld["laser_beams"] = fetch_laser_beams(ld.get("laser_beam_id"))
                od["laser_device"] = ld
                od["doe"] = fetch(Doe, o.doe_id)
                result.append(od)
            return result

        def _flat(prefix: str, d) -> dict:
            if not d:
                return {}
            out = {}
            for k, v in d.items():
                if k.endswith("_id") or isinstance(v, (dict, list)):
                    continue
                label = f"{prefix} / {k}" if prefix else k
                out[label] = v
            return out

        all_sections: dict = {s: [] for s in _REPORT_SECTIONS}

        for exp in exp_rows:
            # Welding Condition
            wc = fetch(WeldingCondition, exp.get("welding_condition_id"))
            all_sections["Welding Condition"].append(_flat("", wc))

            # Trajectory
            traj: dict = {}
            if wc:
                ts = fetch(TrajectorySet, wc.get("trajectory_set_id"))
                traj.update(_flat("Trajectory Set", ts))
                if ts:
                    mt = fetch(MainTrajectory, ts.get("main_trajectory_id"))
                    traj.update(_flat("Main Trajectory", mt))
                    if mt:
                        lp = fetch(LineParameter, mt.get("main_trajectory_parameter_id"))
                        traj.update(_flat("Line Parameter", lp))
                    st = fetch(SubTrajectory, ts.get("sub_trajectory_id"))
                    traj.update(_flat("Sub Trajectory", st))
                    if st:
                        wp = fetch(WobblingParameter, st.get("sub_trajectory_parameter_id"))
                        traj.update(_flat("Wobbling", wp))
            all_sections["Trajectory"].append(traj)

            # Galvano System
            gs = fetch(GalvanoSystem, exp.get("galvano_system_id"))
            all_sections["Galvano System"].append(_flat("", gs))

            # Ftheta
            ftheta: dict = {}
            if gs:
                ft = fetch(Ftheta, gs.get("ftheta_id"))
                ftheta.update(_flat("", ft))
            all_sections["Ftheta"].append(ftheta)

            # Optics
            optics: dict = {}
            if gs:
                optics_list = fetch_optics_rows(gs.get("optics_id"))
                multi = len(optics_list) > 1
                for oi, orow in enumerate(optics_list, 1):
                    role_name = (orow.get("optics_role") or "").strip()
                    if role_name:
                        pfx = f"Optics[{role_name}]"
                    else:
                        pfx = f"Optics role{oi}" if multi else "Optics"
                    scalar_orow = {k: v for k, v in orow.items() if k not in ("laser_device", "doe", "optics_role")}
                    optics.update(_flat(pfx, scalar_orow))
                    ld = orow.get("laser_device")
                    ld_pfx = f"{pfx} / Laser Device"
                    optics.update(_flat(ld_pfx, ld))
                    if ld:
                        beams = ld.get("laser_beams") or []
                        multi_b = len(beams) > 1
                        for bi, lb in enumerate(beams, 1):
                            b_pfx = f"{ld_pfx} / Beam {bi}" if multi_b else f"{ld_pfx} / Beam"
                            optics.update(_flat(b_pfx, lb))
                    optics.update(_flat(f"{pfx} / DOE", orow.get("doe")))
            all_sections["Optics"].append(optics)

            # Experiment Material
            mat_data: dict = {}
            em_id = exp.get("experiment_material_id")
            em_rows = []
            if em_id:
                em_rows = proj_db2.query(ExperimentMaterial).filter(
                    ExperimentMaterial.experiment_material_id == em_id
                ).all()

            for ei, em_row in enumerate(em_rows, 1):
                em_obj = {c.name: getattr(em_row, c.name) for c in em_row.__table__.columns}
                role_name = (em_obj.get("material_role") or "").strip()
                rpfx = f"Role[{role_name}]" if role_name else f"Role{ei}"
                scalar_em = {k: v for k, v in em_obj.items() if k not in ("material_state_id", "material_role")}
                mat_data.update(_flat(rpfx, scalar_em))

                ms = fetch(MaterialState, em_obj.get("material_state_id"))
                mat_data.update(_flat(f"{rpfx} / Material State", ms))
                if ms:
                    mat = fetch(Material, ms.get("material_id"))
                    mat_data.update(_flat(f"{rpfx} / Material", mat))
            all_sections["Experiment Material"].append(mat_data)

            # Shielding Condition
            sc = fetch(ShieldingCondition, exp.get("shielding_condition_id"))
            all_sections["Shielding Condition"].append(_flat("", sc))

            # Result
            result = fetch(Result, exp.get("result_id"))
            all_sections["Result"].append(_flat("", result))

            # Observation
            obs = fetch(Observation, exp.get("observation_id"))
            all_sections["Observation"].append(_flat("", obs))

        return exp_rows, all_sections
    finally:
        proj_db2.close()


@router.get("/{project_id}/report/fields")
def get_report_fields(project_id: str):
    """Return ordered field keys per section for this project (used to build the settings UI)."""
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    _, all_sections = _collect_report_sections(project_id)
    result = []
    for sec in _REPORT_SECTIONS:
        sec_data = all_sections[sec]
        if all(not d for d in sec_data):
            continue
        seen: list = []
        seen_set: set = set()
        for d in sec_data:
            for k in d:
                nk = _normalize_report_field_key(k)
                if nk not in seen_set:
                    seen.append(nk)
                    seen_set.add(nk)
        result.append({"section": sec, "fields": seen})
    return result


@router.get("/{project_id}/report/table-columns")
def get_report_table_columns(project_id: str):
    """Like /report/fields, but keeps raw per-role keys (e.g. 'Role[lower] / ...') distinct instead of
    collapsing them to a single generic 'Role' entry — needed so the quick-edit table's columns can look
    up actual values from /report/table-rows (which also uses raw, un-normalized keys).

    Each field also carries `normalized`, the generic key used by ReportConfig.experiment_fields/
    optical_fields selection, so the frontend can filter columns against the user's Report Settings pick.
    """
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    _, all_sections = _collect_report_sections(project_id)
    result = []
    for sec in _REPORT_SECTIONS:
        sec_data = all_sections[sec]
        if all(not d for d in sec_data):
            continue
        seen: list = []
        seen_set: set = set()
        for d in sec_data:
            for k in d:
                if k not in seen_set:
                    seen.append({"key": k, "normalized": _normalize_report_field_key(k)})
                    seen_set.add(k)
        result.append({"section": sec, "fields": seen})
    return result


@router.get("/{project_id}/report/config")
def get_report_config(project_id: str):
    """Return current report display config for a project."""
    from backend.settings_database import SessionLocal as SettingsSession, ReportConfig as RC
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    db = SettingsSession()
    try:
        rc = db.get(RC, project_id)
        hidden = json.loads(rc.hidden_fields) if rc and rc.hidden_fields else []
        layout_mode = rc.layout_mode if rc and rc.layout_mode else "sectioned"
        chart_columns = int(rc.chart_columns) if rc and rc.chart_columns else 2
        chart_width = int(rc.chart_width) if rc and rc.chart_width else 640
        chart_grouping = rc.chart_grouping if rc and rc.chart_grouping else "same_experiment_only"
        if chart_grouping == "fill_grid":
            chart_grouping = "chart_priority"
        optical_fields = json.loads(rc.optical_fields) if rc and rc.optical_fields is not None else None
        experiment_fields = json.loads(rc.experiment_fields) if rc and rc.experiment_fields is not None else None
        ai_discussion_enabled = bool(rc.ai_discussion_enabled) if rc else False
        return {
            "hidden_fields": hidden,
            "layout_mode": layout_mode,
            "chart_columns": chart_columns,
            "chart_width": chart_width,
            "chart_grouping": chart_grouping,
            "optical_fields": optical_fields,
            "experiment_fields": experiment_fields,
            "ai_discussion_enabled": ai_discussion_enabled,
        }
    finally:
        db.close()


@router.put("/{project_id}/report/config")
def put_report_config(project_id: str, body: dict = Body(...)):
    """Save report display config for a project."""
    from backend.settings_database import SessionLocal as SettingsSession, ReportConfig as RC
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    hidden = body.get("hidden_fields", [])
    layout_mode = body.get("layout_mode") or "sectioned"
    if layout_mode not in {"sectioned", "combined_by_experiment"}:
        raise HTTPException(400, "Invalid layout_mode")
    try:
        chart_columns = int(body.get("chart_columns", 2))
        chart_width = int(body.get("chart_width", 640))
    except Exception:
        raise HTTPException(400, "Invalid chart layout values")
    if chart_columns < 1 or chart_columns > 6:
        raise HTTPException(400, "chart_columns must be between 1 and 6")
    if chart_width < 120 or chart_width > 3000:
        raise HTTPException(400, "chart_width must be between 120 and 3000")
    chart_grouping = body.get("chart_grouping", "same_experiment_only")
    if chart_grouping == "fill_grid":
        chart_grouping = "chart_priority"
    if chart_grouping not in {"same_experiment_only", "same_experiment", "chart_priority"}:
        raise HTTPException(400, "Invalid chart_grouping")
    optical_fields = body.get("optical_fields")
    experiment_fields = body.get("experiment_fields")
    if optical_fields is not None and not isinstance(optical_fields, list):
        raise HTTPException(400, "optical_fields must be a list")
    if experiment_fields is not None and not isinstance(experiment_fields, list):
        raise HTTPException(400, "experiment_fields must be a list")
    ai_discussion_enabled = bool(body.get("ai_discussion_enabled", False))
    db = SettingsSession()
    try:
        rc = db.get(RC, project_id)
        if rc is None:
            rc = RC(project_id=project_id)
            db.add(rc)
        rc.hidden_fields = json.dumps(hidden, ensure_ascii=False)
        rc.layout_mode = layout_mode
        rc.chart_columns = chart_columns
        rc.chart_width = chart_width
        rc.chart_grouping = chart_grouping
        rc.optical_fields = json.dumps(optical_fields, ensure_ascii=False) if optical_fields is not None else None
        rc.experiment_fields = json.dumps(experiment_fields, ensure_ascii=False) if experiment_fields is not None else None
        rc.ai_discussion_enabled = 1 if ai_discussion_enabled else 0
        db.commit()
        return {
            "hidden_fields": hidden,
            "layout_mode": layout_mode,
            "chart_columns": chart_columns,
            "chart_width": chart_width,
            "chart_grouping": chart_grouping,
            "optical_fields": optical_fields,
            "experiment_fields": experiment_fields,
            "ai_discussion_enabled": ai_discussion_enabled,
        }
    finally:
        db.close()


@router.get("/{project_id}/report/md")
def export_project_report_md(project_id: str):
    """Generate a wide-table Markdown report comparing all experiments in the project."""
    from io import BytesIO
    from urllib.parse import quote
    from fastapi.responses import StreamingResponse
    from backend.settings_database import SessionLocal as SettingsSession, ReportConfig as RC

    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")
    proj_name = manifest[project_id].get("name", project_id)

    # Load report config
    s_db = SettingsSession()
    try:
        rc = s_db.get(RC, project_id)
        hidden_set: set = set(json.loads(rc.hidden_fields) if rc and rc.hidden_fields else [])
        layout_mode = rc.layout_mode if rc and rc.layout_mode else "sectioned"
        optical_fields = json.loads(rc.optical_fields) if rc and rc.optical_fields is not None else None
        experiment_fields = json.loads(rc.experiment_fields) if rc and rc.experiment_fields is not None else None
    finally:
        s_db.close()

    exp_rows, all_sections = _collect_report_sections(project_id)
    n = len(exp_rows)
    exp_labels = [exp.get("experiment_id", f"No.{i}") for i, exp in enumerate(exp_rows, 1)]

    def _table_metrics(col_count: int) -> tuple[str, str]:
        # PDF用: 列数が増えるほどフォントと余白を小さくして横幅内に収める
        if col_count >= 18:
            return "8px", "2px 4px"
        if col_count >= 12:
            return "9px", "2px 5px"
        if col_count >= 8:
            return "10px", "3px 6px"
        return "11px", "4px 8px"

    def _html_table(headers: list[str], rows: list[list[str]], vertical_headers: bool = False) -> str:
        if not headers:
            return ""
        fz, pad = _table_metrics(len(headers))
        header_style = (
            f"border:1px solid #999;padding:{pad};text-align:left;white-space:normal;"
            "word-break:break-word;"
            + ("writing-mode:vertical-rl;text-orientation:mixed;height:150px;vertical-align:bottom;" if vertical_headers else "")
        )
        head = "".join(
            f'<th style="{header_style}">{html.escape(str(h))}</th>'
            for h in headers
        )
        body_rows = []
        for row in rows:
            cols = "".join(
                f'<td style="border:1px solid #b5b5b5;padding:{pad};vertical-align:top;white-space:normal;word-break:break-word;">{html.escape(str(c))}</td>'
                for c in row
            )
            body_rows.append(f"<tr>{cols}</tr>")
        return (
            f'<div style="max-width:100%;overflow-x:hidden;">'
            f'<table style="width:100%;table-layout:fixed;border-collapse:collapse;font-size:{fz};line-height:1.25;">'
            f"<thead><tr>{head}</tr></thead>"
            f"<tbody>{''.join(body_rows)}</tbody>"
            f"</table></div>"
        )

    def _wide_tables(sec_exps: list) -> tuple:
        """Return (common_html, varying_html) for a section, respecting hidden_set."""
        all_keys: list = []
        seen: set = set()
        for d in sec_exps:
            for k in d:
                if k not in seen:
                    all_keys.append(k)
                    seen.add(k)
        # Filter out hidden fields
        all_keys = [k for k in all_keys if not _is_hidden_report_field(k, hidden_set)]
        all_keys = [k for k in all_keys if any(not _is_blank_report_value(d.get(k)) for d in sec_exps)]
        if not all_keys:
            return "", ""

        common_keys = [k for k in all_keys
                       if all(d.get(k) == sec_exps[0].get(k) for d in sec_exps)]
        varying_keys = [k for k in all_keys if k not in set(common_keys)]

        common_md = ""
        if common_keys:
            common_rows = [[k, _v(sec_exps[0].get(k))] for k in common_keys]
            common_md = _html_table(["Parameter", "Value"], common_rows) + "\n"

        varying_md = ""
        if varying_keys:
            headers = ["Experiment ID", *varying_keys]
            var_rows = []
            for label, d in zip(exp_labels, sec_exps):
                var_rows.append([label, *[_v(d.get(k)) for k in varying_keys]])
            varying_md = _html_table(headers, var_rows, vertical_headers=True) + "\n"

        return common_md, varying_md

    def _combined_table_md() -> str:
        visible_keys: list[str] = []
        seen: set[str] = set()
        for sec in _REPORT_SECTIONS:
            for d in all_sections[sec]:
                for k in d:
                    if _is_hidden_report_field(k, hidden_set) or k in seen:
                        continue
                    if all(_is_blank_report_value(section_row.get(k)) for section_row in all_sections[sec]):
                        continue
                    visible_keys.append(k)
                    seen.add(k)
        headers = ["Experiment ID", *visible_keys]
        rows: list[list[str]] = []
        for label, idx in zip(exp_labels, range(len(exp_rows))):
            merged: dict[str, object] = {}
            for sec in _REPORT_SECTIONS:
                merged.update(all_sections[sec][idx] or {})
            rows.append([label, *[_v(merged.get(k)) for k in visible_keys]])
        return _html_table(headers, rows, vertical_headers=True) + "\n"

    def _group_table_md(group_sections: list[str], selected_fields: list[str] | None = None) -> str:
        columns: list[tuple[str, str, str]] = []
        seen: set[str] = set()
        selected = set(selected_fields) if selected_fields is not None else None
        for sec in group_sections:
            for section_row in all_sections.get(sec, []):
                for key in section_row:
                    display_key = f"{sec} / {key}"
                    selection_key = f"{sec} / {_normalize_report_field_key(key)}"
                    if selected is not None and selection_key not in selected:
                        continue
                    if display_key in seen:
                        continue
                    if all(_is_blank_report_value(row.get(key)) for row in all_sections.get(sec, [])):
                        continue
                    columns.append((display_key, sec, key))
                    seen.add(display_key)
        if not columns:
            return "*(no data)*\n"

        common_rows: list[list[str]] = []
        varying_columns: list[tuple[str, str, str]] = []
        for display_key, sec, key in columns:
            section_rows = all_sections.get(sec, [])
            values = [row.get(key) for row in section_rows]
            if all(value == values[0] for value in values):
                common_rows.append([display_key, _v(values[0])])
            else:
                varying_columns.append((display_key, sec, key))

        result: list[str] = []
        if common_rows:
            result.append("#### Common values\n")
            result.append(_html_table(["Parameter", "Value"], common_rows))
        if varying_columns:
            headers = ["Experiment ID", *[display_key for display_key, _, _ in varying_columns]]
            rows: list[list[str]] = []
            for label, idx in zip(exp_labels, range(len(exp_rows))):
                rows.append([
                    label,
                    *[_v(all_sections[sec][idx].get(key)) for _, sec, key in varying_columns],
                ])
            result.append("#### Experiment comparison\n")
            result.append(_html_table(headers, rows, vertical_headers=True))
        return "\n".join(result) + "\n"

    lines: list = []
    lines.append(f"# {proj_name} - Experiment Report")
    lines.append(f"\nGenerated: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    lines.append(f"\n## Report Summary\n\n- Project: **{html.escape(str(proj_name))}**\n- Experiments: **{n}**\n- Layout: **{layout_mode}**\n")
    lines.append(
        "<style>"
        "@page{size:A4 landscape;margin:8mm;}"
        "table{max-width:100%;}"
        "th,td{box-sizing:border-box;}"
        "</style>\n"
    )
    lines.append("---\n")

    report_groups = [
        ("## 光学構成", _REPORT_SECTIONS, optical_fields),
        ("## 実験表", _REPORT_SECTIONS, experiment_fields),
    ]
    for title, sections, selected_fields in report_groups:
        lines.append(f"{title}\n")
        lines.append(_group_table_md(sections, selected_fields))
        lines.append("\n---\n")

    lines.append("## Analysis Figures\n")
    lines.append("Figures generated from the selected analysis settings are appended below.\n")

    content = "\n".join(lines)
    filename = f"{proj_name}_report.md"
    encoded_filename = quote(filename, safe="")
    return StreamingResponse(
        BytesIO(content.encode("utf-8")),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_filename}"},
    )


@router.post("/{project_id}/report/discussion")
def generate_project_report_discussion(project_id: str, body: dict = Body(...)):
    """Generate final PX-AI discussion text for the project report."""
    manifest = _load_manifest()
    if project_id not in manifest:
        raise HTTPException(404, f"Project '{project_id}' not found")

    project_db = _project_session(project_id)
    try:
        exp_count = project_db.query(Experiment).count()
    finally:
        project_db.close()

    proj_name = manifest[project_id].get("name", project_id)
    charts = body.get("charts", [])
    if not isinstance(charts, list):
        charts = []
    chart_lines = []
    for chart in charts[:200]:
        if not isinstance(chart, dict):
            continue
        section = str(chart.get("section") or "Analysis Figures")
        title = str(chart.get("title") or "Untitled chart")
        filename = str(chart.get("filename") or "")
        chart_lines.append(f"- {section}: {title} ({filename})")
    chart_summary = "\n".join(chart_lines) if chart_lines else "- グラフ情報なし"

    prompt = (
        "このSQLite DBはレーザー溶接実験プロジェクトのデータです。"
        "DBをSELECTで参照し、技術レポート末尾に掲載する日本語の考察を作成してください。\n\n"
        f"プロジェクト名: {proj_name}\n"
        f"実験数: {exp_count}\n\n"
        "レポートに含まれる分析グラフ一覧:\n"
        f"{chart_summary}\n\n"
        "以下を含めてください。\n"
        "- 実験条件と結果の主な傾向\n"
        "- 光学構成が共通または異なる場合に考えられる影響\n"
        "- OCT深さ、溶込み、欠陥/貫通フラグなど結果項目から見える示唆\n"
        "- グラフ一覧から分かる確認観点\n"
        "- 追加確認が必要な点\n"
        "- 次に試すべき実験案\n\n"
        "注意: グラフ画像の画素そのものは読めません。DBの数値とグラフ名・対象実験から読み取れる範囲で、断定しすぎず簡潔に書いてください。"
    )
    try:
        from backend.routers.chat import _ask_pxai
        discussion = _ask_pxai(prompt, _db_path(project_id), history=[])
    except Exception as exc:
        discussion = f"PX-AIによる考察生成に失敗しました: {html.escape(str(exc))}"
    return {"discussion": discussion.strip() or "考察を生成できませんでした。"}


# ── Per-project settings (stored in project's own DB) ────────────────────────

@router.get("/{project_id}/settings/{key}")
def get_project_setting(project_id: str, key: str):
    """Return a KV setting stored in the project's own DB."""
    db = _project_session(project_id)
    try:
        row = db.execute(
            text("SELECT value FROM project_setting WHERE key = :key"),
            {"key": key},
        ).fetchone()
        return {"key": key, "value": row[0] if row else None}
    finally:
        db.close()


@router.put("/{project_id}/settings/{key}")
def put_project_setting(project_id: str, key: str, body: dict = Body(...)):
    """Upsert a KV setting in the project's own DB."""
    db = _project_session(project_id)
    try:
        db.execute(
            text(
                "INSERT INTO project_setting (key, value) VALUES (:key, :value) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value"
            ),
            {"key": key, "value": body.get("value")},
        )
        db.commit()
        return {"key": key, "value": body.get("value")}
    finally:
        db.close()
