"""Run SellerFlow QA on a disposable database and loopback-only servers.

Invoke from backend with PYTHONPATH=. uv run --locked --env-file .env python ../test/run_qa.py.
Use --skip-browser for backend-only testing.
"""

import argparse
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import httpx
import sqlalchemy as sa
from app.core.database import database_url

TESTS = Path(__file__).resolve().parent
PROJECT = TESTS.parent
BACKEND = PROJECT / "backend"
FRONTEND = PROJECT / "frontend"


def prepare_frontend(scratch):
    frontend = scratch / "frontend"
    shutil.copytree(
        FRONTEND,
        frontend,
        ignore=shutil.ignore_patterns("node_modules", "dist", ".env*", ".git"),
    )
    (frontend / "node_modules").symlink_to(
        FRONTEND / "node_modules", target_is_directory=True
    )
    (frontend / "vite.qa.config.ts").write_text(
        """import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';
export default defineConfig(env => mergeConfig(base(env), {
  cacheDir: process.env.VITE_QA_CACHE,
  server: { proxy: { '/api': { target: process.env.SELLERFLOW_QA_HTTP_URL } } },
}));
"""
    )
    return frontend


def wait_for_http(port, path, process):
    with httpx.Client(trust_env=False, timeout=1) as client:
        for _ in range(60):
            if process.poll() is not None:
                raise RuntimeError(f"Local service on {port} stopped")
            try:
                if client.get(f"http://127.0.0.1:{port}{path}").status_code == 200:
                    return
            except httpx.HTTPError:
                pass
            time.sleep(0.25)
    raise RuntimeError(f"Local service on {port} was unavailable")


def available_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def stop(children):
    for child in reversed(children):
        if child.poll() is not None:
            continue
        # Use each subprocess's dedicated group to reap its own children too.
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            continue
        try:
            child.wait(timeout=6)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=6)


def run(scratch, evidence, skip_browser):
    run_id = uuid4().hex[:8]
    name = f"sellerflow_auth_test_qa_{run_id}"
    source = database_url()
    if source.host not in {"127.0.0.1", "localhost"} or source.database != "sellerflow":
        raise SystemExit("Use SellerFlow's loopback development PostgreSQL instance")
    maintenance = sa.create_engine(
        source.set(database="postgres"),
        isolation_level="AUTOCOMMIT",
        hide_parameters=True,
    )
    api_port, real_port, mock_port = set_ports()
    environment = dict(
        os.environ,
        DATABASE_URL=source.set(database=name).render_as_string(hide_password=False),
        PYTHONPATH=str(BACKEND),
        SELLERFLOW_DB_TESTS="1",
        SELLERFLOW_AI_ENABLED="0",
        SELLERFLOW_REPLY_RECOVERY_ENABLED="0",  # HTTP tests drive queue scans explicitly.
        SELLERFLOW_MONITORING_ENABLED="0",
        SELLERFLOW_AUTH_DB_TESTS="1",
        SELLERFLOW_QA_HTTP_URL=f"http://127.0.0.1:{api_port}",
        SELLERFLOW_QA_RUN_ID=run_id,
        SELLERFLOW_QA_EVIDENCE=str(evidence / "http.jsonl"),
        QA_ARTIFACTS=str(scratch),
        QA_PYTHON=sys.executable,
        QA_REAL_PORT=str(real_port),
        QA_MOCK_PORT=str(mock_port),
        PYTHONDONTWRITEBYTECODE="1",
    )
    processes = []
    status = {
        "database": name,
        "api_port": api_port,
        "real_frontend_port": real_port,
        "mock_frontend_port": mock_port,
        "results": {},
    }
    created = False

    def command(label, args, cwd=BACKEND, *, background=False, **overrides):
        with (evidence / f"{label}.log").open("w") as log:
            child = subprocess.Popen(
                args,
                cwd=cwd,
                env=environment | overrides,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
        processes.append(child)
        if background:
            print(f"{label} PID {child.pid}", flush=True)
            return child
        result = child.wait()
        status["results"][label] = result
        print(f"{label} exit {result}", flush=True)
        return result

    try:
        with maintenance.connect() as conn:
            # The name is generated here and unique to this invocation.
            conn.exec_driver_sql(f'CREATE DATABASE "{name}"')
            created = True
        print(f"QA database {name}", flush=True)
        for label, args in [
            ("upgrade", ["upgrade", "head"]),
            ("repeat_upgrade", ["upgrade", "head"]),
            ("migration_check", ["check"]),
            ("current", ["current"]),
        ]:
            if command(label, [sys.executable, "-m", "alembic", *args]):
                return 1

        api = command(
            "api",
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(api_port),
                "--no-proxy-headers",
            ],
            background=True,
        )
        wait_for_http(api_port, "/openapi.json", api)
        command(
            "pytest",
            [
                sys.executable,
                "-m",
                "pytest",
                "-q",
                "--tb=short",
                "-p",
                "no:cacheprovider",
            ],
        )
        if not skip_browser:
            frontend = prepare_frontend(scratch)
            if command(
                "browser_fixture",
                [sys.executable, str(TESTS / "qa_browser_fixture.py"), "seed"],
            ):
                return 1
            for label, port, mock in [
                ("vite_real", real_port, "false"),
                ("vite_mock", mock_port, "true"),
            ]:
                vite = command(
                    label,
                    [
                        "node",
                        "node_modules/vite/bin/vite.js",
                        "--config",
                        "vite.qa.config.ts",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        str(port),
                        "--strictPort",
                    ],
                    frontend,
                    background=True,
                    VITE_USE_MOCK=mock,
                    VITE_API_BASE_URL="/api/v1",
                    VITE_QA_CACHE=str(scratch / f"{label}-cache"),
                )
                wait_for_http(port, "/buyer/login", vite)
            command("browser", ["node", str(TESTS / "qa_browser.mjs")])
            browser_results = scratch / "browser-results.json"
            if browser_results.exists():
                shutil.copyfile(browser_results, evidence / browser_results.name)
            for screenshot in (*scratch.glob("management-*.png"), *scratch.glob("purchase-*.png")):
                shutil.copyfile(screenshot, evidence / screenshot.name)
        return int(any(status["results"].values()))
    finally:
        try:
            stop(processes)
            if created:
                with maintenance.connect() as conn:
                    conn.exec_driver_sql(f'DROP DATABASE "{name}"')
                    status["cleanup"] = {
                        "databases": conn.scalar(
                            sa.text(
                                "SELECT count(*) FROM pg_database WHERE datname = :name"
                            ),
                            {"name": name},
                        ),
                        "connections": conn.scalar(
                            sa.text(
                                "SELECT count(*) FROM pg_stat_activity WHERE datname = :name"
                            ),
                            {"name": name},
                        ),
                        "processes_stopped": all(
                            child.poll() is not None for child in processes
                        ),
                    }
        finally:
            print(json.dumps(status, ensure_ascii=False), flush=True)
            (evidence / "run.json").write_text(json.dumps(status, indent=2) + "\n")
            maintenance.dispose()


def set_ports():
    ports = set()
    while len(ports) < 3:
        ports.add(available_port())
    return sorted(ports)


def interrupted(_number, _frame):
    raise SystemExit("QA interrupted")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skip-browser", action="store_true")
    parser.add_argument("--evidence-dir", required=True, type=Path)
    args = parser.parse_args()
    evidence_dir = args.evidence_dir.resolve()
    evidence_dir.mkdir(parents=True, exist_ok=False)
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    with TemporaryDirectory(prefix="sellerflow-qa-") as temp:
        raise SystemExit(run(Path(temp), evidence_dir, args.skip_browser))
