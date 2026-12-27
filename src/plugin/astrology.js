// The same sky in the terms of western astrology: signs, planetary hours and aspects. What those are
// said to mean is not in here, only what can be calculated. Like astronomy.js, whose names it uses,
// this knows nothing about Pebble.
//
// From the top:
//
// - signs: which part of the zodiac a body is in, and when it moves to the next
// - retrograde: when a planet seems to go backwards
// - the ascendant: the sign that is rising
// - planetary hours: which planet rules the day and the hour
// - aspects: the angles between the bodies, and the moon that has none left
//
// Astrology has several schools. Where they differ, this does what is most common, and says so.

/**
 * The bodies that astrology calls planets, in its own order. `short` is the usual two
 * letters, for where several have to fit. Two of them aren't planets in astronomy, and Pluto no
 * longer is.
 */
const BODIES = {
    sun: { short: "Su", long: "Sun", at: sunAt },
    moon: { short: "Mo", long: "Moon", at: moonAt },
    mercury: { short: "Me", long: "Mercury", at: planetAt("mercury") },
    venus: { short: "Ve", long: "Venus", at: planetAt("venus") },
    mars: { short: "Ma", long: "Mars", at: planetAt("mars") },
    jupiter: {
        short: "Ju",
        long: "Jupiter",
        at: planetAt("jupiter"),
        slow: true,
    },
    saturn: { short: "Sa", long: "Saturn", at: planetAt("saturn"), slow: true },
    uranus: { short: "Ur", long: "Uranus", at: planetAt("uranus"), slow: true },
    neptune: {
        short: "Ne",
        long: "Neptune",
        at: planetAt("neptune"),
        slow: true,
    },
    pluto: { short: "Pl", long: "Pluto", at: planetAt("pluto"), slow: true },
};

// ---------------------------------------------------------------- signs

// The zodiac is the ecliptic in twelve equal parts of 30 degrees, starting where the sun is at the
// March equinox. This is the tropical zodiac, the usual one in the west. The constellations with the
// same names have drifted most of a sign away from it since antiquity.
const SIGNS = [
    { code: "aries", short: "Ari", long: "Aries" },
    { code: "taurus", short: "Tau", long: "Taurus" },
    { code: "gemini", short: "Gem", long: "Gemini" },
    { code: "cancer", short: "Can", long: "Cancer" },
    { code: "leo", short: "Leo", long: "Leo" },
    { code: "virgo", short: "Vir", long: "Virgo" },
    { code: "libra", short: "Lib", long: "Libra" },
    { code: "scorpio", short: "Sco", long: "Scorpio" },
    { code: "sagittarius", short: "Sag", long: "Sagittarius" },
    { code: "capricorn", short: "Cap", long: "Capricorn" },
    { code: "aquarius", short: "Aqu", long: "Aquarius" },
    { code: "pisces", short: "Pis", long: "Pisces" },
];

const signOf = (longitude) => SIGNS[Math.floor(turn(longitude) / 30) % 12];

// Pluto can take 30 years to pass a sign, and the table in astronomy.js ends in 2050.
const SIGN_SEARCH = 30 * YEAR;
// Short enough that nothing passes a whole turn in it, or turns back twice.
const SIGN_STEP = 10 * DAY;
// From Jupiter outwards they are slow, and go backwards for four months or more at a time.
const SLOW_SIGN_STEP = 40 * DAY;

/**
 * When a body next enters another sign, and which: { at, sign }. A planet that goes backwards can
 * enter the one it came from, and even turn round soon after, so its turning points are checked too.
 */
function nextSign(bodyAt, now, step = SIGN_STEP) {
    const signAt = (ms) => signOf(bodyAt(ms).longitude);
    const sign = signAt(now);
    let backwards = isRetrograde(bodyAt, now);
    for (let from = now; from < now + SIGN_SEARCH; from += step) {
        const to = from + step;
        const backwardsThen = isRetrograde(bodyAt, to);
        const stops = [to];
        if (backwardsThen !== backwards)
            stops.unshift(
                changeBetween((ms) => isRetrograde(bodyAt, ms), from, to)
            );
        let start = from;
        for (const stop of stops) {
            if (signAt(stop) !== sign) {
                const at = changeBetween(
                    (ms) => signAt(ms) === sign,
                    start,
                    stop
                );
                return { at, sign: signAt(at) };
            }
            start = stop;
        }
        backwards = backwardsThen;
    }
    return undefined;
}

// ---------------------------------------------------------------- retrograde

/**
 * Whether a planet moves backwards along the zodiac. It doesn't really: the Earth is overtaking it, or
 * being overtaken, like a car that seems to slip back as you pass it. The sun and moon never do.
 */
const isRetrograde = (bodyAt, ms) =>
    halfTurn(
        bodyAt(ms + HOUR / 2).longitude - bodyAt(ms - HOUR / 2).longitude
    ) < 0;

// Mars takes the longest between two turning points, some two years. Mercury has the shortest time
// backwards, about three weeks, so a step can't miss one.
const STATION_SEARCH = 800 * DAY;
const STATION_STEP = 5 * DAY;

/** When a planet next turns: starts to go backwards, or forwards again. Astrology calls it a station. */
function nextStation(bodyAt, now) {
    const backwards = (ms) => isRetrograde(bodyAt, ms);
    const before = backwards(now);
    for (let from = now; from < now + STATION_SEARCH; from += STATION_STEP) {
        if (backwards(from + STATION_STEP) !== before)
            return changeBetween(backwards, from, from + STATION_STEP);
    }
    return undefined;
}

// ---------------------------------------------------------------- the ascendant

/**
 * The longitude of the point of the ecliptic that is rising in the east (ch. 14). As the Earth turns,
 * it goes through the whole zodiac in a day.
 */
function ascendant(place, ms) {
    const overhead = siderealTime(ms) + place.longitude;
    const { obliquity } = nutation(centuries(ms));
    const slope = tan(place.latitude) * sin(obliquity);
    const longitude = atan2(
        cos(overhead),
        -(sin(overhead) * cos(obliquity) + slope)
    );
    // Beyond the polar circles this is the point that sets instead for part of the day. The one that
    // rises is opposite it.
    const sets = cos(obliquity) + slope * sin(overhead) < 0;
    return turn(sets ? longitude + 180 : longitude);
}

/**
 * The signs that rise next, in order, and when each starts to: a list of { at, sign }. It has those of
 * the next 24 hours and the first one after, so that it is known all that time when a sign ends.
 *
 * A sign takes some two hours, but far north or south some pass in minutes and others don't rise at
 * all. The next day goes almost the same way, so that first one after comes within two days.
 */
function upcomingAscendants(place, now) {
    const signAt = (ms) => signOf(ascendant(place, ms));
    const changes = [];
    let sign = signAt(now);
    let from = now;
    while (from < now + 2 * DAY) {
        const to = from + MINUTE;
        if (signAt(to) === sign) {
            from = to;
            continue;
        }
        const at = changeBetween(signAt, from, to);
        sign = signAt(at);
        changes.push({ at, sign });
        if (at >= now + DAY) break;
        from = at; // not `to`: another sign may start before that
    }
    return changes;
}

// ---------------------------------------------------------------- planetary hours

// The time from sunrise to sunset is divided in twelve, and so is the night. Each such hour has a
// ruler, taken in this order, over and over: from the slowest across the sky to the fastest.
const HOUR_RULERS = [
    "saturn",
    "jupiter",
    "mars",
    "sun",
    "venus",
    "mercury",
    "moon",
];
// The ruler of a day is that of its first hour. The names of the days come from them, Sunday first.
const DAY_RULERS = [
    "sun",
    "moon",
    "mars",
    "mercury",
    "jupiter",
    "venus",
    "saturn",
];

/**
 * The planetary hour, as { start, end, ruler, dayRuler }; the rulers are keys of BODIES. The day it
 * belongs to starts at sunrise. Undefined in polar day and night, which have no such hours.
 */
function planetaryHour(place, now) {
    const events = [
        ...crossings(aboveHorizon(sunAt, place), now - 2 * DAY, now + DAY),
    ];
    const next = events.findIndex((event) => event.at > now);
    if (next < 1) return undefined;
    const from = events[next - 1];
    const to = events[next];
    const sunrise = from.rising ? from : events[next - 2];
    if (to.at - from.at >= DAY || !sunrise) return undefined;

    // Which day of the week it is there, by the sun: we don't know the time zone. It is taken in the
    // middle of the day, so that the difference doesn't matter.
    const sunset = from.rising ? to : from;
    const noon = (sunrise.at + sunset.at) / 2;
    const weekday = new Date(noon + (place.longitude / 15) * HOUR).getUTCDay();

    const length = (to.at - from.at) / 12;
    const hour = Math.min(11, Math.floor((now - from.at) / length));
    const sinceSunrise = from.rising ? hour : 12 + hour;
    const first = HOUR_RULERS.indexOf(DAY_RULERS[weekday]);
    return {
        start: from.at + hour * length,
        end: from.at + (hour + 1) * length,
        ruler: HOUR_RULERS[(first + sinceSunrise) % 7],
        dayRuler: DAY_RULERS[weekday],
    };
}

// ---------------------------------------------------------------- aspects

// An aspect is when two bodies are a certain angle apart along the zodiac. These are the five that
// count most. `orb` is how many degrees off it may be and still count. Every astrologer has their own
// orbs, and these are common ones.
const ASPECTS = [
    { code: "conjunction", short: "Con", long: "conjunct", angle: 0, orb: 6 },
    { code: "sextile", short: "Sex", long: "sextile", angle: 60, orb: 4 },
    { code: "square", short: "Squ", long: "square", angle: 90, orb: 6 },
    { code: "trine", short: "Tri", long: "trine", angle: 120, orb: 6 },
    { code: "opposition", short: "Opp", long: "opposite", angle: 180, orb: 6 },
];

const EXACT_SEARCH_DAYS = 370;

/**
 * The aspects at a moment, the closest to exact first. Each has the names of the two bodies, the
 * aspect, `off` (degrees from exact), `applying` (whether it is getting closer) and exact(), which
 * finds when it is exact, or was if it's moving apart.
 */
function aspectsAt(now) {
    const names = Object.keys(BODIES);
    const longitudes = names.map((name) => BODIES[name].at(now).longitude);
    const found = [];
    names.forEach((first, i) => {
        names.slice(i + 1).forEach((second, j) => {
            const ahead = halfTurn(longitudes[i] - longitudes[i + 1 + j]);
            for (const aspect of ASPECTS) {
                if (Math.abs(Math.abs(ahead) - aspect.angle) > aspect.orb)
                    continue;
                // The same angle, with the sign that says which of the two is ahead.
                const angle = ahead < 0 ? -aspect.angle : aspect.angle;
                const offAt = (ms) =>
                    halfTurn(
                        BODIES[first].at(ms).longitude -
                            BODIES[second].at(ms).longitude -
                            angle
                    );
                const off = offAt(now);
                const pace = offAt(now + HOUR / 2) - offAt(now - HOUR / 2);
                const applying = off * pace < 0;
                found.push({
                    first,
                    second,
                    aspect,
                    off: Math.abs(off),
                    applying,
                    exact: () =>
                        exactAspect(offAt, aspect.orb, now, applying ? 1 : -1),
                });
            }
        });
    });
    return found.sort((a, b) => a.off - b.off);
}

/**
 * When `offAt` is zero, going from `now` forwards (`direction` 1) or back (-1). Undefined if a planet
 * turns round and leaves the aspect without that, or if it takes more than a year.
 */
function exactAspect(offAt, orb, now, direction) {
    const side = offAt(now) > 0;
    for (let day = 0; day < EXACT_SEARCH_DAYS; day++) {
        const near = now + direction * day * DAY;
        const far = near + direction * DAY;
        const off = offAt(far);
        // Past 90 the sign changes too, but at the other side of the circle.
        if (off > 0 !== side && Math.abs(off) < 90)
            return zeroBetween(offAt, Math.min(near, far), Math.max(near, far));
        if (Math.abs(off) > orb) return undefined;
    }
    return undefined;
}

/**
 * When the moon is void of course: from its last exact aspect in a sign until it enters the next, as
 * { start, end }. This is the one for the sign it's in now, so it may have started or not. All of
 * BODIES count, as is usual today; older practice stops at Saturn.
 */
function voidOfCourse(now) {
    const signAt = (ms) => signOf(moonAt(ms).longitude);
    const sign = signAt(now);
    const end = nextSign(moonAt, now).at;
    // The moon passes a sign in two and a half days at most.
    const entered = changeBetween(
        (ms) => signAt(ms) === sign,
        now - 3 * DAY,
        now
    );
    // Without any aspect in this sign, it has been void since it came.
    let start = entered;
    for (const name of Object.keys(BODIES)) {
        if (name === "moon") continue;
        const ahead = (ms) =>
            turn(moonAt(ms).longitude - BODIES[name].at(ms).longitude);
        const atEnd = ahead(end);
        const travelled = turn(atEnd - ahead(entered));
        for (const { angle } of ASPECTS) {
            for (const exact of [angle, 360 - angle]) {
                // How far past this one the moon is when it leaves.
                if (turn(atEnd - exact) >= travelled) continue;
                const passed = (ms) => turn(ahead(ms) - exact) < 180;
                start = Math.max(start, changeBetween(passed, entered, end));
            }
        }
    }
    return { start, end };
}
