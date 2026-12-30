from __future__ import annotations

import sqlite3
from datetime import date, timedelta

from app.database import create_db_backup, get_db, init_schema, now_str, update_settings
from app.ledger import save_daily_settlement
from app.scraper import DEFAULT_FAVORITE_FRUITS, generate_mock_market_rows, upsert_market_rows

DEFAULT_BOM_RECIPES = [
    {
        "name": "草莓蓝莓阳光三拼盒 (400g)",
        "box_spec": "450ml 高透锁鲜果切盒 + 冰袋",
        "packaging_cost": 0.0,
        "target_margin_pct": 52.0,
        "note": "门店人气招牌多拼，现切现装高复购款",
        "items": [
            {
                "fruit_name": "草莓",
                "market_fruit_name": "",
                "grams": 140.0,
                "price_per_kg": 48.0,
                "use_market_price": 0,
                "price_source": "manual",
                "process_loss_pct": 10.0,
            },
            {
                "fruit_name": "蓝莓",
                "market_fruit_name": "",
                "grams": 80.0,
                "price_per_kg": 92.0,
                "use_market_price": 0,
                "price_source": "manual",
                "process_loss_pct": 5.0,
            },
            {
                "fruit_name": "玉菇蜜瓜",
                "market_fruit_name": "",
                "grams": 180.0,
                "price_per_kg": 15.0,
                "use_market_price": 0,
                "price_source": "manual",
                "process_loss_pct": 30.0,
            },
        ],
    },
    {
        "name": "车厘子晴王轻奢双拼 (320g)",
        "box_spec": "精品方盒 + 冰袋 + 定制果叉",
        "packaging_cost": 0.0,
        "target_margin_pct": 50.0,
        "note": "高客单下午茶主力单品，无需剥皮损耗低",
        "items": [
            {
                "fruit_name": "车厘子",
                "market_fruit_name": "",
                "grams": 120.0,
                "price_per_kg": 116.0,
                "use_market_price": 0,
                "price_source": "manual",
                "process_loss_pct": 6.0,
            },
            {
                "fruit_name": "晴王葡萄",
                "market_fruit_name": "",
                "grams": 200.0,
                "price_per_kg": 58.0,
                "use_market_price": 0,
                "price_source": "manual",
                "process_loss_pct": 8.0,
            },
        ],
    },
    {
        "name": "清甜鲜果彩虹能量桶 (500g)",
        "box_spec": "750ml 透明手提果桶 + 冰袋",
        "packaging_cost": 0.0,
        "target_margin_pct": 56.0,
        "note": "高毛利大众走量款，兼顾临期鲜果高效消化",
        "items": [
            {
                "fruit_name": "麒麟西瓜",
                "market_fruit_name": "",
                "grams": 200.0,
                "price_per_kg": 9.2,
                "use_market_price": 0,
                "price_source": "manual",
                "process_loss_pct": 35.0,
            },
            {
                "fruit_name": "红心火龙果",
                "market_fruit_name": "",
                "grams": 150.0,
                "price_per_kg": 13.6,
                "use_market_price": 0,
                "price_source": "manual",
                "process_loss_pct": 25.0,
            },
            {
                "fruit_name": "爱媛橙",
                "market_fruit_name": "",
                "grams": 150.0,
                "price_per_kg": 14.8,
                "use_market_price": 0,
                "price_source": "manual",
                "process_loss_pct": 22.0,
            },
        ],
    },
]


def seed_default_recipes_if_empty(conn: sqlite3.Connection) -> int:
    """增量补种果切多拼演示配方（不影响既有历史行情与账务数据）。"""
    cnt = conn.execute("SELECT COUNT(*) FROM fruit_cut_recipes").fetchone()[0]
    if cnt > 0:
        return 0
    ts = now_str()
    inserted = 0
    for rec in DEFAULT_BOM_RECIPES:
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO fruit_cut_recipes (name, box_spec, packaging_cost, target_margin_pct, note, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (rec["name"], rec["box_spec"], rec["packaging_cost"], rec["target_margin_pct"], rec["note"], ts[:10], ts),
        )
        recipe_id = cur.lastrowid
        if not recipe_id:
            continue
        inserted += 1
        for item in rec["items"]:
            conn.execute(
                """
                INSERT INTO fruit_cut_recipe_items (
                    recipe_id, fruit_name, market_fruit_name, grams, price_per_kg, use_market_price, price_source, process_loss_pct
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    int(recipe_id),
                    item["fruit_name"],
                    item["market_fruit_name"],
                    item["grams"],
                    item["price_per_kg"],
                    item["use_market_price"],
                    item.get("price_source", "manual"),
                    item["process_loss_pct"],
                ),
            )
    return inserted


def seed_if_empty() -> bool:
    """首次启动数据库为空时，自动写入 TATA果物商店 真实场景演示数据；老库仅做增量补种果切配方。"""
    init_schema()
    with get_db() as conn:
        member_cnt = conn.execute("SELECT COUNT(*) FROM members").fetchone()[0]
        settle_cnt = conn.execute("SELECT COUNT(*) FROM daily_settlements").fetchone()[0]
        batch_cnt = conn.execute("SELECT COUNT(*) FROM inventory_batches").fetchone()[0]
        if member_cnt > 0 or settle_cnt > 0 or batch_cnt > 0:
            seed_default_recipes_if_empty(conn)
            return False
        _populate_demo_data(conn)
        return True


def reset_and_clear_demo_data(keep_market_prices: bool = True, keep_recipes: bool = True) -> dict[str, str]:
    """一键清空演示数据正式启用（清空前自动生成本地快照备份）。"""
    backup_file = create_db_backup(tag="before_clear_demo")
    with get_db() as conn:
        conn.execute("DELETE FROM shrinkage_records")
        conn.execute("DELETE FROM inventory_batches")
        conn.execute("DELETE FROM daily_settlements")
        conn.execute("DELETE FROM member_transactions")
        conn.execute("DELETE FROM members")
        conn.execute("DELETE FROM monthly_expenses")
        if not keep_market_prices:
            conn.execute("DELETE FROM market_prices")
        if not keep_recipes:
            conn.execute("DELETE FROM fruit_cut_recipe_items")
            conn.execute("DELETE FROM fruit_cut_recipes")
        update_settings(conn, {"is_demo_data": False})
    return {"backup_file": backup_file.name}


def reload_demo_data(keep_live_market: bool = True) -> None:
    """重新加载 TATA果物商店 演示数据（默认保留已抓取的凌家塘实盘行情）。"""
    create_db_backup(tag="before_reseed")
    with get_db() as conn:
        conn.execute("DELETE FROM shrinkage_records")
        conn.execute("DELETE FROM inventory_batches")
        conn.execute("DELETE FROM daily_settlements")
        conn.execute("DELETE FROM member_transactions")
        conn.execute("DELETE FROM members")
        conn.execute("DELETE FROM monthly_expenses")
        conn.execute("DELETE FROM fruit_cut_recipe_items")
        conn.execute("DELETE FROM fruit_cut_recipes")
        if not keep_live_market:
            conn.execute("DELETE FROM market_prices")
        _populate_demo_data(conn, preserve_market=keep_live_market)


def _populate_demo_data(conn: sqlite3.Connection, preserve_market: bool = True) -> None:
    today = date.today()
    ts = now_str()

    # 1. 置顶常采高端果品收藏 & 行情（若已有实盘缓存则完整保留，不覆盖）
    for fav in DEFAULT_FAVORITE_FRUITS:
        conn.execute(
            "INSERT OR IGNORE INTO market_favorites (name, created_at) VALUES (?, ?)",
            (fav, ts),
        )
    existing_market = conn.execute("SELECT COUNT(*) FROM market_prices").fetchone()[0]
    if not preserve_market or existing_market == 0:
        mock_rows = generate_mock_market_rows(anchor_date=today - timedelta(days=1), days=7)
        upsert_market_rows(conn, mock_rows)

    # 2. 会员档案（纯门店消费与口味偏好备注，完全去敏）
    demo_members = [
        ("顾景行", "13861278490", "偏好智利车厘子与应季礼盒"),
        ("沈清禾", "13915046328", "常订鲜切果盘，偏好低糖多拼"),
        ("陆怀瑾", "15961183924", "偏好晴王无籽葡萄与蜜瓜"),
        ("唐晚舟", "13775092816", "偏好爱媛果冻橙与冻干零食"),
        ("许知微", "18651964735", "偏好低卡轻体鲜切果切盒"),
        ("赵孟泽", "15861149082", "晚市高频复购草莓与酸奶果捞"),
    ]
    member_ids: dict[str, int] = {}
    for name, phone, taste_note in demo_members:
        cur = conn.execute(
            """
            INSERT INTO members (name, phone, channel, referrer_note, balance, total_recharged, total_consumed, created_at)
            VALUES (?, ?, '门店储值', ?, 0.0, 0.0, 0.0, ?)
            """,
            (name, phone, taste_note, ts),
        )
        member_ids[name] = int(cur.lastrowid)

    def add_tx(m_name: str, tx_type: str, amount: float, day_offset: int, pay_method: str, note: str) -> None:
        m_id = member_ids[m_name]
        tx_date = (today - timedelta(days=day_offset)).isoformat()
        row = conn.execute("SELECT balance, total_recharged, total_consumed FROM members WHERE id = ?", (m_id,)).fetchone()
        bal = float(row["balance"])
        rec = float(row["total_recharged"])
        con = float(row["total_consumed"])
        if tx_type == "RECHARGE":
            new_bal = round(bal + amount, 2)
            rec = round(rec + amount, 2)
        else:
            new_bal = round(bal - amount, 2)
            con = round(con + amount, 2)
        conn.execute(
            "UPDATE members SET balance = ?, total_recharged = ?, total_consumed = ? WHERE id = ?",
            (new_bal, rec, con, m_id),
        )
        conn.execute(
            """
            INSERT INTO member_transactions (member_id, tx_type, amount, balance_after, tx_date, payment_method, note, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (m_id, tx_type, round(amount, 2), new_bal, tx_date, pay_method, note, f"{tx_date} 18:20:00"),
        )

    tx_plan = [
        ("沈清禾", "RECHARGE", 5000.0, 13, "微信收款码", "季度下午茶储值卡"),
        ("顾景行", "RECHARGE", 3000.0, 12, "支付宝碰一碰", "家庭鲜果储值赠礼盒券"),
        ("沈清禾", "CONSUME", 368.0, 12, "会员余额核销", "鲜切果盘 12 盒"),
        ("唐晚舟", "RECHARGE", 2000.0, 10, "微信收款码", "常规储值开卡"),
        ("顾景行", "CONSUME", 298.0, 10, "会员余额核销", "智利车厘子 2J 礼盒"),
        ("许知微", "RECHARGE", 1500.0, 8, "支付宝碰一碰", "门店储值开卡"),
        ("沈清禾", "CONSUME", 412.0, 8, "会员余额核销", "双拼果切 + 蓝莓"),
        ("陆怀瑾", "RECHARGE", 1000.0, 6, "微信收款码", "晴王葡萄复购储值"),
        ("唐晚舟", "CONSUME", 246.0, 6, "会员余额核销", "爱媛果冻橙整箱 + 冻干草莓"),
        ("许知微", "CONSUME", 186.0, 5, "会员余额核销", "低卡轻体果切 6 份"),
        ("顾景行", "CONSUME", 352.0, 4, "会员余额核销", "晴王葡萄 + 阿克苏苹果"),
        ("赵孟泽", "RECHARGE", 500.0, 3, "支付宝碰一碰", "晚市充 500 赠果切 1 盒"),
        ("沈清禾", "CONSUME", 380.0, 3, "会员余额核销", "周五鲜切拼盘"),
        ("陆怀瑾", "CONSUME", 218.0, 2, "会员余额核销", "金枕榴莲鲜肉 1 盒"),
        ("赵孟泽", "CONSUME", 96.0, 1, "会员余额核销", "红颜草莓 + 酸奶果捞"),
        ("唐晚舟", "CONSUME", 178.0, 1, "会员余额核销", "玉菇蜜瓜果切 + 坚果零食"),
        ("许知微", "RECHARGE", 1000.0, 0, "微信收款码", "续充储值卡"),
        ("顾景行", "CONSUME", 188.0, 0, "会员余额核销", "车厘子果切双拼 + 蓝莓"),
        ("陆怀瑾", "CONSUME", 126.0, 0, "会员余额核销", "红颜草莓礼袋"),
    ]
    for item in tx_plan:
        add_tx(*item)

    # 3. 过去 13 天已打烊对账单（今日保持未录入初始态）
    walkin_baseline = [
        (13, 1180.0, 4620.0, 120.0, "当日储值走微信码，已自动剥离"),
        (12, 3960.0, 1240.0, 85.0, "当日储值走支付宝碰一碰，已自动剥离"),
        (11, 920.0, 1340.0, 60.0, "常规营业日"),
        (10, 1050.0, 3290.0, 95.0, "当日储值走微信码"),
        (9, 880.0, 1190.0, 40.0, "阴雨天晚市果切出清顺畅"),
        (8, 2490.0, 1280.0, 75.0, "当日储值走支付宝"),
        (7, 1140.0, 1520.0, 110.0, "周末家庭采购高峰"),
        (6, 1260.0, 2580.0, 90.0, "周日客流峰值"),
        (5, 960.0, 1210.0, 50.0, "周一部分熟果转切盘"),
        (4, 1020.0, 1380.0, 65.0, "社区预售自提日"),
        (3, 1580.0, 1360.0, 80.0, "晚市促销顺畅"),
        (2, 1120.0, 1490.0, 70.0, "榴莲现开热销"),
        (1, 1290.0, 1640.0, 105.0, "昨日打烊核对无误"),
    ]
    for offset, ali, wx, cash, note in walkin_baseline:
        s_date = (today - timedelta(days=offset)).isoformat()
        save_daily_settlement(
            conn,
            settle_date=s_date,
            alipay_in=ali,
            wechat_in=wx,
            cash_in=cash,
            operator="店长",
            note=note,
        )

    # 4. 进货批次与鲜度预警
    batches_plan = [
        ("智利桑提娜车厘子 2J", "水果", 40.0, 14.5, "斤", 46.0, 4, 7, "凌家塘整板直采 5KG*4箱"),
        ("云南红颜牛奶草莓", "水果", 26.0, 6.2, "斤", 21.5, 2, 2, "娇嫩浆果，今日到期须优先切盘"),
        ("泰国金枕榴莲鲜肉", "果切", 18.0, 4.5, "斤", 34.0, 2, 3, "明日到期，优先做榴莲双拼盒"),
        ("海南玉菇甜蜜瓜(鲜切原料)", "果切", 35.0, 8.0, "斤", 6.8, 3, 3, "今日到期，晚市果切特惠"),
        ("四川爱媛38号果冻橙", "水果", 80.0, 32.0, "斤", 6.2, 5, 12, "社区走量引流单品"),
        ("精品晴王阳光玫瑰", "水果", 36.0, 15.0, "斤", 24.0, 3, 8, "礼盒与高客单果切主力"),
        ("阿克苏冰糖心苹果", "水果", 90.0, 48.0, "斤", 7.4, 6, 20, "耐储标品"),
        ("秘鲁大果蓝莓(125g盒)", "水果", 48.0, 19.0, "盒", 9.8, 3, 7, "果切点缀+单盒连带"),
        ("宇治抹茶冻干草莓脆", "零食", 60.0, 34.0, "袋", 11.2, 9, 90, "高毛利收银台连带零食"),
        ("炭烤琥珀核桃仁(独立装)", "零食", 50.0, 28.0, "袋", 13.5, 10, 120, "高毛利坚果零食"),
        ("高透防雾PET果切盒+冰袋套装", "包材", 500.0, 310.0, "套", 1.65, 11, 365, "单份果切标准包材"),
        ("烫金手提鲜果礼盒(空盒)", "包材", 80.0, 52.0, "套", 12.5, 12, 365, "精品伴手礼包装"),
    ]
    batch_ids: dict[str, tuple[int, float]] = {}
    for name, cat, qty, rem, unit, cost, days_ago, shelf, note in batches_plan:
        p_date = today - timedelta(days=days_ago)
        e_date = p_date + timedelta(days=shelf)
        total_cost = round(qty * cost, 2)
        cur = conn.execute(
            """
            INSERT INTO inventory_batches (
                item_name, category, weight_qty, remaining_qty, unit, unit_cost, total_cost,
                purchase_date, shelf_life_days, expiry_date, status, note, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
            """,
            (name, cat, qty, rem, unit, cost, total_cost, p_date.isoformat(), shelf, e_date.isoformat(), note, ts),
        )
        batch_ids[name] = (int(cur.lastrowid), cost)

    # 5. 烂果报损流水
    shrink_plan = [
        ("云南红颜牛奶草莓", 1.8, 1, "底部挤压软果挑出报损"),
        ("智利桑提娜车厘子 2J", 1.2, 3, "开箱挑拣裂果损耗"),
        ("泰国金枕榴莲鲜肉", 0.9, 2, "边角熟度过高无法装盒"),
        ("四川爱媛38号果冻橙", 3.5, 5, "表皮磕碰软化报损"),
        ("精品晴王阳光玫瑰", 1.4, 8, "掉粒尾果报损"),
        ("阿克苏冰糖心苹果", 2.6, 11, "果心褐变挑出"),
    ]
    for b_name, l_qty, days_ago, reason in shrink_plan:
        b_id, u_cost = batch_ids[b_name]
        l_date = (today - timedelta(days=days_ago)).isoformat()
        l_amt = round(l_qty * u_cost, 2)
        conn.execute(
            """
            INSERT INTO shrinkage_records (batch_id, item_name, loss_qty, unit_cost, loss_amount, loss_date, reason, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (b_id, b_name, l_qty, u_cost, l_amt, l_date, reason, f"{l_date} 21:10:00"),
        )

    # 6. 当月固定开支模板
    cur_month = today.strftime("%Y-%m")
    elec_kwh = 465.0
    elec_rate = 0.70
    conn.execute(
        """
        INSERT OR REPLACE INTO monthly_expenses (
            month, rent, elec_kwh, elec_rate, elec_cost, water_cost,
            full_time_salary, part_time_labor, misc_cost, note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            cur_month,
            833.0,
            elec_kwh,
            elec_rate,
            round(elec_kwh * elec_rate, 2),
            0.0,
            4500.0,
            1200.0,
            280.0,
            "风幕柜与制冰机常规电耗，水费物业免收",
            ts,
        ),
    )

    # 7. 默认多拼果切 BOM 配方库
    seed_default_recipes_if_empty(conn)
    update_settings(conn, {"shop_name": "TATA果物商店", "is_demo_data": True})
