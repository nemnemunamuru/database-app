"""Shared guard for LLM-driven SQL execution.

The various SQL agent/chain scripts in this package let an LLM generate a query string
and then execute it directly against the real database. The system prompt instructs the
LLM to only use SELECT, but that's instruction-following, not a guarantee — a crafted
question (prompt injection) or a confused model could still produce a destructive
statement. This module enforces "SELECT only" in code, independent of the prompt.
"""

_SQL_WRITE_KEYWORDS = (
    "insert", "update", "delete", "drop", "alter", "create", "replace",
    "truncate", "attach", "detach", "pragma", "vacuum", "reindex",
)


def is_select_only(query: str) -> bool:
    """True if `query` is a single SELECT/WITH statement with no write/DDL keywords."""
    statements = [s.strip() for s in query.split(";") if s.strip()]
    if len(statements) != 1:
        return False
    stripped = statements[0].strip().lower()
    if not (stripped.startswith("select") or stripped.startswith("with")):
        return False
    return not any(f" {kw} " in f" {stripped} " or stripped.startswith(kw) for kw in _SQL_WRITE_KEYWORDS)
