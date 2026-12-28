// What the accuracy tests share. They compare the plugin with DE440, NASA JPL's positions of the sun,
// moon and planets (test/reference.json, from tools/reference.py): eight places from the Arctic to
// Sydney, through the seasons, polar day and polar night included. They are a file for each subject,
// as Node runs files side by side.

const test = require("node:test");
const assert = require("node:assert/strict");
const { cases, skies, source } = require("./reference.json");
const { ask, location } = require("./host.js");

// How far off a result may be. The real differences are far smaller: the list printed at the end has
// them, and the table under "Accuracy" in README.md is made from it.
const MINUTE = 60; // timestamps are in seconds
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const POSITION = 0.1; // degrees

/** When a reference case is, to name its tests by, and what ask() needs to answer for it. */
function setup({ now, place, latitude, longitude }) {
    const host = { now: Math.round(now * 1000) };
    // What is the same everywhere has no place.
    if (place) host.locations = [location("here", place, latitude, longitude)];
    return { when: new Date(host.now).toISOString().slice(0, 16), host };
}

/** What a source says about the only place there is, or about the whole sky. */
async function propertiesOf(category, item, host) {
    const { instances } = await ask({ category, item }, host);
    return instances[0].properties;
}

const worst = {}; // the largest difference seen for each name
function near(
    name,
    actual,
    expected,
    tolerance,
    off = Math.abs(actual - expected)
) {
    worst[name] = Math.max(worst[name] || 0, off);
    assert.ok(off <= tolerance, `${name}: ${actual}, DE440 says ${expected}`);
}

/** The same for angles, where 359.9 is close to 0. `scale` is what a degree of difference counts for. */
const nearAngle = (name, actual, expected, tolerance, scale = 1) =>
    near(name, actual, expected, tolerance, apart(actual, expected) * scale);

function moment(name, property, expected, tolerance = MINUTE) {
    if (expected === null)
        return assert.equal(
            property,
            undefined,
            `${name} doesn't happen, but got one`
        );
    assert.ok(property, `${name} is missing; DE440 says ${expected}`);
    near(name, property.timestamp.value, expected, tolerance);
}

/**
 * A planet's rise or set: no further off than if the planet were 0.1 degrees higher or lower. That is
 * worked out by window() in tools/reference.py, along with what "unsure" means.
 */
function within(name, property, expected, latitude) {
    if (expected === "unsure") return;
    if (expected === null) return moment(name, property, null);
    const { exact, earliest, latest } = expected;
    assert.ok(property, `${name} is missing; DE440 says ${exact}`);
    const at = property.timestamp.value;
    assert.ok(
        at >= earliest - 1 && at <= latest + 1,
        `${name}: ${at}, DE440 says ${exact}`
    );
    // The list at the end is for places where nothing skims the horizon.
    if (latitude < 60) near(name, at, exact, 5 * MINUTE);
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
    nearAngle(
        `${body} azimuth`,
        p.azimuth.numericValue.value,
        expected.azimuth,
        POSITION,
        squeeze
    );
    nearAngle(
        `${body} hour angle`,
        p.hour_angle.numericValue.value,
        expected.hour_angle,
        POSITION
    );
}

test.after(() => {
    console.log(`Furthest from ${source}:`);
    for (const [name, off] of Object.entries(worst))
        console.log(`  ${name}: ${off.toFixed(4)}`);
});

module.exports = {
    MINUTE,
    HOUR,
    DAY,
    POSITION,
    ask,
    cases,
    skies,
    setup,
    propertiesOf,
    near,
    nearAngle,
    moment,
    within,
    sky,
};
