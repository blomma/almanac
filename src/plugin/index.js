// The sun, the moon and the planets, in the terms of astronomy and of astrology, computed here on the
// phone: nothing is fetched, so it works offline.
//
// This is a Pebble plugin: a script that the Pebble app on the phone runs to answer other apps. They
// ask for a source, such as `astronomy/sun`, with Pebble.subscribeToSource. The script is started
// afresh for every request, so variables don't last from one to the next. "How it runs" in README.md
// follows a request all the way.
//
// A plugin is a single script, so `pebble build` joins the files that "pluginFiles" in package.json
// lists, in that order, into build/plugin.js. They share their names: what astronomy.js and
// astrology.js define can be used here as it is. That also means that no two files can define the same
// name.
//
// To find your way, start at the end: the handler there finds the places and asks PLACE_SOURCES or
// SKY_SOURCES, a little above it, for each property.

const REFRESH_MS = 5 * MINUTE; // suggestedRefreshIntervalSec in package.json
const DAILY_COUNT = 7; // days in daily_sunrise and daily_sunset, today first

// ---------------------------------------------------------------- shapes

// A property comes in one or more shapes, and the app that reads it picks the one it can use: a
// `numericValue` to calculate with, say, or a `shortText`, of about seven characters, to show as it
// is. The Pebble app drops a shape that package.json doesn't declare for the property.

const round = (value, decimals) => Number(value.toFixed(decimals)) || 0; // || 0: no "-0"

const text = (short, long = short) => ({
    shortText: { text: short },
    longText: { text: long },
});

/** Pebble counts moments in seconds since 1970. */
const epochSeconds = (ms) => Math.round(ms / SECOND);

/** A moment, or nothing if it doesn't happen. */
const timestamp = (ms) =>
    ms === undefined ? undefined : { timestamp: { value: epochSeconds(ms) } };

/** An angle: to 0.01 degrees as a number, and in whole degrees as text. */
function angle(value, min, max) {
    const whole = round(value, 0) + "°";
    return {
        numericValue: { value: round(value, 2), unit: "°", min, max },
        ...text(whole),
    };
}

/** An angle all the way round, as a number. The % 360 is for 359.999, which rounds to 360: that's 0. */
const fullCircle = (value) => ({
    numericValue: { value: round(value, 2) % 360, unit: "°", min: 0, max: 360 },
});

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

/** A direction, with the compass point. */
function azimuthShapes(azimuth) {
    const whole = (Math.round(azimuth) % 360) + "°";
    return {
        ...fullCircle(azimuth),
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
            start: epochSeconds(start),
            stepSec: DAY / SECOND,
            timestamp: {
                values: moments.map((ms) =>
                    ms === undefined ? null : epochSeconds(ms)
                ),
            },
        },
    };
}

/** A property that is one of two things, as a yes or no and in words. */
const either = (value, yes, no) => ({
    boolean: { value },
    ...(value ? text(...yes) : text(...no)),
});

/** A fixed id, for picking artwork. */
const code = (id) => ({ longText: { text: id } });

/** A part of a whole, 0 to 1, as percent. */
function percentage(part) {
    const whole = round(100 * part, 0) + "%";
    return {
        numericValue: {
            value: round(100 * part, 1),
            unit: "%",
            min: 0,
            max: 100,
        },
        ...text(whole),
    };
}

/** How much longer or shorter something got, in minutes as a number. */
function change(ms) {
    const seconds = Math.round(Math.abs(ms) / SECOND);
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    const sign = ms < 0 ? "-" : "+";
    return {
        numericValue: { value: round(ms / MINUTE, 1), unit: "min" },
        ...text(
            // To the second while there is room for it.
            sign + (m < 10 ? m + "m" + s + "s" : m + "m"),
            sign + plural(m, "minute") + " " + plural(s, "second")
        ),
    };
}

// ---------------------------------------------------------------- the sources for a place

// A source is what an app can subscribe to, such as `astronomy/sun`. package.json declares them all,
// with the properties and shapes of each. Keep it and README.md in step with this.
//
// These depend on where you are, and are answered for each of the user's places.

/** A function that works its value out the first time it's called. */
function lazy(compute) {
    let result;
    return () => (result = result || { value: compute() }).value;
}

/** For the sun and the moon: a face needs it to draw the moon, or a sundial, the right way round. */
const hemisphere = (place) =>
    place.latitude < 0 ? text("S", "Southern") : text("N", "Northern");

/** What the sun, the moon and the planets all say about where the body is now. */
function positionProperties(bodyAt, place, now) {
    const position = lazy(() => skyPosition(bodyAt, place, now));
    return {
        altitude: () => angle(position().altitude, -90, 90),
        azimuth: () => azimuthShapes(position().azimuth),
        direction: () => text(...compassPoint(position().azimuth)),
        hour_angle: () => angle(position().hourAngle, -180, 180),
    };
}

/** The longest, such as Mercury, has just the seven letters that fit a short text. */
const bodyName = (name) => text(BODIES[name].long);

const upOrDown = (isUp) =>
    either(isUp, ["Up", "Above the horizon"], ["Down", "Below the horizon"]);

// Each property is a function, so that only those an app asks for are worked out. One that returns
// undefined can't be served: no sunrise today, say.
const PLACE_SOURCES = {
    "astronomy/sun"(place, now) {
        const horizon = aboveHorizon(sunAt, place);
        const day = solarDay(place, now);
        const today = lazy(() => sunDay(horizon, day));
        const daysFromToday = (days) =>
            sunDay(horizon, solarDay(place, day.noon + days * DAY));
        const above = (altitude) =>
            lazy(() => sunDay(sunAbove(altitude, place), day));
        const civil = above(CIVIL_TWILIGHT);
        const nautical = above(NAUTICAL_TWILIGHT);
        const astronomical = above(ASTRONOMICAL_TWILIGHT);
        const goldenLow = above(GOLDEN_LOW);
        const goldenHigh = above(GOLDEN_HIGH);
        const week = lazy(() =>
            Array.from({ length: DAILY_COUNT }, (_, i) =>
                i === 0 ? today() : daysFromToday(i)
            )
        );
        const { next } = risings(horizon, day, now, SUN_SEARCH);
        return {
            hemisphere: () => hemisphere(place),
            sunrise: () => timestamp(today().rise),
            sunset: () => timestamp(today().set),
            solar_noon: () => timestamp(day.noon),
            civil_dawn: () => timestamp(civil().rise),
            civil_dusk: () => timestamp(civil().set),
            nautical_dawn: () => timestamp(nautical().rise),
            nautical_dusk: () => timestamp(nautical().set),
            astronomical_dawn: () => timestamp(astronomical().rise),
            astronomical_dusk: () => timestamp(astronomical().set),
            // The sun rises through the golden band in the morning and sinks through it in the evening.
            morning_golden_start: () => timestamp(goldenLow().rise),
            morning_golden_end: () => timestamp(goldenHigh().rise),
            evening_golden_start: () => timestamp(goldenHigh().set),
            evening_golden_end: () => timestamp(goldenLow().set),
            next_sunrise: () => next(true),
            next_sunset: () => next(false),
            day_length: () => duration(today().above),
            day_length_change: () =>
                change(today().above - daysFromToday(-1).above),
            next_equinox: () => timestamp(nextEquinox(now)),
            next_solstice: () => timestamp(nextSolstice(now)),
            is_up: () => upOrDown(horizon(now) > 0),
            ...positionProperties(sunAt, place, now),
            daily_sunrise: () =>
                daily(
                    day.start,
                    week().map(({ rise }) => rise)
                ),
            daily_sunset: () =>
                daily(
                    day.start,
                    week().map(({ set }) => set)
                ),
        };
    },

    "astronomy/moon"(place, now) {
        const day = solarDay(place, now);
        const { first, next } = risings(
            aboveHorizon(moonAt, place),
            day,
            now,
            MOON_SEARCH
        );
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
            phase_code: () => code(phase().code),
            illumination: () => percentage(illuminated(now)),
            age() {
                const days = (now - lastNewMoon(now)) / DAY;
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
            next_supermoon: () => timestamp(nextSupermoon(now)),
            distance() {
                const km = moonAt(now).distanceKm;
                const thousands = Math.round(km / 1000);
                return {
                    numericValue: { value: round(km, 0), unit: "km" },
                    ...text(thousands + "k km", thousands + ",000 km"),
                };
            },
            ...positionProperties(moonAt, place, now),
        };
    },

    "astronomy/planets"(place, now) {
        const up = lazy(() =>
            VISIBLE_PLANETS.filter(
                (name) => aboveHorizon(BODIES[name].at, place)(now) > 0
            )
        );
        const isDark = () => sunAbove(CIVIL_TWILIGHT, place)(now) < 0;
        const list = (names) => ({
            numericValue: {
                value: names.length,
                min: 0,
                max: VISIBLE_PLANETS.length,
            },
            ...text(
                String(names.length),
                names.map((name) => BODIES[name].long).join(", ") || "None"
            ),
        });
        return {
            up: () => list(up()),
            visible: () => list(isDark() ? up() : []),
        };
    },

    "astronomy/solar_eclipse": (place, now) =>
        eclipseProperties(() => nextSolarEclipse(place, now)),

    "astronomy/lunar_eclipse": (place, now) =>
        eclipseProperties(() => nextLunarEclipse(place, now)),

    "astrology/location"(place, now) {
        const upcoming = lazy(() => [...upcomingAscendants(place, now)]);
        // Just the first is found much sooner than all of them.
        const next = lazy(() => upcomingAscendants(place, now).next().value);
        const hour = lazy(() => planetaryHour(place, now) || {});
        const ruler = (name) => name && bodyName(name);
        return {
            ...zodiac("ascendant", () => ascendant(place, now)),
            next_ascendant: () => next() && sign(next().sign),
            next_ascendant_change: () => timestamp(next() && next().at),
            // Two series that go together. They don't come at even steps, so there is no start or step.
            upcoming_ascendants: () => ({
                series: {
                    shortText: { values: upcoming().map((c) => c.sign.short) },
                    longText: { values: upcoming().map((c) => c.sign.long) },
                },
            }),
            upcoming_ascendant_changes: () => ({
                series: {
                    timestamp: {
                        values: upcoming().map((c) => epochSeconds(c.at)),
                    },
                },
            }),
            day_ruler: () => ruler(hour().dayRuler),
            hour_ruler: () => ruler(hour().ruler),
            hour_start: () => timestamp(hour().start),
            hour_end: () => timestamp(hour().end),
        };
    },
};

// The planets that can be seen without a telescope, one source for each.
const VISIBLE_PLANETS = Object.keys(PLANET_SEARCH);
for (const name of VISIBLE_PLANETS) {
    const bodyAt = BODIES[name].at;
    PLACE_SOURCES["astronomy/" + name] = (place, now) => {
        const horizon = aboveHorizon(bodyAt, place);
        const day = solarDay(place, now);
        const { first, next } = risings(horizon, day, now, PLANET_SEARCH[name]);
        return {
            rise: () => first(true),
            set: () => first(false),
            next_rise: () => next(true),
            next_set: () => next(false),
            is_up: () => upOrDown(horizon(now) > 0),
            distance() {
                const { distanceKm } = bodyAt(now);
                const au = distanceKm / AU_KM;
                return {
                    numericValue: { value: round(au, 3), unit: "AU" },
                    ...text(
                        au.toFixed(1) + " AU",
                        Math.round(distanceKm / 1e6) + " million km"
                    ),
                };
            },
            ...positionProperties(bodyAt, place, now),
        };
    };
}

/** When a body rises and sets: the first time during `day`, and the next from `now`. */
function risings(horizon, day, now, search) {
    const today = lazy(() => [...crossings(horizon, day.start, day.end)]);
    return {
        first(rising) {
            const crossing = today().find((c) => c.rising === rising);
            return timestamp(crossing && crossing.at);
        },
        next: (rising) => timestamp(nextCrossing(horizon, now, search, rising)),
    };
}

/** Nothing at all if no eclipse is coming. */
function eclipseProperties(find) {
    const eclipse = lazy(() => find() || {});
    return {
        start: () => timestamp(eclipse().start),
        peak: () => timestamp(eclipse().peak),
        end: () => timestamp(eclipse().end),
        type: () => eclipse().type && text(eclipse().type),
        coverage: () => eclipse().type && percentage(eclipse().coverage),
    };
}

// ---------------------------------------------------------------- the sources for the whole sky

const sign = ({ short, long }) => text(short, long);

/** Where in the zodiac something is, as four properties that start with `name`. */
const zodiac = (name, longitude) => {
    const at = lazy(longitude);
    return {
        [name]: () => sign(signOf(at())),
        [name + "_code"]: () => code(signOf(at()).code),
        // Astrology counts whole degrees that have passed, so these aren't rounded up.
        [name + "_degree"]() {
            const degrees = at() % 30;
            const whole = Math.floor(degrees);
            const minutes = Math.floor((degrees - whole) * 60);
            const { short, long } = signOf(at());
            return {
                ...angle(degrees, 0, 30),
                ...text(
                    whole + "° " + short,
                    whole + "° " + minutes + "′ " + long
                ),
            };
        },
        [name + "_longitude"]: () => fullCircle(at()),
    };
};

/** Where one of BODIES is in the zodiac. */
function signProperties(body, now) {
    const next = lazy(() => nextSign(body, now));
    return {
        ...zodiac("sign", () => body.at(now).longitude),
        next_sign: () => next() && sign(next().sign),
        next_sign_change: () => timestamp(next() && next().at),
    };
}

// These are the same wherever you are, so they need no position. Each gives the instances of its
// answer: { id, short, long, properties }, where the names are for the `name` property.
const SKY_SOURCES = {
    "astrology/aspects": (now) =>
        aspectsAt(now).map(
            ({ first, second, aspect, off, applying, exact }) => ({
                id: first + "-" + aspect.code + "-" + second,
                short:
                    BODIES[first].short + aspect.short + BODIES[second].short,
                long: [
                    BODIES[first].long,
                    aspect.long,
                    BODIES[second].long,
                ].join(" "),
                properties: {
                    first: () => bodyName(first),
                    second: () => bodyName(second),
                    aspect_code: () => code(aspect.code),
                    orb: () => angle(off, 0, WIDEST_ORB),
                    is_applying: () =>
                        either(
                            applying,
                            ["Closer", "Getting closer"],
                            ["Apart", "Moving apart"]
                        ),
                    exact: () => timestamp(exact()),
                },
            })
        ),
};
for (const [name, body] of Object.entries(BODIES)) {
    const { long, at } = body;
    SKY_SOURCES["astrology/" + name] = (now) => {
        const properties = signProperties(body, now);
        if (name === "moon") {
            const empty = lazy(() => voidOfCourse(now));
            Object.assign(properties, {
                is_void: () =>
                    either(
                        now >= empty().start,
                        ["Void", "Void of course"],
                        ["Active", "Not void of course"]
                    ),
                void_start: () => timestamp(empty().start),
                void_end: () => timestamp(empty().end),
            });
        } else if (name !== "sun") {
            Object.assign(properties, {
                is_retrograde: () =>
                    either(
                        isRetrograde(at, now),
                        ["Retro", "Retrograde"],
                        ["Direct", "Direct"]
                    ),
                next_station: () => timestamp(nextStation(at, now)),
            });
        }
        return [{ id: name, short: long, long, properties }];
    };
}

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
 * One of the things that a source tells about, such as a place: Pebble calls that an instance.
 * `available` has a function for each property. `wanted` is the names of the properties the app asked
 * for, or undefined for all.
 */
function instance(id, available, wanted) {
    const properties = {};
    for (const name of Object.keys(available)) {
        if (wanted && !wanted.includes(name)) continue;
        const shapes = available[name]();
        if (shapes) properties[name] = shapes;
    }
    return { instanceId: id, properties };
}

/**
 * What a source says about a place. One we can't find yet is still listed, with only its name: apps
 * and the user's complications may refer to instances by their place in the list.
 */
const placeProperties = (place, source, now) => ({
    name: () => (place.name ? text(place.name) : undefined),
    ...(place.position ? source(place.position, now) : {}),
});

const has = (sources, key) => Object.keys(sources).includes(key);

// The Pebble app calls this with each request. `category` and `item` name the source; `properties`
// and `limit`, the most places to answer for, are there if the app gave them. Every way through has
// to end in one call of `respond`, or the app that asked waits 20 seconds for an error.
Pebble.registerSourceHandler(async (request, respond) => {
    const key = request.category + "/" + request.item;
    const now = Date.now();
    const answer = (instances) =>
        respond.data({
            validUntilMs: now + REFRESH_MS, // about when the Pebble app asks again
            instances,
        });

    if (has(SKY_SOURCES, key)) {
        answer(
            SKY_SOURCES[key](now)
                .slice(0, request.limit)
                .map(({ id, short, long, properties }) =>
                    instance(
                        id,
                        { name: () => text(short, long), ...properties },
                        request.properties
                    )
                )
        );
        return;
    }
    if (!has(PLACE_SOURCES, key)) {
        respond.error("INVALID_REQUEST", "No source " + key);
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

    answer(
        found.map((place) =>
            instance(
                place.id,
                placeProperties(place, PLACE_SOURCES[key], now),
                request.properties
            )
        )
    );
});
