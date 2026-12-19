const MIN = 50;
const MAX = 100;
const STEP = 5;
const DEFAULT = 100;

function normalize(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT;

    return Math.max(MIN, Math.min(MAX, Math.round(value / STEP) * STEP));
}

module.exports = { MIN, MAX, STEP, DEFAULT, normalize }
