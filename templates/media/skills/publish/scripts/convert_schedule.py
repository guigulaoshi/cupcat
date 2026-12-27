#!/usr/bin/env python3
"""把电脑所在时区的时间换算成同一时刻的北京时间（各平台定时用）。"""

from __future__ import annotations

import argparse
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import sys

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")



ZONEINFO_MARKER = "zoneinfo/"
INPUT_FORMATS = ("%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M")


def valid_zone_name(value: str | None) -> str | None:
    if not value:
        return None
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError):
        return None
    return value


def name_from_symlink(path: Path) -> str | None:
    try:
        target = str(path.resolve(strict=True))
    except (OSError, RuntimeError):
        return None
    if ZONEINFO_MARKER not in target:
        return None
    return valid_zone_name(target.split(ZONEINFO_MARKER, 1)[1])


def system_zone_name() -> str:
    candidates = [
        valid_zone_name(os.environ.get("TZ")),
        name_from_symlink(Path("/etc/localtime")),
        name_from_symlink(Path("/var/db/timezone/zoneinfo")),
    ]

    timezone_file = Path("/etc/timezone")
    if timezone_file.is_file():
        try:
            candidates.append(valid_zone_name(timezone_file.read_text(encoding='utf-8').strip()))
        except OSError:
            pass

    for candidate in candidates:
        if candidate:
            return candidate
    raise RuntimeError(
        "Could not resolve the computer's current IANA time zone. "
        "Ask the user to provide an explicit IANA zone."
    )


def parse_wall_time(value: str) -> datetime:
    for date_format in INPUT_FORMATS:
        try:
            return datetime.strptime(value, date_format)
        except ValueError:
            continue
    raise ValueError("Use YYYY-MM-DD HH:MM or YYYY-MM-DDTHH:MM.")


def round_trip_matches(naive: datetime, zone: ZoneInfo, fold: int) -> bool:
    candidate = naive.replace(tzinfo=zone, fold=fold)
    round_trip = candidate.astimezone(timezone.utc).astimezone(zone)
    return round_trip.replace(tzinfo=None) == naive and round_trip.fold == fold


def localize(naive: datetime, zone: ZoneInfo) -> datetime:
    fold0_valid = round_trip_matches(naive, zone, 0)
    fold1_valid = round_trip_matches(naive, zone, 1)
    fold0 = naive.replace(tzinfo=zone, fold=0)
    fold1 = naive.replace(tzinfo=zone, fold=1)

    if not fold0_valid and not fold1_valid:
        raise ValueError(
            "The requested local time does not exist because of a clock change."
        )
    if fold0_valid and fold1_valid and fold0.utcoffset() != fold1.utcoffset():
        raise ValueError(
            "The requested local time is ambiguous because of a clock change. "
            "Ask the user to choose a different, unambiguous local time."
        )
    return fold0 if fold0_valid else fold1


def payload(local_datetime: datetime, zone_name: str) -> dict[str, object]:
    beijing = local_datetime.astimezone(ZoneInfo("Asia/Shanghai"))
    now = datetime.now(timezone.utc)
    # 浏览器按电脑时区显示，跟 --timezone 给的输入时区不一定相同
    here = local_datetime.astimezone()
    return {
        "input_timezone": zone_name,
        "utc_instant": local_datetime.astimezone(timezone.utc).isoformat(),
        "is_future": local_datetime.astimezone(timezone.utc) > now,
        "local": {
            "date": local_datetime.strftime("%Y-%m-%d"),
            "time": local_datetime.strftime("%H:%M"),
            "iso": local_datetime.isoformat(),
            "utc_offset": local_datetime.strftime("%z"),
            "timezone": zone_name,
        },
        "computer": {
            "date": here.strftime("%Y-%m-%d"),
            "time": here.strftime("%H:%M"),
            "utc_offset": here.strftime("%z"),
        },
        "beijing": {
            "date": beijing.strftime("%Y-%m-%d"),
            "time": beijing.strftime("%H:%M"),
            "iso": beijing.isoformat(),
            "utc_offset": beijing.strftime("%z"),
            "timezone": "Asia/Shanghai",
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Convert a computer-local future wall time to Beijing time."
    )
    parser.add_argument("datetime", help="YYYY-MM-DD HH:MM")
    parser.add_argument("--timezone", help="Explicit IANA timezone, e.g. America/Los_Angeles")
    args = parser.parse_args()

    try:
        zone_name = args.timezone or system_zone_name()
        if not valid_zone_name(zone_name):
            raise ValueError("Unknown IANA timezone")
        local_datetime = localize(parse_wall_time(args.datetime), ZoneInfo(zone_name))
        result = payload(local_datetime, zone_name)
    except (RuntimeError, ValueError) as error:
        parser.error(str(error))

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
