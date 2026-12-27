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
import functools
import itertools
import json
import pathlib
import zoneinfo

import numpy as np
import skyfield
from skyfield import almanac, eclipselib
from skyfield.api import Loader, wgs84
from skyfield.framelib import ecliptic_frame
from skyfield.nutationlib import iau2000b_radians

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
# The plugin doesn't know these, and works out the day of the week without them.
ZONES = {
    "Longyearbyen": "Arctic/Longyearbyen", "Tromso": "Europe/Oslo", "Stockholm": "Europe/Stockholm",
    "London": "Europe/London", "New York": "America/New_York", "Quito": "America/Guayaquil",
    "Tokyo": "Asia/Tokyo", "Sydney": "Australia/Sydney",
}
MOMENTS = [
    "2026-03-20 05:10", "2026-05-17 23:40", "2026-06-21 12:00", "2026-07-26 22:30", "2026-09-23 17:45",
    "2026-11-24 10:20", "2026-12-26 03:00", "2027-01-15 11:15", "2027-02-20 20:05", "2030-10-02 08:30",
]
ROOT = pathlib.Path(__file__).parent.parent
CACHE = ROOT / ".cache"
CACHE.mkdir(exist_ok=True)

# Moments are counted in days here, in Terrestrial Time as DE440 does. Only moment() and unix() convert
# them from and to the UTC of clocks.
TIME = Loader(CACHE).timescale()  # comes with Skyfield, along with how the Earth's rotation varies
SECOND = 1 / 86400
MINUTE = 60 * SECOND

DE440 = Loader(CACHE)("de440s.bsp")
EARTH, SUN, MOON = DE440["earth"], DE440["sun"], DE440["moon"]
RADIUS_KM = {SUN: 695700, MOON: 1737.4}
EARTH_RADIUS_KM = 6378.137
# DE440 has the outer planets together with their moons, which is as good as the planet itself here.
PLANETS = {name: DE440[name + " barycenter"] for name in (
    "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto")}
VISIBLE_PLANETS = ("mercury", "venus", "mars", "jupiter", "saturn")
BODIES = {"sun": SUN, "moon": MOON, **PLANETS}
REFRACTION = 34 / 60  # degrees; how far the air lifts something on the horizon


def utc(text):
    return datetime.datetime.fromisoformat(text + "+00:00")


def moment(text):
    return TIME.from_datetime(utc(text)).tt


def instant(at):
    """What Skyfield wants for a moment, or an array of them. The nodding of the Earth's axis is worked
    out the short way, as Skyfield's own searches do: 0.001" off, and several times faster."""
    t = TIME.tt_jd(at)
    t._nutation_angles_radians = iau2000b_radians(t)
    return t


def unix(at):
    """Seconds since 1970."""
    return None if at is None else instant(at).utc_datetime().timestamp()


def observer(place):
    return EARTH + wgs84.latlon(*PLACES[place], elevation_m=0)


def seen(body, place, at):
    """The body as it looks from the place. `at` can be one moment or an array of them."""
    return observer(place).at(instant(at)).observe(body).apparent()


def radius(body, distance):
    """Half the body's width in the sky, in degrees. A planet is a point."""
    return np.degrees(np.arcsin(RADIUS_KM.get(body, 0) / distance.km))


def above_horizon(body, place):
    """A function of time: how far the upper edge is above the horizon. It rises or sets at zero."""
    def height(at):
        altitude, _, distance = seen(body, place, at).altaz()  # without refraction
        return altitude.degrees + radius(body, distance) + REFRACTION
    return height


def sun_above(altitude, place):
    """The same for the sun's centre and an altitude, such as -6 degrees at the end of civil twilight."""
    return lambda at: seen(SUN, place, at).altaz()[0].degrees - altitude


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
    found, crosses = find(observer(place), body, instant(now), instant(now + 3), horizon)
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


def from_centre(body, at):
    """Kilometres from the centre of the Earth."""
    return float(EARTH.at(instant(at)).observe(body).apparent().distance().km)


def phases(start, end):
    """Each new moon (0), first quarter (1), full moon (2) and last quarter (3), as (moment, which)."""
    found, which = almanac.find_discrete(instant(start), instant(end), almanac.moon_phases(DE440))
    return list(zip(found.tt.tolist(), which.tolist()))


def up_for(found, height, start, end):
    """How long the body is up, in days, from its rises and sets."""
    length, since, up = 0, start, height(start) > 0
    for at, rising in found:
        if up:
            length += at - since
        since, up = at, rising
    return length + (end - since if up else 0)


def solar_noon(place, near):
    noons = almanac.find_transits(observer(place), SUN, instant(near - 1), instant(near + 1)).tt
    return float(min(noons, key=lambda at: abs(at - near)))


def remembering(height):
    """The same function, for asking about the same moments again without working them out again."""
    known = {}
    def look_up(at):
        key = np.asarray(at).tobytes()
        if key not in known:
            known[key] = height(at)
        return known[key]
    return look_up


def window(height, rising, start, end):
    """The first rise or set in a stretch of time, and how early or late it would be with the planet 0.1
    degrees higher or lower. That is how far off the plugin may be. Usually it's a minute or so, but
    where a planet skims the horizon it can be days. None if there is no such event, or "unsure" if 0.1
    degrees decide whether there is one."""
    def raised(by):
        return lambda at: height(at) + by
    exact, higher, lower = (next_one(raised(by), start, rising, end - start) for by in (0, 0.1, -0.1))
    if exact is None and higher is None and lower is None:
        return None
    if exact is None or higher is None or lower is None:
        return "unsure"
    # Those can be on other days. These are for the same rise or set.
    first_limit, last_limit = (0.1, -0.1) if rising else (-0.1, 0.1)
    before = [at for at, r in crossings(raised(first_limit), exact - 1, exact) if r == rising]
    after = [at for at, r in crossings(raised(last_limit), exact, exact + 1) if r == rising]
    earliest = min([exact, higher, lower] + before[-1:])
    latest = max([exact, higher, lower] + after[:1])
    if not before or not after or earliest <= start or latest >= end:
        return "unsure"
    return {"exact": unix(exact), "earliest": unix(earliest), "latest": unix(latest)}


def planet_risings(body, place, now, start, end):
    height = remembering(above_horizon(body, place))
    return {
        "rise": window(height, True, start, end), "set": window(height, False, start, end),
        "next_rise": window(height, True, now, now + 370), "next_set": window(height, False, now, now + 370),
    }


def risings(body, place, now, start, end, days):
    """Today's rise and set, and the next ones."""
    height = above_horizon(body, place)
    today = crossings(height, start, end)
    result = {"rise": first(today, True), "set": first(today, False)}
    for name, rising in ("next_rise", True), ("next_set", False):
        result[name] = next_one(height, now, rising, days)
        check_against_skyfield(body, place, now, rising, result[name])
    return {name: unix(at) for name, at in result.items()}


# ---------------------------------------------------------------- eclipses

def covered(apart, radius, covers):
    """The part of a disc that another one covers: added up over thin strips, not with a formula."""
    x = (np.arange(20000) + 0.5) / 20000 * 2 * radius - radius
    half = np.sqrt(radius**2 - x**2)
    other = np.sqrt(np.maximum(0, covers**2 - (x - apart) ** 2))
    return float(np.sum(np.minimum(half, other)) / np.sum(half))


def solar_view(place, at):
    """How far apart the sun and moon are, and their radii, in degrees."""
    sun, moon = seen(SUN, place, at), seen(MOON, place, at)
    return sun.separation_from(moon).degrees, radius(SUN, sun.distance()), radius(MOON, moon.distance())


def lunar_view(at):
    """The same for the shadow of the Earth and the moon, from the centre of the Earth."""
    earth = EARTH.at(instant(at))
    sun, moon = earth.observe(SUN).apparent(), earth.observe(MOON).apparent()
    parallax = [np.degrees(np.arcsin(EARTH_RADIUS_KM / x.distance().km)) for x in (moon, sun)]
    shadow = 1.01 * parallax[0] + parallax[1] - radius(SUN, sun.distance())
    return 180 - sun.separation_from(moon).degrees, radius(MOON, moon.distance()), shadow


@functools.cache
def syzygies(which):
    """Every new (0) or full moon (2) in the years that matter."""
    return [at for at, phase in phases(moment("2026-01-01 00:00"), moment("2046-01-01 00:00")) if phase == which]


@functools.cache
def eclipse(kind, place, near):
    """An eclipse as seen from a place: sampled every 10 seconds, and only while the body is up."""
    view = functools.partial(solar_view, place) if kind == "solar" else lunar_view
    coarse = np.arange(near - 0.25, near + 0.25, 2 * MINUTE)
    apart, size, covers = view(coarse)
    touching = np.nonzero(apart < size + covers)[0]
    if not len(touching):
        return None
    at = np.arange(coarse[touching[0]] - 3 * MINUTE, coarse[touching[-1]] + 3 * MINUTE, 10 * SECOND)
    apart, size, covers = view(at)
    visible = (apart < size + covers) & (above_horizon(SUN if kind == "solar" else MOON, place)(at) > 0)
    if not visible.any():
        return None
    shown = np.nonzero(visible)[0]
    assert len(shown) == shown[-1] - shown[0] + 1, "goes below the horizon halfway"
    peak = shown[np.argmin(apart[shown])]
    a, r, c = apart[peak], size[peak], covers[peak]
    return {
        "start": at[shown[0]], "end": at[shown[-1]], "peak": at[peak],
        "type": "Total" if c - r >= a else "Annular" if r - c >= a else "Partial",
        "coverage": 100 * covered(a, r, c),
    }


def next_eclipse(kind, place, now):
    for near in syzygies(0 if kind == "solar" else 2):
        if near < now - 0.5:
            continue
        found = eclipse(kind, place, near)
        if found and found["end"] > now:
            return {k: unix(v) if k in ("start", "end", "peak") else v for k, v in found.items()}
    return None


def check_lunar_eclipses():
    """Skyfield has its own list of lunar eclipses. Penumbral ones (0) don't count here."""
    at, which, _ = eclipselib.lunar_eclipses(instant(moment("2026-01-01 00:00")), instant(moment("2040-01-01 00:00")), DE440)
    theirs = [(t, w) for t, w in zip(at.tt, which) if w > 0]
    ours = []
    for near in syzygies(2):
        around = np.arange(near - 0.2, near + 0.2, 10 * SECOND)
        apart, size, shadow = lunar_view(around)
        i = np.argmin(apart)
        if around[i] < moment("2040-01-01 00:00") and apart[i] < size[i] + shadow[i]:
            ours.append((around[i], 2 if shadow[i] - size[i] >= apart[i] else 1))
    assert len(ours) == len(theirs), (len(ours), len(theirs))
    for (a, b), (c, d) in zip(ours, theirs):
        assert abs(a - c) < MINUTE and b == d, (unix(a), b, unix(c), d)


# ---------------------------------------------------------------- astrology

def longitude(body, at):
    """Along the zodiac, from the centre of the Earth."""
    return EARTH.at(instant(at)).observe(body).apparent().frame_latlon(ecliptic_frame)[1].degrees


def half_turn(degrees):
    return (degrees + 180) % 360 - 180


def sign(degrees):
    return np.floor(np.asarray(degrees) % 360 / 30).astype(int)


def change(value, start, step, days):
    """When value(at) first stops being what it is at the start, sampled each `step` days."""
    before = value(start)
    begin = start
    while begin < start + days:
        at = begin + np.arange(501) * step
        differs = np.nonzero(value(at) != before)[0]
        if len(differs):
            low, high = at[max(0, differs[0] - 1)], at[differs[0]]
            while high - low > SECOND / 100:
                middle = (low + high) / 2
                low, high = (middle, high) if value(middle) == before else (low, middle)
            return float(high)
        begin = at[-1]
    return None


def backwards(body):
    return lambda at: half_turn(longitude(body, at + 0.02) - longitude(body, at - 0.02)) < 0


def ascendant(place, at):
    """Where the ecliptic crosses the eastern horizon, found from the direction straight up."""
    t = instant(at)
    up = wgs84.latlon(*PLACES[place]).rotation_at(t)[2]
    east = np.cross(t.M[2], up, axis=0)
    ecliptic = ecliptic_frame.rotation_at(t)
    up, east = np.einsum("ij...,j...->i...", ecliptic, up), np.einsum("ij...,j...->i...", ecliptic, east)
    # The points of the ecliptic at right angles to that: two, opposite each other.
    degrees = np.degrees(np.arctan2(-up[0], up[1]))
    easterly = np.cos(np.radians(degrees)) * east[0] + np.sin(np.radians(degrees)) * east[1] > 0
    return np.where(easterly, degrees, degrees + 180) % 360


def upcoming_ascendants(place, now):
    """The signs that start to rise, up to the first that does so a day or more from now."""
    found, at = [], now
    rising = lambda at: sign(ascendant(place, at))
    while not found or found[-1][0] < now + 1:
        at = change(rising, at, MINUTE / 2, 2)
        found.append((at, int(rising(at))))
    return [{"at": unix(at), "sign": which} for at, which in found]


RULERS = ["saturn", "jupiter", "mars", "sun", "venus", "mercury", "moon"]
WEEKDAYS = ["moon", "mars", "mercury", "jupiter", "venus", "saturn", "sun"]  # Monday first


def planetary_hour(place, now):
    """Counts the hours from sunrise, whose date on the calendar there decides the day."""
    found = crossings(above_horizon(SUN, place), now - 3, now + 2)
    past, future = [x for x in found if x[0] <= now], [x for x in found if x[0] > now]
    if len(past) < 2 or not future or future[0][0] - past[-1][0] >= 1:
        return None
    (start, day), end = past[-1], future[0][0]
    sunrise = start if day else past[-2][0]
    clock = instant(sunrise).utc_datetime().astimezone(zoneinfo.ZoneInfo(ZONES[place]))
    first_ruler = WEEKDAYS[clock.weekday()]
    hour = int((now - start) / (end - start) * 12)
    count = hour if day else hour + 12
    return {
        "day_ruler": first_ruler, "hour_ruler": RULERS[(RULERS.index(first_ruler) + count) % 7],
        "hour_start": unix(start + (end - start) * hour / 12), "hour_end": unix(start + (end - start) * (hour + 1) / 12),
    }


ASPECTS = {"conjunction": (0, 6), "sextile": (60, 4), "square": (90, 6), "trine": (120, 6), "opposition": (180, 6)}


def aspects(now):
    found = {}
    for one, other in itertools.combinations(BODIES, 2):
        def ahead(at):
            return half_turn(longitude(BODIES[one], at) - longitude(BODIES[other], at))
        for name, (angle, orb) in ASPECTS.items():
            def off(at):
                return abs(abs(ahead(at)) - angle)
            # A little outside counts here too, marked: the plugin can be on either side of the limit.
            if off(now) > orb + 0.1:
                continue
            closer = bool(off(now + 0.001) < off(now - 0.001))
            # The nearest dip to zero in that direction, before it goes out of the aspect again.
            direction = 1 if closer else -1
            at = now + direction * np.arange(-1 / 24, 370, 1 / 24)
            distance = off(at)
            gone = np.nonzero(distance[1:] > orb)[0] + 1
            distance = distance[: gone[0] if len(gone) else None]
            dips = np.nonzero((distance[1:-1] <= distance[:-2]) & (distance[1:-1] <= distance[2:]) & (distance[1:-1] < 0.35))[0] + 1
            exact = None
            for dip in dips:
                near = np.linspace(at[dip] - 1 / 24, at[dip] + 1 / 24, 721)
                near = near[(near - now) * direction >= 0]
                best = int(np.argmin(off(near)))
                if off(near[best]) < 0.005:
                    exact = float(near[best])
                    break
            found[f"{one}-{name}-{other}"] = {
                "orb": float(off(now)), "unsure": bool(off(now) > orb - 0.1),
                "is_applying": closer, "exact": unix(exact),
            }
    return found


def void_of_course(now):
    """From the moon's last exact aspect in its sign: found by sampling the whole time it's there."""
    here = sign(longitude(MOON, now))
    end = change(lambda at: sign(longitude(MOON, at)), now, 1 / 24, 4)
    at = np.arange(now - 3, end, 5 * MINUTE)
    moon = longitude(MOON, at)
    entered = at[np.nonzero(sign(moon) != here)[0][-1] + 1]
    start = change(lambda x: sign(longitude(MOON, x)), entered - 5 * MINUTE, SECOND, 1)
    for name, body in BODIES.items():
        if name == "moon":
            continue
        ahead = (moon - longitude(body, at)) % 360
        for exact in (0, 60, 90, 120, 180, 240, 270, 300):
            off = half_turn(ahead - exact)
            for i in np.nonzero((off[:-1] < 0) & (off[1:] >= 0) & (at[:-1] >= entered))[0]:
                start = max(start, at[i] + (at[i + 1] - at[i]) * off[i] / (off[i] - off[i + 1]))
    return {"void_start": unix(float(start)), "void_end": unix(end)}


def sky_case(text):
    """What is the same everywhere, for one moment."""
    now = moment(text)
    bodies = {}
    for name, body in BODIES.items():
        step = 0.1 if name == "moon" else 0.5
        at = change(lambda t: sign(longitude(body, t)), now, step, 365 * 24)
        bodies[name] = {"longitude": float(longitude(body, now)), "next_sign_change": unix(at),
                        "next_sign": int(sign(longitude(body, at + SECOND)))}
        if name in PLANETS:
            bodies[name] |= {"is_retrograde": bool(backwards(body)(now)),
                             "next_station": unix(change(backwards(body), now, 0.5, 800))}
    return {"now": utc(text).timestamp(), "bodies": bodies, "void": void_of_course(now), "aspects": aspects(now)}


def case(place, text):
    """All that the tests compare, for one place and moment. Its days are solar days."""
    now = moment(text)
    noon = solar_noon(place, now)
    start, end = noon - 0.5, noon + 0.5
    sun = above_horizon(SUN, place)
    length = up_for(crossings(sun, start, end), sun, start, end)
    yesterday = solar_noon(place, noon - 1)
    before = up_for(crossings(sun, yesterday - 0.5, yesterday + 0.5), sun, yesterday - 0.5, yesterday + 0.5)

    def passes(altitude):
        found = crossings(sun_above(altitude, place), start, end)
        return unix(first(found, True)), unix(first(found, False))
    civil, nautical, astronomical, low, high = (passes(altitude) for altitude in (-6, -12, -18, -4, 6))

    suns = risings(SUN, place, now, start, end, 370)
    moons = risings(MOON, place, now, start, end, 31)
    found, which = almanac.find_discrete(instant(now), instant(now + 370), almanac.seasons(DE440))
    seasons = list(zip(found.tt.tolist(), which.tolist()))  # 0 is the March equinox, 1 the June solstice
    full = [at for at in syzygies(2) if at > now]

    # The phase is the same for everyone, so these are as seen from the centre of the Earth.
    lit = EARTH.at(instant(now)).observe(MOON).apparent().fraction_illuminated(SUN)
    last_new = [at for at, which in phases(now - 31, now) if which == 0][-1]
    ahead = phases(now, now + 31)
    return {
        "place": place, "latitude": PLACES[place][0], "longitude": PLACES[place][1],
        "now": utc(text).timestamp(),
        "sun": {
            "solar_noon": unix(noon), "sunrise": suns["rise"], "sunset": suns["set"],
            "next_sunrise": suns["next_rise"], "next_sunset": suns["next_set"],
            "civil_dawn": civil[0], "civil_dusk": civil[1],
            "nautical_dawn": nautical[0], "nautical_dusk": nautical[1],
            "astronomical_dawn": astronomical[0], "astronomical_dusk": astronomical[1],
            "morning_golden_start": low[0], "morning_golden_end": high[0],
            "evening_golden_start": high[1], "evening_golden_end": low[1],
            "next_equinox": unix(next(at for at, which in seasons if which % 2 == 0)),
            "next_solstice": unix(next(at for at, which in seasons if which % 2 == 1)),
            "day_length_minutes": length * 1440, "day_length_change_minutes": (length - before) * 1440,
            "is_up": bool(sun(now) > 0), **sky(SUN, place, now),
        },
        "moon": {
            "moonrise": moons["rise"], "moonset": moons["set"],
            "next_moonrise": moons["next_rise"], "next_moonset": moons["next_set"],
            "next_supermoon": unix(next(at for at in full if from_centre(MOON, at) < 360000)),
            "distance": from_centre(MOON, now),
            "phase": float(almanac.moon_phase(DE440, instant(now)).degrees) / 360,
            "illumination": float(lit) * 100,
            "age": now - last_new,
            "next_new_moon": unix(next(at for at, which in ahead if which == 0)),
            "next_full_moon": unix(next(at for at, which in ahead if which == 2)),
            **sky(MOON, place, now),
        },
        "planets": {
            name: {
                **planet_risings(PLANETS[name], place, now, start, end),
                "is_up": bool(above_horizon(PLANETS[name], place)(now) > 0),
                "distance": from_centre(PLANETS[name], now) / 149597870.7,
                **sky(PLANETS[name], place, now),
            } for name in VISIBLE_PLANETS
        },
        "solar_eclipse": next_eclipse("solar", place, now), "lunar_eclipse": next_eclipse("lunar", place, now),
        "location": {
            "ascendant": float(ascendant(place, now)),
            "next_ascendant_change": unix(change(lambda at: sign(ascendant(place, at)), now, MINUTE / 2, 2)),
            "upcoming_ascendants": upcoming_ascendants(place, now),
            "hour": planetary_hour(place, now),
        },
    }


if __name__ == "__main__":
    out = ROOT / "test" / "reference.json"
    source = f"JPL DE440, read with Skyfield {'.'.join(map(str, skyfield.VERSION))}"
    with concurrent.futures.ProcessPoolExecutor(max_workers=8) as pool:
        checked = pool.submit(check_lunar_eclipses)
        skies = pool.map(sky_case, MOMENTS)
        cases = list(pool.map(case, *zip(*itertools.product(PLACES, MOMENTS)), chunksize=2))
        skies = list(skies)
        checked.result()
    out.write_text(json.dumps({"source": source, "cases": cases, "skies": skies}, indent=1) + "\n")
    print(f"{len(cases)} places and moments, {len(skies)} skies, {source}")
