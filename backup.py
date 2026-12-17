"""Create a consistent, checked SQLite snapshot, including committed WAL data."""
import argparse
import os
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime
from pathlib import Path

DEFAULT = Path(__file__).resolve().parent / "data" / "construction.sqlite3"


def snapshot(source, output):
    source = source.resolve(strict=True)
    output = output.resolve()
    output.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if output.exists():
        raise FileExistsError("目标文件已存在，请指定新路径")
    with tempfile.TemporaryDirectory(dir=output.parent) as directory:
        staged = Path(directory) / "snapshot.sqlite3"
        with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as db:
            with closing(sqlite3.connect(staged)) as target:
                db.backup(target, pages=256)
                target.execute("PRAGMA journal_mode=DELETE")
                if target.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or target.execute(
                        "PRAGMA foreign_key_check").fetchone():
                    raise ValueError("备份完整性校验失败")
                target.execute("SELECT id FROM users LIMIT 1")
        staged.chmod(0o600)
        os.link(staged, output)
    return output


def backup(source, label="手动"):
    name = datetime.now().strftime("%Y%m%d-%H%M%S-%f") + "-" + label + ".sqlite3"
    return snapshot(source, source.parent / "backups" / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="备份业务数据，或从备份生成独立的恢复副本")
    parser.add_argument("--database", type=Path, default=DEFAULT)
    parser.add_argument("--restore-to", type=Path, help="指定尚不存在的目标文件，并清除副本中的旧登录会话")
    args = parser.parse_args()
    os.umask(0o077)
    if args.restore_to:
        result = snapshot(args.database, args.restore_to)
        with closing(sqlite3.connect(result)) as restored:
            with restored:
                restored.execute("DELETE FROM sessions")
        print("恢复副本已校验", result)
    else:
        print("备份已校验", backup(args.database))
