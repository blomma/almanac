// Eclipses against DE440; see compare.js.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    MINUTE,
    cases,
    setup,
    propertiesOf,
    near,
    moment,
} = require("./compare.js");

for (const c of cases) {
    const { when, host } = setup(c);

    for (const kind of ["solar_eclipse", "lunar_eclipse"]) {
        test(`${kind}, ${c.place}, ${when}`, async () => {
            const p = await propertiesOf("astronomy", kind, host);
            for (const event of ["start", "peak", "end"])
                // When the discs only just touch, a hair's breadth is a minute.
                moment(
                    `${kind} ${event}`,
                    p[event],
                    c[kind][event],
                    2 * MINUTE
                );
            assert.equal(p.type.shortText.text, c[kind].type);
            near(
                `${kind} coverage`,
                p.coverage.numericValue.value,
                c[kind].coverage,
                0.5
            );
        });
    }
}
