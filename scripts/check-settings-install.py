"""Read-only verification of the installed macOS bundle against the local web build."""
import argparse
import mmap
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
APP = Path("/Applications/BeefTV.app")


def verify_assets(dist, executable):
    if not (dist / "index.html").is_file():
        raise SystemExit("缺少桌面前端构建产物")
    files = sorted(path for path in dist.rglob("*") if path.is_file())
    missing = []
    with executable.open("rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as binary:
        for path in files:
            content = path.read_bytes()
            if content and binary.find(content) < 0:
                missing.append(str(path.relative_to(dist)))
            if path.suffix == ".js" and b"/Demo/NewWorkspace" in content:
                raise SystemExit("桌面生产包含有存储模拟夹具")
    if missing:
        raise SystemExit(f"安装包缺少 {len(missing)} 份构建内容，前五项为 {missing[:5]}")
    print(f"已比对 {len(files)} 份资源，非空内容全部匹配")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets-only", action="store_true", help="仅比对已有安装和构建，不判定本轮验收")
    args = parser.parse_args()
    dist = WEB / "dist"
    executable = APP / "Contents/MacOS/BeefTV"
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(APP)], check=True)
    verify_assets(dist, executable)
    if args.assets_only:
        return
    report = ROOT / "output/settings-parity/styles.json"
    if not report.is_file():
        raise SystemExit("请先运行网页设置对照检查")
    inputs = [WEB / "package.json", WEB / "vite.config.ts", WEB / "scripts/settings-parity.mjs"]
    inputs.extend(p for p in (WEB / "src").rglob("*") if p.is_file())
    if any(p.stat().st_mtime > report.stat().st_mtime for p in inputs):
        raise SystemExit("网页对照完成后源码已更改，请重新核对")
    if min((dist / "index.html").stat().st_mtime, executable.stat().st_mtime) < report.stat().st_mtime:
        raise SystemExit("本机产物早于网页对照，本次修改尚未验证安装")
    print("签名和资源检查完成。请逐项对照桌面实拍，记录差异与未验证项目。")


if __name__ == "__main__":
    main()
