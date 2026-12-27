// The sun and the moon for each of the user's weather locations, computed here on the phone: nothing
// is fetched, so it works offline.
//
// This is a Pebble plugin: a script that the Pebble app on the phone runs to answer other apps. They
// ask for `astronomy/sun` and `astronomy/moon` with Pebble.subscribeToSource. The script is started
// afresh for every request, so variables don't last from one to the next. "How it runs" in README.md
// follows a request all the way.
//
// To find your way, start at the end: the handler there finds the places and asks SOURCES, a little
// above it, for each property. What comes before that, from the top:
//
// - angles, time and the Earth: what the rest calculates with
// - the sun and the moon in space: where they are, seen from the centre of the Earth
// - seen from a place: how high they stand there, and in which direction
// - rising and setting, the solar day, the moon's phase: when something happens
// - shapes: the results in the form that the Pebble app takes
//
// The formulas are from Jean Meeus, "Astronomical Algorithms" (2nd ed.); chapters are given where
// they're used. Angles are in degrees and moments in epoch milliseconds, unless a name says
// otherwise. test/ checks the results against NASA JPL's DE440.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const REFRESH_MS = 5 * MINUTE; // suggestedRefreshIntervalSec in package.json
const DAILY_COUNT = 7; // days in daily_sunrise and daily_sunset, today first

// ---------------------------------------------------------------- angles

// JavaScript's Math counts in radians, the formulas in degrees.
const RAD = Math.PI / 180;
const sin = (deg) => Math.sin(deg * RAD);
const cos = (deg) => Math.cos(deg * RAD);
const tan = (deg) => Math.tan(deg * RAD);
// Rounding can take x a hair past 1, where Math.asin has no answer.
const asin = (x) => Math.asin(Math.max(-1, Math.min(1, x))) / RAD;
const atan2 = (y, x) => Math.atan2(y, x) / RAD;

/** Into 0 <= x < 360. */
const turn = (deg) => ((deg % 360) + 360) % 360;
/** Into -180 <= x < 180. */
const halfTurn = (deg) => turn(deg + 180) - 180;

// ---------------------------------------------------------------- time and the Earth

// Noon on 1 January 2000, the moment that the formulas count from.
const J2000 = Date.UTC(2000, 0, 1, 12);

// Terrestrial Time, which the sun and moon keep, minus Universal Time, which the Earth's rotation
// keeps (ch. 10). It has stayed within a second of this since 2017 and can't be predicted exactly;
// ten seconds out would move the moon by 0.0015 degrees.
const DELTA_T = 69 * SECOND;

/** Centuries of 36525 days since J2000, in Terrestrial Time: the T in Meeus' formulas. */
const centuries = (ms) => (ms + DELTA_T - J2000) / (36525 * DAY);

/**
 * The Earth's axis nods a little, as the moon and the sun pull at it (ch. 22, to 0.5"). `longitude`
 * is how far that shifts everything in the sky along the ecliptic, and `obliquity` is the tilt of
 * the axis with the nodding included.
 */
function nutation(T) {
    const node = 125.04452 - 1934.136261 * T;
    const sun = 2 * (280.4665 + 36000.7698 * T);
    const moon = 2 * (218.3165 + 481267.8813 * T);
    return {
        longitude:
            (-17.2 * sin(node) -
                1.32 * sin(sun) -
                0.23 * sin(moon) +
                0.21 * sin(2 * node)) /
            3600,
        obliquity:
            23.4392911 -
            0.0130042 * T +
            (9.2 * cos(node) +
                0.57 * cos(sun) +
                0.1 * cos(moon) -
                0.09 * cos(2 * node)) /
                3600,
    };
}

/**
 * Apparent sidereal time at Greenwich (ch. 12): which way the Earth is facing among the stars, in
 * degrees. A full turn takes four minutes less than a day, as the Earth also moves round the sun.
 */
function siderealTime(ms) {
    const days = (ms - J2000) / DAY;
    const T = days / 36525;
    const { longitude, obliquity } = nutation(centuries(ms));
    return (
        280.46061837 +
        360.98564736629 * days +
        0.000387933 * T * T +
        longitude * cos(obliquity)
    );
}

// ---------------------------------------------------------------- the sun and the moon in space

// Astronomers give a place in the sky by two angles, like longitude and latitude on a map. The
// formulas for the sun and moon use ecliptic ones. The ecliptic is the path the sun takes among the
// stars in a year: longitude runs along it, from where the sun is at the March equinox, and latitude
// is the distance from it. Right ascension and declination are the same two angles, but measured
// from the Earth's equator. Those are the ones to use for a place on the turning Earth.
//
// A position is "apparent" if it's where we see the body, with effects such as nutation included.

const AU_KM = 149597870.7; // from the Earth to the sun, on average
const EARTH_RADIUS_KM = 6378.137;
const SUN_RADIUS_KM = 695700;
const MOON_RADIUS_KM = 1737.4;

/**
 * A body as seen from the centre of the Earth. Takes its ecliptic coordinates, and adds the
 * equatorial ones (ch. 13).
 */
function body(longitude, latitude, distanceKm, radiusKm, obliquity) {
    return {
        longitude,
        latitude,
        distanceKm,
        radiusKm,
        rightAscension: atan2(
            sin(longitude) * cos(obliquity) - tan(latitude) * sin(obliquity),
            cos(longitude)
        ),
        declination: asin(
            sin(latitude) * cos(obliquity) +
                cos(latitude) * sin(obliquity) * sin(longitude)
        ),
    };
}

/**
 * How far the planets and the moon pull the Earth, and so the sun we see, off a plain ellipse. From
 * Meeus' earlier "Astronomical Formulae for Calculators" (ch. 18), which counts from 1900. Small,
 * but the moon takes a minute to make up 0.01 degrees on the sun, so new and full moon depend on it.
 */
function sunPerturbation(T) {
    const t = T + 1;
    return (
        0.00134 * cos(153.23 + 22518.7541 * t) + // Venus
        0.00154 * cos(216.57 + 45037.5082 * t) + // Venus
        0.002 * cos(312.69 + 32964.3577 * t) + // Jupiter
        0.00179 * sin(350.74 + 445267.1142 * t - 0.00144 * t * t) + // the moon
        0.00178 * sin(231.19 + 20.2 * t) // a slow one, over centuries
    );
}

/** The sun's apparent position (ch. 25, with the perturbations above: 0.005 degrees). */
function sunAt(ms) {
    const T = centuries(ms);
    // Where the sun would be if it moved evenly, and how far the Earth is past the point of its orbit
    // closest to the sun.
    const meanLongitude = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
    const anomaly = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
    const eccentricity = 0.016708634 - 0.000042037 * T;
    // The Earth's orbit is an ellipse, so the sun gets ahead of that even motion and then behind it.
    const centre =
        (1.914602 - 0.004817 * T - 0.000014 * T * T) * sin(anomaly) +
        (0.019993 - 0.000101 * T) * sin(2 * anomaly) +
        0.000289 * sin(3 * anomaly);
    const distanceAu =
        (1.000001018 * (1 - eccentricity * eccentricity)) /
        (1 + eccentricity * cos(anomaly + centre));
    // The Earth's own speed makes the light seem to come from a little further back.
    const aberration = -0.00569;
    const { longitude, obliquity } = nutation(T);
    return body(
        turn(
            meanLongitude + centre + sunPerturbation(T) + aberration + longitude
        ),
        0,
        distanceAu * AU_KM,
        SUN_RADIUS_KM,
        obliquity
    );
}

// The sun pulls the moon off an even path, in many small swings that each have their own rhythm.
// Every row of these two tables is one swing. Its rhythm comes from four angles, which moonAt()
// works out: D, how far the moon is ahead of the sun; M and M', how far the Earth and the moon are
// past the closest points of their orbits; and F, how far the moon is past where it crosses the
// ecliptic.
//
// Meeus' table 47.A: multiples of D, M, M' and F, then the sine coefficient of the longitude
// (1e-6 degrees) and the cosine coefficient of the distance (metres).
const MOON_LONGITUDE_DISTANCE = [
    [0, 0, 1, 0, 6288774, -20905355],
    [2, 0, -1, 0, 1274027, -3699111],
    [2, 0, 0, 0, 658314, -2955968],
    [0, 0, 2, 0, 213618, -569925],
    [0, 1, 0, 0, -185116, 48888],
    [0, 0, 0, 2, -114332, -3149],
    [2, 0, -2, 0, 58793, 246158],
    [2, -1, -1, 0, 57066, -152138],
    [2, 0, 1, 0, 53322, -170733],
    [2, -1, 0, 0, 45758, -204586],
    [0, 1, -1, 0, -40923, -129620],
    [1, 0, 0, 0, -34720, 108743],
    [0, 1, 1, 0, -30383, 104755],
    [2, 0, 0, -2, 15327, 10321],
    [0, 0, 1, 2, -12528, 0],
    [0, 0, 1, -2, 10980, 79661],
    [4, 0, -1, 0, 10675, -34782],
    [0, 0, 3, 0, 10034, -23210],
    [4, 0, -2, 0, 8548, -21636],
    [2, 1, -1, 0, -7888, 24208],
    [2, 1, 0, 0, -6766, 30824],
    [1, 0, -1, 0, -5163, -8379],
    [1, 1, 0, 0, 4987, -16675],
    [2, -1, 1, 0, 4036, -12831],
    [2, 0, 2, 0, 3994, -10445],
    [4, 0, 0, 0, 3861, -11650],
    [2, 0, -3, 0, 3665, 14403],
    [0, 1, -2, 0, -2689, -7003],
    [2, 0, -1, 2, -2602, 0],
    [2, -1, -2, 0, 2390, 10056],
    [1, 0, 1, 0, -2348, 6322],
    [2, -2, 0, 0, 2236, -9884],
    [0, 1, 2, 0, -2120, 5751],
    [0, 2, 0, 0, -2069, 0],
    [2, -2, -1, 0, 2048, -4950],
    [2, 0, 1, -2, -1773, 4130],
    [2, 0, 0, 2, -1595, 0],
    [4, -1, -1, 0, 1215, -3958],
    [0, 0, 2, 2, -1110, 0],
    [3, 0, -1, 0, -892, 3258],
    [2, 1, 1, 0, -810, 2616],
    [4, -1, -2, 0, 759, -1897],
    [0, 2, -1, 0, -713, -2117],
    [2, 2, -1, 0, -700, 2354],
    [2, 1, -2, 0, 691, 0],
    [2, -1, 0, -2, 596, 0],
    [4, 0, 1, 0, 549, -1423],
    [0, 0, 4, 0, 537, -1117],
    [4, -1, 0, 0, 520, -1571],
    [1, 0, -2, 0, -487, -1739],
    [2, 1, 0, -2, -399, 0],
    [0, 0, 2, -2, -381, -4421],
    [1, 1, 1, 0, 351, 0],
    [3, 0, -2, 0, -340, 0],
    [4, 0, -3, 0, 330, 0],
    [2, -1, 2, 0, 327, 0],
    [0, 2, 1, 0, -323, 1165],
    [1, 1, -1, 0, 299, 0],
    [2, 0, 3, 0, 294, 0],
    [2, 0, -1, -2, 0, 8752],
];

// Table 47.B: the same multiples, then the sine coefficient of the latitude (1e-6 degrees).
const MOON_LATITUDE = [
    [0, 0, 0, 1, 5128122],
    [0, 0, 1, 1, 280602],
    [0, 0, 1, -1, 277693],
    [2, 0, 0, -1, 173237],
    [2, 0, -1, 1, 55413],
    [2, 0, -1, -1, 46271],
    [2, 0, 0, 1, 32573],
    [0, 0, 2, 1, 17198],
    [2, 0, 1, -1, 9266],
    [0, 0, 2, -1, 8822],
    [2, -1, 0, -1, 8216],
    [2, 0, -2, -1, 4324],
    [2, 0, 1, 1, 4200],
    [2, 1, 0, -1, -3359],
    [2, -1, -1, 1, 2463],
    [2, -1, 0, 1, 2211],
    [2, -1, -1, -1, 2065],
    [0, 1, -1, -1, -1870],
    [4, 0, -1, -1, 1828],
    [0, 1, 0, 1, -1794],
    [0, 0, 0, 3, -1749],
    [0, 1, -1, 1, -1565],
    [1, 0, 0, 1, -1491],
    [0, 1, 1, 1, -1475],
    [0, 1, 1, -1, -1410],
    [0, 1, 0, -1, -1344],
    [1, 0, 0, -1, -1335],
    [0, 0, 3, 1, 1107],
    [4, 0, 0, -1, 1021],
    [4, 0, -1, 1, 833],
    [0, 0, 1, -3, 777],
    [4, 0, -2, 1, 671],
    [2, 0, 0, -3, 607],
    [2, 0, 2, -1, 596],
    [2, -1, 1, -1, 491],
    [2, 0, -2, 1, -451],
    [0, 0, 3, -1, 439],
    [2, 0, 2, 1, 422],
    [2, 0, -3, -1, 421],
    [2, 1, -1, 1, -366],
    [2, 1, 0, 1, -351],
    [4, 0, 0, 1, 331],
    [2, -1, 1, 1, 315],
    [2, -2, 0, -1, 302],
    [0, 0, 1, 3, -283],
    [2, 1, 1, -1, -229],
    [1, 1, 0, -1, 223],
    [1, 1, 0, 1, 223],
    [0, 1, -2, -1, -220],
    [2, 1, -1, -1, -220],
    [1, 0, 1, 1, -185],
    [2, -1, -2, -1, 181],
    [0, 1, 2, 1, -177],
    [4, 0, -2, -1, 176],
    [4, -1, -1, -1, 166],
    [1, 0, 1, -1, -164],
    [4, 0, 1, -1, 132],
    [1, 0, -1, -1, -119],
    [4, -1, 0, -1, 115],
    [2, -2, 0, 1, 107],
];

/** The moon's apparent position (ch. 47: 10" in longitude, 4" in latitude). */
function moonAt(ms) {
    const T = centuries(ms);
    const T2 = T * T;
    const T3 = T2 * T;
    const T4 = T3 * T;
    // The moon's longitude if it moved evenly, then D, M, M' (as M1) and F, likewise.
    const meanLongitude =
        218.3164477 +
        481267.88123421 * T -
        0.0015786 * T2 +
        T3 / 538841 -
        T4 / 65194000;
    const D =
        297.8501921 +
        445267.1114034 * T -
        0.0018819 * T2 +
        T3 / 545868 -
        T4 / 113065000;
    const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000;
    const M1 =
        134.9633964 +
        477198.8675055 * T +
        0.0087414 * T2 +
        T3 / 69699 -
        T4 / 14712000;
    const F =
        93.272095 +
        483202.0175233 * T -
        0.0036539 * T2 -
        T3 / 3526000 +
        T4 / 863310000;
    // Terms in M shrink with the eccentricity of the Earth's orbit.
    const E = 1 - 0.002516 * T - 0.0000074 * T2;
    const scale = [1, E, E * E];

    // Meeus' A1, A2 and A3, for the few small terms below that aren't in the tables.
    const venus = 119.75 + 131.849 * T;
    const jupiter = 53.09 + 479264.29 * T;
    const flattening = 313.45 + 481266.484 * T;

    let longitude =
        3958 * sin(venus) + 1962 * sin(meanLongitude - F) + 318 * sin(jupiter);
    let distance = 0;
    for (const [d, m, m1, f, l, r] of MOON_LONGITUDE_DISTANCE) {
        const argument = d * D + m * M + m1 * M1 + f * F;
        longitude += l * scale[Math.abs(m)] * sin(argument);
        distance += r * scale[Math.abs(m)] * cos(argument);
    }
    let latitude =
        -2235 * sin(meanLongitude) +
        382 * sin(flattening) +
        175 * sin(venus - F) +
        175 * sin(venus + F) +
        127 * sin(meanLongitude - M1) -
        115 * sin(meanLongitude + M1);
    for (const [d, m, m1, f, b] of MOON_LATITUDE) {
        latitude +=
            b * scale[Math.abs(m)] * sin(d * D + m * M + m1 * M1 + f * F);
    }

    const nodding = nutation(T);
    return body(
        turn(meanLongitude + longitude / 1e6 + nodding.longitude),
        latitude / 1e6,
        385000.56 + distance / 1000,
        MOON_RADIUS_KM,
        nodding.obliquity
    );
}

// ---------------------------------------------------------------- seen from a place

/**
 * Where a body stands in the sky of a place (ch. 13), with parallax (ch. 40): the moon is close
 * enough to shift by up to a degree depending on where on Earth it's seen from. `altitude` is of the
 * body's centre, without the lift the air gives it; `azimuth` is from north through east;
 * `hourAngle` is 0 when it crosses the meridian, the line from north to south overhead, and negative
 * before; `radius` is half its width in the sky.
 */
function skyPosition(bodyAt, place, ms) {
    const seen = bodyAt(ms);
    const hourAngle = siderealTime(ms) + place.longitude - seen.rightAscension;

    // The place relative to the Earth's centre, in Earth radii; the Earth is a little flat (ch. 11).
    const polarRadius = 0.99664719;
    const u = atan2(polarRadius * sin(place.latitude), cos(place.latitude));
    const parallax = EARTH_RADIUS_KM / seen.distanceKm;

    // The direction to the body from there: towards the west, the meridian and the pole.
    const west = cos(seen.declination) * sin(hourAngle);
    const meridian = cos(seen.declination) * cos(hourAngle) - cos(u) * parallax;
    const pole = sin(seen.declination) - polarRadius * sin(u) * parallax;
    const distance = Math.hypot(west, meridian, pole);

    // The same direction, seen by someone standing there: tilted by the latitude.
    const up = pole * sin(place.latitude) + meridian * cos(place.latitude);
    const north = pole * cos(place.latitude) - meridian * sin(place.latitude);
    return {
        altitude: asin(up / distance),
        azimuth: turn(atan2(-west, north)),
        hourAngle: atan2(west, meridian),
        radius: asin(seen.radiusKm / (seen.distanceKm * distance)),
    };
}

// ---------------------------------------------------------------- rising and setting

// The functions here take a `height`: a function that gives, for a moment, how far a body is above
// some line. So the same search finds sunrise, moonset and dusk.

// How far the air lifts something on the horizon. It bends the light, so that we still see the sun
// when it's really just below (ch. 15).
const HORIZON_REFRACTION = 34 / 60;
// The sun's altitude when it gets too dark to do without lamps outdoors.
const CIVIL_TWILIGHT = -6;

/** Degrees the body's upper edge is above the visible horizon. Zero is the moment it rises or sets. */
const aboveHorizon = (bodyAt, place) => (ms) => {
    const { altitude, radius } = skyPosition(bodyAt, place, ms);
    return altitude + radius + HORIZON_REFRACTION;
};

/** Degrees the sun is above the end of civil twilight. */
const aboveTwilight = (place) => (ms) =>
    skyPosition(sunAt, place, ms).altitude - CIVIL_TWILIGHT;

/**
 * When `height` passes zero between two moments either side of it. Keeps the half that it happens
 * in, over and over, until that is a tenth of a second.
 */
function zeroBetween(height, from, to) {
    const startsUp = height(from) > 0;
    while (to - from > SECOND / 10) {
        const middle = (from + to) / 2;
        if (height(middle) > 0 === startsUp) from = middle;
        else to = middle;
    }
    return (from + to) / 2;
}

/**
 * The moment `height` is furthest in the direction of `sign` (1 highest, -1 lowest). Drops the outer
 * third that can't hold it, over and over, until a second is left.
 */
function extremeBetween(height, from, to, sign) {
    while (to - from > SECOND) {
        const third = (to - from) / 3;
        if (sign * height(from + third) < sign * height(to - third))
            from += third;
        else to -= third;
    }
    return (from + to) / 2;
}

/**
 * Every time `height` passes zero after `from` and up to `to`, in order, as { at, rising }.
 *
 * Samples each hour. Near the polar circles a body can peep over the horizon, or dip under it, for
 * less than that, so where the samples turn close to zero the turning point itself is checked.
 *
 * The * makes it a generator, which finds the next one only when asked for it. So a search that
 * stops at the first doesn't go through the whole year.
 */
function* crossings(height, from, to) {
    const NEAR = 1; // degrees; more than any body moves within half a step of its turning point
    let before = null;
    // A step early and late, so a turning point just outside is seen from both sides.
    let last = { at: from - HOUR, height: height(from - HOUR) };
    const inRange = (crossing) => crossing.at > from && crossing.at <= to;

    for (let at = from; at <= to + 2 * HOUR; at += HOUR) {
        const next = { at, height: height(at) };
        const up = last.height > 0;
        const found = [];
        // Three samples on the same side of zero, the middle one close to it.
        if (
            before &&
            before.height > 0 === up &&
            next.height > 0 === up &&
            Math.abs(last.height) < NEAR
        ) {
            // Above zero the lowest point may dip under it; below, the highest may peep over.
            const sign = up ? -1 : 1;
            if (
                sign * last.height >= sign * before.height &&
                sign * last.height >= sign * next.height
            ) {
                const turning = extremeBetween(
                    height,
                    before.at,
                    next.at,
                    sign
                );
                if (height(turning) > 0 !== up) {
                    found.push({
                        at: zeroBetween(height, before.at, turning),
                        rising: !up,
                    });
                    found.push({
                        at: zeroBetween(height, turning, next.at),
                        rising: up,
                    });
                }
            }
        }
        if (next.height > 0 !== up) {
            found.push({
                at: zeroBetween(height, last.at, next.at),
                rising: !up,
            });
        }
        yield* found.filter(inRange);
        before = last;
        last = next;
    }
}

/** The next time `height` passes zero the given way, or undefined if it doesn't within `days`. */
function nextCrossing(height, from, days, rising) {
    for (const crossing of crossings(height, from, from + days * DAY)) {
        if (crossing.rising === rising) return crossing.at;
    }
    return undefined;
}

// Long enough for the next one to come at the poles: the sun rises there once a year, and the moon
// once a month.
const SUN_SEARCH_DAYS = 370;
const MOON_SEARCH_DAYS = 31;

// ---------------------------------------------------------------- the solar day

/**
 * The solar noon nearest to `ms`: when the sun crosses the meridian. The hour angle says how long
 * ago that was, or how soon it will be, if every day took equally long. They don't quite, so this is
 * done again from there, until it settles.
 */
function solarNoon(place, ms) {
    let noon = ms;
    for (let i = 0; i < 4; i++)
        noon -= (skyPosition(sunAt, place, noon).hourAngle / 360) * DAY;
    return noon;
}

/**
 * The day around a solar noon, from one solar midnight to the next. "Today" is the one around now:
 * it needs no time zone (nobody tells us a far-off place's), and has a noon even when the sun
 * doesn't rise or set.
 */
const solarDay = (noon) => ({
    noon,
    start: noon - DAY / 2,
    end: noon + DAY / 2,
});

/**
 * When the sun comes above and goes below a height during a solar day, and for how long it's above.
 * Either moment is missing if it doesn't happen that day.
 */
function sunDay(height, day) {
    const all = [...crossings(height, day.start, day.end)];
    const rise = all.find((crossing) => crossing.rising);
    // Around midnight sun, yesterday's sunset can come just after midnight. That isn't today's, unless
    // there's no sunrise to follow it.
    const set = rise
        ? all.find((crossing) => !crossing.rising && crossing.at > rise.at)
        : all.find((crossing) => !crossing.rising);

    // Add up the time before each setting, and after the last rising.
    let above = 0;
    let from = day.start;
    for (const crossing of all) {
        if (!crossing.rising) above += crossing.at - from;
        from = crossing.at;
    }
    const upAtEnd = all.length
        ? all[all.length - 1].rising
        : height(day.noon) > 0;
    if (upAtEnd) above += day.end - from;
    return { rise: rise && rise.at, set: set && set.at, above };
}

// ---------------------------------------------------------------- the moon's phase

// From one new moon to the next, on average. They vary by hours, so this only serves to get close.
const SYNODIC_MONTH = 29.530588853 * DAY;

/** How far the moon is ahead of the sun (ch. 49): 0 new, 90 first quarter, 180 full, 270 last. */
const elongation = (ms) => turn(moonAt(ms).longitude - sunAt(ms).longitude);

/**
 * The moment near `guess` when the moon is `angle` ahead of the sun. Steps to where it would be at
 * the average pace, and again from there, until the steps are tiny.
 */
function phaseNear(angle, guess) {
    let at = guess;
    for (let i = 0; i < 30; i++) {
        const step = (halfTurn(angle - elongation(at)) / 360) * SYNODIC_MONTH;
        at += step;
        if (Math.abs(step) < SECOND / 10) break;
    }
    return at;
}

/** The next time the moon is `angle` ahead of the sun. */
const nextPhase = (angle, now) =>
    phaseNear(
        angle,
        now + (turn(angle - elongation(now)) / 360) * SYNODIC_MONTH
    );

const lastNewMoon = (now) =>
    phaseNear(0, now - (elongation(now) / 360) * SYNODIC_MONTH);

/** The part of the moon's disc that's lit, 0 to 1 (ch. 48). */
function illuminated(ms) {
    const sun = sunAt(ms);
    const moon = moonAt(ms);
    // The angle between the two in our sky.
    const apart =
        Math.acos(cos(moon.latitude) * cos(moon.longitude - sun.longitude)) /
        RAD;
    // The angle between the sun and us in the moon's sky: 0 at full moon, 180 at new.
    const phaseAngle = atan2(
        sun.distanceKm * sin(apart),
        moon.distanceKm - sun.distanceKm * cos(apart)
    );
    return (1 + cos(phaseAngle)) / 2;
}

// In order from new moon. The even ones are moments, and the odd ones the time in between.
const PHASES = [
    { code: "new", short: "New", long: "New Moon" },
    { code: "waxing_crescent", short: "Wax Cr", long: "Waxing Crescent" },
    { code: "first_quarter", short: "First Q", long: "First Quarter" },
    { code: "waxing_gibbous", short: "Wax Gib", long: "Waxing Gibbous" },
    { code: "full", short: "Full", long: "Full Moon" },
    { code: "waning_gibbous", short: "Wan Gib", long: "Waning Gibbous" },
    { code: "last_quarter", short: "Last Q", long: "Last Quarter" },
    { code: "waning_crescent", short: "Wan Cr", long: "Waning Crescent" },
];

/**
 * Which of PHASES it is. New, full and the quarters are moments; as on a calendar, they name the
 * whole (solar) day they fall in.
 */
function phaseOf(now, day) {
    // How many quarters the moon is past new, 0 to 3. If that changes during the day, the day has one
    // of the four moments in it: the one that starts the quarter it ends in.
    const quarter = (ms) => Math.floor(elongation(ms) / 90);
    const atEnd = quarter(day.end);
    return PHASES[
        quarter(day.start) === atEnd ? 2 * quarter(now) + 1 : 2 * atEnd
    ];
}

// ---------------------------------------------------------------- shapes

// A property comes in one or more shapes, and the app that reads it picks the one it can use: a
// `numericValue` to calculate with, say, or a `shortText`, of about seven characters, to show as it
// is. The Pebble app drops a shape that package.json doesn't declare for the property.

const round = (value, decimals) => Number(value.toFixed(decimals)) || 0; // || 0: no "-0"

const text = (short, long) => ({
    shortText: { text: short },
    longText: { text: long },
});

/** A moment, in seconds since 1970, or nothing if it doesn't happen. */
const timestamp = (ms) =>
    ms === undefined
        ? undefined
        : { timestamp: { value: Math.round(ms / SECOND) } };

/** An angle: to 0.01 degrees as a number, and in whole degrees as text. */
function angle(value, min, max) {
    const whole = round(value, 0) + "°";
    return {
        numericValue: { value: round(value, 2), unit: "°", min, max },
        ...text(whole, whole),
    };
}

const COMPASS = [
    ["N", "North"],
    ["NNE", "North-northeast"],
    ["NE", "Northeast"],
    ["ENE", "East-northeast"],
    ["E", "East"],
    ["ESE", "East-southeast"],
    ["SE", "Southeast"],
    ["SSE", "South-southeast"],
    ["S", "South"],
    ["SSW", "South-southwest"],
    ["SW", "Southwest"],
    ["WSW", "West-southwest"],
    ["W", "West"],
    ["WNW", "West-northwest"],
    ["NW", "Northwest"],
    ["NNW", "North-northwest"],
];

const compassPoint = (azimuth) => COMPASS[Math.round(azimuth / 22.5) % 16];

/** Like angle(), with the compass point. The % 360 is for 359.9, which rounds to 360: that's 0. */
function azimuthShapes(azimuth) {
    const whole = (Math.round(azimuth) % 360) + "°";
    return {
        numericValue: {
            value: round(azimuth, 2) % 360,
            unit: "°",
            min: 0,
            max: 360,
        },
        ...text(whole, whole + " " + compassPoint(azimuth)[0]),
    };
}

const plural = (count, unit) => count + " " + unit + (count === 1 ? "" : "s");

/** A length of time, in minutes as a number. */
function duration(ms) {
    const minutes = Math.round(ms / MINUTE);
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return {
        numericValue: { value: minutes, unit: "min", min: 0, max: 24 * 60 },
        ...text(
            h + "h " + m + "m",
            plural(h, "hour") + " " + plural(m, "minute")
        ),
    };
}

/** One moment for each day from `start`, as a series: a list of values at even steps. */
function daily(start, moments) {
    return {
        series: {
            start: Math.round(start / SECOND),
            stepSec: DAY / SECOND,
            timestamp: {
                values: moments.map((ms) =>
                    ms === undefined ? null : Math.round(ms / SECOND)
                ),
            },
        },
    };
}

// ---------------------------------------------------------------- the two sources

// A source is what an app can subscribe to, here `astronomy/sun` and `astronomy/moon`. package.json
// declares both, with the properties and shapes of each. Keep it and README.md in step with this.

/** A function that works its value out the first time it's called. */
function lazy(compute) {
    let result;
    return () => (result = result || { value: compute() }).value;
}

/** In both sources: a face needs it to draw the moon, or a sundial, the right way round. */
const hemisphere = (place) =>
    place.latitude < 0 ? text("S", "Southern") : text("N", "Northern");

/** What both sources say about where the body is now. */
const positionProperties = (position) => ({
    altitude: () => angle(position().altitude, -90, 90),
    azimuth: () => azimuthShapes(position().azimuth),
    direction: () => text(...compassPoint(position().azimuth)),
    hour_angle: () => angle(position().hourAngle, -180, 180),
});

// Each property is a function, so that only those an app asks for are worked out. One that returns
// undefined can't be served: no sunrise today, say.
const SOURCES = {
    sun(place, now) {
        const horizon = aboveHorizon(sunAt, place);
        const noon = solarNoon(place, now);
        const today = lazy(() => sunDay(horizon, solarDay(noon)));
        const twilight = lazy(() =>
            sunDay(aboveTwilight(place), solarDay(noon))
        );
        const week = lazy(() =>
            Array.from({ length: DAILY_COUNT }, (_, i) =>
                i === 0
                    ? today()
                    : sunDay(
                          horizon,
                          solarDay(solarNoon(place, noon + i * DAY))
                      )
            )
        );
        const next = (rising) =>
            timestamp(nextCrossing(horizon, now, SUN_SEARCH_DAYS, rising));
        return {
            hemisphere: () => hemisphere(place),
            sunrise: () => timestamp(today().rise),
            sunset: () => timestamp(today().set),
            solar_noon: () => timestamp(noon),
            civil_dawn: () => timestamp(twilight().rise),
            civil_dusk: () => timestamp(twilight().set),
            next_sunrise: () => next(true),
            next_sunset: () => next(false),
            day_length: () => duration(today().above),
            is_up() {
                const isUp = horizon(now) > 0;
                return {
                    boolean: { value: isUp },
                    ...text(
                        isUp ? "Up" : "Down",
                        isUp ? "Above the horizon" : "Below the horizon"
                    ),
                };
            },
            ...positionProperties(lazy(() => skyPosition(sunAt, place, now))),
            daily_sunrise: () =>
                daily(
                    solarDay(noon).start,
                    week().map((day) => day.rise)
                ),
            daily_sunset: () =>
                daily(
                    solarDay(noon).start,
                    week().map((day) => day.set)
                ),
        };
    },

    moon(place, now) {
        const horizon = aboveHorizon(moonAt, place);
        const day = solarDay(solarNoon(place, now));
        const today = lazy(() => [...crossings(horizon, day.start, day.end)]);
        const first = (rising) => {
            const crossing = today().find((c) => c.rising === rising);
            return timestamp(crossing && crossing.at);
        };
        const next = (rising) =>
            timestamp(nextCrossing(horizon, now, MOON_SEARCH_DAYS, rising));
        const phase = lazy(() => phaseOf(now, day));
        return {
            hemisphere: () => hemisphere(place),
            moonrise: () => first(true),
            moonset: () => first(false),
            next_moonrise: () => next(true),
            next_moonset: () => next(false),
            phase() {
                return {
                    numericValue: {
                        // Just before new moon this rounds to 1, which is 0 again.
                        value: round(elongation(now) / 360, 3) % 1,
                        min: 0,
                        max: 1,
                    },
                    ...text(phase().short, phase().long),
                };
            },
            phase_code: () => ({ longText: { text: phase().code } }),
            illumination() {
                const percent = 100 * illuminated(now);
                const whole = round(percent, 0) + "%";
                return {
                    numericValue: {
                        value: round(percent, 1),
                        unit: "%",
                        min: 0,
                        max: 100,
                    },
                    ...text(whole, whole),
                };
            },
            age() {
                // At new moon itself, the search can end a moment after now.
                const days = Math.max(0, now - lastNewMoon(now)) / DAY;
                return {
                    // The time from one new moon to the next varies between 29.2 and 29.9 days.
                    numericValue: {
                        value: round(days, 2),
                        unit: "d",
                        min: 0,
                        max: 30,
                    },
                    ...text(days.toFixed(1) + " d", days.toFixed(1) + " days"),
                };
            },
            next_new_moon: () => timestamp(nextPhase(0, now)),
            next_full_moon: () => timestamp(nextPhase(180, now)),
            ...positionProperties(lazy(() => skyPosition(moonAt, place, now))),
        };
    },
};

// ---------------------------------------------------------------- places

// The places of the user's weather, from the Preferences plugin that is built into the Pebble app.
const LOCATIONS = { category: "preferences", item: "weather_location" };
// In localStorage, which lasts from one request to the next.
const LAST_POSITION_KEY = "last-position";

/** Null if there is none. */
function savedPosition() {
    try {
        return JSON.parse(localStorage.getItem(LAST_POSITION_KEY));
    } catch (e) {
        return null;
    }
}

/** Where the phone is, or was when it last knew; null if it never has. */
function currentPosition() {
    const saved = savedPosition();
    return new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
            ({ coords }) => {
                // To about 100 m: as good as exact here, and no need to keep more.
                const position = {
                    latitude: round(coords.latitude, 3),
                    longitude: round(coords.longitude, 3),
                };
                localStorage.setItem(
                    LAST_POSITION_KEY,
                    JSON.stringify(position)
                );
                resolve(position);
            },
            () => resolve(saved),
            // The app gives a request 20 seconds, of which reading the locations can take 10.
            { maximumAge: 30 * MINUTE, timeout: (saved ? 4 : 8) * SECOND }
        );
    });
}

/**
 * The user's weather locations, in their order and under the ids `weather/location` has them by. If
 * there are none (or the app is too old to say), just where the phone is.
 */
async function places(limit) {
    let instances = [];
    if (typeof Pebble.readSource === "function") {
        Pebble.subscribeSource(LOCATIONS); // answer again when the user changes them
        instances = (await Pebble.readSource(LOCATIONS)).instances;
    }
    if (!instances.length) {
        return [
            {
                id: "current",
                name: "Current Location",
                position: await currentPosition(),
            },
        ];
    }

    const wanted = instances
        .slice(0, limit)
        .map(({ instanceId, properties }) => ({
            id: instanceId,
            name: properties.name && properties.name.shortText.text,
            current: !!(properties.current && properties.current.boolean.value),
            position:
                properties.latitude && properties.longitude
                    ? {
                          latitude: properties.latitude.numericValue.value,
                          longitude: properties.longitude.numericValue.value,
                      }
                    : null,
        }));
    if (wanted.some((place) => place.current)) {
        const here = await currentPosition();
        for (const place of wanted)
            if (place.current) place.position = here || place.position;
    }
    return wanted;
}

// ---------------------------------------------------------------- answering

/**
 * What a source says about one place: Pebble calls that an instance. `wanted` is the names of the
 * properties the app asked for, or undefined for all.
 */
function instance(place, item, now, wanted) {
    // A place we can't find yet is still listed, with only its name: apps and the user's complications
    // may refer to instances by their place in the list.
    const available = {
        name: () => (place.name ? text(place.name, place.name) : undefined),
        ...(place.position ? SOURCES[item](place.position, now) : {}),
    };
    const properties = {};
    for (const name of Object.keys(available)) {
        if (wanted && !wanted.includes(name)) continue;
        const shapes = available[name]();
        if (shapes) properties[name] = shapes;
    }
    return { instanceId: place.id, properties };
}

// The Pebble app calls this with each request. `category` and `item` name the source; `properties`
// and `limit`, the most places to answer for, are there if the app gave them. Every way through has
// to end in one call of `respond`, or the app that asked waits 20 seconds for an error.
Pebble.registerSourceHandler(async (request, respond) => {
    if (
        request.category !== "astronomy" ||
        !Object.keys(SOURCES).includes(request.item)
    ) {
        respond.error(
            "INVALID_REQUEST",
            "No source " + request.category + "/" + request.item
        );
        return;
    }

    let found;
    try {
        found = await places(request.limit);
    } catch (e) {
        respond.error(
            (e && e.code) || "UNKNOWN",
            "Reading the weather locations: " + ((e && e.message) || e)
        );
        return;
    }
    if (!found.some((place) => place.position)) {
        respond.error(
            "PLUGIN_UNAVAILABLE",
            "The phone does not know where it is yet"
        );
        return;
    }

    const now = Date.now();
    respond.data({
        validUntilMs: now + REFRESH_MS, // about when the Pebble app asks again
        instances: found.map((place) =>
            instance(place, request.item, now, request.properties)
        ),
    });
});
