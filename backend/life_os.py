"""Persistent Real-Life OS: Tasks, Daily Habits & Streaks, Journal/Wins, and Focus Ledger."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timedelta
import os
from pathlib import Path
import re
import sqlite3
import time
from typing import Any, Iterator

from backend.config import ROOT_DIR
from backend.security import ensure_secure_dir

DATA_DIR = ROOT_DIR / "data"
LIFE_DB_PATH = DATA_DIR / "jarvis_life.db"


def _today_str(now: datetime | None = None) -> str:
    return (now or datetime.now()).strftime("%Y-%m-%d")


def _clean_text(raw: str, max_len: int) -> str:
    return re.sub(r"[\r\n\x00]+", " ", (raw or "").strip())[:max_len]


def _compute_streak(done_dates: set[str], today: datetime | None = None) -> tuple[int, int, bool]:
    ref = today or datetime.now()
    today_s = _today_str(ref)
    done_today = today_s in done_dates
    if not done_dates:
        return (0, 0, False)

    # Current streak counts consecutive days ending today (or yesterday if today isn't done yet).
    cursor = ref.date() if done_today else (ref.date() - timedelta(days=1))
    streak = 0
    while cursor.strftime("%Y-%m-%d") in done_dates:
        streak += 1
        cursor -= timedelta(days=1)

    # Best streak across all logged dates.
    parsed = sorted(datetime.strptime(d, "%Y-%m-%d").date() for d in done_dates)
    best = 1
    run = 1
    for i in range(1, len(parsed)):
        if (parsed[i] - parsed[i - 1]).days == 1:
            run += 1
            if run > best:
                best = run
        else:
            run = 1
    return (streak, best, done_today)


class LifeOSEngine:
    """SQLite-backed personal task board, habit tracker, journal, and focus session ledger."""

    def __init__(self, db_path: Path = LIFE_DB_PATH) -> None:
        self.db_path = db_path
        if self.db_path.parent == DATA_DIR:
            ensure_secure_dir(self.db_path.parent, 0o700)
        else:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()
        try:
            os.chmod(self.db_path, 0o600)
        except OSError:
            pass

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS tasks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    priority TEXT NOT NULL DEFAULT 'normal',
                    tag TEXT NOT NULL DEFAULT 'general',
                    due_hint TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending',
                    created_at REAL NOT NULL,
                    completed_at REAL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS habits (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE,
                    target_note TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS habit_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    habit_id INTEGER NOT NULL,
                    day TEXT NOT NULL,
                    logged_at REAL NOT NULL,
                    UNIQUE(habit_id, day),
                    FOREIGN KEY(habit_id) REFERENCES habits(id) ON DELETE CASCADE
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS journal (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    kind TEXT NOT NULL DEFAULT 'note',
                    text TEXT NOT NULL,
                    day TEXT NOT NULL,
                    created_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS focus_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    label TEXT NOT NULL,
                    minutes INTEGER NOT NULL,
                    day TEXT NOT NULL,
                    ended_at REAL NOT NULL
                )
                """
            )
            conn.execute("PRAGMA foreign_keys=ON")
            conn.commit()

    # ---------- Tasks ----------

    def add_task(
        self,
        title: str,
        priority: str = "normal",
        tag: str = "general",
        due_hint: str = "",
    ) -> dict[str, Any]:
        clean = _clean_text(title, 180)
        if not clean:
            return {"ok": False, "error": "Task title required"}
        prio = priority.strip().lower()
        if prio not in ("high", "normal", "low"):
            prio = "normal"
        clean_tag = _clean_text(tag, 32).lower() or "general"
        clean_due = _clean_text(due_hint, 60)
        now = time.time()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO tasks (title, priority, tag, due_hint, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
                (clean, prio, clean_tag, clean_due, now),
            )
            conn.commit()
            row_id = int(cur.lastrowid)
        return {"ok": True, "id": row_id, "title": clean, "priority": prio, "tag": clean_tag, "due_hint": clean_due}

    def list_tasks(self, status: str = "pending", limit: int = 30) -> list[dict[str, Any]]:
        st = status.strip().lower()
        lim = max(1, min(100, int(limit)))
        order = "CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, id DESC"
        with self._connect() as conn:
            if st == "all":
                rows = conn.execute(f"SELECT * FROM tasks ORDER BY status ASC, {order} LIMIT ?", (lim,)).fetchall()
            else:
                want = "done" if st == "done" else "pending"
                rows = conn.execute(f"SELECT * FROM tasks WHERE status = ? ORDER BY {order} LIMIT ?", (want, lim)).fetchall()
        return [dict(r) for r in rows]

    def complete_task(self, target: str | int) -> dict[str, Any]:
        now = time.time()
        with self._connect() as conn:
            row = None
            raw = str(target).strip()
            if raw.isdigit():
                row = conn.execute("SELECT * FROM tasks WHERE id = ? AND status = 'pending'", (int(raw),)).fetchone()
            if row is None and raw:
                q = raw.lower()
                pending = conn.execute("SELECT * FROM tasks WHERE status = 'pending' ORDER BY id DESC").fetchall()
                for r in pending:
                    t_low = str(r["title"]).lower()
                    if q in t_low or t_low in q:
                        row = r
                        break
                if row is None:
                    q_words = {w for w in re.findall(r"[a-z0-9]{2,}", q) if w not in ("task", "the", "done", "mark", "finish", "complete")}
                    best_score = 0
                    for r in pending:
                        t_words = set(re.findall(r"[a-z0-9]{2,}", str(r["title"]).lower()))
                        sc = len(q_words & t_words)
                        if sc > best_score:
                            best_score = sc
                            row = r
            if row is None:
                return {"ok": False, "error": f"No pending task matched '{raw}'"}
            conn.execute("UPDATE tasks SET status = 'done', completed_at = ? WHERE id = ?", (now, row["id"]))
            conn.commit()
        return {"ok": True, "id": int(row["id"]), "title": str(row["title"])}

    def delete_task(self, task_id: int) -> dict[str, Any]:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM tasks WHERE id = ?", (int(task_id),))
            conn.commit()
            return {"ok": cur.rowcount > 0, "id": int(task_id)}

    # ---------- Habits & Streaks ----------

    def add_habit(self, name: str, target_note: str = "") -> dict[str, Any]:
        clean = _clean_text(name, 60)
        if not clean:
            return {"ok": False, "error": "Habit name required"}
        note = _clean_text(target_note, 100)
        now = time.time()
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM habits WHERE lower(name) = lower(?)", (clean,)).fetchone()
            if row:
                return {"ok": True, "id": int(row["id"]), "name": str(row["name"]), "existing": True}
            cur = conn.execute(
                "INSERT INTO habits (name, target_note, created_at) VALUES (?, ?, ?)",
                (clean, note, now),
            )
            conn.commit()
            return {"ok": True, "id": int(cur.lastrowid), "name": clean, "existing": False}

    def checkin_habit(self, target: str | int, day: str | None = None) -> dict[str, Any]:
        d_str = day or _today_str()
        with self._connect() as conn:
            row = None
            raw = str(target).strip()
            if raw.isdigit():
                row = conn.execute("SELECT * FROM habits WHERE id = ?", (int(raw),)).fetchone()
            if row is None and raw:
                all_h = conn.execute("SELECT * FROM habits ORDER BY id ASC").fetchall()
                q = raw.lower()
                for r in all_h:
                    h_low = str(r["name"]).lower()
                    if q in h_low or h_low in q:
                        row = r
                        break
            if row is None:
                # Auto-create habit gracefully when checking in naturally by name
                if raw and not raw.isdigit():
                    created = self.add_habit(raw)
                    if not created.get("ok"):
                        return created
                    hid = int(created["id"])
                    hname = str(created["name"])
                else:
                    return {"ok": False, "error": f"No habit matched '{raw}'"}
            else:
                hid = int(row["id"])
                hname = str(row["name"])
            conn.execute(
                "INSERT OR IGNORE INTO habit_logs (habit_id, day, logged_at) VALUES (?, ?, ?)",
                (hid, d_str, time.time()),
            )
            conn.commit()
            dates = {
                str(r["day"])
                for r in conn.execute("SELECT day FROM habit_logs WHERE habit_id = ?", (hid,)).fetchall()
            }
        streak, best, done_today = _compute_streak(dates)
        return {"ok": True, "id": hid, "name": hname, "streak": streak, "best_streak": best, "done_today": done_today}

    def delete_habit(self, habit_id: int) -> dict[str, Any]:
        with self._connect() as conn:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("DELETE FROM habit_logs WHERE habit_id = ?", (int(habit_id),))
            cur = conn.execute("DELETE FROM habits WHERE id = ?", (int(habit_id),))
            conn.commit()
            return {"ok": cur.rowcount > 0, "id": int(habit_id)}

    def list_habits(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            habits = conn.execute("SELECT * FROM habits ORDER BY id ASC").fetchall()
            out: list[dict[str, Any]] = []
            for h in habits:
                dates = {
                    str(r["day"])
                    for r in conn.execute("SELECT day FROM habit_logs WHERE habit_id = ?", (h["id"],)).fetchall()
                }
                streak, best, done_today = _compute_streak(dates)
                out.append(
                    {
                        "id": int(h["id"]),
                        "name": str(h["name"]),
                        "target_note": str(h["target_note"]),
                        "streak": streak,
                        "best_streak": best,
                        "done_today": done_today,
                        "total_days": len(dates),
                    }
                )
        return out

    # ---------- Journal / Wins / Quick Notes ----------

    def add_journal(self, text: str, kind: str = "note") -> dict[str, Any]:
        clean = _clean_text(text, 500)
        if not clean:
            return {"ok": False, "error": "Journal text required"}
        k = kind.strip().lower()
        if k not in ("note", "win", "idea", "mood", "reflection"):
            k = "note"
        now = time.time()
        day = _today_str()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO journal (kind, text, day, created_at) VALUES (?, ?, ?, ?)",
                (k, clean, day, now),
            )
            conn.commit()
            row_id = int(cur.lastrowid)
        return {"ok": True, "id": row_id, "kind": k, "text": clean, "day": day}

    def list_journal(self, limit: int = 12, day: str | None = None) -> list[dict[str, Any]]:
        lim = max(1, min(50, int(limit)))
        with self._connect() as conn:
            if day:
                rows = conn.execute("SELECT * FROM journal WHERE day = ? ORDER BY id DESC LIMIT ?", (day, lim)).fetchall()
            else:
                rows = conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT ?", (lim,)).fetchall()
        return [dict(r) for r in rows]

    # ---------- Focus Sessions & Daily Summary ----------

    def record_focus_session(self, label: str, minutes: int) -> dict[str, Any]:
        mins = max(1, min(480, int(minutes)))
        clean = _clean_text(label, 80) or "Focus Session"
        day = _today_str()
        now = time.time()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO focus_sessions (label, minutes, day, ended_at) VALUES (?, ?, ?, ?)",
                (clean, mins, day, now),
            )
            conn.commit()
            row_id = int(cur.lastrowid)
        return {"ok": True, "id": row_id, "label": clean, "minutes": mins, "day": day}

    def overview(self) -> dict[str, Any]:
        today = _today_str()
        pending = self.list_tasks(status="pending", limit=20)
        habits = self.list_habits()
        journal = self.list_journal(limit=6)
        with self._connect() as conn:
            focus_mins = int(
                conn.execute("SELECT COALESCE(SUM(minutes), 0) FROM focus_sessions WHERE day = ?", (today,)).fetchone()[0]
            )
            focus_count = int(
                conn.execute("SELECT COUNT(*) FROM focus_sessions WHERE day = ?", (today,)).fetchone()[0]
            )
            today_start = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
            done_today_tasks = int(
                conn.execute(
                    "SELECT COUNT(*) FROM tasks WHERE status = 'done' AND completed_at >= ?",
                    (today_start,),
                ).fetchone()[0]
            )
        return {
            "ok": True,
            "day": today,
            "tasks": pending,
            "habits": habits,
            "journal": journal,
            "stats": {
                "pending_tasks": len(pending),
                "high_priority_tasks": sum(1 for t in pending if t.get("priority") == "high"),
                "done_tasks_today": done_today_tasks,
                "habits_done_today": sum(1 for h in habits if h.get("done_today")),
                "habits_total": len(habits),
                "focus_minutes_today": focus_mins,
                "focus_sessions_today": focus_count,
            },
        }

    def prioritize_next(self) -> dict[str, Any]:
        ov = self.overview()
        tasks = ov["tasks"]
        habits = [h for h in ov["habits"] if not h.get("done_today")]
        if tasks:
            top = tasks[0]
            prio_lbl = "high-priority " if top.get("priority") == "high" else ""
            due = f" ({top['due_hint']})" if top.get("due_hint") else ""
            tail = f" After that, {habits[0]['name']} is still open for today's streak." if habits else ""
            return {
                "ok": True,
                "pick": {"type": "task", "item": top},
                "reply": f"Tackle your {prio_lbl}task next: '{top['title']}'{due}.{tail}",
            }
        if habits:
            h = habits[0]
            streak_txt = f" to keep your {h['streak']}-day streak alive" if h.get("streak", 0) > 0 else ""
            return {
                "ok": True,
                "pick": {"type": "habit", "item": h},
                "reply": f"Your task queue is clear.Knock out your daily habit '{h['name']}'{streak_txt}.".replace(".K", ". K"),
            }
        mins = ov["stats"]["focus_minutes_today"]
        return {
            "ok": True,
            "pick": None,
            "reply": f"Everything on your board is clear with {mins} focus minutes logged today. Good moment for deep learning, rest, or planning tomorrow.",
        }

    def format_for_llm(self) -> str:
        ov = self.overview()
        parts: list[str] = []
        st = ov["stats"]
        parts.append(
            f"Focus today: {st['focus_minutes_today']} min | Tasks done today: {st['done_tasks_today']} | Pending: {st['pending_tasks']}"
        )
        if ov["tasks"]:
            t_str = "; ".join(f"[#{t['id']} {t['priority']}] {t['title']}" for t in ov["tasks"][:4])
            parts.append(f"Open Tasks: {t_str}")
        open_h = [h for h in ov["habits"] if not h.get("done_today")]
        if open_h:
            parts.append("Unchecked Habits: " + ", ".join(f"{h['name']} ({h['streak']}d streak)" for h in open_h[:4]))
        if ov["journal"]:
            parts.append(f"Latest Journal ({ov['journal'][0]['kind']}): {ov['journal'][0]['text'][:100]}")
        return "\n".join(parts)
