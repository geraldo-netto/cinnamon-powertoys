/*
 * The assertions every other case relies on, held to their own claims.
 *
 * An oracle that accepts a broken value turns each case built on it into a
 * case that cannot fail for that reason, and nothing else in the suite would
 * notice: the cases go on printing "ok". So the comparisons that take a width
 * are given the readings a broken sensor produces and have to refuse them.
 */

const Harness = imports.harness;

var cases = {};

cases["near refuses a reading that is not a finite number"] = function () {
    for (let reading of [NaN, Infinity, -Infinity])
        Harness.throws(() => Harness.near(reading, 12, 0.01, "reading"),
                       String(reading) + " against a finite expectation");
};

cases["near refuses a finite reading against an expectation that is not one"] = function () {
    Harness.throws(() => Harness.near(12, NaN, 0.01, "reading"),
                   "an expectation of NaN says nothing about the reading");
};

cases["near accepts a reading at the tolerance and refuses one beyond it"] = function () {
    Harness.near(12.5, 12, 0.5, "on the upper boundary");
    Harness.near(11.5, 12, 0.5, "on the lower boundary");
    Harness.throws(() => Harness.near(12.51, 12, 0.5, "reading"), "just above the width");
    Harness.throws(() => Harness.near(11.49, 12, 0.5, "reading"), "just below the width");
    Harness.throws(() => Harness.near("12", 12, 0.5, "reading"), "a string that reads as the number");
};
