"""User-saved, read-only report snapshots outside the ledger and its Git repository."""

import hashlib
import json
import os
import sqlite3
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from uuid import uuid4

from fastapi import HTTPException

from ..config import Settings
from ..ledger import LedgerError


class History:
    def __init__(self, settings: Settings):
        self.path = settings.state_dir / "analysis-reports.sqlite3"
        key = os.path.normcase(str(settings.ledger_dir)) + "\0" + settings.entry
        self.ledger = hashlib.sha256(key.encode()).hexdigest()

    @contextmanager
    def connect(self):
        try:
            if self.path.is_symlink():
                raise LedgerError("报告文件不能使用符号链接")
            self.path.parent.mkdir(parents=True, exist_ok=True)
            if not self.path.exists():
                self.path.touch(mode=0o600)
            with closing(sqlite3.connect(self.path)) as db, db:
                db.execute("PRAGMA secure_delete = ON")
                db.execute("""
                    CREATE TABLE IF NOT EXISTS reports (
                        ledger TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL,
                        saved_at TEXT NOT NULL, content TEXT NOT NULL,
                        PRIMARY KEY (ledger, id)
                    )
                """)
                db.row_factory = sqlite3.Row
                yield db
        except (OSError, sqlite3.Error, json.JSONDecodeError):
            raise LedgerError("本地报告存储不可用，请检查状态目录或恢复备份") from None

    def save(self, title, report):
        title = title.strip()
        if not title or not title.isprintable():
            raise ValueError("请填写单行报告标题")
        info = {"id": uuid4().hex, "title": title, "saved_at": datetime.now(UTC).isoformat()}
        with self.connect() as db:
            db.execute(
                "INSERT INTO reports (ledger,id,title,saved_at,content) VALUES (?,?,?,?,?)",
                (
                    self.ledger,
                    info["id"],
                    title,
                    info["saved_at"],
                    json.dumps(report, ensure_ascii=False),
                ),
            )
        return info

    def list(self):
        if not self.path.exists():
            return []
        with self.connect() as db:
            rows = db.execute(
                "SELECT id,title,saved_at FROM reports WHERE ledger=? ORDER BY saved_at DESC",
                (self.ledger,),
            )
            return [dict(r) for r in rows]

    def read(self, key):
        with self.connect() as db:
            row = db.execute(
                "SELECT id,title,saved_at,content FROM reports WHERE ledger=? AND id=?",
                (self.ledger, key),
            ).fetchone()
            if not row:
                raise HTTPException(404, "报告不存在或已经删除")
            item = dict(row)
            item["report"] = json.loads(item.pop("content"))
            return item

    def delete(self, key):
        with self.connect() as db:
            result = db.execute("DELETE FROM reports WHERE ledger=? AND id=?", (self.ledger, key))
            if not result.rowcount:
                raise HTTPException(404, "报告不存在或已经删除")
