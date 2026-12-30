"""Explicit local development seed. No startup or migration calls this module."""

import argparse
import json
import os
import re
from pathlib import Path
from secrets import token_hex

import sqlalchemy as sa

from app.core.database import database_url, get_session_factory
from app.models.accounts import EmployeeAccount, EmployeeStoreAuthorization, Store
from app.services.passwords import hash_password


def main() -> None:
    parser = argparse.ArgumentParser(description="创建本地认证演示账号与店铺")
    parser.add_argument(
        "--tag", required=True, help="4—8 位小写字母或数字，标识验收批次"
    )
    parser.add_argument("--credentials-file", required=True, type=Path)
    args = parser.parse_args()

    if not re.fullmatch(r"[a-z0-9]{4,8}", args.tag):
        parser.error("--tag 需要 4—8 位小写字母或数字")
    target = database_url()
    if (
        target.host not in {"localhost", "127.0.0.1", "::1"}
        or target.database != "sellerflow"
    ):
        parser.error("演示初始化仅允许本机 sellerflow 开发库")

    shops = [
        Store(
            name=f"认证演示店 US · {args.tag}",
            slug=f"auth-demo-us-{args.tag}",
            currency="USD",
            shipping_market="US",
            timezone="America/Los_Angeles",
        ),
        Store(
            name=f"认证演示店 EU · {args.tag}",
            slug=f"auth-demo-eu-{args.tag}",
            currency="EUR",
            shipping_market="EU",
            timezone="Europe/Berlin",
        ),
    ]
    accounts = [
        ("ops", "运营", "operations", False, (0, 1)),
        ("admin", "演示店管", "store_admin", False, (0,)),
        ("first", "运营", "operations", True, (0,)),
        ("check", "运营", "operations", True, (0,)),
    ]
    employee_logins = {}
    for suffix, _, _, _, _ in accounts:
        employee_logins[suffix] = {
            "username": f"demo_{args.tag}_{suffix}",
            "password": "Sf9" + token_hex(7),
        }

    with get_session_factory()() as db, db.begin():
        exists = db.scalar(
            sa.select(Store.id).where(Store.slug.in_([shop.slug for shop in shops]))
        )
        if exists:
            parser.error("此批次已存在，请选用新的 --tag 或使用原凭据文件")
        db.add_all(shops)
        db.flush()
        for suffix, display, role, first, grants in accounts:
            login = employee_logins[suffix]
            email = login["username"] + "@example.invalid"
            account = EmployeeAccount(
                username=login["username"],
                username_normalized=login["username"],
                email=email,
                email_normalized=email,
                display_name=display,
                role=role,
                password_hash=hash_password(login["password"]),
                must_change_password=first,
            )
            db.add(account)
            db.flush()
            db.add_all(
                EmployeeStoreAuthorization(
                    employee_account_id=account.id, store_id=shops[i].id
                )
                for i in grants
            )
        credentials = {
            "tag": args.tag,
            "employees": employee_logins,
            "stores": [{"id": str(shop.id), "code": shop.slug} for shop in shops],
        }
        fd = os.open(args.credentials_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as fp:
            json.dump(credentials, fp, indent=2, ensure_ascii=False)
            fp.write("\n")
    print(f"已初始化认证演示批次 {args.tag}，账号凭据已保存到指定本地文件。")


if __name__ == "__main__":
    main()
