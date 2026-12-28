// The sun and the moon against DE440; see compare.js.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    cases,
    setup,
    propertiesOf,
    near,
    nearAngle,
    moment,
    sky,
} = require("./compare.js");

for (const c of cases) {
    const { when, host } = setup(c);

    test(`sun, ${c.place}, ${when}`, async () => {
        const p = await propertiesOf("astronomy", "sun", host);
        for (const name of [
            "solar_noon",
            "sunrise",
            "sunset",
            "civil_dawn",
            "civil_dusk",
            "next_sunrise",
            "next_sunset",
            "nautical_dawn",
            "nautical_dusk",
            "astronomical_dawn",
            "astronomical_dusk",
            "morning_golden_start",
            "morning_golden_end",
            "evening_golden_start",
            "evening_golden_end",
            "next_equinox",
            "next_solstice",
        ]) {
            moment(name, p[name], c.sun[name]);
        }
        near(
            "day_length_change",
            p.day_length_change.numericValue.value,
            c.sun.day_length_change_minutes,
            0.2
        );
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
        const p = await propertiesOf("astronomy", "moon", host);
        for (const name of [
            "moonrise",
            "moonset",
            "next_moonrise",
            "next_moonset",
            "next_new_moon",
            "next_full_moon",
            "next_supermoon",
        ]) {
            moment(name, p[name], c.moon[name]);
        }
        // As a part of the whole turn, as it is served.
        nearAngle(
            "phase",
            p.phase.numericValue.value * 360,
            c.moon.phase * 360,
            0.001,
            1 / 360
        );
        near(
            "illumination",
            p.illumination.numericValue.value,
            c.moon.illumination,
            0.6
        );
        near("age", p.age.numericValue.value, c.moon.age, 0.01);
        near(
            "moon distance",
            p.distance.numericValue.value,
            c.moon.distance,
            50
        );
        sky("moon", p, c.moon);
    });
}
