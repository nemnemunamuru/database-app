import os
import sys
import mimetypes
import time

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from backend.database import init_db
from backend.settings_database import init_settings_db
from backend.routers import experiments, masters, io, settings, docs, projects, chat
from backend.routers import db_config, oct

# Static asset MIME mappings must not depend on per-machine Windows registry data.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("application/wasm", ".wasm")

app = FastAPI(title="Laser Experiment Database API")

_cors_env = os.getenv("CORS_ORIGINS", "http://localhost:5173")
_cors_origins = [o.strip() for o in _cors_env.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup():
    init_db()
    init_settings_db()


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    return Response(status_code=204)


@app.post("/api/desktop/heartbeat", include_in_schema=False)
def desktop_heartbeat():
    if getattr(app.state, "desktop_mode", False):
        app.state.desktop_last_seen = time.monotonic()
    return {"ok": True}


@app.post("/api/desktop/close", include_in_schema=False)
def desktop_close():
    if not getattr(app.state, "desktop_mode", False):
        raise HTTPException(status_code=404, detail="Desktop mode is not active")
    app.state.desktop_close_requested = True
    return {"ok": True}


app.include_router(experiments.router, prefix="/api/experiments", tags=["experiments"])
app.include_router(masters.router, prefix="/api/masters", tags=["masters"])
app.include_router(io.router, prefix="/api/io", tags=["io"])
app.include_router(settings.router, prefix="/api/settings", tags=["settings"])
app.include_router(docs.router, prefix="/api/docs", tags=["docs"])
app.include_router(projects.router, prefix="/api/projects", tags=["projects"])
app.include_router(db_config.router, prefix="/api/db", tags=["db"])
app.include_router(chat.router, prefix="/api/chat", tags=["chat"])
app.include_router(oct.router, prefix="/api/oct", tags=["oct"])


def _frontend_dist_dir() -> str:
    base_dir = getattr(sys, "_MEIPASS", os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
    return os.path.join(base_dir, "frontend", "dist")


@app.get("/")
def root():
    index_path = os.path.join(_frontend_dist_dir(), "index.html")
    if os.path.isfile(index_path):
        return FileResponse(index_path)
    return {"message": "Laser Experiment Database API is running"}


_FRONTEND_DIST = _frontend_dist_dir()
if os.path.isdir(_FRONTEND_DIST):
    app.mount("/", StaticFiles(directory=_FRONTEND_DIST, html=True), name="frontend")

