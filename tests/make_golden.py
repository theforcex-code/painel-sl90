"""Gera tests/golden.json com os pacotes do painel do PC (já conferidos na luz).

Os testes em JavaScript comparam byte a byte com este arquivo, para a versão
web mandar exatamente o que a versão em Python manda.

Precisa da versão em Python do painel na pasta vizinha painel-sl90 (não
faz parte deste repositório); o golden.json já gerado basta para os testes.

Uso: python tests/make_golden.py
"""
from __future__ import annotations

import json
import sys
from dataclasses import asdict, replace
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "painel-sl90"))

import protocol  # noqa: E402
from controller import PanelState, packets_for  # noqa: E402
from protocol import ProtocolError, Variant  # noqa: E402

MAC_TEXT = "AA:BB:CC:DD:EE:FF"
MAC = protocol.parse_mac(MAC_TEXT)
STATES = (
    PanelState(),
    PanelState(brightness=0, kelvin=2500, hue=360, sat=0, speed=1),
    PanelState(brightness=100, kelvin=10000, hue=299, sat=77, speed=10),
    PanelState(brightness=63, kelvin=4350, hue=120, sat=100, speed=7),
    PanelState(brightness=7, kelvin=4450, hue=256, sat=50, speed=3),
)


def _hex(packets: list[bytes]) -> list[str]:
    return [packet.hex() for packet in packets]


def _transition(prev: PanelState, new: PanelState, variant: Variant) -> dict[str, object]:
    mac = MAC if variant is Variant.INFINITY else ()
    case: dict[str, object] = {"variant": variant.value, "prev": asdict(prev), "next": asdict(new)}
    try:
        plan = packets_for(prev, new, variant, mac)
    except ProtocolError:
        return {**case, "error": True}
    return {**case, "packets": _hex(plan.packets), "cyclesPower": plan.cycles_power}


def _transitions() -> list[dict[str, object]]:
    cases = []
    for variant in Variant:
        for base in STATES:
            cases.append(_transition(base, replace(base, mode="cct"), variant))
            cases.append(_transition(base, replace(base, mode="hsi"), variant))
            for scene_id in protocol.SCENES:
                entering = replace(base, mode="scene", scene=scene_id)
                cases.append(_transition(base, entering, variant))
                cases.append(_transition(entering, replace(entering, speed=base.speed % 10 + 1), variant))
    return cases


def main() -> None:
    golden = {
        "mac": MAC_TEXT,
        "powerOn": protocol.power_packet(True).hex(),
        "powerOff": protocol.power_packet(False).hex(),
        "powerQuery": protocol.power_query_packet().hex(),
        "scenes": [
            {"id": scene_id, "name": scene.name, "classic": scene.legacy_id is not None}
            for scene_id, scene in protocol.SCENES.items()
        ],
        "transitions": _transitions(),
    }
    target = HERE / "golden.json"
    target.write_text(json.dumps(golden, ensure_ascii=False, indent=1), encoding="utf-8")
    sys.stdout.write(f"{len(golden['transitions'])} casos em {target.name}\n")


if __name__ == "__main__":
    main()
