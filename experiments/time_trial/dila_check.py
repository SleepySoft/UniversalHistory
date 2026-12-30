"""Verify selected era/date pairs against DILA. Only CE date strings leave the machine."""
import argparse
import json
from pathlib import Path
import time
from urllib.request import urlopen

# Midyear checks confirm only that the regnal year overlaps the CE year.
# A sample day cannot establish the start and end of a historical year.
CHECKS = {
    "0184": ("光和", "7"), "0188": ("中平", "5"), "0189": ("中平", "6"),
    "0190": ("初平", "1"), "0192": ("初平", "3"),
    "0207": ("建安", "12"), "0208": ("建安", "13"),
    "0211": ("建安", "16"), "0212": ("建安", "17"),
    "0217": ("建安", "22"), "0218": ("建安", "23"),
    "0219": ("建安", "24"), "0238": ("延熙", "1"),
    "0199-02-07": ("建安", "3", "十二", "24", "癸酉"),
    "0202-06-28": ("建安", "7", "五", "21", "庚戌"),
    "0220-01-23": ("建安", "24", "十二", "1"),
    "0220-02-21": ("建安", "24", "十二", "30"),
    "0220-02-22": ("建安", "25", "正", "1"),
}
URL = "https://authority.dila.edu.tw/webwidget/getAuthorityData.php?type=time&when=%2B{}&format=s&jsoncallback=abc123"
KEYS = ("era", "yearNumber", "lunar_month", "dayNumber", "dayGanzhi")


def check(cache):
    cache.mkdir(exist_ok=True, parents=True)
    for key, expected in CHECKS.items():
        day = key if "-" in key else key + "-07-01"
        path = cache / (day + ".txt")
        if path.exists():
            raw = path.read_text(encoding="utf8")
        else:
            time.sleep(1.1)
            raw = urlopen(URL.format(day), timeout=15).read().decode("utf8")
        if not raw.startswith("abc123("):
            raise ValueError(day)
        entries = json.loads(raw[7:].rstrip(");\n\r"))["W"].values()
        # Retain every contemporary polity when looking for a match.
        if not any(v["ceDate"] == "+" + day and
                   tuple(v[k] for k in KEYS[:len(expected)]) == expected and
                   (len(expected) < 3 or v["leap_month"] == "0") for v in entries):
            raise ValueError((day, expected))
        if not path.exists():
            path.write_text(raw, encoding="utf8")
        print(day, *expected)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    check(parser.parse_args().cache)
