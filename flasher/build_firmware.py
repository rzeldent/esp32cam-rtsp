#!/usr/bin/env python3
"""Create merged firmware images for the web flasher.

PlatformIO splits an ESP32 firmware into a bootloader, partition table and
application. The web flasher writes a single image at offset 0, so this script
merges the files listed in PlatformIO's ``idedata.json`` using esptool and
stores the result in ``flasher/firmware/<environment>.bin``.

Usage:
    pio run                           # build the environments first
    python flasher/build_firmware.py  # merge every built environment
    python flasher/build_firmware.py --env esp32cam_ai_thinker
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BUILD_ROOT = REPO_ROOT / ".pio" / "build"
BOARDS_DIR = REPO_ROOT / "boards"
DEFAULT_OUTPUT = Path(__file__).resolve().parent / "firmware"


def run(command: list[str], quiet: bool = False) -> None:
    print("+", " ".join(str(part) for part in command), flush=True)
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL if quiet else None)


def find_esptool() -> list[str]:
    override = os.environ.get("ESPTOOL")
    if override:
        return [override]

    for name in ("esptool", "esptool.py"):
        executable = shutil.which(name)
        if executable:
            return [executable]

    try:
        import esptool  # noqa: F401
    except ImportError:
        pass
    else:
        return [sys.executable, "-m", "esptool"]

    pio_home = Path.home() / ".platformio"
    for package_name in ("tool-esptool", "tool-esptoolpy"):
        package = pio_home / "packages" / package_name
        for candidate in (package / "esptool.exe", package / "esptool", package / "esptool.py"):
            if not candidate.is_file():
                continue
            if candidate.suffix != ".py":
                return [str(candidate)]
            for python in (pio_home / "penv" / "Scripts" / "python.exe", pio_home / "penv" / "bin" / "python"):
                if python.is_file():
                    return [str(python), str(candidate)]
            return [sys.executable, str(candidate)]

    raise SystemExit(
        "esptool was not found. Install it with 'python -m pip install esptool' "
        "or make sure PlatformIO is installed."
    )


def load_idedata(env: str) -> dict:
    idedata_path = BUILD_ROOT / env / "idedata.json"
    if not idedata_path.is_file():
        pio = shutil.which("pio") or shutil.which("platformio")
        if pio is None:
            raise SystemExit(f"{idedata_path} is missing. Run 'pio run -t idedata -e {env}' first.")
        run([pio, "run", "-t", "idedata", "-e", env], quiet=True)
    if not idedata_path.is_file():
        raise SystemExit(f"PlatformIO did not create {idedata_path}.")
    return json.loads(idedata_path.read_text(encoding="utf-8"))


def load_board(env: str) -> dict:
    board_path = BOARDS_DIR / f"{env}.json"
    if not board_path.is_file():
        raise SystemExit(f"Board definition {board_path} not found.")
    return json.loads(board_path.read_text(encoding="utf-8"))


def flash_frequency(value: str) -> str:
    match = re.match(r"\s*(\d+)", str(value))
    if not match:
        raise SystemExit(f"Unsupported flash frequency: {value}")
    return f"{int(match.group(1)) // 1_000_000}m"


def esptool_style(esptool: list[str]) -> tuple[str, str, str, str]:
    """Return the merge command and option names supported by the installed esptool."""
    try:
        result = subprocess.run([*esptool, "version"], capture_output=True, text=True, check=True)
    except (OSError, subprocess.CalledProcessError):
        return ("merge_bin", "--flash_mode", "--flash_freq", "--flash_size")

    match = re.search(r"(\d+)\.(\d+)", result.stdout + result.stderr)
    if not match:
        return ("merge_bin", "--flash_mode", "--flash_freq", "--flash_size")

    if int(match.group(1)) < 4:
        raise SystemExit(
            f"esptool {match.group(0)} is too old. Install esptool 4.0 or newer: "
            "python -m pip install -U esptool"
        )
    if int(match.group(1)) >= 5:
        return ("merge-bin", "--flash-mode", "--flash-freq", "--flash-size")
    return ("merge_bin", "--flash_mode", "--flash_freq", "--flash_size")


def merge(env: str, esptool: list[str], style: tuple[str, str, str, str], output_dir: Path) -> Path:
    build_dir = BUILD_ROOT / env
    firmware = build_dir / "firmware.bin"
    if not firmware.is_file():
        raise SystemExit(f"{firmware} not found. Build the environment first with 'pio run -e {env}'.")

    extra = load_idedata(env).get("extra") or {}
    flash_images = extra.get("flash_images")
    application_offset = extra.get("application_offset")
    if not flash_images or application_offset is None:
        raise SystemExit(f"{build_dir / 'idedata.json'} does not contain flash image information.")

    parts: list[tuple[str, str]] = []
    for image in flash_images:
        path = Path(image["path"])
        if not path.is_file():
            raise SystemExit(f"{path} is missing. Rebuild the environment with 'pio run -e {env}'.")
        parts.append((str(image["offset"]), str(path)))
    parts.append((str(application_offset), str(firmware)))

    board = load_board(env)
    build = board["build"]
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"{env}.bin"

    merge_command, mode_flag, freq_flag, size_flag = style
    command = [
        *esptool,
        "--chip",
        build["mcu"],
        merge_command,
        "-o",
        str(output),
        mode_flag,
        build.get("flash_mode", "keep"),
        freq_flag,
        flash_frequency(build.get("f_flash", "80000000L")),
        size_flag,
        board["upload"]["flash_size"],
    ]
    for offset, path in parts:
        command.extend([offset, path])

    print(f"Merging {env}...", flush=True)
    try:
        run(command)
    except subprocess.CalledProcessError as error:
        raise SystemExit(
            f"esptool failed for {env} (exit code {error.returncode}). "
            "Make sure esptool 4.0 or newer is installed: python -m pip install -U esptool"
        ) from error

    print(f"Created {output} ({output.stat().st_size} bytes)", flush=True)
    return output


def discovered_envs() -> list[str]:
    if not BUILD_ROOT.is_dir():
        return []
    return sorted(
        path.name
        for path in BUILD_ROOT.iterdir()
        if path.is_dir()
        and (path / "firmware.bin").is_file()
        and (BOARDS_DIR / f"{path.name}.json").is_file()
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "-e",
        "--env",
        action="append",
        dest="envs",
        metavar="ENVIRONMENT",
        help="PlatformIO environment to merge (repeatable). Defaults to every built environment.",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help=f"Output directory (default: {DEFAULT_OUTPUT})",
    )
    args = parser.parse_args()

    envs = args.envs or discovered_envs()
    if not envs:
        parser.error("No built environments found. Run 'pio run' first or pass --env.")

    esptool = find_esptool()
    style = esptool_style(esptool)
    output_dir = args.output.resolve()
    for env in envs:
        merge(env, esptool, style, output_dir)
    print(f"Merged {len(envs)} firmware image(s) into {output_dir}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
