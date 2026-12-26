# /// script
# dependencies = ["ephem"]
# ///
"""Writes test/reference.json: what PyEphem says about the sun and moon, for the tests to compare
the plugin with. Run it with `uv run tools/reference.py`; the tests themselves don't need it.

PyEphem has its own theories for the sun and moon, so agreement isn't a matter of shared code.
"""

import datetime
import json
import math
import pathlib

import ephem

PLACES = {
    "Longyearbyen": (78.2232, 15.6267),
    "Tromso": (69.6492, 18.9553),
    "Stockholm": (59.3293, 18.0686),
    "London": (51.5072, -0.1276),
    "New York": (40.7128, -74.0060),
    "Quito": (-0.1807, -78.4678),
    "Tokyo": (35.6762, 139.6503),
    "Sydney": (-33.8688, 151.2093),
}
MOMENTS = [
    "2026-03-20 05:10", "2026-05-17 23:40", "2026-06-21 12:00", "2026-07-26 22:30", "2026-09-23 17:45",
    "2026-11-24 10:20", "2026-12-26 03:00", "2027-01-15 11:15", "2027-02-20 20:05", "2030-10-02 08:30",
]
# PyEphem counts angles in radians and time in days.
REFRACTION = math.radians(34 / 60)  # how far the air lifts something on the horizon
HOUR = ephem.hour


def observer(place, date):
    o = ephem.Observer()
    o.lat, o.lon = (str(x) for x in PLACES[place])
    o.elevation = 0
    o.pressure = 0  # no refraction: the plugin's altitudes are without it
    o.date = date
    return o


def unix(date):
    """Seconds since 1970."""
    return None if date is None else (date - ephem.Date("1970/1/1")) * 86400


def seen(body, place, date):
    b = body()
    o = observer(place, date)
    b.compute(o)
    return b, o


def above_horizon(body, place):
    """A function of time: how far the upper edge is above the horizon. It rises or sets at zero."""
    def height(date):
        b, _ = seen(body, place, date)
        return b.alt + b.radius + REFRACTION
    return height


def above_twilight(place):
    """The same for the sun's centre and the end of civil twilight, 6 degrees below the horizon."""
    return lambda date: seen(ephem.Sun, place, date)[0].alt + math.radians(6)


def crossings(height, start, end):
    """Every rise and set, by brute force: sampled each 4 minutes, so short ones aren't missed.

    PyEphem's own next_rising gives up in polar regions; check_against_pyephem compares the two
    everywhere else."""
    step = 4 * ephem.minute
    a, up = start, height(start) > 0
    while a < end:
        b = min(a + step, end)
        now_up = height(b) > 0
        if now_up != up:
            lo, hi = a, b
            while hi - lo > ephem.second / 10:
                mid = (lo + hi) / 2
                if (height(mid) > 0) == up:
                    lo = mid
                else:
                    hi = mid
            yield (lo + hi) / 2, now_up
        a, up = b, now_up


def first(found, rising):
    return next((at for at, r in found if r == rising), None)


def next_one(height, start, rising, days):
    return first(crossings(height, start, start + days), rising)


def check_against_pyephem(body, place, now, rising, ours):
    if abs(PLACES[place][0]) > 60:
        return
    o = observer(place, now)
    o.horizon = "-0:34"
    theirs = (o.next_rising if rising else o.next_setting)(body())
    assert abs(theirs - ours) < 5 * ephem.second, (place, now, body, rising, unix(theirs) - unix(ours))


def sky(body, place, now):
    b, o = seen(body, place, now)
    hour_angle = (math.degrees(o.sidereal_time() - b.ra) + 180) % 360 - 180
    return {"altitude": math.degrees(b.alt), "azimuth": math.degrees(b.az), "hour_angle": hour_angle}


def case(place, moment):
    """All that the tests compare, for one place and moment. Its days are solar days."""
    now = ephem.Date(moment)
    o = observer(place, now)
    noon = min((o.previous_transit(ephem.Sun()), o.next_transit(ephem.Sun())), key=lambda t: abs(t - now))
    start, end = noon - 0.5, noon + 0.5
    sun, moon = above_horizon(ephem.Sun, place), above_horizon(ephem.Moon, place)

    today = list(crossings(sun, start, end))
    twilight = list(crossings(above_twilight(place), start, end))
    moons = list(crossings(moon, start, end))

    length, since, up = 0, start, sun(start) > 0
    for at, rising in today:
        if up:
            length += at - since
        since, up = at, rising
    if up:
        length += end - since

    coming = {
        "next_sunrise": next_one(sun, now, True, 370), "next_sunset": next_one(sun, now, False, 370),
        "next_moonrise": next_one(moon, now, True, 31), "next_moonset": next_one(moon, now, False, 31),
    }
    check_against_pyephem(ephem.Sun, place, now, True, coming["next_sunrise"])
    check_against_pyephem(ephem.Sun, place, now, False, coming["next_sunset"])
    check_against_pyephem(ephem.Moon, place, now, True, coming["next_moonrise"])
    check_against_pyephem(ephem.Moon, place, now, False, coming["next_moonset"])

    m, s = ephem.Moon(now), ephem.Sun(now)
    # The apparent places, as PyEphem's own search for new and full moon has it. ephem.Ecliptic(body)
    # would give the astrometric ones, 20" off for the sun.
    ahead = ephem._libastro.eq_ecl(now, m.g_ra, m.g_dec)[0] - ephem._libastro.eq_ecl(now, s.g_ra, s.g_dec)[0]
    return {
        "place": place, "latitude": PLACES[place][0], "longitude": PLACES[place][1], "now": unix(now),
        "sun": {
            "solar_noon": unix(noon),
            "sunrise": unix(first(today, True)), "sunset": unix(first(today, False)),
            "civil_dawn": unix(first(twilight, True)), "civil_dusk": unix(first(twilight, False)),
            "next_sunrise": unix(coming["next_sunrise"]), "next_sunset": unix(coming["next_sunset"]),
            "day_length_minutes": length * 1440, "is_up": sun(now) > 0, **sky(ephem.Sun, place, now),
        },
        "moon": {
            "moonrise": unix(first(moons, True)), "moonset": unix(first(moons, False)),
            "next_moonrise": unix(coming["next_moonrise"]), "next_moonset": unix(coming["next_moonset"]),
            "phase": math.degrees(ahead) % 360 / 360, "illumination": m.phase,
            "age": now - ephem.previous_new_moon(now),
            "next_new_moon": unix(ephem.next_new_moon(now)), "next_full_moon": unix(ephem.next_full_moon(now)),
            **sky(ephem.Moon, place, now),
        },
    }


if __name__ == "__main__":
    out = pathlib.Path(__file__).parent.parent / "test" / "reference.json"
    cases = [case(place, moment) for place in PLACES for moment in MOMENTS]
    out.write_text(json.dumps({"pyephem": ephem.__version__, "cases": cases}, indent=1) + "\n")
    print(f"{len(cases)} cases, PyEphem {ephem.__version__}")
