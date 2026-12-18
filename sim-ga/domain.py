"""Whole-atoll simulation domain: Huvadhoo (Gaafu Alifu + Gaafu Dhaalu) and the ocean round it.

Huvadhoo is one lagoon behind one rim; Gaafu Alifu is its northern half. Water that leaves through a south pass can
come in through an east one, so the whole atoll is simulated, with open sea on all four sides.
"""

DOMAIN = {"south": 0.05, "north": 1.05, "west": 72.85, "east": 73.72}
DX_M = 200.0
TERRAIN_ZOOM = 10
LAND_ZOOM = 12
RIM_WAY = "671807065"  # data/rims.json: Huvadhoo outline
ATOLLS = ("gaafu-alif", "gaafu-dhaalu")

# Maldives wall clock, inclusive dates. Dec 17 is spin-up; Dec 18-19 UTC is the comparison window.
WINDOW = ("2026-12-17", "2026-12-20")
SPINUP_H = 24
