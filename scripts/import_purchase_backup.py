from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.database import create_db_backup, get_db, init_schema  # noqa: E402
from app.purchase_ledger import import_purchase_backup_records  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="将旧版 tata-ledger JSON 备份幂等导入 fruit_shop.db 的 purchase_ledger 表")
    parser.add_argument("--file", required=True, help="JSON 备份文件路径")
    parser.add_argument(
        "--mode",
        choices=("if_empty", "dedupe", "replace"),
        default="if_empty",
        help="导入策略：if_empty(默认，仅表为空时导入)、dedupe(按指纹去重追加)、replace(先备份再清空覆盖)",
    )
    args = parser.parse_args()

    json_path = Path(args.file).expanduser().resolve()
    if not json_path.exists():
        raise SystemExit(f"[错误] 找不到备份文件：{json_path}")

    payload = json.loads(json_path.read_text(encoding="utf-8"))
    init_schema()

    if args.mode == "replace":
        backup = create_db_backup(tag="pre_purchase_import")
        print(f"[备份] 覆盖导入前已备份数据库至：{backup}")

    with get_db() as conn:
        result = import_purchase_backup_records(conn, payload, mode=args.mode)

    print(
        f"[完成] mode={result['mode']} | imported={result['imported']} | skipped={result['skipped']} | "
        f"totalCount={result['totalCount']} | SUM(amount)={result['totalAmount']:.2f} | "
        f"SUM(freight)={result['totalFreight']:.2f}"
    )


if __name__ == "__main__":
    main()
