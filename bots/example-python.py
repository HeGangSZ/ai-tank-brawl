#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 任意语言接入示例：按 JSONL 协议读 stdin，每收到一条 obs 就回一条 cmd。
# 只允许 stdout 输出协议 JSON；调试信息请写 stderr。
import json
import math
import sys


def send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def norm(a):
    a = (a + math.pi) % (2 * math.pi)
    return a - math.pi


def blocked(me, walls, arena, dist=64):
    x = me["x"] + math.cos(me["angle"]) * dist
    y = me["y"] + math.sin(me["angle"]) * dist
    if x < 24 or x > arena["width"] - 24 or y < 24 or y > arena["height"] - 24:
        return True
    for w in walls:
        if w["x"] - 14 <= x <= w["x"] + w["w"] + 14 and w["y"] - 14 <= y <= w["y"] + w["h"] + 14:
            return True
    return False


def los(me, e, walls):
    for i in range(1, 16):
        t = i / 16
        x = me["x"] + (e["x"] - me["x"]) * t
        y = me["y"] + (e["y"] - me["y"]) * t
        for w in walls:
            if w["x"] <= x <= w["x"] + w["w"] and w["y"] <= y <= w["y"] + w["h"]:
                return False
    return True


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        kind = msg.get("type")
        if kind == "init":
            send({
                "type": "ready",
                "meta": {
                    "name": "Python · 示例",
                    "color": "#ec4899",
                    "author": "example",
                    "description": "最小 JSONL 示例：巡逻 + 炮塔瞄准最近敌人 + 有视线才开火",
                },
            })
            continue
        if kind != "obs":
            continue
        me = msg["me"]
        enemies = [e for e in msg["enemies"] if e["alive"]]
        cmd = {"throttle": 0.7, "turn": 0.0, "turret": 0.0, "fire": False}
        if me["alive"]:
            if blocked(me, msg["walls"], msg["arena"]):
                cmd["throttle"] = 0.25
                cmd["turn"] = 1.0
            if enemies:
                target = min(enemies, key=lambda e: math.hypot(e["x"] - me["x"], e["y"] - me["y"]))
                want = math.atan2(target["y"] - me["y"], target["x"] - me["x"])
                err = norm(want - me["turretWorld"])
                cmd["turret"] = max(-1.0, min(1.0, err * 4.0))
                visible = los(me, target, msg["walls"])
                cmd["fire"] = bool(visible and abs(err) < 0.08 and me["cooldown"] <= 0.05)
        send({"type": "cmd", "cmd": cmd})


if __name__ == "__main__":
    main()
