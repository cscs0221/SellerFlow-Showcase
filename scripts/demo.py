"""Start a private local showcase. Requires Python 3.11+, uv, Node and PostgreSQL."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess as sp
import sys
import time
from contextlib import contextmanager
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]
BACK, FRONT = ROOT / "backend", ROOT / "frontend"
HOST = "127.0.0.1"
DB, USER = "sellerflow_demo", "sellerflow"
DB_PORT, API_PORT, UI_PORT = 55438, 8108, 5188


def private_file(path, content):
    if not path.exists():
        with path.open("x", encoding="utf-8") as file:
            file.write(content)
    return path


def run(*cmd, cwd=BACK, env=None):
    sp.run(cmd, cwd=cwd, env=env, check=True)


@contextmanager
def database(pg, state, env):
    if not pg:
        project = "sf-demo-" + hashlib.sha256(str(ROOT).encode()).hexdigest()[:10]
        compose = ["docker", "compose", "-p", project, "--env-file", ".env.example", "-f", "compose.yaml"]
        run(*compose, "up", "-d", "--wait", "db", env=env)
        try:
            yield
        finally:
            run(*compose, "stop", "db", env=env)
        return

    # Own cluster only. Never start, stop or migrate an existing development DB.
    data = state / "data"
    if not (data / "PG_VERSION").exists():
        run(pg / "initdb", "-D", data, "-U", USER, "-A", "scram-sha-256",
            "--pwfile", state / "db-password", "-E", "UTF8", "--locale=C")
    run(pg / "pg_ctl", "-D", data, "-l", state / "postgres.log", "-w", "start",
        "-o", f"-p {DB_PORT} -h {HOST} -c unix_socket_directories=''")
    try:
        if not (state / "created").exists():
            run(pg / "createdb", "-h", HOST, "-p", str(DB_PORT), "-U", USER, DB,
                env=dict(env, PGPASSWORD=env["POSTGRES_PASSWORD"]))
            (state / "created").touch()
        yield
    finally:
        run(pg / "pg_ctl", "-D", data, "-m", "fast", "-w", "stop")


def wait_ready(process, url):
    opener = build_opener(ProxyHandler({}))
    for _ in range(120):
        if process.poll() is not None:
            raise SystemExit(f"启动失败，请检查上方日志。{url}")
        try:
            with opener.open(url, timeout=1):
                return
        except OSError:
            time.sleep(0.25)
    raise SystemExit(f"等待服务超时。{url}")


def serve(python, env, accounts):
    children = []
    try:
        api = sp.Popen([python, "-m", "uvicorn", "app.main:app", "--host", HOST,
                        "--port", str(API_PORT), "--no-proxy-headers"], cwd=BACK, env=env)
        children.append(api)
        wait_ready(api, f"http://{HOST}:{API_PORT}/docs")
        vite = sp.Popen(["node", "node_modules/vite/bin/vite.js", "--mode", "showcase",
                         "--host", HOST, "--port", str(UI_PORT), "--strictPort"],
                        cwd=FRONT, env=dict(os.environ, VITE_USE_MOCK="false", VITE_API_BASE_URL="/api/v1"))
        children.append(vite)
        base = f"http://{HOST}:{UI_PORT}"
        wait_ready(vite, base + "/buyer/login")
        print(f"\n买家 buyer    {base}/buyer/login\n运营 ops / 管理员 admin    {base}/ops/login"
              f"\n本机随机密码保存在 {accounts}\n按 Ctrl+C 停止，数据保留。", flush=True)
        while all(proc.poll() is None for proc in children):
            time.sleep(1)
        raise SystemExit("有服务已退出，请检查上方日志。")
    finally:
        for proc in reversed(children):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except sp.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def main():
    parser = argparse.ArgumentParser(description="SellerFlow 本地无密钥演示")
    parser.add_argument("--pg-bin", type=Path, help="使用已安装 pgvector 的 PostgreSQL bin 目录，跳过 Docker")
    args = parser.parse_args()
    pg = args.pg_bin.resolve() if args.pg_bin else None
    for tool in ["uv", "node", "npm"] + ([] if pg else ["docker"]):
        if not shutil.which(tool):
            parser.error(f"缺少 {tool}，请先按照 README 安装。")
    if pg and not all((pg / name).is_file() for name in ("initdb", "pg_ctl", "createdb")):
        parser.error("--pg-bin 应指向包含 initdb、pg_ctl 和 createdb 的目录")
    for port in (DB_PORT, API_PORT, UI_PORT):
        with socket.socket() as sock:
            if sock.connect_ex((HOST, port)) == 0:
                parser.error(f"端口 {port} 已占用。为避免连接到其他实例，已停止。")
    os.umask(0o077)
    state = ROOT / ".sellerflow-local" / ("native" if pg else "docker")
    state.mkdir(parents=True, exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith(
        ("SELLERFLOW_", "POSTGRES_", "DEEPSEEK_", "COMPOSE_", "PG", "DATABASE_URL"))}
    if (state / "db-password").exists() and not (state / "accounts.json").exists():
        parser.error("演示账号文件丢失，请恢复 accounts.json 后重试。")
    pw = private_file(state / "db-password", secrets.token_hex(24) + "\n")
    accounts = private_file(state / "accounts.json", json.dumps(
        {name: "Sf9" + secrets.token_hex(6) for name in ("buyer", "ops", "admin")}, indent=2))
    env.update(SELLERFLOW_DEMO="1", SELLERFLOW_DEMO_ACCOUNTS=str(accounts),
               SELLERFLOW_AI_ENABLED="0", SELLERFLOW_EMBEDDING_ENABLED="0",
               POSTGRES_HOST=HOST, POSTGRES_PORT=str(DB_PORT), POSTGRES_USER=USER,
               POSTGRES_DB=DB, POSTGRES_PASSWORD=pw.read_text().strip())
    print("正在检查依赖并启动独立演示库…", flush=True)
    run("uv", "sync", "--locked", "--inexact", env=env)
    python = BACK / ".venv/bin/python"
    if not (FRONT / "node_modules/vite/bin/vite.js").exists():
        run("npm", "ci", "--no-audit", "--no-fund", cwd=FRONT)
    with database(pg, state, env):
        run(python, "-m", "alembic", "upgrade", "head", env=env)
        run(python, "-m", "app.cli.seed_showcase", env=env)
        serve(python, env, accounts)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except sp.CalledProcessError as exc:
        sys.exit(f"启动失败，退出码 {exc.returncode}。请检查依赖与上方日志。")
