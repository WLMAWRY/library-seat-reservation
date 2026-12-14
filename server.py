#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
图书馆座位预约管理系统 · 后端服务
------------------------------------------------
零第三方依赖：Python 标准库 HTTP 服务 + SQLite 数据库
启动：python server.py            默认 http://127.0.0.1:8000
      python server.py --host 0.0.0.0   允许局域网其他电脑访问
"""

import argparse
import datetime
import hashlib
import json
import mimetypes
import os
import re
import secrets
import socket
import sqlite3
import sys
import threading
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.path.join(DATA_DIR, "library.db")
os.makedirs(DATA_DIR, exist_ok=True)

# ---------------------------------------------------------------- 业务配置
TZ = datetime.timezone(datetime.timedelta(hours=8))
OPEN_HOUR, CLOSE_HOUR = 8, 22          # 开馆时间 08:00 - 22:00
MAX_HOURS_PER_DAY = 4                  # 每人每天最多预约小时数
MAX_ACTIVE_PER_DAY = 2                 # 每人每天最多有效预约数
CHECKIN_BEFORE_MIN = 15                # 可提前签到分钟数
CHECKIN_AFTER_MIN = 30                 # 迟到签到宽限分钟数
MIN_CREDIT = 60                        # 可预约的最低信用分
MAX_DAYS_AHEAD = 7                     # 最多可预约未来 N 天
NOSHOW_PENALTY = 10                    # 违约扣分
FINISH_BONUS = 1                       # 正常履约加分


# ---------------------------------------------------------------- 时间工具
def now():
    return datetime.datetime.now(TZ)


def today():
    return now().date()


def today_str():
    return today().isoformat()


def now_float():
    n = now()
    return n.hour + n.minute / 60.0 + n.second / 3600.0


def slot_text(hour):
    return "%02d:00" % hour


def ts():
    return now().strftime("%Y-%m-%dT%H:%M:%S")


# ---------------------------------------------------------------- 数据库
SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_no TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student',
  credit INTEGER NOT NULL DEFAULT 100,
  noshow_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  floor TEXT NOT NULL,
  description TEXT DEFAULT '',
  rows INTEGER NOT NULL,
  cols INTEGER NOT NULL,
  prefix TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS seats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  row INTEGER NOT NULL,
  col INTEGER NOT NULL,
  has_power INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'normal'
);
CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  seat_id INTEGER NOT NULL REFERENCES seats(id),
  date TEXT NOT NULL,
  start INTEGER NOT NULL,
  end INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked',
  created_at TEXT NOT NULL,
  checkin_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_res_date ON reservations(date);
CREATE INDEX IF NOT EXISTS idx_res_seat ON reservations(seat_id, date);
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL
);
"""


def connect():
    con = sqlite3.connect(DB_PATH, timeout=15)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA foreign_keys=ON")
    return con


def hash_pw(password, salt=None):
    salt = salt or secrets.token_hex(8)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120000)
    return "%s$%s" % (salt, dk.hex())


def check_pw(password, stored):
    try:
        salt, digest = stored.split("$", 1)
    except ValueError:
        return False
    calc = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120000).hex()
    return secrets.compare_digest(calc, digest)


def user_payload(row):
    return {
        "id": row["id"],
        "student_no": row["student_no"],
        "name": row["name"],
        "role": row["role"],
        "credit": row["credit"],
        "noshow_count": row["noshow_count"],
    }


# ---------------------------------------------------------------- 初始化与演示数据
ROOM_SEEDS = [
    ("一楼综合自习区", "1F", "开放式自习区，允许轻声讨论", 6, 8, "A", 0),
    ("二楼静音自习区", "2F", "全静音区域，禁止交谈与外放", 6, 8, "B", 0),
    ("三楼电子阅览区", "3F", "配备电源插座与网络接口", 4, 6, "C", 1),
]


def seed(con):
    stamp = ts()
    demo_users = [
        ("admin", "王老师", "admin123", "admin", 100, 0),
        ("2023001", "张三", "123456", "student", 100, 0),
        ("2023002", "李四", "123456", "student", 96, 1),
        ("2023003", "王五", "123456", "student", 100, 0),
        ("2023004", "赵六", "123456", "student", 55, 4),
        ("2023005", "孙七", "123456", "student", 88, 2),
    ]
    for no, name, pw, role, credit, noshow in demo_users:
        con.execute(
            "INSERT INTO users(student_no,name,password,role,credit,noshow_count,created_at)"
            " VALUES(?,?,?,?,?,?,?)",
            (no, name, hash_pw(pw), role, credit, noshow, stamp),
        )

    for name, floor, desc, rows, cols, prefix, power in ROOM_SEEDS:
        cur = con.execute(
            "INSERT INTO rooms(name,floor,description,rows,cols,prefix) VALUES(?,?,?,?,?,?)",
            (name, floor, desc, rows, cols, prefix),
        )
        room_id = cur.lastrowid
        idx = 0
        for r in range(rows):
            for c in range(cols):
                idx += 1
                con.execute(
                    "INSERT INTO seats(room_id,code,row,col,has_power,status) VALUES(?,?,?,?,?,?)",
                    (room_id, "%s-%02d" % (prefix, idx), r + 1, c + 1, power, "normal"),
                )
    # 三楼留两个座位做设备检修示例
    con.execute("UPDATE seats SET status='disabled' WHERE code IN ('C-05','C-12')")

    articles = [
        ("期末复习季座位预约说明",
         "12 月 15 日起进入期末复习高峰，馆内座位需提前预约。每人每天最多预约 4 小时、2 个时段，"
         "请务必在预约开始后 30 分钟内到馆签到，超时未签到将记为违约并扣减信用分 10 分，"
         "连续违约将暂停预约权限。"),
        ("三楼电子阅览区设备维护通知",
         "三楼 C-05、C-12 座位电源模块检修中，暂不可预约，预计本周内恢复使用，给您带来不便敬请谅解。"),
    ]
    for title, content in articles:
        con.execute(
            "INSERT INTO announcements(title,content,author,created_at) VALUES(?,?,?,?)",
            (title, content, "图书馆管理员", stamp),
        )

    # ---- 演示预约数据
    def seat_id(code):
        row = con.execute("SELECT id FROM seats WHERE code=?", (code,)).fetchone()
        return row["id"] if row else None

    def uid(no):
        row = con.execute("SELECT id FROM users WHERE student_no=?", (no,)).fetchone()
        return row["id"] if row else None

    t = today()
    d0 = t.isoformat()
    d1 = (t + datetime.timedelta(days=1)).isoformat()
    d2 = (t + datetime.timedelta(days=2)).isoformat()

    demo_res = []
    nf, hr = now_float(), int(now_float())
    # 今天：一条已结束、一条正在使用、一条稍后待签到，时段随启动时间自适应
    if hr >= OPEN_HOUR + 2:
        demo_res.append(("2023005", "B-11", d0, hr - 2, hr, "completed", stamp))
    if OPEN_HOUR + 1 <= hr <= CLOSE_HOUR - 2:
        demo_res.append(("2023003", "A-20", d0, hr, hr + 2, "checked_in", stamp))
    if hr + 2 <= CLOSE_HOUR:
        demo_res.append(("2023002", "B-05", d0, hr + 1, min(hr + 3, CLOSE_HOUR), "booked", stamp))
    demo_res += [
        ("2023001", "B-07", d1, 9, 12, "booked", stamp),
        ("2023003", "C-02", d1, 13, 15, "booked", stamp),
        ("2023002", "A-03", d1, 18, 20, "booked", stamp),
        ("2023004", "B-14", d2, 8, 10, "booked", stamp),
    ]
    for no, code, date, s, e, status, created in demo_res:
        sid, user_id = seat_id(code), uid(no)
        if sid and user_id:
            con.execute(
                "INSERT INTO reservations(user_id,seat_id,date,start,end,status,created_at)"
                " VALUES(?,?,?,?,?,?,?)",
                (user_id, sid, date, s, e, status, created),
            )

    # 历史履约记录，用于近 7 日趋势
    history_seats = ["A-05", "A-13", "A-22", "B-03", "B-09", "B-17", "C-04", "C-09", "A-31", "B-26"]
    history_users = ["2023001", "2023002", "2023003", "2023005"]
    for i in range(1, 7):
        d = (t - datetime.timedelta(days=i)).isoformat()
        for j in range(0, 4 - (i % 3)):
            no = history_users[(i + j) % len(history_users)]
            code = history_seats[(i * 3 + j) % len(history_seats)]
            sid, user_id = seat_id(code), uid(no)
            if sid and user_id:
                con.execute(
                    "INSERT INTO reservations(user_id,seat_id,date,start,end,status,created_at)"
                    " VALUES(?,?,?,?,?,?,?)",
                    (user_id, sid, d, 9 + j, 11 + j, "completed", stamp),
                )


def init_db():
    con = connect()
    con.executescript(SCHEMA)
    con.commit()
    if con.execute("SELECT COUNT(*) c FROM users").fetchone()["c"] == 0:
        seed(con)
        con.commit()
    con.close()


# ---------------------------------------------------------------- 懒结算
def settle(con):
    """把过期未签到的预约判为违约、把已结束的签到预约判为完成。"""
    t = today_str()
    nf = now_float()
    rows = con.execute(
        "SELECT id,user_id,date,start,end,status FROM reservations"
        " WHERE status IN ('booked','checked_in')"
    ).fetchall()
    for r in rows:
        if r["status"] == "booked":
            expired = (r["date"] < t) or (r["date"] == t and nf > r["start"] + CHECKIN_AFTER_MIN / 60.0)
            if expired:
                cur = con.execute(
                    "UPDATE reservations SET status='noshow' WHERE id=? AND status='booked'",
                    (r["id"],),
                )
                if cur.rowcount:
                    con.execute(
                        "UPDATE users SET credit=MAX(0, credit-?), noshow_count=noshow_count+1 WHERE id=?",
                        (NOSHOW_PENALTY, r["user_id"]),
                    )
        else:
            finished = (r["date"] < t) or (r["date"] == t and nf >= r["end"])
            if finished:
                cur = con.execute(
                    "UPDATE reservations SET status='completed' WHERE id=? AND status='checked_in'",
                    (r["id"],),
                )
                if cur.rowcount:
                    con.execute(
                        "UPDATE users SET credit=MIN(100, credit+?) WHERE id=?",
                        (FINISH_BONUS, r["user_id"]),
                    )
    con.commit()


RES_SQL = """
SELECT r.*, s.code AS seat_code, s.has_power AS seat_power,
       rm.id AS room_id, rm.name AS room_name, rm.floor AS room_floor,
       u.name AS user_name, u.student_no, u.credit AS user_credit
FROM reservations r
JOIN seats s ON s.id = r.seat_id
JOIN rooms rm ON rm.id = s.room_id
JOIN users u ON u.id = r.user_id
"""


def res_payload(r):
    return {
        "id": r["id"],
        "date": r["date"],
        "start": r["start"],
        "end": r["end"],
        "time_text": "%s-%s" % (slot_text(r["start"]), slot_text(r["end"])),
        "status": r["status"],
        "created_at": r["created_at"],
        "checkin_at": r["checkin_at"],
        "seat_id": r["seat_id"],
        "seat_code": r["seat_code"],
        "seat_power": r["seat_power"],
        "room_id": r["room_id"],
        "room_name": r["room_name"],
        "room_floor": r["room_floor"],
        "user_id": r["user_id"],
        "user_name": r["user_name"],
        "student_no": r["student_no"],
        "user_credit": r["user_credit"],
    }


# ---------------------------------------------------------------- 路由框架
class ApiError(Exception):
    def __init__(self, code, msg):
        self.code = code
        self.msg = msg


ROUTES = []


def route(method, pattern, auth=True, admin=False):
    def deco(fn):
        ROUTES.append({
            "method": method,
            "re": re.compile("^" + pattern + "$"),
            "fn": fn,
            "auth": auth,
            "admin": admin,
        })
        return fn

    return deco


SESSIONS = {}          # token -> user_id
SESSIONS_LOCK = threading.Lock()


# ---------------------------------------------------------------- 认证类接口
@route("POST", r"/api/login", auth=False)
def api_login(h, m, body, user):
    no = str(body.get("student_no") or "").strip()
    pw = str(body.get("password") or "")
    if not no or not pw:
        raise ApiError(400, "请输入学号和密码")
    con = connect()
    try:
        row = con.execute("SELECT * FROM users WHERE student_no=?", (no,)).fetchone()
    finally:
        con.close()
    if not row or not check_pw(pw, row["password"]):
        raise ApiError(401, "学号或密码不正确")
    token = secrets.token_hex(16)
    with SESSIONS_LOCK:
        SESSIONS[token] = row["id"]
    return {"token": token, "user": user_payload(row)}


@route("POST", r"/api/register", auth=False)
def api_register(h, m, body, user):
    no = str(body.get("student_no") or "").strip()
    name = str(body.get("name") or "").strip()
    pw = str(body.get("password") or "")
    if not re.fullmatch(r"[0-9A-Za-z]{4,20}", no):
        raise ApiError(400, "学号需为 4-20 位字母或数字")
    if not name or len(name) > 20:
        raise ApiError(400, "请填写姓名（20 字以内）")
    if len(pw) < 6:
        raise ApiError(400, "密码至少 6 位")
    con = connect()
    try:
        if con.execute("SELECT 1 FROM users WHERE student_no=?", (no,)).fetchone():
            raise ApiError(409, "该学号已注册")
        con.execute(
            "INSERT INTO users(student_no,name,password,role,created_at) VALUES(?,?,?,'student',?)",
            (no, name, hash_pw(pw), ts()),
        )
        con.commit()
        row = con.execute("SELECT * FROM users WHERE student_no=?", (no,)).fetchone()
    finally:
        con.close()
    token = secrets.token_hex(16)
    with SESSIONS_LOCK:
        SESSIONS[token] = row["id"]
    return {"token": token, "user": user_payload(row)}


@route("POST", r"/api/logout")
def api_logout(h, m, body, user):
    with SESSIONS_LOCK:
        SESSIONS.pop(h.token, None)
    return {"ok": True}


@route("POST", r"/api/password")
def api_change_password(h, m, body, user):
    old = str(body.get("old_password") or "")
    new = str(body.get("new_password") or "")
    if not old or not new:
        raise ApiError(400, "请填写当前密码和新密码")
    if len(new) < 6:
        raise ApiError(400, "新密码至少 6 位")
    if len(new) > 32:
        raise ApiError(400, "新密码不超过 32 位")
    con = connect()
    try:
        row = con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
        if not row or not check_pw(old, row["password"]):
            raise ApiError(400, "当前密码不正确")
        if check_pw(new, row["password"]):
            raise ApiError(400, "新密码不能与当前密码相同")
        con.execute("UPDATE users SET password=? WHERE id=?", (hash_pw(new), user["id"]))
        con.commit()
    finally:
        con.close()
    return {"ok": True}


@route("GET", r"/api/me")
def api_me(h, m, body, user):
    con = connect()
    try:
        settle(con)
        row = con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
        d = today_str()
        active = con.execute(
            "SELECT COUNT(*) c FROM reservations WHERE user_id=? AND date=? AND status IN ('booked','checked_in')",
            (user["id"], d),
        ).fetchone()["c"]
        total = con.execute(
            "SELECT COUNT(*) c FROM reservations WHERE user_id=? AND status IN ('completed','checked_in')",
            (user["id"],),
        ).fetchone()["c"]
    finally:
        con.close()
    data = user_payload(row)
    data["today_active"] = active
    data["finished_total"] = total
    return data


@route("GET", r"/api/config", auth=False)
def api_config(h, m, body, user):
    return {
        "open_hour": OPEN_HOUR,
        "close_hour": CLOSE_HOUR,
        "max_hours_per_day": MAX_HOURS_PER_DAY,
        "max_active_per_day": MAX_ACTIVE_PER_DAY,
        "checkin_before": CHECKIN_BEFORE_MIN,
        "checkin_after": CHECKIN_AFTER_MIN,
        "min_credit": MIN_CREDIT,
        "max_days_ahead": MAX_DAYS_AHEAD,
        "today": today_str(),
        "now_hour": round(now_float(), 2),
        "is_open": OPEN_HOUR <= now_float() < CLOSE_HOUR,
    }


# ---------------------------------------------------------------- 公共数据
@route("GET", r"/api/rooms")
def api_rooms(h, m, body, user):
    con = connect()
    try:
        settle(con)
        rooms = con.execute("SELECT * FROM rooms ORDER BY id").fetchall()
        d, nf = today_str(), now_float()
        out = []
        for rm in rooms:
            total = con.execute(
                "SELECT COUNT(*) c FROM seats WHERE room_id=? AND status='normal'", (rm["id"],)
            ).fetchone()["c"]
            occupied = con.execute(
                "SELECT COUNT(DISTINCT s.id) c FROM reservations r JOIN seats s ON s.id=r.seat_id"
                " WHERE s.room_id=? AND r.date=? AND r.status IN ('booked','checked_in')"
                " AND r.start<=? AND r.end>?",
                (rm["id"], d, int(nf), nf),
            ).fetchone()["c"]
            item = dict(rm)
            item["total"] = total
            item["occupied_now"] = occupied
            out.append(item)
        return {"rooms": out}
    finally:
        con.close()


@route("GET", r"/api/announcements")
def api_announcements(h, m, body, user):
    con = connect()
    try:
        rows = con.execute(
            "SELECT * FROM announcements ORDER BY created_at DESC, id DESC LIMIT 20"
        ).fetchall()
        return {"list": [dict(r) for r in rows]}
    finally:
        con.close()


@route("GET", r"/api/seats", auth=False)
def api_seats(h, m, body, user):
    q = h.query
    try:
        room_id = int((q.get("room_id") or [0])[0])
        date = (q.get("date") or [today_str()])[0]
        start = int((q.get("start") or [OPEN_HOUR])[0])
        end = int((q.get("end") or [OPEN_HOUR + 1])[0])
    except ValueError:
        raise ApiError(400, "参数不正确")
    if start >= end:
        raise ApiError(400, "结束时间需晚于开始时间")

    con = connect()
    try:
        settle(con)
        seats = con.execute(
            "SELECT * FROM seats WHERE room_id=? ORDER BY row, col", (room_id,)
        ).fetchall()
        taken = {}
        rows = con.execute(
            "SELECT seat_id, user_id FROM reservations WHERE date=?"
            " AND status IN ('booked','checked_in') AND start<? AND end>?",
            (date, end, start),
        ).fetchall()
        for r in rows:
            taken[r["seat_id"]] = r["user_id"]

        out = []
        free = 0
        for s in seats:
            if s["status"] != "normal":
                st = "disabled"
            elif s["id"] in taken:
                st = "mine" if user and taken[s["id"]] == user["id"] else "occupied"
            else:
                st = "free"
                free += 1
            out.append({
                "id": s["id"],
                "code": s["code"],
                "row": s["row"],
                "col": s["col"],
                "has_power": s["has_power"],
                "status": st,
            })
        return {
            "date": date,
            "start": start,
            "end": end,
            "seats": out,
            "summary": {"total": len(seats), "free": free,
                        "occupied": len(seats) - free - sum(1 for s in out if s["status"] == "disabled")},
        }
    finally:
        con.close()


# ---------------------------------------------------------------- 预约
@route("POST", r"/api/reservations")
def api_create_reservation(h, m, body, user):
    try:
        seat_id = int(body.get("seat_id") or 0)
        date = str(body.get("date") or "")
        start = int(body.get("start") or 0)
        end = int(body.get("end") or 0)
    except (TypeError, ValueError):
        raise ApiError(400, "参数不正确")

    try:
        d = datetime.date.fromisoformat(date)
    except ValueError:
        raise ApiError(400, "日期格式不正确")
    if d < today():
        raise ApiError(400, "不能预约过去的日期")
    if d > today() + datetime.timedelta(days=MAX_DAYS_AHEAD - 1):
        raise ApiError(400, "最多可预约未来 %d 天内的座位" % MAX_DAYS_AHEAD)
    if not (OPEN_HOUR <= start < end <= CLOSE_HOUR):
        raise ApiError(400, "预约时段需在 %s-%s 之间" % (slot_text(OPEN_HOUR), slot_text(CLOSE_HOUR)))
    if end - start > 4:
        raise ApiError(400, "单次预约最长 4 小时")
    if d == today() and start <= now_float():
        raise ApiError(400, "该时段已开始，请选择更晚的时段")

    con = connect()
    try:
        settle(con)
        u = con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
        if u["credit"] < MIN_CREDIT:
            raise ApiError(403, "信用分低于 %d 分，暂不能预约座位" % MIN_CREDIT)
        seat = con.execute(
            "SELECT s.*, rm.name room_name FROM seats s JOIN rooms rm ON rm.id=s.room_id WHERE s.id=?",
            (seat_id,),
        ).fetchone()
        if not seat:
            raise ApiError(404, "座位不存在")
        if seat["status"] != "normal":
            raise ApiError(409, "该座位暂不可用")

        agg = con.execute(
            "SELECT COUNT(*) c, COALESCE(SUM(end-start),0) hs FROM reservations"
            " WHERE user_id=? AND date=? AND status IN ('booked','checked_in')",
            (user["id"], date),
        ).fetchone()
        if agg["c"] >= MAX_ACTIVE_PER_DAY:
            raise ApiError(400, "每天最多预约 %d 个时段" % MAX_ACTIVE_PER_DAY)
        if agg["hs"] + (end - start) > MAX_HOURS_PER_DAY:
            raise ApiError(400, "每天累计预约不能超过 %d 小时" % MAX_HOURS_PER_DAY)

        if con.execute(
            "SELECT 1 FROM reservations WHERE seat_id=? AND date=?"
            " AND status IN ('booked','checked_in') AND start<? AND end>?",
            (seat_id, date, end, start),
        ).fetchone():
            raise ApiError(409, "该座位在所选时段已被他人预约")
        if con.execute(
            "SELECT 1 FROM reservations WHERE user_id=? AND date=?"
            " AND status IN ('booked','checked_in') AND start<? AND end>?",
            (user["id"], date, end, start),
        ).fetchone():
            raise ApiError(409, "你在该时段已有其他预约")

        cur = con.execute(
            "INSERT INTO reservations(user_id,seat_id,date,start,end,status,created_at)"
            " VALUES(?,?,?,?,?,'booked',?)",
            (user["id"], seat_id, date, start, end, ts()),
        )
        rid = cur.lastrowid
        con.commit()
        row = con.execute(RES_SQL + " WHERE r.id=?", (rid,)).fetchone()
        return res_payload(row)
    finally:
        con.close()


@route("GET", r"/api/reservations/my")
def api_my_reservations(h, m, body, user):
    con = connect()
    try:
        settle(con)
        rows = con.execute(
            RES_SQL + " WHERE r.user_id=? ORDER BY r.date DESC, r.start DESC LIMIT 100",
            (user["id"],),
        ).fetchall()
        return {"list": [res_payload(r) for r in rows], "today": today_str()}
    finally:
        con.close()


@route("POST", r"/api/reservations/(\d+)/checkin")
def api_checkin(h, m, body, user):
    rid = int(m.group(1))
    con = connect()
    try:
        settle(con)
        r = con.execute("SELECT * FROM reservations WHERE id=?", (rid,)).fetchone()
        if not r:
            raise ApiError(404, "预约不存在")
        if r["user_id"] != user["id"] and user["role"] != "admin":
            raise ApiError(403, "无权操作该预约")
        if r["status"] == "checked_in":
            raise ApiError(400, "该预约已签到")
        if r["status"] != "booked":
            raise ApiError(400, "当前状态不可签到")
        if r["date"] != today_str():
            raise ApiError(400, "只能在预约当日签到")
        nf = now_float()
        if nf < r["start"] - CHECKIN_BEFORE_MIN / 60.0:
            raise ApiError(400, "还未到签到时间，可在预约前 %d 分钟签到" % CHECKIN_BEFORE_MIN)
        if nf > r["start"] + CHECKIN_AFTER_MIN / 60.0:
            raise ApiError(400, "已超过签到时限，座位将被释放")
        con.execute(
            "UPDATE reservations SET status='checked_in', checkin_at=? WHERE id=? AND status='booked'",
            (ts(), rid),
        )
        con.commit()
        row = con.execute(RES_SQL + " WHERE r.id=?", (rid,)).fetchone()
        return res_payload(row)
    finally:
        con.close()


@route("POST", r"/api/reservations/(\d+)/cancel")
def api_cancel(h, m, body, user):
    rid = int(m.group(1))
    con = connect()
    try:
        settle(con)
        r = con.execute("SELECT * FROM reservations WHERE id=?", (rid,)).fetchone()
        if not r:
            raise ApiError(404, "预约不存在")
        if r["user_id"] != user["id"] and user["role"] != "admin":
            raise ApiError(403, "无权操作该预约")
        if r["status"] != "booked":
            raise ApiError(400, "该预约不可取消")
        if r["date"] == today_str() and now_float() >= r["start"] and user["role"] != "admin":
            raise ApiError(400, "预约已开始，无法取消")
        con.execute("UPDATE reservations SET status='cancelled' WHERE id=?", (rid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


# ---------------------------------------------------------------- 管理端
@route("GET", r"/api/admin/stats", admin=True)
def api_admin_stats(h, m, body, user):
    con = connect()
    try:
        settle(con)
        d, nf = today_str(), now_float()
        total_seats = con.execute("SELECT COUNT(*) c FROM seats WHERE status='normal'").fetchone()["c"]
        today_res = con.execute(
            "SELECT COUNT(*) c FROM reservations WHERE date=? AND status!='cancelled'", (d,)
        ).fetchone()["c"]
        checked_in = con.execute(
            "SELECT COUNT(*) c FROM reservations WHERE date=? AND status='checked_in'", (d,)
        ).fetchone()["c"]
        occupied_now = con.execute(
            "SELECT COUNT(DISTINCT seat_id) c FROM reservations WHERE date=? AND status IN ('booked','checked_in')"
            " AND start<=? AND end>?",
            (d, int(nf), nf),
        ).fetchone()["c"]
        noshow_today = con.execute(
            "SELECT COUNT(*) c FROM reservations WHERE date=? AND status='noshow'", (d,)
        ).fetchone()["c"]
        users_total = con.execute("SELECT COUNT(*) c FROM users WHERE role='student'").fetchone()["c"]

        trend = []
        for i in range(6, -1, -1):
            dd = (today() - datetime.timedelta(days=i)).isoformat()
            c = con.execute(
                "SELECT COUNT(*) c FROM reservations WHERE date=? AND status!='cancelled'", (dd,)
            ).fetchone()["c"]
            trend.append({"date": dd[5:], "count": c})

        top = con.execute(
            "SELECT student_no,name,credit,noshow_count FROM users WHERE role='student'"
            " ORDER BY noshow_count DESC, credit ASC LIMIT 5"
        ).fetchall()

        today_list = con.execute(
            RES_SQL + " WHERE r.date=? AND r.status!='cancelled' ORDER BY r.start LIMIT 8", (d,)
        ).fetchall()

        return {
            "date": d,
            "total_seats": total_seats,
            "today_reservations": today_res,
            "checked_in": checked_in,
            "occupied_now": occupied_now,
            "noshow_today": noshow_today,
            "occupancy_rate": round(occupied_now * 100.0 / total_seats, 1) if total_seats else 0,
            "users_total": users_total,
            "trend": trend,
            "top_noshow": [dict(r) for r in top],
            "today_list": [res_payload(r) for r in today_list],
        }
    finally:
        con.close()


@route("GET", r"/api/admin/reservations", admin=True)
def api_admin_reservations(h, m, body, user):
    q = h.query
    date = (q.get("date") or [""])[0]
    status = (q.get("status") or [""])[0]
    room_id = (q.get("room_id") or [""])[0]
    kw = (q.get("keyword") or [""])[0].strip()

    sql = RES_SQL + " WHERE 1=1"
    args = []
    if date:
        sql += " AND r.date=?"
        args.append(date)
    if status:
        sql += " AND r.status=?"
        args.append(status)
    if room_id:
        sql += " AND rm.id=?"
        args.append(room_id)
    if kw:
        sql += " AND (u.student_no LIKE ? OR u.name LIKE ? OR s.code LIKE ?)"
        args += ["%" + kw + "%", "%" + kw + "%", "%" + kw + "%"]
    sql += " ORDER BY r.date DESC, r.start ASC LIMIT 300"

    con = connect()
    try:
        settle(con)
        rows = con.execute(sql, args).fetchall()
        return {"list": [res_payload(r) for r in rows]}
    finally:
        con.close()


@route("GET", r"/api/admin/seats", admin=True)
def api_admin_seats(h, m, body, user):
    q = h.query
    room_id = (q.get("room_id") or [""])[0]
    con = connect()
    try:
        settle(con)
        sql = ("SELECT s.*, rm.name room_name, rm.prefix,"
               " (SELECT COUNT(*) FROM reservations r WHERE r.seat_id=s.id"
               "  AND r.status IN ('booked','checked_in')) active_count"
               " FROM seats s JOIN rooms rm ON rm.id=s.room_id")
        args = []
        if room_id:
            sql += " WHERE s.room_id=?"
            args.append(room_id)
        sql += " ORDER BY rm.id, s.row, s.col"
        rows = con.execute(sql, args).fetchall()
        return {"list": [dict(r) for r in rows]}
    finally:
        con.close()


@route("POST", r"/api/admin/seats", admin=True)
def api_admin_add_seat(h, m, body, user):
    try:
        room_id = int(body.get("room_id") or 0)
        row = int(body.get("row") or 0)
        col = int(body.get("col") or 0)
    except (TypeError, ValueError):
        raise ApiError(400, "参数不正确")
    power = 1 if body.get("has_power") else 0
    con = connect()
    try:
        rm = con.execute("SELECT * FROM rooms WHERE id=?", (room_id,)).fetchone()
        if not rm:
            raise ApiError(404, "阅览室不存在")
        if not (1 <= row <= 20 and 1 <= col <= 20):
            raise ApiError(400, "行、列范围需在 1-20 之间")
        occupied = con.execute(
            "SELECT 1 FROM seats WHERE room_id=? AND row=? AND col=?", (room_id, row, col)
        ).fetchone()
        if occupied:
            raise ApiError(409, "该位置已有座位")
        idx = con.execute("SELECT COUNT(*) c FROM seats WHERE room_id=?", (room_id,)).fetchone()["c"] + 1
        code = "%s-%02d" % (rm["prefix"], idx)
        cur = con.execute(
            "INSERT INTO seats(room_id,code,row,col,has_power,status) VALUES(?,?,?,?,?,'normal')",
            (room_id, code, row, col, power),
        )
        con.commit()
        return {"id": cur.lastrowid, "code": code}
    finally:
        con.close()


@route("POST", r"/api/admin/seats/(\d+)/toggle", admin=True)
def api_admin_toggle_seat(h, m, body, user):
    sid = int(m.group(1))
    con = connect()
    try:
        s = con.execute("SELECT * FROM seats WHERE id=?", (sid,)).fetchone()
        if not s:
            raise ApiError(404, "座位不存在")
        new_status = "normal" if s["status"] == "disabled" else "disabled"
        if new_status == "disabled":
            # 停用座位时取消其未开始的预约并通知（这里直接取消）
            con.execute(
                "UPDATE reservations SET status='cancelled' WHERE seat_id=? AND status='booked'", (sid,)
            )
        con.execute("UPDATE seats SET status=? WHERE id=?", (new_status, sid))
        con.commit()
        return {"status": new_status}
    finally:
        con.close()


@route("DELETE", r"/api/admin/seats/(\d+)", admin=True)
def api_admin_delete_seat(h, m, body, user):
    sid = int(m.group(1))
    con = connect()
    try:
        if con.execute(
            "SELECT 1 FROM reservations WHERE seat_id=? AND status IN ('booked','checked_in')", (sid,)
        ).fetchone():
            raise ApiError(409, "该座位存在有效预约，请先停用或等待预约结束")
        con.execute("DELETE FROM seats WHERE id=?", (sid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


@route("POST", r"/api/admin/announcements", admin=True)
def api_admin_add_announcement(h, m, body, user):
    title = str(body.get("title") or "").strip()
    content = str(body.get("content") or "").strip()
    if not title or not content:
        raise ApiError(400, "标题和内容不能为空")
    con = connect()
    try:
        cur = con.execute(
            "INSERT INTO announcements(title,content,author,created_at) VALUES(?,?,?,?)",
            (title[:60], content[:1000], user["name"], ts()),
        )
        con.commit()
        return {"id": cur.lastrowid}
    finally:
        con.close()


@route("DELETE", r"/api/admin/announcements/(\d+)", admin=True)
def api_admin_delete_announcement(h, m, body, user):
    aid = int(m.group(1))
    con = connect()
    try:
        con.execute("DELETE FROM announcements WHERE id=?", (aid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


@route("GET", r"/api/admin/users", admin=True)
def api_admin_users(h, m, body, user):
    kw = (h.query.get("keyword") or [""])[0].strip()
    con = connect()
    try:
        settle(con)
        sql = ("SELECT u.*,"
               " (SELECT COUNT(*) FROM reservations r WHERE r.user_id=u.id AND r.status!='cancelled') total_res,"
               " (SELECT COUNT(*) FROM reservations r WHERE r.user_id=u.id AND r.status='noshow') noshow_res"
               " FROM users u WHERE u.role='student'")
        args = []
        if kw:
            sql += " AND (u.student_no LIKE ? OR u.name LIKE ?)"
            args += ["%" + kw + "%", "%" + kw + "%"]
        sql += " ORDER BY u.credit ASC, u.id"
        rows = con.execute(sql, args).fetchall()
        return {"list": [dict(r) for r in rows]}
    finally:
        con.close()


@route("POST", r"/api/admin/users/(\d+)/reset-credit", admin=True)
def api_admin_reset_credit(h, m, body, user):
    uid = int(m.group(1))
    con = connect()
    try:
        con.execute("UPDATE users SET credit=100, noshow_count=0 WHERE id=?", (uid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


# ---------------------------------------------------------------- HTTP 处理
class App(BaseHTTPRequestHandler):
    server_version = "LibSeat/1.0"
    protocol_version = "HTTP/1.1"

    # ---- 工具
    def json(self, data, code=200):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            raise ApiError(400, "请求内容格式错误")

    def current_user(self):
        auth = self.headers.get("Authorization") or ""
        token = auth[7:].strip() if auth.startswith("Bearer ") else ""
        self.token = token
        if not token:
            return None
        with SESSIONS_LOCK:
            uid = SESSIONS.get(token)
        if not uid:
            return None
        con = connect()
        try:
            row = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        finally:
            con.close()
        return dict(row) if row else None

    def serve_static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        rel = urllib.parse.unquote(path.lstrip("/"))
        full = os.path.normpath(os.path.join(STATIC_DIR, rel))
        if not full.startswith(os.path.normpath(STATIC_DIR)) or not os.path.isfile(full):
            body = b"404 Not Found"
            self.send_response(404)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    # ---- 分发
    def dispatch(self, method):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        self.query = urllib.parse.parse_qs(parsed.query)
        self.token = ""

        for r in ROUTES:
            if r["method"] != method:
                continue
            m = r["re"].match(path)
            if not m:
                continue
            try:
                user = self.current_user()
                if r["auth"] and not user:
                    raise ApiError(401, "登录已过期，请重新登录")
                if r["admin"] and user["role"] != "admin":
                    raise ApiError(403, "需要管理员权限")
                body = self.read_json() if method in ("POST", "PUT", "PATCH", "DELETE") else {}
                result = r["fn"](self, m, body, user)
                self.json(result if result is not None else {"ok": True})
            except ApiError as e:
                self.json({"error": e.msg}, e.code)
            except BrokenPipeError:
                pass
            except Exception:
                traceback.print_exc()
                self.json({"error": "服务器内部错误，请稍后重试"}, 500)
            return

        if path.startswith("/api/"):
            self.json({"error": "接口不存在"}, 404)
        else:
            self.serve_static(path)

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, fmt, *args):
        sys.stdout.write("[%s] %s %s\n" % (now().strftime("%H:%M:%S"), self.address_string(), fmt % args))


def find_free_port(start=8000):
    for p in range(start, start + 60):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("0.0.0.0", p))
                return p
            except OSError:
                continue
    return start


def local_ips():
    """取本机可用的局域网 IPv4 地址，供命令行提示用。"""
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.4)
        s.connect(("8.8.8.8", 80))
        ips.append(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127.") and ip not in ips and not ip.startswith("169.254."):
                ips.append(ip)
    except Exception:
        pass
    return ips


def main():
    ap = argparse.ArgumentParser(description="图书馆座位预约管理系统")
    ap.add_argument("--host", default="127.0.0.1", help="监听地址，局域网共享用 0.0.0.0")
    ap.add_argument("--port", type=int, default=0, help="端口，默认自动选择 8000 起")
    ap.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    args = ap.parse_args()

    init_db()
    port = args.port or find_free_port(8000)
    srv = ThreadingHTTPServer((args.host, port), App)
    url = "http://%s:%d" % ("127.0.0.1" if args.host == "0.0.0.0" else args.host, port)

    print("=" * 60)
    print("  图书馆座位预约管理系统 已启动")
    print("  本机访问:   " + url)
    if args.host == "0.0.0.0":
        ips = local_ips()
        if ips:
            for ip in ips:
                print("  局域网访问: http://%s:%d   <- 同一网络的其他电脑用这个" % (ip, port))
        else:
            print("  局域网访问: 未检测到局域网地址，请确认已连接 Wi-Fi 或网线")
        print("  若其他电脑打不开，请双击「开启局域网访问.bat」放行防火墙")
    print("  管理员: admin / admin123")
    print("  学  生: 2023001 / 123456")
    print("  按 Ctrl+C 停止服务")
    print("=" * 60)
    if args.open:
        import webbrowser
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止服务")
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
