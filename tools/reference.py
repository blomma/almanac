# /// script
# dependencies = ["skyfield==1.55"]
# ///
"""Writes test/reference.json: where the sun and moon are according to NASA's Jet Propulsion
Laboratory (JPL), for the tests to compare the plugin with. Run it with `uv run tools/reference.py`;
the tests themselves don't need it.

The positions are from DE440, which JPL fitted to measurements such as the time that laser light takes
to the moon and back. Skyfield reads it, and works out how things look from a place on the turning
Earth. The plugin shares neither the data nor the code.

The first run downloads the part of DE440 for 1849 to 2150, 32 MB, into .cache/.
"""

import concurrent.futures
import datetime
import itertools
import json
import pathlib

import numpy as np
import skyfield
from skyfield import almanac
from skyfield.api import Loader, wgs84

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
ROOT = pathlib.Path(__file__).parent.parent
CACHE = ROOT / ".cache"
CACHE.mkdir(exist_ok=True)

# Moments are counted in days here, in Terrestrial Time as DE440 does. Only case() and unix() convert
# them from and to the UTC of clocks.
TIME = Loader(CACHE).timescale()  # comes with Skyfield, along with how the Earth's rotation varies
SECOND = 1 / 86400
MINUTE = 60 * SECOND

DE440 = Loader(CACHE)("de440s.bsp")
EARTH, SUN, MOON = DE440["earth"], DE440["sun"], DE440["moon"]
RADIUS_KM = {SUN: 695700, MOON: 1737.4}
REFRACTION = 34 / 60  # degrees; how far the air lifts something on the horizon


def unix(at):
    """Seconds since 1970."""
    return None if at is None else TIME.tt_jd(at).utc_datetime().timestamp()


def observer(place):
    return EARTH + wgs84.latlon(*PLACES[place], elevation_m=0)


def seen(body, place, at):
    """The body as it looks from the place. `at` can be one moment or an array of them."""
    return observer(place).at(TIME.tt_jd(at)).observe(body).apparent()


def radius(body, distance):
    """Half the body's width in the sky, in degrees."""
    return np.degrees(np.arcsin(RADIUS_KM[body] / distance.km))


def above_horizon(body, place):
    """A function of time: how far the upper edge is above the horizon. It rises or sets at zero."""
    def height(at):
        altitude, _, distance = seen(body, place, at).altaz()  # without refraction
        return altitude.degrees + radius(body, distance) + REFRACTION
    return height


def above_twilight(place):
    """The same for the sun's centre and the end of civil twilight, 6 degrees below the horizon."""
    return lambda at: seen(SUN, place, at).altaz()[0].degrees + 6


def crossings(height, start, end):
    """Every rise and set, as (moment, rising), by brute force: sampled each 4 minutes, so short ones
    aren't missed.

    Skyfield's own search expects one of each a day, which doesn't hold in polar regions;
    check_against_skyfield compares the two everywhere else."""
    at = np.linspace(start, end, int(np.ceil((end - start) / (4 * MINUTE))) + 1)
    up = height(at) > 0
    changes = np.nonzero(up[1:] != up[:-1])[0]
    if not len(changes):
        return []
    # Keep the half that each one happens in, over and over: all of them at once.
    low, high, rising = at[changes], at[changes + 1], up[changes + 1]
    while np.max(high - low) > SECOND / 100:
        middle = (low + high) / 2
        after = (height(middle) > 0) == rising
        low, high = np.where(after, low, middle), np.where(after, middle, high)
    return [(float(t), bool(r)) for t, r in zip((low + high) / 2, rising)]


def first(found, rising):
    return next((at for at, r in found if r == rising), None)


def next_one(height, start, rising, days):
    """Looks a few days at a time, as it's nearly always in the first ones."""
    end = start + days
    while start < end:
        stop = min(start + 5, end)
        at = first(crossings(height, start, stop), rising)
        if at is not None:
            return at
        start = stop
    return None


def check_against_skyfield(body, place, now, rising, ours):
    if abs(PLACES[place][0]) > 60:
        return
    horizon = -REFRACTION - radius(body, seen(body, place, ours).distance())
    find = almanac.find_risings if rising else almanac.find_settings
    found, crosses = find(observer(place), body, TIME.tt_jd(now), TIME.tt_jd(now + 3), horizon)
    theirs = found.tt[crosses][0]
    assert abs(theirs - ours) < SECOND, (place, unix(now), body, rising, (theirs - ours) / SECOND)


def sky(body, place, now):
    apparent = seen(body, place, now)
    altitude, azimuth, _ = apparent.altaz()
    hour_angle = np.degrees(apparent.hadec()[0].radians)
    return {
        "altitude": float(altitude.degrees), "azimuth": float(azimuth.degrees),
        "hour_angle": float((hour_angle + 180) % 360 - 180),
    }


def phases(start, end):
    """Each new moon (0), first quarter (1), full moon (2) and last quarter (3), as (moment, which)."""
    found, which = almanac.find_discrete(TIME.tt_jd(start), TIME.tt_jd(end), almanac.moon_phases(DE440))
    return list(zip(found.tt.tolist(), which.tolist()))


def case(place, text):
    """All that the tests compare, for one place and moment. Its days are solar days."""
    clock = datetime.datetime.fromisoformat(text + "+00:00")
    now = TIME.from_datetime(clock).tt
    noons = almanac.find_transits(observer(place), SUN, TIME.tt_jd(now - 1), TIME.tt_jd(now + 1)).tt
    noon = float(min(noons, key=lambda at: abs(at - now)))
    start, end = noon - 0.5, noon + 0.5
    sun, moon = above_horizon(SUN, place), above_horizon(MOON, place)

    today = crossings(sun, start, end)
    twilight = crossings(above_twilight(place), start, end)
    moons = crossings(moon, start, end)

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
    check_against_skyfield(SUN, place, now, True, coming["next_sunrise"])
    check_against_skyfield(SUN, place, now, False, coming["next_sunset"])
    check_against_skyfield(MOON, place, now, True, coming["next_moonrise"])
    check_against_skyfield(MOON, place, now, False, coming["next_moonset"])

    # The phase is the same for everyone, so these are as seen from the centre of the Earth.
    lit = EARTH.at(TIME.tt_jd(now)).observe(MOON).apparent().fraction_illuminated(SUN)
    last_new = [at for at, which in phases(now - 31, now) if which == 0][-1]
    ahead = phases(now, now + 31)
    return {
        "place": place, "latitude": PLACES[place][0], "longitude": PLACES[place][1],
        "now": clock.timestamp(),
        "sun": {
            "solar_noon": unix(noon),
            "sunrise": unix(first(today, True)), "sunset": unix(first(today, False)),
            "civil_dawn": unix(first(twilight, True)), "civil_dusk": unix(first(twilight, False)),
            "next_sunrise": unix(coming["next_sunrise"]), "next_sunset": unix(coming["next_sunset"]),
            "day_length_minutes": length * 1440, "is_up": bool(sun(now) > 0), **sky(SUN, place, now),
        },
        "moon": {
            "moonrise": unix(first(moons, True)), "moonset": unix(first(moons, False)),
            "next_moonrise": unix(coming["next_moonrise"]), "next_moonset": unix(coming["next_moonset"]),
            "phase": float(almanac.moon_phase(DE440, TIME.tt_jd(now)).degrees) / 360,
            "illumination": float(lit) * 100,
            "age": now - last_new,
            "next_new_moon": unix(next(at for at, which in ahead if which == 0)),
            "next_full_moon": unix(next(at for at, which in ahead if which == 2)),
            **sky(MOON, place, now),
        },
    }


if __name__ == "__main__":
    out = ROOT / "test" / "reference.json"
    source = f"JPL DE440, read with Skyfield {'.'.join(map(str, skyfield.VERSION))}"
    with concurrent.futures.ProcessPoolExecutor(max_workers=4) as pool:
        cases = list(pool.map(case, *zip(*itertools.product(PLACES, MOMENTS))))
    out.write_text(json.dumps({"source": source, "cases": cases}, indent=1) + "\n")
    print(f"{len(cases)} cases, {source}")
