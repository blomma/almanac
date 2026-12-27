// The plugin against DE440, NASA JPL's positions of the sun and moon (test/reference.json, from
// tools/reference.py): eight places from the Arctic to Sydney, through the seasons, polar day and polar
// night included.

const test = require("node:test");
const assert = require("node:assert/strict");
const { ask, location } = require("./host.js");
const { cases, source } = require("./reference.json");

// How far off a result may be. The real differences are far smaller: the list printed at the end has
// them, and the table under "Accuracy" in README.md is made from it.
const MINUTE = 60; // timestamps are in seconds
const POSITION = 0.1; // degrees

const worst = {}; // the largest difference seen for each name
function near(name, actual, expected, tolerance) {
    const off = Math.abs(actual - expected);
    worst[name] = Math.max(worst[name] || 0, off);
    assert.ok(off <= tolerance, `${name}: ${actual}, DE440 says ${expected}`);
}

function moment(name, property, expected) {
    if (expected === null)
        return assert.equal(
            property,
            undefined,
            `${name} doesn't happen, but got one`
        );
    assert.ok(property, `${name} is missing; DE440 says ${expected}`);
    near(name, property.timestamp.value, expected, MINUTE);
}

/** Degrees between two directions around a circle. */
const apart = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

function sky(body, p, expected) {
    near(
        `${body} altitude`,
        p.altitude.numericValue.value,
        expected.altitude,
        POSITION
    );
    // Near the zenith a tiny shift swings the azimuth and hour angle round: compare on the sky.
    const squeeze = Math.cos((expected.altitude * Math.PI) / 180);
    near(
        `${body} azimuth`,
        apart(p.azimuth.numericValue.value, expected.azimuth) * squeeze,
        0,
        POSITION
    );
    near(
        `${body} hour angle`,
        apart(p.hour_angle.numericValue.value, expected.hour_angle),
        0,
        POSITION
    );
}

for (const c of cases) {
    const when = new Date(c.now * 1000).toISOString().slice(0, 16);
    const host = {
        now: Math.round(c.now * 1000),
        locations: [location("here", c.place, c.latitude, c.longitude)],
    };

    test(`sun, ${c.place}, ${when}`, async () => {
        const { instances } = await ask(
            { category: "astronomy", item: "sun" },
            host
        );
        const p = instances[0].properties;
        for (const name of [
            "solar_noon",
            "sunrise",
            "sunset",
            "civil_dawn",
            "civil_dusk",
            "next_sunrise",
            "next_sunset",
        ]) {
            moment(name, p[name], c.sun[name]);
        }
        near(
            "day_length",
            p.day_length.numericValue.value,
            c.sun.day_length_minutes,
            1.5
        );
        assert.equal(p.is_up.boolean.value, c.sun.is_up);
        assert.equal(
            p.daily_sunrise.series.timestamp.values[0],
            p.sunrise ? p.sunrise.timestamp.value : null
        );
        assert.equal(
            p.daily_sunset.series.timestamp.values[0],
            p.sunset ? p.sunset.timestamp.value : null
        );
        sky("sun", p, c.sun);
    });

    test(`moon, ${c.place}, ${when}`, async () => {
        const { instances } = await ask(
            { category: "astronomy", item: "moon" },
            host
        );
        const p = instances[0].properties;
        for (const name of [
            "moonrise",
            "moonset",
            "next_moonrise",
            "next_moonset",
            "next_new_moon",
            "next_full_moon",
        ]) {
            moment(name, p[name], c.moon[name]);
        }
        near(
            "phase",
            apart(p.phase.numericValue.value * 360, c.moon.phase * 360) / 360,
            0,
            0.001
        );
        near(
            "illumination",
            p.illumination.numericValue.value,
            c.moon.illumination,
            0.6
        );
        near("age", p.age.numericValue.value, c.moon.age, 0.01);
        sky("moon", p, c.moon);
    });
}

test.after(() => {
    console.log(`Furthest from ${source}:`);
    for (const [name, off] of Object.entries(worst))
        console.log(`  ${name}: ${off.toFixed(4)}`);
});
