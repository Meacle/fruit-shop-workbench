from __future__ import annotations

import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from app.auth import can_manage_oa, write_business_audit
from app.database import ROOT_DIR, get_settings, now_str

UPLOAD_DIR = Path(os.environ.get("OA_UPLOAD_DIR") or (ROOT_DIR / "static" / "uploads" / "oa"))
MAX_UPLOAD_BYTES = 8 * 1024 * 1024

SHIFT_SLOTS = ("morning", "middle", "evening")
SHIFT_SLOT_LABELS = {
    "morning": "早班",
    "middle": "中班",
    "evening": "晚班",
}

MONTH_RE = re.compile(r"^\d{4}-\d{2}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
DT_RE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")


def _parse_dt(val: str) -> datetime | None:
    try:
        return datetime.strptime(val.strip(), "%Y-%m-%d %H:%M:%S")
    except (ValueError, TypeError):
        return None


def _month_bounds(month: str) -> tuple[str, str]:
    y, m = [int(x) for x in month.split("-")]
    start = date(y, m, 1)
    if m == 12:
        end = date(y + 1, 1, 1) - timedelta(days=1)
    else:
        end = date(y, m + 1, 1) - timedelta(days=1)
    return start.isoformat(), end.isoformat()


def _monday_of(ref_date: date) -> date:
    return ref_date - timedelta(days=ref_date.weekday())


def _ensure_monthly_expense_row(conn: sqlite3.Connection, month: str) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM monthly_expenses WHERE month = ?", (month,)).fetchone()
    if row:
        return dict(row)
    settings = get_settings(conn)
    default_rent = float(settings.get("default_rent", 833.0))
    default_elec_rate = float(settings.get("elec_unit_price", 0.70))
    ts = now_str()
    conn.execute(
        """
        INSERT INTO monthly_expenses (
            month, rent, elec_kwh, elec_rate, elec_cost, water_cost,
            full_time_salary, part_time_labor, misc_cost, note, updated_at
        ) VALUES (?, ?, 0.0, ?, 0.0, 0.0, 4500.0, 1200.0, 300.0, '', ?)
        """,
        (month, default_rent, default_elec_rate, ts),
    )
    return dict(conn.execute("SELECT * FROM monthly_expenses WHERE month = ?", (month,)).fetchone())


# -------------------- 1. Attendance & Part-time Payroll --------------------


def get_attendance_overview(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    month: str = "",
) -> dict[str, Any]:
    target_month = month.strip() or date.today().strftime("%Y-%m")
    if not MONTH_RE.match(target_month):
        raise ValueError("月份格式须为 YYYY-MM")
    start_d, end_d = _month_bounds(target_month)
    is_mgr = can_manage_oa(user)
    uid = int(user["id"])

    my_rows = [
        dict(r)
        for r in conn.execute(
            """
            SELECT a.*, u.username, u.display_name, u.hourly_rate
            FROM oa_attendance a
            JOIN users u ON u.id = a.user_id
            WHERE a.user_id = ? AND a.work_date BETWEEN ? AND ?
            ORDER BY a.id DESC
            """,
            (uid, start_d, end_d),
        ).fetchall()
    ]
    open_row = conn.execute(
        "SELECT * FROM oa_attendance WHERE user_id = ? AND status = 'WORKING' ORDER BY id DESC LIMIT 1",
        (uid,),
    ).fetchone()
    my_total_hours = round(sum(float(r.get("hours") or 0.0) for r in my_rows), 2)
    my_rate = round(float(user.get("hourly_rate") or 0.0), 2)

    result: dict[str, Any] = {
        "month": target_month,
        "can_manage": is_mgr,
        "active_shift": dict(open_row) if open_row else None,
        "my_records": my_rows,
        "my_total_hours": my_total_hours,
        "my_hourly_rate": my_rate,
        "my_estimated_pay": round(my_total_hours * my_rate, 2),
        "payroll_summary": [],
        "all_records": [],
        "total_part_time_pay": 0.0,
    }

    from app.v41_engine import compute_monthly_commissions

    comm_data = compute_monthly_commissions(conn, target_month)
    comm_by_uid = comm_data["by_user"]
    my_comm = round(float((comm_by_uid.get(uid) or {}).get("commission_amount") or 0.0), 2)
    result["my_commission_amount"] = my_comm

    if is_mgr:
        all_rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT a.*, u.username, u.display_name, u.role_label, u.hourly_rate
                FROM oa_attendance a
                JOIN users u ON u.id = a.user_id
                WHERE a.work_date BETWEEN ? AND ?
                ORDER BY a.work_date DESC, a.id DESC
                """,
                (start_d, end_d),
            ).fetchall()
        ]
        user_rows = conn.execute(
            "SELECT id, username, display_name, role, role_label, hourly_rate, is_active FROM users ORDER BY id ASC"
        ).fetchall()
        hours_by_uid: dict[int, float] = {}
        shifts_by_uid: dict[int, int] = {}
        for r in all_rows:
            rid = int(r["user_id"])
            hours_by_uid[rid] = round(hours_by_uid.get(rid, 0.0) + float(r.get("hours") or 0.0), 2)
            shifts_by_uid[rid] = shifts_by_uid.get(rid, 0) + 1

        payroll: list[dict[str, Any]] = []
        total_pay = 0.0
        for u in user_rows:
            u_id = int(u["id"])
            hrs = hours_by_uid.get(u_id, 0.0)
            rate = round(float(u["hourly_rate"] or 0.0), 2)
            base_pay = round(hrs * rate, 2)
            comm_pay = round(float((comm_by_uid.get(u_id) or {}).get("commission_amount") or 0.0), 2)
            pay = round(base_pay + comm_pay, 2)
            if hrs > 0 or rate > 0 or comm_pay > 0 or u["role"] != "admin":
                payroll.append(
                    {
                        "user_id": u_id,
                        "username": u["username"],
                        "display_name": u["display_name"],
                        "role_label": u["role_label"] or "",
                        "is_active": bool(u["is_active"]),
                        "shift_count": shifts_by_uid.get(u_id, 0),
                        "total_hours": hrs,
                        "hourly_rate": rate,
                        "base_payable_amount": base_pay,
                        "commission_amount": comm_pay,
                        "payable_amount": pay,
                    }
                )
                total_pay += pay

        result["all_records"] = all_rows
        result["payroll_summary"] = payroll
        result["total_part_time_pay"] = round(total_pay, 2)
        result["total_commission_pay"] = round(float(comm_data["total_commission"] or 0.0), 2)

    return result


def clock_in(conn: sqlite3.Connection, user: dict[str, Any], client_ip: str = "", note: str = "") -> dict[str, Any]:
    uid = int(user["id"])
    existing = conn.execute(
        "SELECT id, clock_in_at FROM oa_attendance WHERE user_id = ? AND status = 'WORKING' LIMIT 1",
        (uid,),
    ).fetchone()
    if existing:
        raise ValueError(f"你已于 {existing['clock_in_at']} 上班打卡，请先完成下班打卡")
    ts = now_str()
    work_date = ts[:10]
    cur = conn.execute(
        """
        INSERT INTO oa_attendance (
            user_id, work_date, clock_in_at, clock_out_at, clock_in_ip, clock_out_ip,
            hours, status, note, updated_at
        ) VALUES (?, ?, ?, '', ?, '', 0.0, 'WORKING', ?, ?)
        """,
        (uid, work_date, ts, str(client_ip or "")[:64], str(note or "").strip()[:200], ts),
    )
    rec = dict(conn.execute("SELECT * FROM oa_attendance WHERE id = ?", (cur.lastrowid,)).fetchone())
    write_business_audit(
        conn,
        actor_user=user,
        module="oa",
        action="clock_in",
        target=work_date,
        summary=f"上班打卡 {ts}",
        client_ip=client_ip,
    )
    return rec


def clock_out(conn: sqlite3.Connection, user: dict[str, Any], client_ip: str = "", note: str = "") -> dict[str, Any]:
    uid = int(user["id"])
    existing = conn.execute(
        "SELECT * FROM oa_attendance WHERE user_id = ? AND status = 'WORKING' ORDER BY id DESC LIMIT 1",
        (uid,),
    ).fetchone()
    if not existing:
        raise ValueError("当前没有进行中的上班打卡记录")
    ts = now_str()
    dt_in = _parse_dt(existing["clock_in_at"])
    dt_out = _parse_dt(ts)
    hrs = 0.0
    if dt_in and dt_out and dt_out > dt_in:
        hrs = round((dt_out - dt_in).total_seconds() / 3600.0, 2)
    merged_note = str(note or "").strip()[:200] or (existing["note"] or "")
    conn.execute(
        """
        UPDATE oa_attendance
        SET clock_out_at = ?, clock_out_ip = ?, hours = ?, status = 'COMPLETED', note = ?, updated_at = ?
        WHERE id = ?
        """,
        (ts, str(client_ip or "")[:64], hrs, merged_note, ts, int(existing["id"])),
    )
    rec = dict(conn.execute("SELECT * FROM oa_attendance WHERE id = ?", (int(existing["id"]),)).fetchone())
    write_business_audit(
        conn,
        actor_user=user,
        module="oa",
        action="clock_out",
        target=rec["work_date"],
        summary=f"下班打卡 {ts}（工时 {hrs:.2f} 小时）",
        client_ip=client_ip,
    )
    return rec


def adjust_attendance_record(
    conn: sqlite3.Connection,
    record_id: int,
    *,
    clock_in_at: str | None = None,
    clock_out_at: str | None = None,
    hours: float | None = None,
    note: str = "",
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM oa_attendance WHERE id = ?", (int(record_id),)).fetchone()
    if not row:
        raise LookupError("未找到该打卡记录")
    new_in = (clock_in_at or "").strip() or row["clock_in_at"]
    new_out = (clock_out_at if clock_out_at is not None else row["clock_out_at"]).strip()
    if not DT_RE.match(new_in):
        raise ValueError("上班时间格式须为 YYYY-MM-DD HH:MM:SS")
    if new_out and not DT_RE.match(new_out):
        raise ValueError("下班时间格式须为 YYYY-MM-DD HH:MM:SS")

    if hours is not None:
        new_hours = round(max(0.0, float(hours)), 2)
    elif new_out:
        d1 = _parse_dt(new_in)
        d2 = _parse_dt(new_out)
        if not d1 or not d2 or d2 < d1:
            raise ValueError("下班时间不能早于上班时间")
        new_hours = round((d2 - d1).total_seconds() / 3600.0, 2)
    else:
        new_hours = round(float(row["hours"] or 0.0), 2)

    ts = now_str()
    conn.execute(
        """
        UPDATE oa_attendance
        SET work_date = ?, clock_in_at = ?, clock_out_at = ?, hours = ?, status = 'ADJUSTED', note = ?, updated_at = ?
        WHERE id = ?
        """,
        (new_in[:10], new_in, new_out, new_hours, str(note or row["note"] or "").strip()[:200], ts, int(record_id)),
    )
    updated = dict(conn.execute("SELECT * FROM oa_attendance WHERE id = ?", (int(record_id),)).fetchone())
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="adjust_attendance",
        target=f"att#{record_id}",
        summary=f"修正打卡为 {new_in} 至 {new_out or '未下班'}（{new_hours:.2f}h）",
        client_ip=client_ip,
    )
    return updated


def sync_payroll_to_pnl(
    conn: sqlite3.Connection,
    month: str,
    *,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    ov = get_attendance_overview(conn, actor_user, month=month)
    total_pay = round(float(ov["total_part_time_pay"] or 0.0), 2)
    _ensure_monthly_expense_row(conn, ov["month"])
    ts = now_str()
    conn.execute(
        "UPDATE monthly_expenses SET part_time_labor = ?, updated_at = ? WHERE month = ?",
        (total_pay, ts, ov["month"]),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="sync_payroll",
        target=ov["month"],
        summary=f"同步兼职考勤薪资至月度损益表：¥{total_pay:.2f}",
        client_ip=client_ip,
    )
    return {
        "ok": True,
        "month": ov["month"],
        "part_time_labor": total_pay,
        "message": f"已将 {ov['month']} 考勤应发总工资 ¥{total_pay:.2f} 同步至月度损益表「兼职人工」",
    }


# -------------------- 2. Weekly Shift Schedule --------------------


def get_weekly_shifts(conn: sqlite3.Connection, week_start: str = "") -> dict[str, Any]:
    if week_start.strip():
        if not DATE_RE.match(week_start.strip()):
            raise ValueError("日期格式须为 YYYY-MM-DD")
        monday = _monday_of(date.fromisoformat(week_start.strip()))
    else:
        monday = _monday_of(date.today())
    sunday = monday + timedelta(days=6)
    days = [
        {
            "date": (monday + timedelta(days=i)).isoformat(),
            "label": ["周一", "周二", "周三", "周四", "周五", "周六", "周日"][i],
            "short": (monday + timedelta(days=i)).strftime("%m/%d"),
        }
        for i in range(7)
    ]
    rows = conn.execute(
        """
        SELECT s.*, u.display_name, u.username, u.role_label
        FROM oa_shifts s
        JOIN users u ON u.id = s.user_id
        WHERE s.shift_date BETWEEN ? AND ?
        ORDER BY s.shift_date ASC, s.shift_slot ASC, u.id ASC
        """,
        (monday.isoformat(), sunday.isoformat()),
    ).fetchall()
    grid: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        key = f"{r['shift_date']}:{r['shift_slot']}"
        grid.setdefault(key, []).append(
            {
                "user_id": int(r["user_id"]),
                "username": r["username"],
                "display_name": r["display_name"],
                "role_label": r["role_label"] or "",
                "note": r["note"] or "",
            }
        )
    users = [
        dict(u)
        for u in conn.execute(
            "SELECT id, username, display_name, role, role_label FROM users WHERE is_active = 1 ORDER BY id ASC"
        ).fetchall()
    ]
    return {
        "week_start": monday.isoformat(),
        "week_end": sunday.isoformat(),
        "days": days,
        "slots": [{"key": k, "label": SHIFT_SLOT_LABELS[k]} for k in SHIFT_SLOTS],
        "assignments": grid,
        "users": users,
    }


def save_shift_assignment(
    conn: sqlite3.Connection,
    *,
    shift_date: str,
    shift_slot: str,
    user_ids: list[int],
    note: str = "",
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    if not DATE_RE.match(shift_date.strip()):
        raise ValueError("日期格式须为 YYYY-MM-DD")
    if shift_slot not in SHIFT_SLOTS:
        raise ValueError("班次类型无效")
    ts = now_str()
    conn.execute(
        "DELETE FROM oa_shifts WHERE shift_date = ? AND shift_slot = ?",
        (shift_date.strip(), shift_slot),
    )
    clean_ids = sorted({int(x) for x in user_ids if int(x) > 0})
    for uid in clean_ids:
        exists = conn.execute("SELECT 1 FROM users WHERE id = ?", (uid,)).fetchone()
        if not exists:
            continue
        conn.execute(
            """
            INSERT OR REPLACE INTO oa_shifts (shift_date, shift_slot, user_id, note, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (shift_date.strip(), shift_slot, uid, str(note or "").strip()[:120], ts),
        )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="update_shift",
        target=f"{shift_date} {SHIFT_SLOT_LABELS[shift_slot]}",
        summary=f"设置值班人员 {len(clean_ids)} 人",
        client_ip=client_ip,
    )
    return get_weekly_shifts(conn, week_start=shift_date)


def copy_previous_week_shifts(
    conn: sqlite3.Connection,
    week_start: str,
    *,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    monday = _monday_of(date.fromisoformat(week_start.strip())) if week_start.strip() else _monday_of(date.today())
    prev_monday = monday - timedelta(days=7)
    prev_sunday = monday - timedelta(days=1)
    prev_rows = conn.execute(
        "SELECT shift_date, shift_slot, user_id, note FROM oa_shifts WHERE shift_date BETWEEN ? AND ?",
        (prev_monday.isoformat(), prev_sunday.isoformat()),
    ).fetchall()
    if not prev_rows:
        raise ValueError("上周暂无排班记录可复制")
    sunday = monday + timedelta(days=6)
    conn.execute("DELETE FROM oa_shifts WHERE shift_date BETWEEN ? AND ?", (monday.isoformat(), sunday.isoformat()))
    ts = now_str()
    copied = 0
    for r in prev_rows:
        target_date = (date.fromisoformat(r["shift_date"]) + timedelta(days=7)).isoformat()
        conn.execute(
            """
            INSERT OR IGNORE INTO oa_shifts (shift_date, shift_slot, user_id, note, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (target_date, r["shift_slot"], int(r["user_id"]), r["note"] or "", ts),
        )
        copied += 1
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="copy_shifts",
        target=monday.isoformat(),
        summary=f"从上周复制排班 {copied} 条",
        client_ip=client_ip,
    )
    res = get_weekly_shifts(conn, week_start=monday.isoformat())
    res["copied_count"] = copied
    return res


# -------------------- 3. SOP Checklist & Handover Board --------------------


def get_sop_checklist(conn: sqlite3.Connection, sop_date: str = "") -> dict[str, Any]:
    target_date = sop_date.strip() or date.today().isoformat()
    if not DATE_RE.match(target_date):
        raise ValueError("日期格式须为 YYYY-MM-DD")
    templates = conn.execute(
        "SELECT * FROM oa_sop_templates WHERE is_active = 1 ORDER BY shift_type DESC, sort_order ASC, id ASC"
    ).fetchall()
    logs = {
        int(r["template_id"]): dict(r)
        for r in conn.execute("SELECT * FROM oa_sop_logs WHERE sop_date = ?", (target_date,)).fetchall()
    }
    items = []
    open_done = open_total = close_done = close_total = 0
    for t in templates:
        tid = int(t["id"])
        lg = logs.get(tid)
        done = lg is not None
        if t["shift_type"] == "open":
            open_total += 1
            open_done += 1 if done else 0
        else:
            close_total += 1
            close_done += 1 if done else 0
        items.append(
            {
                "id": tid,
                "shift_type": t["shift_type"],
                "shift_label": "早班开店" if t["shift_type"] == "open" else "晚班闭店",
                "title": t["title"],
                "sort_order": int(t["sort_order"]),
                "completed": done,
                "completed_by_name": lg["completed_by_name"] if lg else "",
                "completed_at": lg["completed_at"] if lg else "",
            }
        )
    return {
        "sop_date": target_date,
        "summary": {
            "open_done": open_done,
            "open_total": open_total,
            "close_done": close_done,
            "close_total": close_total,
        },
        "items": items,
    }


def toggle_sop_item(
    conn: sqlite3.Connection,
    *,
    template_id: int,
    sop_date: str,
    completed: bool,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    target_date = sop_date.strip() or date.today().isoformat()
    tpl = conn.execute("SELECT * FROM oa_sop_templates WHERE id = ? AND is_active = 1", (int(template_id),)).fetchone()
    if not tpl:
        raise LookupError("未找到该 SOP 检查项")
    if completed:
        ts = now_str()
        conn.execute(
            """
            INSERT INTO oa_sop_logs (template_id, sop_date, completed_by, completed_by_name, completed_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(template_id, sop_date) DO UPDATE SET
                completed_by = excluded.completed_by,
                completed_by_name = excluded.completed_by_name,
                completed_at = excluded.completed_at
            """,
            (int(template_id), target_date, int(actor_user["id"]), actor_user["display_name"], ts),
        )
    else:
        conn.execute(
            "DELETE FROM oa_sop_logs WHERE template_id = ? AND sop_date = ?",
            (int(template_id), target_date),
        )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="sop_check",
        target=f"{target_date} {tpl['title']}",
        summary="已勾选完成" if completed else "取消完成勾选",
        client_ip=client_ip,
    )
    return get_sop_checklist(conn, sop_date=target_date)


def create_sop_template(
    conn: sqlite3.Connection,
    *,
    shift_type: str,
    title: str,
    sort_order: int = 100,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    if shift_type not in ("open", "close"):
        raise ValueError("类型仅支持 open（早班开店）或 close（晚班闭店）")
    clean_title = str(title or "").strip()
    if not clean_title:
        raise ValueError("检查项内容不能为空")
    cur = conn.execute(
        "INSERT INTO oa_sop_templates (shift_type, title, sort_order, is_active, created_at) VALUES (?, ?, ?, 1, ?)",
        (shift_type, clean_title[:120], int(sort_order or 100), now_str()),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="sop_template_add",
        target=clean_title[:60],
        summary=f"新增{'早班开店' if shift_type == 'open' else '晚班闭店'} SOP 项",
        client_ip=client_ip,
    )
    return dict(conn.execute("SELECT * FROM oa_sop_templates WHERE id = ?", (cur.lastrowid,)).fetchone())


def delete_sop_template(
    conn: sqlite3.Connection,
    template_id: int,
    *,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM oa_sop_templates WHERE id = ?", (int(template_id),)).fetchone()
    if not row:
        raise LookupError("SOP 模板不存在")
    conn.execute("DELETE FROM oa_sop_templates WHERE id = ?", (int(template_id),))
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="sop_template_del",
        target=row["title"][:60],
        summary="删除 SOP 检查项",
        client_ip=client_ip,
    )
    return {"ok": True}


def list_handovers(conn: sqlite3.Connection, status: str = "") -> list[dict[str, Any]]:
    clauses = ["1=1"]
    params: list[Any] = []
    if status in ("OPEN", "DONE"):
        clauses.append("status = ?")
        params.append(status)
    rows = conn.execute(
        f"""
        SELECT * FROM oa_handovers
        WHERE {' AND '.join(clauses)}
        ORDER BY CASE WHEN status='OPEN' THEN 0 ELSE 1 END,
                 CASE WHEN priority='urgent' THEN 0 ELSE 1 END,
                 id DESC
        LIMIT 80
        """,
        params,
    ).fetchall()
    return [dict(r) for r in rows]


def create_handover(
    conn: sqlite3.Connection,
    *,
    title: str,
    content: str = "",
    priority: str = "normal",
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    clean_title = str(title or "").strip()
    if not clean_title:
        raise ValueError("交接留言标题不能为空")
    clean_prio = "urgent" if priority == "urgent" else "normal"
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO oa_handovers (
            title, content, priority, created_by, created_by_name, created_at,
            status, handled_by, handled_by_name, handled_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'OPEN', NULL, '', '')
        """,
        (clean_title[:120], str(content or "").strip()[:600], clean_prio, int(actor_user["id"]), actor_user["display_name"], ts),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="handover_create",
        target=clean_title[:60],
        summary=f"发布交接班留言（{'紧急' if clean_prio == 'urgent' else '普通'}）",
        client_ip=client_ip,
    )
    return dict(conn.execute("SELECT * FROM oa_handovers WHERE id = ?", (cur.lastrowid,)).fetchone())


def handle_handover(
    conn: sqlite3.Connection,
    handover_id: int,
    *,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM oa_handovers WHERE id = ?", (int(handover_id),)).fetchone()
    if not row:
        raise LookupError("交接留言不存在")
    ts = now_str()
    conn.execute(
        "UPDATE oa_handovers SET status = 'DONE', handled_by = ?, handled_by_name = ?, handled_at = ? WHERE id = ?",
        (int(actor_user["id"]), actor_user["display_name"], ts, int(handover_id)),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="handover_done",
        target=row["title"][:60],
        summary="确认接手处理交接事项",
        client_ip=client_ip,
    )
    return dict(conn.execute("SELECT * FROM oa_handovers WHERE id = ?", (int(handover_id),)).fetchone())


# -------------------- 4. Petty Cash & Large Shrinkage Approvals --------------------


def _sniff_image_ext(raw: bytes) -> str | None:
    if raw.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if raw.startswith(b"GIF87a") or raw.startswith(b"GIF89a"):
        return ".gif"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return ".webp"
    return None


def save_oa_photo(raw: bytes, filename: str = "") -> str:
    if not raw:
        raise ValueError("上传图片为空")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise ValueError("图片体积超过 8MB 上限，请压缩后再上传")
    ext = _sniff_image_ext(raw)
    if not ext:
        raise ValueError("仅支持上传 JPG、PNG、WebP 或 GIF 图片凭证")

    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    stem = f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(6)}"

    # Attempt compression via Pillow, then macOS sips, else store verified raw image bytes
    try:
        from PIL import Image  # type: ignore
        import io

        img = Image.open(io.BytesIO(raw)).convert("RGB")
        img.thumbnail((1280, 1280))
        out_path = UPLOAD_DIR / f"{stem}.jpg"
        img.save(str(out_path), format="JPEG", quality=75, optimize=True)
        return f"/static/uploads/oa/{out_path.name}"
    except Exception:
        pass

    sips_bin = shutil.which("sips")
    if sips_bin and len(raw) > 220 * 1024:
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tf:
            tf.write(raw)
            tmp_in = Path(tf.name)
        tmp_out = UPLOAD_DIR / f"{stem}.jpg"
        try:
            res = subprocess.run(
                [sips_bin, "-Z", "1280", "-s", "format", "jpeg", "-s", "formatOptions", "75", str(tmp_in), "--out", str(tmp_out)],
                capture_output=True,
                timeout=15,
            )
            if res.returncode == 0 and tmp_out.exists() and tmp_out.stat().st_size > 0:
                return f"/static/uploads/oa/{tmp_out.name}"
        except Exception:
            tmp_out.unlink(missing_ok=True)
        finally:
            tmp_in.unlink(missing_ok=True)

    out_path = UPLOAD_DIR / f"{stem}{ext}"
    out_path.write_bytes(raw)
    return f"/static/uploads/oa/{out_path.name}"


def list_approvals(conn: sqlite3.Connection, user: dict[str, Any], status: str = "") -> list[dict[str, Any]]:
    is_mgr = can_manage_oa(user)
    clauses = ["1=1"]
    params: list[Any] = []
    if not is_mgr:
        clauses.append("applicant_id = ?")
        params.append(int(user["id"]))
    if status in ("PENDING", "APPROVED", "REJECTED"):
        clauses.append("status = ?")
        params.append(status)
    rows = conn.execute(
        f"""
        SELECT * FROM oa_approvals
        WHERE {' AND '.join(clauses)}
        ORDER BY CASE WHEN status='PENDING' THEN 0 ELSE 1 END, id DESC
        LIMIT 100
        """,
        params,
    ).fetchall()
    return [dict(r) for r in rows]


def create_approval(
    conn: sqlite3.Connection,
    *,
    approval_type: str,
    title: str,
    amount: float,
    description: str = "",
    photo_path: str = "",
    batch_id: int | None = None,
    loss_qty: float = 0.0,
    expense_month: str = "",
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    if approval_type not in ("petty_cash", "large_shrinkage"):
        raise ValueError("审批类型仅支持 petty_cash（零星垫付报销）或 large_shrinkage（大额报损申请）")
    clean_title = str(title or "").strip()
    if not clean_title:
        raise ValueError("申请标题不能为空")
    amt = round(float(amount or 0.0), 2)
    if amt <= 0:
        raise ValueError("金额必须大于 0")
    exp_m = expense_month.strip() or date.today().strftime("%Y-%m")
    if not MONTH_RE.match(exp_m):
        exp_m = date.today().strftime("%Y-%m")
    safe_batch = int(batch_id) if (batch_id and int(batch_id) > 0) else None
    if safe_batch:
        b = conn.execute("SELECT id FROM inventory_batches WHERE id = ?", (safe_batch,)).fetchone()
        if not b:
            safe_batch = None
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO oa_approvals (
            approval_type, title, amount, description, photo_path, batch_id, loss_qty,
            expense_month, applicant_id, applicant_name, status, reviewer_id, reviewer_name,
            review_note, reviewed_at, posted_ref, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL, '', '', '', '', ?)
        """,
        (
            approval_type,
            clean_title[:120],
            amt,
            str(description or "").strip()[:600],
            photo_path or "",
            safe_batch,
            round(max(0.0, float(loss_qty or 0.0)), 2),
            exp_m,
            int(actor_user["id"]),
            actor_user["display_name"],
            ts,
        ),
    )
    rec = dict(conn.execute("SELECT * FROM oa_approvals WHERE id = ?", (cur.lastrowid,)).fetchone())
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="approval_submit",
        target=f"apr#{rec['id']}",
        summary=f"提交{'垫付报销' if approval_type == 'petty_cash' else '大额报损'}：{clean_title} ¥{amt:.2f}",
        client_ip=client_ip,
    )
    return rec


def review_approval(
    conn: sqlite3.Connection,
    approval_id: int,
    *,
    decision: str,
    review_note: str = "",
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    if decision not in ("APPROVED", "REJECTED"):
        raise ValueError("审批结论仅支持 APPROVED 或 REJECTED")
    row = conn.execute("SELECT * FROM oa_approvals WHERE id = ?", (int(approval_id),)).fetchone()
    if not row:
        raise LookupError("未找到该审批单")
    if row["status"] != "PENDING":
        raise ValueError("该审批单已处理，无法重复审批")
    clean_note = str(review_note or "").strip()[:300]
    if decision == "REJECTED" and not clean_note:
        raise ValueError("驳回时必须填写原因")

    ts = now_str()
    posted_ref = ""
    amt = round(float(row["amount"]), 2)

    if decision == "APPROVED":
        if row["approval_type"] == "petty_cash":
            exp_m = row["expense_month"] or date.today().strftime("%Y-%m")
            exp_row = _ensure_monthly_expense_row(conn, exp_m)
            new_misc = round(float(exp_row["misc_cost"] or 0.0) + amt, 2)
            append_note = f"[OA报销#{approval_id}] {row['title']} +¥{amt:.2f}"
            old_note = str(exp_row.get("note") or "").strip()
            new_note = f"{old_note}; {append_note}" if old_note else append_note
            conn.execute(
                "UPDATE monthly_expenses SET misc_cost = ?, note = ?, updated_at = ? WHERE month = ?",
                (new_misc, new_note[:500], ts, exp_m),
            )
            posted_ref = f"pnl:{exp_m}:misc_cost:+{amt:.2f}"
        else:
            loss_date = ts[:10]
            loss_qty = round(float(row["loss_qty"] or 0.0), 2) or 1.0
            batch_id = row["batch_id"]
            if batch_id:
                b = conn.execute("SELECT * FROM inventory_batches WHERE id = ?", (int(batch_id),)).fetchone()
                if b:
                    rem = float(b["remaining_qty"] or 0.0)
                    deduct = min(rem, loss_qty) if rem > 0 else 0.0
                    new_rem = round(max(0.0, rem - deduct), 2)
                    new_status = "CLEARED" if new_rem <= 0.001 else b["status"]
                    conn.execute(
                        "UPDATE inventory_batches SET remaining_qty = ?, status = ? WHERE id = ?",
                        (new_rem, new_status, int(batch_id)),
                    )
                    target_batch_id = int(batch_id)
                else:
                    target_batch_id = None
            else:
                target_batch_id = None

            if target_batch_id is None:
                # Virtual cleared batch with total_cost=0 so purchase_cost is never double-counted
                cur_b = conn.execute(
                    """
                    INSERT INTO inventory_batches (
                        item_name, category, weight_qty, remaining_qty, unit, unit_cost, total_cost,
                        purchase_date, shelf_life_days, expiry_date, status, note, created_at
                    ) VALUES (?, '水果', ?, 0.0, '份', ?, 0.0, ?, 1, ?, 'CLEARED', ?, ?)
                    """,
                    (
                        f"OA报损-{row['title'][:40]}",
                        loss_qty,
                        round(amt / loss_qty, 2),
                        loss_date,
                        loss_date,
                        f"OA审批#{approval_id} 自动关联虚拟批次（不重复计入进货成本）",
                        ts,
                    ),
                )
                target_batch_id = int(cur_b.lastrowid)

            cur_s = conn.execute(
                """
                INSERT INTO shrinkage_records (batch_id, item_name, loss_qty, unit_cost, loss_amount, loss_date, reason, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    target_batch_id,
                    row["title"][:80],
                    loss_qty,
                    round(amt / loss_qty, 2),
                    amt,
                    loss_date,
                    f"OA大额报损审批#{approval_id}：{row['description'] or clean_note}"[:200],
                    ts,
                ),
            )
            posted_ref = f"shrinkage:{cur_s.lastrowid}"

    conn.execute(
        """
        UPDATE oa_approvals
        SET status = ?, reviewer_id = ?, reviewer_name = ?, review_note = ?, reviewed_at = ?, posted_ref = ?
        WHERE id = ?
        """,
        (decision, int(actor_user["id"]), actor_user["display_name"], clean_note, ts, posted_ref, int(approval_id)),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="approval_approve" if decision == "APPROVED" else "approval_reject",
        target=f"apr#{approval_id}",
        summary=(
            f"同意并自动入账 {row['title']} ¥{amt:.2f}（{posted_ref}）"
            if decision == "APPROVED"
            else f"驳回 {row['title']} ¥{amt:.2f}：{clean_note}"
        ),
        client_ip=client_ip,
    )
    return dict(conn.execute("SELECT * FROM oa_approvals WHERE id = ?", (int(approval_id),)).fetchone())


# -------------------- 5. Announcements & Mandatory Read Receipts --------------------


def list_announcements(conn: sqlite3.Connection, user: dict[str, Any]) -> dict[str, Any]:
    is_mgr = can_manage_oa(user)
    uid = int(user["id"])
    rows = conn.execute(
        "SELECT * FROM oa_announcements ORDER BY is_pinned DESC, id DESC LIMIT 60"
    ).fetchall()
    active_users = [
        dict(u)
        for u in conn.execute("SELECT id, username, display_name FROM users WHERE is_active = 1 ORDER BY id ASC").fetchall()
    ]
    user_map = {int(u["id"]): u for u in active_users}
    reads_rows = conn.execute("SELECT announcement_id, user_id, read_at FROM oa_announcement_reads").fetchall()
    reads_by_ann: dict[int, dict[int, str]] = {}
    for rr in reads_rows:
        reads_by_ann.setdefault(int(rr["announcement_id"]), {})[int(rr["user_id"])] = rr["read_at"]

    items = []
    unread_count = 0
    for r in rows:
        aid = int(r["id"])
        rmap = reads_by_ann.get(aid, {})
        is_read = uid in rmap
        if not is_read and bool(r["require_confirm"]):
            unread_count += 1
        item = {
            "id": aid,
            "title": r["title"],
            "content": r["content"],
            "require_confirm": bool(r["require_confirm"]),
            "is_pinned": bool(r["is_pinned"]),
            "created_by_name": r["created_by_name"],
            "created_at": r["created_at"],
            "is_read": is_read,
            "my_read_at": rmap.get(uid, ""),
            "read_count": len([x for x in rmap.keys() if x in user_map]),
            "total_users": len(active_users),
        }
        if is_mgr:
            item["read_users"] = [
                {"user_id": u["id"], "display_name": u["display_name"], "username": u["username"], "read_at": rmap[u["id"]]}
                for u in active_users
                if u["id"] in rmap
            ]
            item["unread_users"] = [
                {"user_id": u["id"], "display_name": u["display_name"], "username": u["username"]}
                for u in active_users
                if u["id"] not in rmap
            ]
        items.append(item)
    return {"items": items, "unread_count": unread_count}


def create_announcement(
    conn: sqlite3.Connection,
    *,
    title: str,
    content: str,
    require_confirm: bool = True,
    is_pinned: bool = False,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    clean_title = str(title or "").strip()
    clean_content = str(content or "").strip()
    if not clean_title or not clean_content:
        raise ValueError("公告标题与正文均不能为空")
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO oa_announcements (
            title, content, require_confirm, is_pinned, created_by, created_by_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (clean_title[:120], clean_content[:2000], 1 if require_confirm else 0, 1 if is_pinned else 0, int(actor_user["id"]), actor_user["display_name"], ts),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="announcement_create",
        target=clean_title[:60],
        summary=f"发布公告（{'需全员确认' if require_confirm else '常规通知'}）",
        client_ip=client_ip,
    )
    return dict(conn.execute("SELECT * FROM oa_announcements WHERE id = ?", (cur.lastrowid,)).fetchone())


def ack_announcement(
    conn: sqlite3.Connection,
    announcement_id: int,
    *,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT title FROM oa_announcements WHERE id = ?", (int(announcement_id),)).fetchone()
    if not row:
        raise LookupError("公告不存在")
    ts = now_str()
    conn.execute(
        """
        INSERT INTO oa_announcement_reads (announcement_id, user_id, read_at)
        VALUES (?, ?, ?)
        ON CONFLICT(announcement_id, user_id) DO NOTHING
        """,
        (int(announcement_id), int(actor_user["id"]), ts),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="announcement_ack",
        target=row["title"][:60],
        summary="确认已阅读并知晓公告",
        client_ip=client_ip,
    )
    return {"ok": True, "announcement_id": int(announcement_id), "read_at": ts}


def delete_announcement(
    conn: sqlite3.Connection,
    announcement_id: int,
    *,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT title FROM oa_announcements WHERE id = ?", (int(announcement_id),)).fetchone()
    if not row:
        raise LookupError("公告不存在")
    conn.execute("DELETE FROM oa_announcements WHERE id = ?", (int(announcement_id),))
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="announcement_del",
        target=row["title"][:60],
        summary="删除公告",
        client_ip=client_ip,
    )
    return {"ok": True}


# -------------------- 6. Restock & Consumables Requests --------------------


def list_restock_requests(conn: sqlite3.Connection, status: str = "") -> dict[str, Any]:
    clauses = ["1=1"]
    params: list[Any] = []
    if status in ("PENDING", "PURCHASED"):
        clauses.append("status = ?")
        params.append(status)
    rows = conn.execute(
        f"""
        SELECT * FROM oa_restock_requests
        WHERE {' AND '.join(clauses)}
        ORDER BY CASE WHEN status='PENDING' THEN 0 ELSE 1 END,
                 CASE WHEN urgency='urgent' THEN 0 ELSE 1 END,
                 id DESC
        LIMIT 120
        """,
        params,
    ).fetchall()
    items = [dict(r) for r in rows]
    pending_count = int(conn.execute("SELECT COUNT(*) FROM oa_restock_requests WHERE status = 'PENDING'").fetchone()[0])
    return {"items": items, "pending_count": pending_count}


def create_restock_request(
    conn: sqlite3.Connection,
    *,
    item_name: str,
    category: str = "水果",
    urgency: str = "normal",
    note: str = "",
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    clean_name = str(item_name or "").strip()
    if not clean_name:
        raise ValueError("缺货品名不能为空")
    clean_urg = "urgent" if urgency == "urgent" else "normal"
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO oa_restock_requests (
            item_name, category, urgency, note, status, reported_by, reported_by_name,
            created_at, purchased_by, purchased_by_name, purchased_at
        ) VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?, NULL, '', '')
        """,
        (clean_name[:120], str(category or "水果").strip()[:32], clean_urg, str(note or "").strip()[:300], int(actor_user["id"]), actor_user["display_name"], ts),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="restock_create",
        target=clean_name[:60],
        summary=f"提报缺货/耗材（{category}，{'急需' if clean_urg == 'urgent' else '常规'}）",
        client_ip=client_ip,
    )
    return dict(conn.execute("SELECT * FROM oa_restock_requests WHERE id = ?", (cur.lastrowid,)).fetchone())


def mark_restock_purchased(
    conn: sqlite3.Connection,
    request_id: int,
    *,
    actor_user: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM oa_restock_requests WHERE id = ?", (int(request_id),)).fetchone()
    if not row:
        raise LookupError("缺货提报单不存在")
    ts = now_str()
    conn.execute(
        "UPDATE oa_restock_requests SET status = 'PURCHASED', purchased_by = ?, purchased_by_name = ?, purchased_at = ? WHERE id = ?",
        (int(actor_user["id"]), actor_user["display_name"], ts, int(request_id)),
    )
    write_business_audit(
        conn,
        actor_user=actor_user,
        module="oa",
        action="restock_purchased",
        target=row["item_name"][:60],
        summary="核销缺货采购待办为已采购",
        client_ip=client_ip,
    )
    return dict(conn.execute("SELECT * FROM oa_restock_requests WHERE id = ?", (int(request_id),)).fetchone())


# -------------------- 7. Personal Store Workspace Aggregator --------------------


def get_my_workspace(conn: sqlite3.Connection, user: dict[str, Any]) -> dict[str, Any]:
    today = date.today()
    today_str = today.isoformat()
    uid = int(user["id"])
    att = get_attendance_overview(conn, user, month=today.strftime("%Y-%m"))
    ann = list_announcements(conn, user)
    unread_anns = [a for a in ann["items"] if not a["is_read"] and a["require_confirm"]]
    sop = get_sop_checklist(conn, sop_date=today_str)
    handovers = list_handovers(conn, status="OPEN")
    my_shifts = [
        {
            "shift_date": r["shift_date"],
            "shift_slot": r["shift_slot"],
            "shift_label": SHIFT_SLOT_LABELS.get(r["shift_slot"], r["shift_slot"]),
            "note": r["note"] or "",
        }
        for r in conn.execute(
            """
            SELECT shift_date, shift_slot, note
            FROM oa_shifts
            WHERE user_id = ? AND shift_date BETWEEN ? AND ?
            ORDER BY shift_date ASC, shift_slot ASC
            """,
            (uid, today_str, (today + timedelta(days=1)).isoformat()),
        ).fetchall()
    ]
    pending_restock = int(conn.execute("SELECT COUNT(*) FROM oa_restock_requests WHERE status = 'PENDING'").fetchone()[0])
    pending_approvals = int(conn.execute("SELECT COUNT(*) FROM oa_approvals WHERE status = 'PENDING'").fetchone()[0])

    return {
        "as_of_date": today_str,
        "unread_announcements": unread_anns,
        "unread_count": ann["unread_count"],
        "active_shift": att["active_shift"],
        "my_total_hours": att["my_total_hours"],
        "my_shifts": my_shifts,
        "sop": sop,
        "open_handovers": handovers[:12],
        "pending_restock_count": pending_restock,
        "pending_approvals_count": pending_approvals if can_manage_oa(user) else 0,
    }


def get_oa_badge_counts(conn: sqlite3.Connection, user: dict[str, Any]) -> dict[str, int]:
    uid = int(user["id"])
    unread_ann = int(
        conn.execute(
            """
            SELECT COUNT(*) FROM oa_announcements a
            WHERE a.require_confirm = 1
              AND NOT EXISTS (
                  SELECT 1 FROM oa_announcement_reads r
                  WHERE r.announcement_id = a.id AND r.user_id = ?
              )
            """,
            (uid,),
        ).fetchone()[0]
    )
    open_ho = int(conn.execute("SELECT COUNT(*) FROM oa_handovers WHERE status = 'OPEN'").fetchone()[0])
    pending_restock = int(conn.execute("SELECT COUNT(*) FROM oa_restock_requests WHERE status = 'PENDING'").fetchone()[0])
    pending_approvals = 0
    if can_manage_oa(user):
        pending_approvals = int(conn.execute("SELECT COUNT(*) FROM oa_approvals WHERE status = 'PENDING'").fetchone()[0])
    total = unread_ann + pending_approvals + (pending_restock if can_manage_oa(user) else 0)
    return {
        "unread_announcements": unread_ann,
        "open_handovers": open_ho,
        "pending_restock": pending_restock,
        "pending_approvals": pending_approvals,
        "oa_badge_total": total,
    }
