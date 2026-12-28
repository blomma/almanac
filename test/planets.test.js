// The planets against DE440; see compare.js.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    cases,
    setup,
    propertiesOf,
    near,
    within,
    sky,
} = require("./compare.js");

for (const c of cases) {
    const { when, host } = setup(c);

    test(`planets, ${c.place}, ${when}`, async () => {
        const up = [];
        for (const [name, expected] of Object.entries(c.planets)) {
            const p = await propertiesOf("astronomy", name, host);
            for (const event of ["rise", "set", "next_rise", "next_set"])
                within(
                    `planet ${event}`,
                    p[event],
                    expected[event],
                    Math.abs(c.latitude)
                );
            near(
                "planet distance, parts per thousand",
                (1000 * p.distance.numericValue.value) / expected.distance,
                1000,
                2
            );
            assert.equal(p.is_up.boolean.value, expected.is_up);
            if (expected.is_up) up.push(name);
            sky("planet", p, expected);
        }
        const p = await propertiesOf("astronomy", "planets", host);
        const listed = p.up.longText.text.toLowerCase();
        assert.equal(listed, up.join(", ") || "none");
        const dark = c.sun.altitude < -6;
        assert.equal(p.visible.numericValue.value, dark ? up.length : 0);
    });
}
