// Where the sun, the moon and the planets are, and when they rise, set and change: the astronomy. Nothing here knows
// about Pebble; index.js turns the results into answers for apps.
//
// From the top:
//
// - angles, time and the Earth: what the rest calculates with
// - the sun and the moon in space: where they are, seen from the centre of the Earth
// - the planets in space: the same for them
// - seen from a place: how high they stand there, and in which direction
// - rising and setting, the solar day, the moon's phase, the seasons, eclipses: when something happens
//
// The formulas are from Jean Meeus, "Astronomical Algorithms" (2nd ed.); chapters are given where
// they're used. Angles are in degrees and moments in epoch milliseconds, unless a name says
// otherwise. test/ checks the results against NASA JPL's DE440.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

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

/** Degrees between two points on a sphere, given like longitude and latitude (ch. 17). */
const separation = (longitude1, latitude1, longitude2, latitude2) =>
    2 *
    asin(
        Math.sqrt(
            sin((latitude2 - latitude1) / 2) ** 2 +
                cos(latitude1) *
                    cos(latitude2) *
                    sin((longitude2 - longitude1) / 2) ** 2
        )
    );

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
 * A function that remembers its results. The searches further down ask for the same moments over and
 * over, for one property after another and for each place, and working out where the moon is takes
 * long. The script starts afresh for each request, so this never grows large.
 */
function remembered(compute) {
    const known = new Map();
    return (at) => {
        let result = known.get(at);
        if (result === undefined) {
            result = compute(at);
            known.set(at, result);
        }
        return result;
    };
}

/**
 * The Earth's axis nods a little, as the moon and the sun pull at it (ch. 22, to 0.5"). `longitude`
 * is how far that shifts everything in the sky along the ecliptic, and `obliquity` is the tilt of
 * the axis with the nodding included.
 */
const nutation = remembered((T) => {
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
});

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

// The Earth's orbit round the sun, from the theory VSOP87 by Bretagnon and Francou, which Meeus uses
// too (ch. 32 and appendix III). The orbit is an ellipse, and the planets and the moon pull the Earth
// off it. All of that is written as swings, one a row: how large it is, where in the swing it was in
// 2000, and how fast it goes, in radians per thousand years. The first row, by far the largest, is the
// ellipse: once a year. These are the rows that matter for 1"; the whole theory has a thousand more.
//
// The longitude, in 1e-8 radians.
const EARTH_LONGITUDE = [
    [3341656, 4.66926, 6283.0758],
    [34894, 4.6261, 12566.1517],
    [3497, 2.74412, 5753.3849],
    [3418, 2.82887, 3.5231],
    [3136, 3.62767, 77713.7715],
    [2676, 4.41808, 7860.4194],
    [2343, 6.13516, 3930.2097],
    [1324, 0.74246, 11506.7698],
    [1273, 2.0371, 529.691],
    [1199, 1.10963, 1577.3435],
    [990, 5.23268, 5884.9268],
    [902, 2.04505, 26.2983],
    [857, 3.50849, 398.149],
    [780, 1.17883, 5223.6939],
    [753, 2.53339, 5507.5532],
    [505, 4.58293, 18849.2275],
    [492, 4.20507, 775.5226],
    [357, 2.91954, 0.0673],
    [317, 5.84902, 11790.6291],
    [284, 1.89869, 796.298],
    [271, 0.31489, 10977.0788],
    [243, 0.34481, 5486.7778],
    [206, 4.80647, 2544.3144],
    [205, 1.86948, 5573.1428],
    [202, 2.45768, 6069.7768],
    [156, 0.83306, 213.2991],
    [132, 3.41118, 2942.4634],
    [126, 1.08303, 20.7754],
    [115, 0.64545, 0.9803],
    [103, 0.636, 4694.003],
    [102, 0.97569, 15720.8388],
    [102, 4.2668, 7.1135],
    [99, 6.20993, 2146.1654],
    [98, 0.68101, 155.4204],
    [86, 5.98323, 161000.6857],
    [85, 1.29871, 6275.9623],
    [85, 3.6708, 71430.6956],
    [80, 1.80791, 17260.1547],
    [79, 3.03698, 12036.4607],
    [75, 1.75509, 5088.6288],
    [74, 3.50319, 3154.6871],
    [74, 4.67927, 801.8209],
    [70, 0.83298, 9437.7629],
    [62, 3.97764, 8827.3903],
    [61, 1.8184, 7084.8968],
    [57, 2.7843, 6286.599],
    [56, 4.38695, 14143.4952],
    [56, 3.47006, 6279.5527],
    [52, 0.18915, 12139.5535],
    [52, 1.33283, 1748.0164],
    [51, 0.28307, 5856.4777],
];
// The same, but these grow with time: they are for each thousand years since 2000.
const EARTH_LONGITUDE_GROWING = [
    [206059, 2.67823, 6283.0758],
    [4303, 2.63513, 12566.1517],
];
// The distance from the sun, in 1e-8 of the average.
const EARTH_DISTANCE = [
    [1670700, 3.09846, 6283.0758],
    [13956, 3.05525, 12566.1517],
    [3084, 5.19847, 77713.7715],
    [1628, 1.17388, 5753.3849],
    [1576, 2.84685, 7860.4194],
];

/** The sun's apparent position (ch. 25, "higher accuracy": 1" in longitude). */
const sunAt = remembered((ms) => {
    const T = centuries(ms);
    const t = T / 10;
    const swings = (rows) =>
        rows.reduce(
            (sum, [size, start, pace]) =>
                sum + size * Math.cos(start + pace * t),
            0
        );
    // Seen from the sun. The first three terms are where the Earth would be if it moved evenly.
    const earth =
        (175347046 +
            628331966747 * t +
            52919 * t * t +
            swings(EARTH_LONGITUDE) +
            swings(EARTH_LONGITUDE_GROWING) * t) /
        1e8;
    const distanceAu =
        (100013989 +
            swings(EARTH_DISTANCE) +
            103019 * t * Math.cos(1.10749 + 6283.0758 * t)) /
        1e8;
    // The Earth's own speed makes the light seem to come from a little further back.
    const aberration = -20.4898 / 3600 / distanceAu;
    // From the equinox as VSOP87 has it to the one that star catalogues use.
    const equinox = -0.09033 / 3600;
    const { longitude, obliquity } = nutation(T);
    // We look at the sun in the opposite direction. It never strays more than 1.2" from the ecliptic.
    return body(
        turn(earth / RAD + 180 + equinox + aberration + longitude),
        0,
        distanceAu * AU_KM,
        SUN_RADIUS_KM,
        obliquity
    );
});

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
const moonAt = remembered((ms) => {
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
});

// ---------------------------------------------------------------- the planets in space

// The orbit of each planet, as six numbers and how much each changes in a hundred years. From JPL's
// "Approximate Positions of the Planets", which is made for 1800 to 2050:
//
// - the size of the ellipse, in AU, and how far it is from a circle (0 is a circle)
// - how much the orbit is tilted from the ecliptic
// - three longitudes: of the planet if it moved evenly, of the point of the orbit closest to the sun,
//   and of the point where the planet crosses the ecliptic going north
//
// Unlike the sun and moon, the planets are taken to follow their ellipse exactly. The pull of the
// others moves them off it by up to 0.1 degrees, seen from here.
const ORBITS = {
    mercury: [
        [
            0.38709927, 0.20563593, 7.00497902, 252.2503235, 77.45779628,
            48.33076593,
        ],
        [
            0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689,
            -0.12534081,
        ],
    ],
    venus: [
        [
            0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718,
            76.67984255,
        ],
        [
            0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329,
            -0.27769418,
        ],
    ],
    earth: [
        [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0],
        [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0],
    ],
    mars: [
        [
            1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959,
            49.55953891,
        ],
        [
            0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088,
            -0.29257343,
        ],
    ],
    jupiter: [
        [
            5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983,
            100.47390909,
        ],
        [
            -0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668,
            0.20469106,
        ],
    ],
    saturn: [
        [
            9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831,
            113.66242448,
        ],
        [
            -0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216,
            -0.28867794,
        ],
    ],
    uranus: [
        [
            19.18916464, 0.04725744, 0.77263783, 313.23810451, 170.9542763,
            74.01692503,
        ],
        [
            -0.00196176, -0.00004397, -0.00242939, 428.48202785, 0.40805281,
            0.04240589,
        ],
    ],
    neptune: [
        [
            30.06992276, 0.00859048, 1.77004347, -55.12002969, 44.96476227,
            131.78422574,
        ],
        [
            0.00026291, 0.00005105, 0.00035372, 218.45945325, -0.32241464,
            -0.00508664,
        ],
    ],
    pluto: [
        [
            39.48211675, 0.2488273, 17.14001206, 238.92903833, 224.06891629,
            110.30393684,
        ],
        [
            -0.00031596, 0.0000517, 0.00004818, 145.20780515, -0.04062942,
            -0.01183482,
        ],
    ],
};

/** Where a planet is, in AU from the sun: [x, y, z], with the ecliptic of 2000 as the xy plane. */
function fromSun(planet, T) {
    const [size, eccentricity, tilt, mean, closest, crossing] = ORBITS[
        planet
    ][0].map((at2000, i) => at2000 + ORBITS[planet][1][i] * T);
    // A planet moves faster when it's closer to the sun. Kepler's equation (ch. 30) says how far
    // round it really is, but not directly: each step here gets closer to the answer, and has twice as
    // many digits right as the one before. So after a step this small, nothing is left to gain.
    const even = halfTurn(mean - closest) * RAD;
    let around = even;
    for (let i = 0; i < 10; i++) {
        const step =
            (around - eccentricity * Math.sin(around) - even) /
            (1 - eccentricity * Math.cos(around));
        around -= step;
        if (Math.abs(step) < 1e-9) break;
    }
    // In the plane of the orbit, with the closest point along x. Then as seen from that crossing.
    const x = size * (Math.cos(around) - eccentricity);
    const y =
        size * Math.sqrt(1 - eccentricity * eccentricity) * Math.sin(around);
    const turned = closest - crossing;
    const along = x * cos(turned) - y * sin(turned);
    const across = x * sin(turned) + y * cos(turned);
    return [
        along * cos(crossing) - across * sin(crossing) * cos(tilt),
        along * sin(crossing) + across * cos(crossing) * cos(tilt),
        across * sin(tilt),
    ];
}

const LIGHT_DAYS_PER_AU = 0.0057755183;

/** A function like sunAt() and moonAt(), for the apparent position of a planet (ch. 33: 0.1 degrees). */
const planetAt = (planet) =>
    remembered((ms) => {
        const T = centuries(ms);
        const fromEarth = (at) => {
            const earth = fromSun("earth", at);
            return fromSun(planet, at).map((value, i) => value - earth[i]);
        };
        // We see it where it was when the light left it. Taking the Earth's place from then too makes up
        // for the Earth's own speed.
        const delay = (Math.hypot(...fromEarth(T)) * LIGHT_DAYS_PER_AU) / 36525;
        const [x, y, z] = fromEarth(T - delay);
        const distanceAu = Math.hypot(x, y, z);
        // The equinox, where longitude starts, moves a little each year (ch. 21).
        const precession = 1.396971 * T + 0.0003086 * T * T;
        const { longitude, obliquity } = nutation(T);
        return body(
            turn(atan2(y, x) + precession + longitude),
            asin(z / distanceAu),
            distanceAu * AU_KM,
            0, // to the eye it's a point
            obliquity
        );
    });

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
// The sun's altitude, in degrees, at the end of each kind of twilight: when it gets too dark to do
// without lamps outdoors, to see the horizon at sea, and when the sky is as dark as it gets.
const CIVIL_TWILIGHT = -6;
const NAUTICAL_TWILIGHT = -12;
const ASTRONOMICAL_TWILIGHT = -18;
// In between these the light is warm and soft: photographers' golden hour. There is no official
// definition, but these limits are the usual ones.
const GOLDEN_LOW = -4;
const GOLDEN_HIGH = 6;

/** Degrees the body's upper edge is above the visible horizon. Zero is the moment it rises or sets. */
const aboveHorizon = (bodyAt, place) => (ms) => {
    const { altitude, radius } = skyPosition(bodyAt, place, ms);
    return altitude + radius + HORIZON_REFRACTION;
};

/** Degrees the sun's centre is above an altitude, such as the end of a twilight. */
const sunAbove = (altitude, place) => (ms) =>
    skyPosition(sunAt, place, ms).altitude - altitude;

/**
 * When `valueAt` stops being what it is at `from`. It has to be something else at `to`, and to change
 * only once. Keeps the half that it happens in, over and over, until that is a tenth of a second.
 */
function changeBetween(valueAt, from, to) {
    const before = valueAt(from);
    while (to - from > SECOND / 10) {
        const middle = (from + to) / 2;
        if (valueAt(middle) === before) from = middle;
        else to = middle;
    }
    return to;
}

/**
 * The first time after `from` that `valueAt` stops being what it is then, or undefined if it doesn't by
 * `to`. Looks once every `step`, which has to be too short for it to change and change back.
 */
function nextChange(valueAt, from, to, step) {
    const before = valueAt(from);
    for (let at = from; at < to; at += step) {
        if (valueAt(at + step) !== before)
            return changeBetween(valueAt, at, at + step);
    }
    return undefined;
}

/** When `height` passes zero between two moments either side of it. */
const zeroBetween = (height, from, to) =>
    changeBetween((ms) => height(ms) > 0, from, to);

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

/**
 * The next time `height` passes zero the given way, or undefined if there is none within `days`.
 * `drift` is the most degrees that the height at any time of the day changes from one day to the next.
 *
 * Goes a day at a time. Near the poles a body can stay up or down for months. How far it keeps from the
 * horizon in a day then says for how many more it can't reach it, and those are skipped.
 */
function nextCrossing(height, from, { days, drift }, rising) {
    const end = from + days * DAY;
    let day = from;
    while (day < end) {
        const next = Math.min(day + DAY, end);
        let any = false;
        for (const crossing of crossings(height, day, next)) {
            if (crossing.rising === rising) return crossing.at;
            any = true;
        }
        day = next;
        if (any) continue;
        let closest = Infinity;
        for (let hour = 1; hour <= 24; hour++)
            closest = Math.min(closest, Math.abs(height(day - hour * HOUR)));
        // Between two of these hours it can have been closer, but by less than a degree.
        day += Math.max(0, Math.floor((closest - 1) / drift)) * DAY;
    }
    return undefined;
}

// Long enough for the next one to come at the poles: the sun rises there once a year, and the moon
// once a month. A planet can stay up there for years, and then has no next one here. The planets are
// those that can be seen without a telescope; index.js serves the ones listed here.
const SUN_SEARCH = { days: 370, drift: 0.5 };
const MOON_SEARCH = { days: 31, drift: 8 };
const PLANET_SEARCH = {
    mercury: { days: 370, drift: 1 },
    venus: { days: 370, drift: 0.6 },
    mars: { days: 370, drift: 0.4 },
    jupiter: { days: 370, drift: 0.2 },
    saturn: { days: 370, drift: 0.2 },
};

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
 * The day around the solar noon nearest to `ms`, from one solar midnight to the next. "Today" is the one
 * around now: it needs no time zone (nobody tells us a far-off place's), and has a noon even when the
 * sun doesn't rise or set.
 */
function solarDay(place, ms) {
    const noon = solarNoon(place, ms);
    return { noon, start: noon - DAY / 2, end: noon + DAY / 2 };
}

/**
 * When the sun comes above and goes below a height during a solar day, and for how long it's above.
 * Either moment is missing if it doesn't happen that day.
 */
function sunDay(height, day) {
    const all = [...crossings(height, day.start, day.end)];
    const rise = all.find((crossing) => crossing.rising);
    // Around midnight sun, yesterday's sunset can come just after midnight. That isn't today's, unless
    // there's no sunrise to follow it.
    const set = all.find(
        (crossing) => !crossing.rising && (!rise || crossing.at > rise.at)
    );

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
 * The moment near `guess` when `angleAt` is `angle`. It goes a full turn in about `period`. Steps to
 * where it would be at that pace, and again from there, until the steps are tiny.
 */
function angleNear(angleAt, angle, guess, period) {
    let at = guess;
    for (let i = 0; i < 30; i++) {
        const step = (halfTurn(angle - angleAt(at)) / 360) * period;
        at += step;
        if (Math.abs(step) < SECOND / 10) break;
    }
    return at;
}

/** The next time after `now` that `angleAt` is `angle`. */
const nextAngle = (angleAt, angle, now, period) =>
    angleNear(
        angleAt,
        angle,
        now + (turn(angle - angleAt(now)) / 360) * period,
        period
    );

/** The next time the moon is `angle` ahead of the sun. */
const nextPhase = (angle, now) =>
    nextAngle(elongation, angle, now, SYNODIC_MONTH);

/** The new moon before `now`. At new moon itself, the search can end a moment after it. */
const lastNewMoon = (now) =>
    Math.min(
        now,
        angleNear(
            elongation,
            0,
            now - (elongation(now) / 360) * SYNODIC_MONTH,
            SYNODIC_MONTH
        )
    );

// A full moon closer than this is commonly called a supermoon. There is no official definition.
const SUPERMOON_KM = 360000;

/** The next full moon that is a supermoon. They come a few in a row, about every 14 months. */
function nextSupermoon(now) {
    let at = nextPhase(180, now);
    while (moonAt(at).distanceKm >= SUPERMOON_KM) at = nextPhase(180, at + DAY);
    return at;
}

/** The part of the moon's disc that's lit, 0 to 1 (ch. 48). */
function illuminated(ms) {
    const sun = sunAt(ms);
    const moon = moonAt(ms);
    // The angle between the two in our sky.
    const apart = separation(
        sun.longitude,
        sun.latitude,
        moon.longitude,
        moon.latitude
    );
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

// ---------------------------------------------------------------- the seasons

const YEAR = 365.2422 * DAY; // from one March equinox to the next

/** The next time the sun is at one of two longitudes (ch. 27): `first`, or opposite it. */
const nextSeason = (first, now) =>
    Math.min(
        ...[first, first + 180].map((longitude) =>
            nextAngle((ms) => sunAt(ms).longitude, longitude, now, YEAR)
        )
    );

/** Day and night are about equally long: the sun crosses the equator, in March and September. */
const nextEquinox = (now) => nextSeason(0, now);
/** The longest or shortest day: the sun is furthest from the equator, in June and December. */
const nextSolstice = (now) => nextSeason(90, now);

// ---------------------------------------------------------------- eclipses

// In a solar eclipse the moon covers the sun, and in a lunar one the Earth's shadow covers the moon.
// Both come down to one disc in front of another. A "view" says how the two are at a moment, in
// degrees: how far `apart` their centres are, the `radius` of the one that is covered, and the
// radius of the one that `covers` it.

/** The moon in front of the sun. The moon is so close that this differs a lot from place to place. */
const solarView = (place) => (ms) => {
    const sun = skyPosition(sunAt, place, ms);
    const moon = skyPosition(moonAt, place, ms);
    return {
        apart: separation(
            sun.azimuth,
            sun.altitude,
            moon.azimuth,
            moon.altitude
        ),
        radius: sun.radius,
        covers: moon.radius,
    };
};

/**
 * The full shadow of the Earth in front of the moon (ch. 54). It is the same for everyone who sees the
 * moon, so this is from the centre of the Earth. The half-shadow around it hardly shows, and is left
 * out: an eclipse in that alone doesn't count here.
 */
function lunarView(ms) {
    const sun = sunAt(ms);
    const moon = moonAt(ms);
    // How large the Earth looks from the moon and from the sun. The air makes its shadow 1% wider.
    const earthFromMoon = asin(EARTH_RADIUS_KM / moon.distanceKm);
    const earthFromSun = asin(EARTH_RADIUS_KM / sun.distanceKm);
    return {
        // The shadow is right opposite the sun.
        apart: separation(
            sun.longitude + 180,
            0,
            moon.longitude,
            moon.latitude
        ),
        radius: asin(moon.radiusKm / moon.distanceKm),
        covers:
            1.01 * earthFromMoon +
            earthFromSun -
            asin(sun.radiusKm / sun.distanceKm),
    };
}

/** The part of a disc's area that is covered, 0 to 1. */
function coverage({ apart, radius, covers }) {
    if (apart >= radius + covers) return 0;
    if (apart <= Math.abs(radius - covers))
        return Math.min(1, (covers / radius) ** 2);
    // The overlap is two slices, one of each disc, that meet along a straight line.
    const slice = (r, other) => {
        const half = Math.acos(
            (apart * apart + r * r - other * other) / (2 * apart * r)
        );
        return r * r * (half - Math.sin(2 * half) / 2);
    };
    return (
        (slice(radius, covers) + slice(covers, radius)) /
        (Math.PI * radius * radius)
    );
}

/** Whether the disc is covered whole, all but a ring, or in part. */
function eclipseType({ apart, radius, covers }) {
    if (covers - radius >= apart) return "Total";
    return radius - covers >= apart ? "Annular" : "Partial";
}

/**
 * The eclipse around a new or full moon, as far as it can be seen: from when it starts, or the body
 * rises, to when it ends, or the body sets. Undefined if there is none, or it's all below the horizon.
 */
function visibleEclipse(viewAt, horizon, near) {
    // Above zero while the discs touch.
    const overlap = (ms) => {
        const { apart, radius, covers } = viewAt(ms);
        return radius + covers - apart;
    };
    // Where the moon seems to be depends on the place, so the middle can be hours from new moon.
    const STEP = 10 * MINUTE;
    let middle = near;
    let most = -Infinity;
    for (let at = near - 5 * HOUR; at <= near + 5 * HOUR; at += STEP) {
        const value = overlap(at);
        if (value > most) {
            most = value;
            middle = at;
        }
    }
    // Within a step the discs move less than this towards each other, so they miss.
    if (most < -0.2) return undefined;
    middle = extremeBetween(overlap, middle - STEP, middle + STEP, 1);
    if (overlap(middle) <= 0) return undefined;
    // No eclipse lasts eight hours.
    const start = zeroBetween(overlap, middle - 4 * HOUR, middle);
    const end = zeroBetween(overlap, middle, middle + 4 * HOUR);

    // The stretches of it that the body is up. There is seldom more than one; take the best.
    const stretches = [];
    let from = horizon(start) > 0 ? start : undefined;
    for (const { at, rising } of crossings(horizon, start, end)) {
        if (rising) from = at;
        else if (from !== undefined) {
            stretches.push({ start: from, end: at });
            from = undefined;
        }
    }
    if (from !== undefined) stretches.push({ start: from, end });
    const seen = stretches.map((stretch) => {
        const peak = Math.max(stretch.start, Math.min(stretch.end, middle));
        const view = viewAt(peak);
        return {
            ...stretch,
            peak,
            type: eclipseType(view),
            coverage: coverage(view),
        };
    });
    return seen.sort((a, b) => b.coverage - a.coverage)[0];
}

const ECLIPSE_SEARCH = 15 * YEAR;

/**
 * The next eclipse that can be seen from a place, or the one going on. They come at new moon
 * (`angle` 0) or full moon (180), but only if the moon is then close to the ecliptic, where the sun and
 * the shadow are: within `closest` degrees.
 */
function nextEclipse(angle, closest, viewAt, horizon, now) {
    let at = nextPhase(angle, now - 6 * HOUR);
    while (at < now + ECLIPSE_SEARCH) {
        if (Math.abs(moonAt(at).latitude) < closest) {
            const eclipse = visibleEclipse(viewAt, horizon, at);
            if (eclipse && eclipse.end > now) return eclipse;
        }
        at = nextPhase(angle, at + DAY);
    }
    return undefined;
}

const nextSolarEclipse = (place, now) =>
    nextEclipse(0, 1.6, solarView(place), aboveHorizon(sunAt, place), now);
const nextLunarEclipse = (place, now) =>
    nextEclipse(180, 1.1, lunarView, aboveHorizon(moonAt, place), now);
