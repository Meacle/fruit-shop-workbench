from __future__ import annotations

import io
import json
import os
import re
import signal
import subprocess
import sys
import threading
import zipfile
from pathlib import Path
from typing import Any

import httpx

from app.database import create_db_backup, now_str

APP_VERSION = "4.1.0"
RESTART_FLAG_NAME = ".restart_requested"
UPDATE_META_FILE = ".update_commit"

PROTECTED_TOP_ENTRIES = {
    "fruit_shop.db",
    "fruit_shop.db-wal",
    "fruit_shop.db-shm",
    "backups",
    "venv",
    ".git",
    "data",
    ".restart_requested",
    ".update_commit",
    "__pycache__",
}

PROTECTED_SUFFIXES = (".db", ".db-wal", ".db-shm", ".bak", ".pyc")


def parse_github_repo(url: str) -> tuple[str, str] | None:
    raw = (url or "").strip()
    m = re.match(r"^https?://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$", raw)
    if not m:
        m = re.match(r"^git@github\.com:([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?$", raw)
    if not m:
        return None
    return m.group(1), m.group(2)


def _run_git(root_dir: Path, args: list[str], proxy: str = "", timeout: int = 30) -> subprocess.CompletedProcess[str]:
    cmd = ["git"]
    clean_proxy = (proxy or "").strip()
    if clean_proxy:
        cmd.extend(["-c", f"http.proxy={clean_proxy}", "-c", f"https.proxy={clean_proxy}"])
    cmd.extend(args)
    return subprocess.run(
        cmd,
        cwd=str(root_dir),
        capture_output=True,
        text=True,
        timeout=timeout,
        encoding="utf-8",
        errors="replace",
    )


def _resolve_repo_url(root_dir: Path, settings: dict[str, Any]) -> str:
    configured = str(settings.get("update_repo_url") or "").strip()
    if configured:
        return configured
    if (root_dir / ".git").exists():
        res = _run_git(root_dir, ["remote", "get-url", "origin"])
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip()
    return "https://github.com/Meacle/fruit-shop-workbench"


def get_local_version_info(root_dir: Path, settings: dict[str, Any]) -> dict[str, Any]:
    is_git_repo = (root_dir / ".git").exists()
    repo_url = _resolve_repo_url(root_dir, settings)
    update_branch = str(settings.get("update_branch") or "main").strip() or "main"
    update_proxy = str(settings.get("update_proxy") or "").strip()

    local_commit = ""
    local_commit_short = ""
    local_commit_date = ""
    branch = update_branch
    dirty_files: list[str] = []

    if is_git_repo:
        r_sha = _run_git(root_dir, ["rev-parse", "HEAD"])
        if r_sha.returncode == 0:
            local_commit = r_sha.stdout.strip()
            local_commit_short = local_commit[:7]
        r_branch = _run_git(root_dir, ["rev-parse", "--abbrev-ref", "HEAD"])
        if r_branch.returncode == 0 and r_branch.stdout.strip():
            branch = r_branch.stdout.strip()
        r_date = _run_git(root_dir, ["log", "-1", "--format=%ci"])
        if r_date.returncode == 0:
            local_commit_date = r_date.stdout.strip()
        r_status = _run_git(root_dir, ["status", "--porcelain"])
        if r_status.returncode == 0:
            dirty_files = [line.strip() for line in r_status.stdout.splitlines() if line.strip()]
    else:
        meta_path = root_dir / UPDATE_META_FILE
        if meta_path.exists():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                local_commit = str(meta.get("commit") or "")
                local_commit_short = local_commit[:7]
                local_commit_date = str(meta.get("updated_at") or "")
                branch = str(meta.get("branch") or update_branch)
            except (OSError, json.JSONDecodeError):
                pass

    return {
        "app_version": APP_VERSION,
        "is_git_repo": is_git_repo,
        "branch": branch,
        "local_commit": local_commit,
        "local_commit_short": local_commit_short or "未知",
        "local_commit_date": local_commit_date,
        "dirty_files": dirty_files,
        "repo_url": repo_url,
        "update_branch": update_branch,
        "update_proxy": update_proxy,
    }


def check_remote_update(root_dir: Path, settings: dict[str, Any]) -> dict[str, Any]:
    local = get_local_version_info(root_dir, settings)
    parsed = parse_github_repo(local["repo_url"])
    if not parsed:
        return {
            "ok": False,
            **local,
            "has_update": False,
            "message": "更新仓库地址不是有效的 GitHub 仓库链接，请在配置中修正。",
        }

    owner, repo = parsed
    branch = local["update_branch"]
    api_url = f"https://api.github.com/repos/{owner}/{repo}/commits/{branch}"
    proxy = local["update_proxy"] or None

    try:
        with httpx.Client(timeout=12.0, proxy=proxy, follow_redirects=True) as client:
            resp = client.get(
                api_url,
                headers={
                    "Accept": "application/vnd.github+json",
                    "User-Agent": "tata-fruit-workbench",
                },
            )
    except Exception as exc:
        return {
            "ok": False,
            **local,
            "has_update": False,
            "message": f"连接 GitHub API 失败：{exc}。如直连超时，可在下方填入本机代理（例如 http://127.0.0.1:7897）。",
        }

    if resp.status_code != 200:
        return {
            "ok": False,
            **local,
            "has_update": False,
            "message": f"检查远端版本失败（HTTP {resp.status_code}），请确认仓库地址、分支名与网络/代理设置。",
        }

    data = resp.json()
    remote_sha = str(data.get("sha") or "")
    remote_short = remote_sha[:7]
    commit_info = data.get("commit") or {}
    remote_msg = str(commit_info.get("message") or "").splitlines()[0].strip() if commit_info.get("message") else ""
    remote_date = str(((commit_info.get("committer") or {}).get("date")) or "")

    local_sha = local["local_commit"]
    has_update = False
    local_ahead_or_diverged = False

    if remote_sha and local_sha:
        if remote_sha == local_sha:
            has_update = False
            msg = f"当前已是最新版本（{remote_short}）。"
        elif local["is_git_repo"]:
            # 若远端提交已在本地历史中，则说明本地领先而非有新版本
            anc = _run_git(root_dir, ["merge-base", "--is-ancestor", remote_sha, "HEAD"])
            if anc.returncode == 0:
                has_update = False
                local_ahead_or_diverged = True
                msg = f"本地版本（{local['local_commit_short']}）领先于远端 {branch}（{remote_short}），无需更新。"
            else:
                has_update = True
                msg = f"发现新版本 {remote_short}：{remote_msg or '点击一键热更新即可同步'}"
        else:
            has_update = True
            msg = f"发现新版本 {remote_short}：{remote_msg or '点击一键热更新即可同步'}"
    elif remote_sha:
        has_update = True
        msg = f"已获取远端最新版本 {remote_short}（本地无 Git 基线记录，可执行热更新覆盖代码文件）。"
    else:
        msg = "未解析到远端提交信息。"

    return {
        "ok": True,
        **local,
        "remote_commit": remote_sha,
        "remote_commit_short": remote_short,
        "remote_commit_message": remote_msg,
        "remote_commit_date": remote_date,
        "has_update": has_update,
        "local_ahead_or_diverged": local_ahead_or_diverged,
        "message": msg,
    }


def apply_zip_overlay(zip_bytes: bytes, root_dir: Path) -> list[str]:
    updated_files: list[str] = []
    root_resolved = root_dir.resolve()
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            raw_name = info.filename.replace("\\", "/")
            parts = raw_name.split("/", 1)
            if len(parts) < 2 or not parts[1]:
                continue
            rel = parts[1].lstrip("/")
            if not rel or ".." in Path(rel).parts:
                continue
            top = Path(rel).parts[0]
            if top in PROTECTED_TOP_ENTRIES:
                continue
            if rel.startswith("static/uploads/"):
                continue
            if rel.lower().endswith(PROTECTED_SUFFIXES):
                continue
            target = (root_resolved / rel).resolve()
            if root_resolved not in target.parents and target != root_resolved:
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info, "r") as src:
                target.write_bytes(src.read())
            updated_files.append(rel)
    return updated_files


def _sync_requirements_if_changed(root_dir: Path) -> bool:
    req_file = root_dir / "requirements.txt"
    if not req_file.exists():
        return False
    marker = root_dir / "venv" / ".installed_requirements"
    req_bytes = req_file.read_bytes()
    if marker.exists() and marker.read_bytes() == req_bytes:
        return False

    cmd_mirror = [
        sys.executable,
        "-m",
        "pip",
        "install",
        "--disable-pip-version-check",
        "-q",
        "-r",
        str(req_file),
        "-i",
        "https://pypi.tuna.tsinghua.edu.cn/simple",
    ]
    res = subprocess.run(cmd_mirror, cwd=str(root_dir), capture_output=True, text=True, timeout=180)
    if res.returncode != 0:
        cmd_official = [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--disable-pip-version-check",
            "-q",
            "-r",
            str(req_file),
        ]
        res2 = subprocess.run(cmd_official, cwd=str(root_dir), capture_output=True, text=True, timeout=180)
        if res2.returncode != 0:
            raise RuntimeError(f"自动安装新依赖失败：{res2.stderr or res.stderr}")

    if marker.parent.exists():
        marker.write_bytes(req_bytes)
    return True


def _graceful_restart_exit() -> None:
    if os.name == "posix":
        os.kill(os.getpid(), signal.SIGTERM)
    else:
        os._exit(42)


def apply_hot_update(
    root_dir: Path,
    settings: dict[str, Any],
    allow_stash: bool = False,
    db_path: Path | None = None,
    trigger_restart: bool = True,
) -> dict[str, Any]:
    local = get_local_version_info(root_dir, settings)
    repo_url = local["repo_url"]
    branch = local["update_branch"]
    proxy = local["update_proxy"]

    parsed = parse_github_repo(repo_url)
    if not parsed:
        raise ValueError("更新仓库地址不是有效的 GitHub 仓库链接")
    owner, repo = parsed

    # 更新前先做一致性数据库备份，确保零数据风险
    backup_path = create_db_backup(tag="pre_update", db_path=db_path)

    method = "git" if local["is_git_repo"] else "zip"
    new_commit = local["local_commit_short"]
    stashed = False

    if method == "git":
        if local["dirty_files"]:
            if not allow_stash:
                preview = "、".join(local["dirty_files"][:5])
                raise ValueError(
                    f"检测到本地有未提交改动（{preview}）。请先提交/恢复改动，或勾选「更新前自动暂存本地修改」后再重试。"
                )
            r_stash = _run_git(root_dir, ["stash", "push", "-u", "-m", "auto-stash-before-update"])
            if r_stash.returncode != 0:
                raise RuntimeError(f"自动暂存本地改动失败：{r_stash.stderr or r_stash.stdout}")
            stashed = True

        r_fetch = _run_git(root_dir, ["fetch", repo_url, branch], proxy=proxy, timeout=60)
        if r_fetch.returncode != 0:
            raise RuntimeError(
                f"拉取远端更新失败：{r_fetch.stderr or r_fetch.stdout}。如网络超时，请检查代理配置。"
            )

        r_merge = _run_git(root_dir, ["merge", "--ff-only", "FETCH_HEAD"], timeout=30)
        if r_merge.returncode != 0:
            raise ValueError(
                "本地提交历史与远端分支存在分叉，无法安全快进热更新（已跳过强制覆盖以保护你的修改）。请先在终端手动核对 git 状态。"
            )

        r_sha = _run_git(root_dir, ["rev-parse", "--short", "HEAD"])
        if r_sha.returncode == 0:
            new_commit = r_sha.stdout.strip()
    else:
        zip_url = f"https://codeload.github.com/{owner}/{repo}/zip/refs/heads/{branch}"
        try:
            with httpx.Client(timeout=60.0, proxy=proxy or None, follow_redirects=True) as client:
                resp = client.get(zip_url, headers={"User-Agent": "tata-fruit-workbench"})
        except Exception as exc:
            raise RuntimeError(f"下载更新包失败：{exc}。如直连超时，请检查代理设置。") from exc
        if resp.status_code != 200:
            raise RuntimeError(f"下载更新包失败（HTTP {resp.status_code}）")

        apply_zip_overlay(resp.content, root_dir)

        remote_sha = ""
        try:
            chk = check_remote_update(root_dir, settings)
            remote_sha = str(chk.get("remote_commit") or "")
        except Exception:
            remote_sha = ""
        meta = {"commit": remote_sha, "branch": branch, "updated_at": now_str()}
        (root_dir / UPDATE_META_FILE).write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        new_commit = remote_sha[:7] if remote_sha else "已覆盖"

    deps_updated = _sync_requirements_if_changed(root_dir)

    if trigger_restart:
        flag = root_dir / RESTART_FLAG_NAME
        flag.write_text(now_str(), encoding="utf-8")
        threading.Timer(0.6, _graceful_restart_exit).start()

    parts = [f"已完成热更新（版本 {new_commit}）"]
    if stashed:
        parts.append("本地修改已暂存至 git stash")
    if deps_updated:
        parts.append("已自动同步依赖包")
    parts.append(f"更新前数据库已备份至 backups/{backup_path.name}")
    if trigger_restart:
        parts.append("服务正在自动重启，页面即将自动刷新")

    return {
        "ok": True,
        "backup_file": backup_path.name,
        "method": method,
        "new_commit": new_commit,
        "stashed": stashed,
        "deps_updated": deps_updated,
        "restarting": trigger_restart,
        "message": "；".join(parts),
    }
