// The sun and the moon for each of the user's weather locations, computed here on the phone: nothing
// is fetched, so it works offline.
//
// This is a Pebble plugin: a script that the Pebble app on the phone runs to answer other apps. They
// ask for `astronomy/sun` and `astronomy/moon` with Pebble.subscribeToSource. The script is started
// afresh for every request, so variables don't last from one to the next. "How it runs" in README.md
// follows a request all the way.
//
// A plugin is a single script, so `pebble build` joins the files that "pluginFiles" in package.json
// lists, in that order, into build/plugin.js. They share their names: what astronomy.js defines can be
// used here as it is. That also means that no two files can define the same name.
//
// To find your way, start at the end: the handler there finds the places and asks SOURCES, a little
// above it, for each property.

const REFRESH_MS = 5 * MINUTE; // suggestedRefreshIntervalSec in package.json
const DAILY_COUNT = 7; // days in daily_sunrise and daily_sunset, today first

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
