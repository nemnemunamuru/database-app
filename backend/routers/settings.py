import os

from fastapi import APIRouter, Body, Depends
from sqlalchemy.orm import Session

from backend.settings_database import Setting, get_settings_db

router = APIRouter()

_CHAT_API_KEY = "px_ai_api_key"
_CHAT_SYSTEM_PROMPT = "px_ai_system_prompt"


@router.get("/chatbot")
def get_chatbot_settings(db: Session = Depends(get_settings_db)):
    """Return editable chatbot settings without exposing the API key."""
    from backend.routers.chat import _SYSTEM_PROMPT

    stored_key = db.get(Setting, _CHAT_API_KEY)
    stored_prompt = db.get(Setting, _CHAT_SYSTEM_PROMPT)
    env_key = os.getenv("PX_AI_API_KEY", "")
    return {
        "api_key_configured": bool((stored_key.value if stored_key else "") or env_key),
        "system_prompt": stored_prompt.value if stored_prompt else _SYSTEM_PROMPT,
    }


@router.put("/chatbot")
def update_chatbot_settings(body: dict = Body(...), db: Session = Depends(get_settings_db)):
    """Update PX-AI chatbot settings. The API key is accepted but never returned."""
    api_key = body.get("api_key")
    if isinstance(api_key, str) and api_key.strip():
        setting = db.get(Setting, _CHAT_API_KEY)
        if setting is None:
            setting = Setting(key=_CHAT_API_KEY)
            db.add(setting)
        setting.value = api_key.strip()
        os.environ["PX_AI_API_KEY"] = setting.value

    if "system_prompt" in body:
        prompt = body.get("system_prompt")
        setting = db.get(Setting, _CHAT_SYSTEM_PROMPT)
        if setting is None:
            setting = Setting(key=_CHAT_SYSTEM_PROMPT)
            db.add(setting)
        setting.value = prompt.strip() if isinstance(prompt, str) else ""

    db.commit()
    return get_chatbot_settings(db)


@router.get("/")
def get_all_settings(db: Session = Depends(get_settings_db)):
    """Return all settings as a key→value dict."""
    return {s.key: s.value for s in db.query(Setting).all() if s.key != _CHAT_API_KEY}


@router.get("/{key}")
def get_setting(key: str, db: Session = Depends(get_settings_db)):
    if key == _CHAT_API_KEY:
        return {"key": key, "value": None}
    s = db.get(Setting, key)
    return {"key": key, "value": s.value if s else None}


@router.put("/{key}")
def upsert_setting(key: str, body: dict = Body(...), db: Session = Depends(get_settings_db)):
    """Create or update a setting value."""
    s = db.get(Setting, key)
    if s is None:
        s = Setting(key=key)
        db.add(s)
    s.value = body.get("value")
    db.commit()
    db.refresh(s)
    return {"key": s.key, "value": s.value}
